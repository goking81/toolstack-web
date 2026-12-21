-- 补图独立于采集任务。只处理管理员指定的公开记录，失败始终保留旧图。
create table toolstack_private.preview_requests (
    job_id bigint primary key references toolstack_private.collection_drafts(job_id) on delete cascade,
    version bigint not null,
    due timestamptz not null default now(),
    attempts integer not null default 0,
    device uuid,
    token uuid
);
alter table toolstack_private.preview_requests enable row level security;
revoke all on toolstack_private.preview_requests from public, anon, authenticated, service_role;

create function toolstack_private.preview_action(op text, item bigint, ver bigint, ticket uuid, image text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
    task toolstack_private.preview_requests%rowtype;
    target text;
    jpeg bytea;
begin
    if op = 'request' and toolstack_private.is_reviewer() then
        insert into toolstack_private.preview_requests(job_id,version)
        select d.job_id,d.revision from toolstack_private.collection_drafts d
        join toolstack_private.collection_jobs j on j.id=d.job_id
        where d.job_id=item and d.revision=ver and d.is_public and not d.deleted
          and (d.url_override is null or d.url_override=j.url)
          and not exists(select 1 from toolstack_private.blocklist b
              where j.host=b.domain or right(j.host,length(b.domain)+1)='.'||b.domain)
        on conflict(job_id) do update set version=excluded.version, due=now(), attempts=0, device=null, token=null
        where preview_requests.version<>excluded.version or (preview_requests.attempts>=2 and (preview_requests.token is null or preview_requests.due<=now()));
        return to_jsonb(found);
    end if;
    if op='status' and toolstack_private.is_reviewer() then
        select * into task from toolstack_private.preview_requests where job_id=item;
        if not found then return '"done"'::jsonb; end if;
        if task.version<>ver or (task.attempts>=2 and (task.token is null or task.due<=now()))
            then return '"failed"'::jsonb; end if;
        return '"pending"'::jsonb;
    end if;
    if op is null or op not in ('claim','finish') or not toolstack_private.is_collector() then
        raise exception 'Access denied' using errcode='42501';
    end if;
    if op='claim' then
        select q.* into task from toolstack_private.preview_requests q
        join toolstack_private.collection_drafts d on d.job_id=q.job_id
        join toolstack_private.collection_jobs j on j.id=q.job_id
        where q.due<=now() and q.attempts<2 and d.revision=q.version and d.is_public and not d.deleted
          and (d.url_override is null or d.url_override=j.url)
          and not exists(select 1 from toolstack_private.blocklist b
              where j.host=b.domain or right(j.host,length(b.domain)+1)='.'||b.domain)
        order by q.due limit 1 for update of q skip locked;
        if not found then return '{}'::jsonb; end if;
        update toolstack_private.preview_requests set device=auth.uid(), token=gen_random_uuid(),
            due=now()+interval '100 seconds', attempts=attempts+1
            where job_id=task.job_id returning * into task;
        select url into target from toolstack_private.collection_jobs where id=task.job_id;
        return jsonb_build_object('jobId',task.job_id,'url',target,'token',task.token);
    end if;
    select * into task from toolstack_private.preview_requests
        where job_id=item and device=auth.uid() and token=ticket and due>now() for update;
    if not found then return 'false'::jsonb; end if;
    if image is null then
        update toolstack_private.preview_requests set token=null, due=now()+interval '30 seconds' where job_id=item;
        return 'false'::jsonb;
    end if;
    if length(image) not between 12 and 524288 then return 'false'::jsonb; end if;
    jpeg := decode(image,'base64');
    if substring(jpeg from 1 for 3)<>decode('ffd8ff','hex') or substring(jpeg from octet_length(jpeg)-1 for 2)<>decode('ffd9','hex')
        then return 'false'::jsonb; end if;
    update toolstack_private.collection_drafts d set screenshot_jpeg=jpeg
        from toolstack_private.collection_jobs j
        where d.job_id=item and j.id=item and d.revision=task.version and d.is_public and not d.deleted
          and (d.url_override is null or d.url_override=j.url)
          and not exists(select 1 from toolstack_private.blocklist b
              where j.host=b.domain or right(j.host,length(b.domain)+1)='.'||b.domain);
    if not found then return 'false'::jsonb; end if;
    update toolstack_private.collection_jobs set github_cover_jpeg=null where id=item and github_cover_jpeg is not null;
    delete from toolstack_private.preview_requests where job_id=item;
    return 'true'::jsonb;
end;
$$;
create function public.toolstack_refresh_preview(op text, item bigint default null, ver bigint default null,
    ticket uuid default null, image text default null) returns jsonb
    language sql volatile security invoker set search_path = '' as $$
    select toolstack_private.preview_action(op,item,ver,ticket,image);
$$;
revoke all on function toolstack_private.preview_action(text,bigint,bigint,uuid,text),
    public.toolstack_refresh_preview(text,bigint,bigint,uuid,text) from public, anon, authenticated, service_role;
grant execute on function toolstack_private.preview_action(text,bigint,bigint,uuid,text),
    public.toolstack_refresh_preview(text,bigint,bigint,uuid,text) to authenticated;
