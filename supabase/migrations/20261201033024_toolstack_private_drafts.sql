-- 草稿与截图仅存放在非公开 schema。采集器没有草稿读取权限。
alter table toolstack_private.collection_jobs
    add column analysis_started_at timestamptz,
    add column failure_code text check (failure_code in (
        'capture_failed', 'analysis_not_authorized', 'model_failed', 'processor_failed'
    ));

create table toolstack_private.collection_drafts (
    job_id bigint primary key references toolstack_private.collection_jobs(id),
    name text not null check (char_length(name) between 1 and 100),
    description text not null check (char_length(description) between 1 and 160),
    purpose text not null check (purpose in ('办公效率','视觉创作','编程开发','知识学习','声音与视频','灵感资源')),
    form text not null check (form in ('网站','开源项目','桌面应用','浏览器扩展','Skill','API / MCP')),
    tags text[] not null check (cardinality(tags) <= 6),
    screenshot_jpeg bytea not null check (octet_length(screenshot_jpeg) between 8 and 393216),
    created_at timestamptz not null default statement_timestamp()
);

alter table toolstack_private.collection_drafts enable row level security;
revoke all on toolstack_private.collection_drafts from public, anon, authenticated, service_role;
grant insert on toolstack_private.collection_drafts to authenticated;
create policy collector_write_owned_draft on toolstack_private.collection_drafts
    for insert to authenticated with check (
        (select toolstack_private.is_collector()) and exists (
            select 1 from toolstack_private.collection_jobs j
            where j.id = job_id and j.state = 'leased' and j.lease_owner = (select auth.uid())
                and j.lease_until > clock_timestamp() and j.analysis_started_at is not null
        )
    );

create function public.toolstack_begin_analysis(p_job_id bigint, p_lease_token uuid) returns boolean
    language plpgsql volatile security invoker set search_path = '' as $$
begin
    if not toolstack_private.is_collector() then
        raise exception 'Collector device is not active' using errcode = '42501';
    end if;
    -- 在计费调用前永久记录自动尝试，防止超时或接手后重复发起模型请求。
    update toolstack_private.collection_jobs j set analysis_started_at = clock_timestamp()
    where j.id = p_job_id and j.state = 'leased' and j.lease_owner = auth.uid()
        and j.lease_token = p_lease_token and j.lease_until > clock_timestamp() + interval '45 seconds'
        and j.analysis_started_at is null;
    return found;
end;
$$;

create function public.toolstack_complete_draft(p_job_id bigint, p_lease_token uuid, p_draft jsonb, p_screenshot_base64 text)
    returns boolean language plpgsql volatile security invoker set search_path = '' as $$
declare
    jpeg bytea;
    tag_list text[];
begin
    if not toolstack_private.is_collector() then
        raise exception 'Collector device is not active' using errcode = '42501';
    end if;
    perform 1 from toolstack_private.collection_jobs j
    where j.id = p_job_id and j.state = 'leased' and j.lease_owner = auth.uid()
        and j.lease_token = p_lease_token and j.lease_until > clock_timestamp()
        and j.analysis_started_at is not null
    for update;
    if not found then return false; end if;

    if jsonb_typeof(p_draft) is distinct from 'object'
        or jsonb_typeof(p_draft->'name') is distinct from 'string'
        or jsonb_typeof(p_draft->'description') is distinct from 'string'
        or jsonb_typeof(p_draft->'purpose') is distinct from 'string'
        or jsonb_typeof(p_draft->'form') is distinct from 'string'
        or jsonb_typeof(p_draft->'tags') is distinct from 'array'
        or p_screenshot_base64 is null or char_length(p_screenshot_base64) not between 12 and 524288
        or p_screenshot_base64 !~ '^[A-Za-z0-9+/]+={0,2}$' then
        raise exception 'Invalid private draft payload' using errcode = '22023';
    end if;
    if jsonb_array_length(p_draft->'tags') > 6 or exists (
        select 1 from jsonb_array_elements(p_draft->'tags') t
        where jsonb_typeof(t) <> 'string' or char_length(btrim(t #>> '{}')) not between 1 and 24
    ) then
        raise exception 'Invalid private draft tags' using errcode = '22023';
    end if;
    select coalesce(array_agg(btrim(value)), '{}'::text[]) into tag_list
    from jsonb_array_elements_text(p_draft->'tags');
    jpeg := decode(p_screenshot_base64, 'base64');
    if octet_length(jpeg) < 8 then
        raise exception 'Invalid draft screenshot' using errcode = '22023';
    end if;
    if substring(jpeg from 1 for 3) <> decode('ffd8ff','hex')
        or substring(jpeg from octet_length(jpeg)-1 for 2) <> decode('ffd9','hex') then
        raise exception 'Invalid draft screenshot' using errcode = '22023';
    end if;

    insert into toolstack_private.collection_drafts (job_id, name, description, purpose, form, tags, screenshot_jpeg)
    values (p_job_id, btrim(p_draft->>'name'), btrim(p_draft->>'description'),
        p_draft->>'purpose', p_draft->>'form', tag_list, jpeg);
    update toolstack_private.collection_jobs
    set state = 'completed', failure_code = null, lease_owner = null, lease_token = null,
        lease_until = null, finished_at = clock_timestamp()
    where id = p_job_id;
    return true;
end;
$$;

create function public.toolstack_fail_collection(p_job_id bigint, p_lease_token uuid, p_code text)
    returns boolean language plpgsql volatile security invoker set search_path = '' as $$
begin
    if not toolstack_private.is_collector() then
        raise exception 'Collector device is not active' using errcode = '42501';
    end if;
    if p_code is null or p_code not in ('capture_failed','analysis_not_authorized','model_failed','processor_failed') then
        raise exception 'Invalid collection failure code' using errcode = '22023';
    end if;
    update toolstack_private.collection_jobs j
    set state = 'failed', failure_code = p_code, lease_owner = null, lease_token = null,
        lease_until = null, finished_at = clock_timestamp()
    where j.id = p_job_id and j.state = 'leased' and j.lease_owner = auth.uid()
        and j.lease_token = p_lease_token and j.lease_until > clock_timestamp();
    return found;
end;
$$;

create or replace function public.toolstack_finish_collection(p_job_id bigint, p_lease_token uuid, p_ok boolean)
    returns boolean language plpgsql volatile security invoker set search_path = '' as $$
begin
    if not toolstack_private.is_collector() then
        raise exception 'Collector device is not active' using errcode = '42501';
    end if;
    -- 旧采集器仍可报告失败，但成功必须和草稿在同一个事务里保存。
    if p_ok is distinct from false then return false; end if;
    return public.toolstack_fail_collection(p_job_id, p_lease_token, 'processor_failed');
end;
$$;

revoke all on function public.toolstack_begin_analysis(bigint, uuid) from public, anon, authenticated, service_role;
revoke all on function public.toolstack_complete_draft(bigint, uuid, jsonb, text) from public, anon, authenticated, service_role;
revoke all on function public.toolstack_fail_collection(bigint, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.toolstack_begin_analysis(bigint, uuid) to authenticated;
grant execute on function public.toolstack_complete_draft(bigint, uuid, jsonb, text) to authenticated;
grant execute on function public.toolstack_fail_collection(bigint, uuid, text) to authenticated;
