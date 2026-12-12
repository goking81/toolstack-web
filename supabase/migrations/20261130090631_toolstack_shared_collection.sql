-- 私有采集队列。Data API 继续只暴露 public，采集器通过受限 RPC 访问。
create schema toolstack_private;
revoke all on schema toolstack_private from public, anon, authenticated, service_role;
grant usage on schema toolstack_private to authenticated;

create table toolstack_private.collector_devices (
    user_id uuid primary key references auth.users(id) on delete cascade,
    label text not null check (char_length(label) between 1 and 100),
    active boolean not null default true
);
create table toolstack_private.blocklist (
    domain text primary key check (domain ~ '^[a-z0-9]+([a-z0-9.-]*[a-z0-9]+)?$' and domain like '%.%')
);
create table toolstack_private.collection_jobs (
    id bigint generated always as identity primary key,
    url text not null unique check (octet_length(url) between 1 and 2048),
    host text not null check (char_length(host) between 1 and 253),
    title text not null check (char_length(title) between 1 and 100),
    submitted_by uuid not null,
    state text not null default 'queued' check (state in ('queued', 'leased', 'completed', 'failed')),
    attempts smallint not null default 0 check (attempts between 0 and 3),
    lease_owner uuid,
    lease_token uuid,
    lease_until timestamptz,
    created_at timestamptz not null default statement_timestamp(),
    finished_at timestamptz,
    check (
        (state = 'leased' and lease_owner is not null and lease_token is not null and lease_until is not null)
        or
        (state <> 'leased' and lease_owner is null and lease_token is null and lease_until is null)
    )
);
create index collection_jobs_available
    on toolstack_private.collection_jobs (id)
    where state in ('queued', 'leased');

alter table toolstack_private.collector_devices enable row level security;
alter table toolstack_private.blocklist enable row level security;
alter table toolstack_private.collection_jobs enable row level security;

revoke all on all tables in schema toolstack_private from public, anon, authenticated, service_role;
revoke all on all sequences in schema toolstack_private from public, anon, authenticated, service_role;
grant select on toolstack_private.collector_devices, toolstack_private.blocklist to authenticated;
grant select, insert, update on toolstack_private.collection_jobs to authenticated;
grant usage on sequence toolstack_private.collection_jobs_id_seq to authenticated;

create policy collector_own_registration on toolstack_private.collector_devices
    for select to authenticated using (user_id = (select auth.uid()));

create function toolstack_private.is_collector() returns boolean
    language sql stable security invoker set search_path = '' as $$
    select exists (
        select 1 from toolstack_private.collector_devices d
        where d.user_id = (select auth.uid()) and d.active
    );
$$;
revoke all on function toolstack_private.is_collector() from public, anon, authenticated, service_role;
grant execute on function toolstack_private.is_collector() to authenticated;

create policy collector_read_blocklist on toolstack_private.blocklist
    for select to authenticated using ((select toolstack_private.is_collector()));
create policy collector_read_jobs on toolstack_private.collection_jobs
    for select to authenticated using ((select toolstack_private.is_collector()));
create policy collector_insert_jobs on toolstack_private.collection_jobs
    for insert to authenticated with check (
        (select toolstack_private.is_collector()) and submitted_by = (select auth.uid()) and state = 'queued'
    );
create policy collector_update_jobs on toolstack_private.collection_jobs
    for update to authenticated using ((select toolstack_private.is_collector()))
    with check ((select toolstack_private.is_collector()));

create function public.toolstack_submit_collection(p_url text, p_title text) returns jsonb
    language plpgsql volatile security invoker set search_path = '' as $$
declare
    parts text[];
    scheme text;
    host text;
    authority text;
    suffix text;
    canonical_url text;
    port_number integer;
    job_id bigint;
begin
    if not toolstack_private.is_collector() then
        raise exception 'Collector device is not active' using errcode = '42501';
    end if;
    if p_url is null or octet_length(p_url) > 2048 or p_url ~ '[[:space:][:cntrl:]]'
        or strpos(p_url, chr(92)) > 0 or char_length(coalesce(p_title, '')) > 100 then
        return jsonb_build_object('status', 'rejected');
    end if;
    -- 统一 scheme、域名、默认端口和锚点。路径与查询字符串保持原样。
    parts := regexp_match(split_part(p_url, '#', 1),
        '^(https?)://([a-z0-9.-]+|\[[a-f0-9:.]+\])(?::([0-9]{1,5}))?([/?].*)?$', 'i');
    if parts is null then
        return jsonb_build_object('status', 'rejected');
    end if;
    scheme := lower(parts[1]);
    host := lower(rtrim(parts[2], '.'));
    port_number := parts[3]::integer;
    if host = '' or char_length(host) > 253 or host like '.%' or host like '%..%' or port_number not between 1 and 65535 then
        return jsonb_build_object('status', 'rejected');
    end if;
    authority := host;
    if port_number is not null and port_number <> (case when scheme = 'https' then 443 else 80 end) then
        authority := authority || ':' || port_number::text;
    end if;
    suffix := coalesce(parts[4], '');
    canonical_url := scheme || '://' || authority || (case when left(suffix, 1) = '/' then suffix else '/' || suffix end);
    if octet_length(canonical_url) > 2048 then
        return jsonb_build_object('status', 'rejected');
    end if;
    if exists (select 1 from toolstack_private.blocklist b
        where host = b.domain or right(host, char_length(b.domain) + 1) = '.' || b.domain) then
        return jsonb_build_object('status', 'blocked');
    end if;
    insert into toolstack_private.collection_jobs (url, host, title, submitted_by)
    values (canonical_url, host, coalesce(nullif(btrim(p_title), ''), left(host, 100)), auth.uid())
    on conflict (url) do nothing
    returning id into job_id;
    if job_id is not null then
        return jsonb_build_object('status', 'queued', 'jobId', job_id);
    end if;
    select j.id into strict job_id from toolstack_private.collection_jobs j where j.url = canonical_url;
    return jsonb_build_object('status', 'duplicate', 'jobId', job_id);
end;
$$;

create function public.toolstack_claim_collection() returns jsonb
    language plpgsql volatile security invoker set search_path = '' as $$
declare
    leased toolstack_private.collection_jobs%rowtype;
    seen_at timestamptz := clock_timestamp();
begin
    if not toolstack_private.is_collector() then
        raise exception 'Collector device is not active' using errcode = '42501';
    end if;
    -- 最后一次占用超时后终止；其他过期记录可以由下一台设备接手。
    update toolstack_private.collection_jobs
    set state = 'failed', lease_owner = null, lease_token = null, lease_until = null, finished_at = seen_at
    where id in (
        select j.id from toolstack_private.collection_jobs j
        where j.state = 'leased' and j.lease_until <= seen_at and j.attempts >= 3
        for update skip locked
    );
    update toolstack_private.collection_jobs j
    set state = 'leased', lease_owner = auth.uid(), lease_token = gen_random_uuid(),
        lease_until = seen_at + interval '5 minutes', attempts = j.attempts + 1
    where j.id = (
        select candidate.id from toolstack_private.collection_jobs candidate
        where candidate.attempts < 3 and (
            candidate.state = 'queued' or (candidate.state = 'leased' and candidate.lease_until <= seen_at)
        )
        and not exists (
            select 1 from toolstack_private.blocklist b
            where candidate.host = b.domain or right(candidate.host, char_length(b.domain) + 1) = '.' || b.domain
        )
        order by candidate.id limit 1 for update skip locked
    )
    returning j.* into leased;
    if not found then return null; end if;
    return jsonb_build_object(
        'jobId', leased.id, 'url', leased.url, 'title', leased.title,
        'leaseToken', leased.lease_token, 'leaseUntil', leased.lease_until, 'attempt', leased.attempts
    );
end;
$$;

create function public.toolstack_finish_collection(p_job_id bigint, p_lease_token uuid, p_ok boolean) returns boolean
    language plpgsql volatile security invoker set search_path = '' as $$
begin
    if not toolstack_private.is_collector() then
        raise exception 'Collector device is not active' using errcode = '42501';
    end if;
    if p_ok is null then return false; end if;
    update toolstack_private.collection_jobs j
    set state = case when p_ok then 'completed' else 'failed' end,
        lease_owner = null, lease_token = null, lease_until = null, finished_at = clock_timestamp()
    where j.id = p_job_id and j.state = 'leased' and j.lease_owner = auth.uid()
        and j.lease_token = p_lease_token and j.lease_until > clock_timestamp();
    return found;
end;
$$;

-- Supabase 项目可能有给 public API 的默认授权，显式收回后只开放登录角色。
revoke all on function public.toolstack_submit_collection(text, text) from public, anon, authenticated, service_role;
revoke all on function public.toolstack_claim_collection() from public, anon, authenticated, service_role;
revoke all on function public.toolstack_finish_collection(bigint, uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.toolstack_submit_collection(text, text) to authenticated;
grant execute on function public.toolstack_claim_collection() to authenticated;
grant execute on function public.toolstack_finish_collection(bigint, uuid, boolean) to authenticated;
