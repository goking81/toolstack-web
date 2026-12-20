-- 为旧采集补一张项目图，原始截图、公开状态和管理员的编辑版本保持不变。
alter table toolstack_private.collection_jobs add column github_cover_jpeg bytea;
grant select (github_cover_jpeg) on toolstack_private.collection_jobs to anon;

create function public.toolstack_add_github_cover(p_job_id bigint, p_url text, p_image text)
    returns boolean language plpgsql volatile security invoker set search_path = '' as $$
declare
    jpeg bytea;
begin
    if not toolstack_private.is_collector() then
        raise exception 'Collector device is not active' using errcode = '42501';
    end if;
    if toolstack_private.github_repo_key(p_url) is null or p_image is null
        or char_length(p_image) not between 12 and 524288 or p_image !~ '^[A-Za-z0-9+/]+={0,2}$' then
        raise exception 'Invalid repository preview' using errcode = '22023';
    end if;
    jpeg := decode(p_image,'base64');
    if octet_length(jpeg) not between 8 and 393216 or substring(jpeg from 1 for 3) <> decode('ffd8ff','hex')
        or substring(jpeg from octet_length(jpeg)-1 for 2) <> decode('ffd9','hex') then
        raise exception 'Invalid repository image' using errcode = '22023';
    end if;
    -- 只允许原设备为自己的已完成任务补图一次，禁止跨设备写入或替换旧图。
    update toolstack_private.collection_jobs set github_cover_jpeg = jpeg
    where id = p_job_id and url = p_url and submitted_by = auth.uid()
        and state = 'completed' and github_cover_jpeg is null;
    return found;
end;
$$;
revoke all on function public.toolstack_add_github_cover(bigint,text,text) from public, anon, authenticated, service_role;
grant execute on function public.toolstack_add_github_cover(bigint,text,text) to authenticated;

-- 仍通过资源的原有行级权限读取。手动更换链接后不沿用原仓库的封面。
create or replace function public.toolstack_shared_screenshot(p_job_id bigint) returns text
    language sql stable security invoker set search_path = '' as $$
    select replace(encode(coalesce(
        case when d.url_override is null or d.url_override=j.url then j.github_cover_jpeg end,
        d.screenshot_jpeg), 'base64'), chr(10), '')
    from toolstack_private.collection_drafts d join toolstack_private.collection_jobs j on j.id=d.job_id
    where d.job_id = p_job_id;
$$;
