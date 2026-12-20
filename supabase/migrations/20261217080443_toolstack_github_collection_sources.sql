-- 以首次入队来源区分 Stars 和网站。手动收藏的仓库即使后来被标星，也保留在网站目录。
alter table toolstack_private.collection_jobs add column from_stars boolean not null default false;
grant select (from_stars) on toolstack_private.collection_jobs to anon;

-- 旧版 Stars 同步以仓库路径为标题，且在同步表记录了星数。普通 GitHub 网址不参与。
update toolstack_private.collection_jobs j set from_stars = true
from toolstack_private.github_star_counts g
where toolstack_private.github_repo_key(j.url) = g.repo and j.title = left(g.repo, 100);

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
        if result->>'status' = 'queued' then
            update toolstack_private.collection_jobs set from_stars = true
            where id = (result->>'jobId')::bigint and state = 'queued' and submitted_by = auth.uid();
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

create or replace function public.toolstack_shared_catalog() returns jsonb
    language sql stable security invoker set search_path = '' as $$
    select coalesce(jsonb_agg(to_jsonb(row) order by row.created desc, row.id), '[]'::jsonb) from (
        select j.id, coalesce(d.url_override,j.url) as url, d.name, d.description, d.purpose, d.form, d.tags,
            j.from_stars as "fromStars", coalesce(g.stars,0) as stars, d.screenshot_jpeg is not null as "hasScreenshot",
            (extract(epoch from d.created_at)*1000)::bigint as created
        from toolstack_private.collection_drafts d join toolstack_private.collection_jobs j on j.id=d.job_id
        left join toolstack_private.github_star_counts g on g.repo=toolstack_private.github_repo_key(coalesce(d.url_override,j.url))
        where d.is_public and not d.deleted and j.state='completed'
    ) row;
$$;
