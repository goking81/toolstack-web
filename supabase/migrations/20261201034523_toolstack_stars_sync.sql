-- 一个共享账号和一把有时限的占用锁。下次开机时，可由任意已登记设备补同步。
create table toolstack_private.stars_sync (
    singleton boolean primary key default true check (singleton),
    github_login text,
    lease_owner uuid,
    lease_token uuid,
    lease_until timestamptz,
    next_sync_at timestamptz not null default '-infinity',
    last_sync_at timestamptz,
    last_status text,
    scanned integer not null default 0,
    queued integer not null default 0
);
insert into toolstack_private.stars_sync default values;
create table toolstack_private.github_star_counts (
    repo text primary key,
    stars integer not null check (stars >= 0)
);
alter table toolstack_private.stars_sync enable row level security;
alter table toolstack_private.github_star_counts enable row level security;
revoke all on toolstack_private.stars_sync, toolstack_private.github_star_counts from public, anon, authenticated, service_role;
grant select, update on toolstack_private.stars_sync to authenticated;
grant select, insert, update on toolstack_private.github_star_counts to authenticated;
grant select on toolstack_private.github_star_counts to anon;
create policy worker_read_stars_sync on toolstack_private.stars_sync for select to authenticated
    using ((select toolstack_private.is_collector()) or (select toolstack_private.is_reviewer()));
create policy worker_update_stars_sync on toolstack_private.stars_sync for update to authenticated
    using ((select toolstack_private.is_collector())) with check ((select toolstack_private.is_collector()));
create policy worker_read_stars on toolstack_private.github_star_counts for select to authenticated
    using ((select toolstack_private.is_collector()));
create policy worker_insert_stars on toolstack_private.github_star_counts for insert to authenticated
    with check ((select toolstack_private.is_collector()));
create policy worker_update_stars on toolstack_private.github_star_counts for update to authenticated
    using ((select toolstack_private.is_collector())) with check ((select toolstack_private.is_collector()));

create function toolstack_private.github_repo_key(p_url text) returns text
    language sql immutable security invoker set search_path = '' as $$
    select lower(substring(split_part(p_url, '#', 1)
        from '(?i)^https://github\.com(?::443)?/([a-z0-9][a-z0-9-]{0,38}/[a-z0-9_.-]{1,100})/?$'))
$$;
revoke all on function toolstack_private.github_repo_key(text) from public, anon, authenticated, service_role;
grant execute on function toolstack_private.github_repo_key(text) to anon, authenticated;
create policy visitor_read_stars on toolstack_private.github_star_counts for select to anon using (
    exists (select 1 from toolstack_private.collection_jobs j
        where toolstack_private.github_repo_key(j.url) = repo)
);

alter function toolstack_private.toolstack_submit_collection(text, text) rename to submit_collection_url;
create function toolstack_private.toolstack_submit_collection(p_url text, p_title text) returns jsonb
    language plpgsql volatile security invoker set search_path = '' as $$
declare
    repo text := toolstack_private.github_repo_key(p_url);
    existing_url text;
begin
    if not toolstack_private.is_collector() then
        raise exception 'Collector device is not active' using errcode = '42501';
    end if;
    if repo is null or split_part(repo, '/', 2) in ('.','..') then
        return toolstack_private.submit_collection_url(p_url, p_title);
    end if;
    -- 保留历史 GitHub 链接，新的同仓库根链接与 Stars 导入使用同一个任务。
    perform pg_advisory_xact_lock(hashtextextended('toolstack/github/' || repo, 0));
    select j.url into existing_url from toolstack_private.collection_jobs j
    where toolstack_private.github_repo_key(j.url) = repo order by j.id limit 1;
    return toolstack_private.submit_collection_url(coalesce(existing_url, 'https://github.com/' || repo), p_title);
end;
$$;
revoke all on function toolstack_private.toolstack_submit_collection(text, text) from public, anon, authenticated, service_role;
grant execute on function toolstack_private.toolstack_submit_collection(text, text) to authenticated;
create index collection_jobs_github_repo on toolstack_private.collection_jobs (toolstack_private.github_repo_key(url))
    where toolstack_private.github_repo_key(url) is not null;

create function public.toolstack_claim_stars(p_login text) returns jsonb
    language plpgsql volatile security invoker set search_path = '' as $$
declare
    token uuid;
begin
    if not toolstack_private.is_collector() then
        raise exception 'Collector device is not active' using errcode = '42501';
    end if;
    if p_login is null or p_login !~ '^[a-z0-9]([a-z0-9-]{0,37}[a-z0-9])?$' then
        raise exception 'Invalid GitHub account' using errcode = '22023';
    end if;
    update toolstack_private.stars_sync
    set github_login = p_login, lease_owner = auth.uid(), lease_token = gen_random_uuid(),
        lease_until = clock_timestamp() + interval '3 minutes'
    where (github_login is null or github_login = p_login) and next_sync_at <= clock_timestamp()
        and (lease_until is null or lease_until <= clock_timestamp())
    returning lease_token into token;
    if found then return jsonb_build_object('status','claimed','token',token); end if;
    if exists (select 1 from toolstack_private.stars_sync where github_login <> p_login) then
        return jsonb_build_object('status','account_mismatch');
    end if;
    return jsonb_build_object('status','idle');
end;
$$;

create function public.toolstack_finish_stars(p_token uuid, p_interval integer, p_items jsonb, p_retry_seconds integer default null) returns jsonb
    language plpgsql volatile security invoker set search_path = '' as $$
declare
    item jsonb;
    repo_key text;
    result jsonb;
    num_queued integer := 0;
    num_scanned integer := 0;
begin
    if not toolstack_private.is_collector() then
        raise exception 'Collector device is not active' using errcode = '42501';
    end if;
    perform 1 from toolstack_private.stars_sync where lease_owner = auth.uid()
        and lease_token = p_token and lease_until > clock_timestamp() for update;
    if not found then return null; end if;
    if p_items is null then
        update toolstack_private.stars_sync set lease_owner = null, lease_token = null, lease_until = null,
            last_status = 'failed', next_sync_at = clock_timestamp() +
                make_interval(secs => greatest(900, least(604800, coalesce(p_retry_seconds,900))));
        return jsonb_build_object('status','failed');
    end if;
    if p_interval is null or p_interval not between 15 and 10080 or jsonb_typeof(p_items) <> 'array'
        or jsonb_array_length(p_items) > 500 then
        raise exception 'Invalid Stars batch' using errcode = '22023';
    end if;
    for item in select value from jsonb_array_elements(p_items) loop
        repo_key := toolstack_private.github_repo_key(item->>'url');
        if repo_key is null or split_part(repo_key, '/', 2) in ('.','..')
            or jsonb_typeof(item->'stars') is distinct from 'number'
            or item->>'stars' !~ '^[0-9]{1,9}$' then
            raise exception 'Invalid GitHub repository' using errcode = '22023';
        end if;
        result := toolstack_private.toolstack_submit_collection(item->>'url', left(repo_key, 100));
        if result->>'status' in ('queued','duplicate') then
            insert into toolstack_private.github_star_counts (repo, stars)
            values (repo_key, (item->>'stars')::integer)
            on conflict (repo) do update set stars = excluded.stars;
        end if;
        num_queued := num_queued + (result->>'status' = 'queued')::integer;
        num_scanned := num_scanned + 1;
    end loop;
    update toolstack_private.stars_sync set lease_owner = null, lease_token = null, lease_until = null,
        last_status = 'completed', last_sync_at = clock_timestamp(), scanned = num_scanned, queued = num_queued,
        next_sync_at = clock_timestamp() + make_interval(mins => p_interval);
    return jsonb_build_object('status','completed','scanned',num_scanned,'queued',num_queued);
end;
$$;

revoke all on function public.toolstack_claim_stars(text), public.toolstack_finish_stars(uuid, integer, jsonb, integer)
    from public, anon, authenticated, service_role;
grant execute on function public.toolstack_claim_stars(text), public.toolstack_finish_stars(uuid, integer, jsonb, integer)
    to authenticated;
