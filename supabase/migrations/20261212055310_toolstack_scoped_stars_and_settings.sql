-- 托管环境启用了 safeupdate。成功和失败都只更新本设备刚刚锁定的同步记录。
create or replace function public.toolstack_finish_stars(p_token uuid, p_interval integer, p_items jsonb, p_retry_seconds integer default null) returns jsonb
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
                make_interval(secs => greatest(900, least(604800, coalesce(p_retry_seconds,900))))
        where singleton and lease_owner = auth.uid() and lease_token = p_token;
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
        next_sync_at = clock_timestamp() + make_interval(mins => p_interval)
    where singleton and lease_owner = auth.uid() and lease_token = p_token;
    return jsonb_build_object('status','completed','scanned',num_scanned,'queued',num_queued);
end;
$$;

-- 设置表同样只更新唯一的配置行。
create or replace function public.toolstack_library_settings(p_default_public boolean) returns boolean
    language plpgsql volatile security invoker set search_path = '' as $$
begin
    if not toolstack_private.is_reviewer() then
        raise exception 'Reviewer access required' using errcode = '42501';
    end if;
    update toolstack_private.library_settings set default_public=p_default_public where singleton;
    return found;
end;
$$;
