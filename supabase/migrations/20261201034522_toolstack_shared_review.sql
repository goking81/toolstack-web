-- 网站审核账号独立于设备账号，只有审核账号可读取私有草稿和重排失败任务。
create table toolstack_private.collection_reviewers (
    user_id uuid primary key references auth.users(id) on delete cascade
);
alter table toolstack_private.collection_reviewers enable row level security;
revoke all on toolstack_private.collection_reviewers from public, anon, authenticated, service_role;
grant select on toolstack_private.collection_reviewers to authenticated;
create policy reviewer_read_self on toolstack_private.collection_reviewers
    for select to authenticated using (user_id = (select auth.uid()));

create function toolstack_private.is_reviewer() returns boolean
    language sql stable security invoker set search_path = '' as $$
    select exists (select 1 from toolstack_private.collection_reviewers where user_id = (select auth.uid()));
$$;
revoke all on function toolstack_private.is_reviewer() from public, anon, authenticated, service_role;
grant execute on function toolstack_private.is_reviewer() to authenticated;

alter table toolstack_private.collection_drafts
    add column is_public boolean not null default false,
    add column revision integer not null default 0;
alter table toolstack_private.collection_jobs
    add column retries integer not null default 0;
grant select on toolstack_private.collection_drafts to authenticated;
grant update (name, description, purpose, form, tags, is_public, revision)
    on toolstack_private.collection_drafts to authenticated;
create policy reviewer_read_drafts on toolstack_private.collection_drafts for select to authenticated
    using ((select toolstack_private.is_reviewer()));
create policy reviewer_update_drafts on toolstack_private.collection_drafts for update to authenticated
    using ((select toolstack_private.is_reviewer())) with check ((select toolstack_private.is_reviewer()));
create policy reviewer_read_jobs on toolstack_private.collection_jobs for select to authenticated
    using ((select toolstack_private.is_reviewer()));
create policy reviewer_update_jobs on toolstack_private.collection_jobs for update to authenticated
    using ((select toolstack_private.is_reviewer())) with check ((select toolstack_private.is_reviewer()));

grant insert, delete on toolstack_private.blocklist to authenticated;
create policy reviewer_read_blocklist on toolstack_private.blocklist for select to authenticated
    using ((select toolstack_private.is_reviewer()));
create policy reviewer_add_blocklist on toolstack_private.blocklist for insert to authenticated
    with check ((select toolstack_private.is_reviewer()));
create policy reviewer_remove_blocklist on toolstack_private.blocklist for delete to authenticated
    using ((select toolstack_private.is_reviewer()));

-- 访客权限由行策略限制，私有 schema 仍不加入 Data API 的 exposed schemas。
grant usage on schema toolstack_private to anon;
grant select (id, url, state) on toolstack_private.collection_jobs to anon;
grant select (job_id, name, description, purpose, form, tags, is_public, created_at, screenshot_jpeg)
    on toolstack_private.collection_drafts to anon;
create policy visitor_read_public_drafts on toolstack_private.collection_drafts for select to anon using (is_public);
create policy visitor_read_public_jobs on toolstack_private.collection_jobs for select to anon
    using (state = 'completed' and exists (
        select 1 from toolstack_private.collection_drafts d where d.job_id = id and d.is_public
    ));

create table toolstack_private.collection_notices (
    id bigint generated always as identity primary key,
    url text not null,
    title text not null,
    status text not null check (status in ('duplicate', 'blocked')),
    created_at timestamptz not null default clock_timestamp()
);
alter table toolstack_private.collection_notices enable row level security;
revoke all on toolstack_private.collection_notices from public, anon, authenticated, service_role;
revoke all on sequence toolstack_private.collection_notices_id_seq from public, anon, authenticated, service_role;
grant insert, select on toolstack_private.collection_notices to authenticated;
grant usage on sequence toolstack_private.collection_notices_id_seq to authenticated;
create policy collector_write_notice on toolstack_private.collection_notices for insert to authenticated
    with check ((select toolstack_private.is_collector()));
create policy reviewer_read_notice on toolstack_private.collection_notices for select to authenticated
    using ((select toolstack_private.is_reviewer()));

alter function public.toolstack_submit_collection(text, text) set schema toolstack_private;
create function public.toolstack_submit_collection(p_url text, p_title text) returns jsonb
    language plpgsql volatile security invoker set search_path = '' as $$
declare
    result jsonb := toolstack_private.toolstack_submit_collection(p_url, p_title);
begin
    if result->>'status' in ('duplicate', 'blocked') then
        insert into toolstack_private.collection_notices (url, title, status)
        values (p_url, coalesce(nullif(btrim(p_title), ''), '收藏链接'), result->>'status');
    end if;
    return result;
end;
$$;

create function toolstack_private.toolstack_review_state(p_before bigint) returns jsonb
    language plpgsql stable security invoker set search_path = '' as $$
begin
    if not toolstack_private.is_reviewer() then
        raise exception 'Reviewer access required' using errcode = '42501';
    end if;
    return jsonb_build_object(
        'jobs', coalesce((select jsonb_agg(to_jsonb(row) order by row.id desc) from (
            select j.id, j.title, j.url, j.state, j.attempts, j.retries, j.failure_code as "failureCode",
                j.created_at as "createdAt", d.job_id is not null as "hasDraft",
                d.is_public as "public", d.name, d.description, d.purpose, d.form, d.tags, d.revision,
                exists (select 1 from toolstack_private.blocklist b
                    where j.host = b.domain or right(j.host, length(b.domain)+1) = '.' || b.domain) as blocked
            from toolstack_private.collection_jobs j
            left join toolstack_private.collection_drafts d on d.job_id = j.id
            where p_before is null or j.id < p_before
            order by j.id desc limit 51
        ) row), '[]'::jsonb),
        'notices', coalesce((select jsonb_agg(to_jsonb(row) order by row.id desc) from (
            select id, title, url, status, created_at as "createdAt"
            from toolstack_private.collection_notices order by id desc limit 20
        ) row), '[]'::jsonb),
        'blocklist', coalesce((select jsonb_agg(domain order by domain) from toolstack_private.blocklist), '[]'::jsonb)
    );
end;
$$;

create function public.toolstack_retry_collection(p_job_id bigint, p_retries integer) returns text
    language plpgsql volatile security invoker set search_path = '' as $$
declare
    job toolstack_private.collection_jobs%rowtype;
begin
    if not toolstack_private.is_reviewer() then
        raise exception 'Reviewer access required' using errcode = '42501';
    end if;
    select * into job from toolstack_private.collection_jobs
    where id = p_job_id and state = 'failed' and retries = p_retries
    for update;
    if not found then return 'changed'; end if;
    if exists (select 1 from toolstack_private.blocklist b
        where job.host = b.domain or right(job.host, length(b.domain)+1) = '.' || b.domain) then
        return 'blocked';
    end if;
    -- 每一次明确的管理员重试允许一个新模型请求，原任务 ID 保持不变。
    update toolstack_private.collection_jobs
    set state = 'queued', attempts = 0, retries = retries + 1, analysis_started_at = null,
        failure_code = null, finished_at = null
    where id = p_job_id;
    return 'queued';
end;
$$;

create function public.toolstack_shared_blocklist(p_domain text, p_add boolean) returns boolean
    language plpgsql volatile security invoker set search_path = '' as $$
begin
    if not toolstack_private.is_reviewer() then
        raise exception 'Reviewer access required' using errcode = '42501';
    end if;
    if p_domain is null or length(p_domain)>253
        or p_domain !~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
        or p_add is null then
        raise exception 'Invalid domain' using errcode = '22023';
    end if;
    if p_add then
        insert into toolstack_private.blocklist values (p_domain) on conflict do nothing;
    else
        delete from toolstack_private.blocklist where domain = p_domain;
    end if;
    return found;
end;
$$;

create function public.toolstack_shared_screenshot(p_job_id bigint) returns text
    language sql stable security invoker set search_path = '' as $$
    select replace(encode(screenshot_jpeg, 'base64'), chr(10), '')
    from toolstack_private.collection_drafts where job_id = p_job_id;
$$;

revoke all on function public.toolstack_submit_collection(text, text), toolstack_private.toolstack_review_state(bigint),
    public.toolstack_retry_collection(bigint, integer), public.toolstack_shared_blocklist(text, boolean),
    public.toolstack_shared_screenshot(bigint)
    from public, anon, authenticated, service_role;
grant execute on function public.toolstack_submit_collection(text, text), toolstack_private.toolstack_review_state(bigint),
    public.toolstack_retry_collection(bigint, integer), public.toolstack_shared_blocklist(text, boolean)
    to authenticated;
grant execute on function public.toolstack_shared_screenshot(bigint) to anon, authenticated;
