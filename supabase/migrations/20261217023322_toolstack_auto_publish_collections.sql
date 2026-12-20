-- 只改新采集的写入路径，手动添加、编辑和历史私有记录不受影响。
create or replace function public.toolstack_complete_draft(p_job_id bigint, p_lease_token uuid, p_draft jsonb, p_screenshot_base64 text)
    returns boolean language plpgsql volatile security invoker set search_path = '' as $$
declare
    jpeg bytea;
    tag_list text[];
    publish boolean;
begin
    if not toolstack_private.is_collector() then
        raise exception 'Collector device is not active' using errcode = '42501';
    end if;
    -- 采集完成即公开。带凭据的链接或采集中途被屏蔽的域名保留为私有。
    select j.url !~* '[?&;]([^=&#;]*[_-])?(token|key|apikey|accesskey|secret|signature|sig|password|passwd|auth|authorization|session|sessionid|code|ticket)='
        and not exists (select 1 from toolstack_private.blocklist b
            where j.host = b.domain or right(j.host, length(b.domain)+1) = '.' || b.domain)
    into publish from toolstack_private.collection_jobs j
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

    insert into toolstack_private.collection_drafts (job_id, name, description, purpose, form, tags, screenshot_jpeg, is_public)
    values (p_job_id, btrim(p_draft->>'name'), btrim(p_draft->>'description'),
        p_draft->>'purpose', p_draft->>'form', tag_list, jpeg, publish);
    update toolstack_private.collection_jobs
    set state = 'completed', failure_code = null, lease_owner = null, lease_token = null,
        lease_until = null, finished_at = clock_timestamp()
    where id = p_job_id;
    return true;
end;
$$;
