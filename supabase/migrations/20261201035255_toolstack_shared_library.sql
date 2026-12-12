-- 共享模式管理同一批草稿和公开资源，采集任务的原始链接保留用于去重。
alter table toolstack_private.collection_drafts
    alter column screenshot_jpeg drop not null,
    add column url_override text unique,
    add column deleted boolean not null default false;
grant update (url_override, deleted, screenshot_jpeg) on toolstack_private.collection_drafts to authenticated;
grant select (url_override, deleted) on toolstack_private.collection_drafts to anon;

create function toolstack_private.taxon_key(p_name text) returns text
    language sql immutable security invoker set search_path = '' as $$
    select lower(btrim(regexp_replace(normalize(p_name, NFKC), '[[:space:]]+', ' ', 'g')))
$$;
revoke all on function toolstack_private.taxon_key(text) from public, anon, authenticated, service_role;
grant execute on function toolstack_private.taxon_key(text) to authenticated;
create table toolstack_private.library_taxonomy (
    id bigint generated always as identity primary key,
    kind text not null check (kind in ('purpose','form','tag')),
    name text not null check (length(name) between 1 and 24 and name !~ '[,，[:cntrl:]]'),
    normalized text generated always as (toolstack_private.taxon_key(name)) stored,
    unique (kind, name),
    unique (kind, normalized),
    check (normalized <> '')
);
insert into toolstack_private.library_taxonomy(kind,name) values
    ('purpose','办公效率'),('purpose','视觉创作'),('purpose','编程开发'),('purpose','知识学习'),
    ('purpose','声音与视频'),('purpose','灵感资源'),
    ('form','网站'),('form','开源项目'),('form','桌面应用'),('form','浏览器扩展'),('form','Skill'),('form','API / MCP');
-- 兼容迁移前生成的标签。未来写入也会归并到同名标签。
insert into toolstack_private.library_taxonomy(kind,name)
select 'tag', btrim(tag) from toolstack_private.collection_drafts d cross join unnest(d.tags) as tag
where length(btrim(tag)) between 1 and 24 and tag !~ '[,，[:cntrl:]]'
on conflict do nothing;
alter table toolstack_private.library_taxonomy enable row level security;
revoke all on toolstack_private.library_taxonomy from public, anon, authenticated, service_role;
revoke all on sequence toolstack_private.library_taxonomy_id_seq from public, anon, authenticated, service_role;
grant select, insert, update, delete on toolstack_private.library_taxonomy to authenticated;
grant usage on sequence toolstack_private.library_taxonomy_id_seq to authenticated;
create policy reviewer_manage_taxonomy on toolstack_private.library_taxonomy for all to authenticated
    using ((select toolstack_private.is_reviewer())) with check ((select toolstack_private.is_reviewer()));
create policy worker_read_categories on toolstack_private.library_taxonomy for select to authenticated
    using (kind <> 'tag' and (select toolstack_private.is_collector()));

alter table toolstack_private.collection_drafts
    drop constraint collection_drafts_purpose_check,
    drop constraint collection_drafts_form_check,
    add column purpose_kind text not null default 'purpose' check (purpose_kind='purpose'),
    add column form_kind text not null default 'form' check (form_kind='form'),
    add foreign key (purpose_kind, purpose) references toolstack_private.library_taxonomy(kind, name) on update cascade,
    add foreign key (form_kind, form) references toolstack_private.library_taxonomy(kind, name) on update cascade;
create index collection_drafts_purpose on toolstack_private.collection_drafts(purpose_kind,purpose);
create index collection_drafts_form on toolstack_private.collection_drafts(form_kind,form);

-- 仅将已写入草稿的有效标签归并到共享词表，采集账号无需读取私有标签。
create function toolstack_private.register_draft_tags() returns trigger
    language plpgsql volatile security definer set search_path = '' as $$
begin
    if exists (select 1 from unnest(new.tags) as tag where tag is null
        or length(btrim(tag)) not between 1 and 24 or tag ~ '[,，[:cntrl:]]') then
        raise exception 'Invalid tags' using errcode = '22023';
    end if;
    insert into toolstack_private.library_taxonomy(kind,name)
    select 'tag', btrim(tag) from unnest(new.tags) as tag
    order by toolstack_private.taxon_key(tag)
    on conflict do nothing;
    select coalesce(array_agg(name order by first_position), '{}'::text[]) into new.tags
    from (select t.name, min(tags.n) as first_position from unnest(new.tags) with ordinality tags(tag,n)
        join toolstack_private.library_taxonomy t on t.kind = 'tag' and t.normalized = toolstack_private.taxon_key(tags.tag)
        group by t.name) names;
    return new;
end;
$$;
revoke all on function toolstack_private.register_draft_tags() from public, anon, authenticated, service_role;
create trigger register_draft_tags before insert or update of tags on toolstack_private.collection_drafts
    for each row execute function toolstack_private.register_draft_tags();
-- 已有资源使用原有标签语义，按照词表归并大小写和别名。
update toolstack_private.collection_drafts set tags = array(select tag from unnest(tags) as tag
    where length(btrim(tag)) between 1 and 24 and tag !~ '[,，[:cntrl:]]');

create policy reviewer_add_resource_job on toolstack_private.collection_jobs for insert to authenticated
    with check ((select toolstack_private.is_reviewer()) and submitted_by = (select auth.uid()) and state = 'completed');
create policy reviewer_add_resource_draft on toolstack_private.collection_drafts for insert to authenticated
    with check ((select toolstack_private.is_reviewer()) and exists (
        select 1 from toolstack_private.collection_jobs j where j.id = job_id and j.state = 'completed'
            and j.submitted_by = (select auth.uid())
    ));

alter policy visitor_read_public_drafts on toolstack_private.collection_drafts using (is_public and not deleted);
alter policy visitor_read_stars on toolstack_private.github_star_counts using (
    exists (select 1 from toolstack_private.collection_jobs j
        join toolstack_private.collection_drafts d on d.job_id=j.id
        where toolstack_private.github_repo_key(coalesce(d.url_override,j.url))=repo)
);
create table toolstack_private.library_settings (
    singleton boolean primary key default true check (singleton),
    default_public boolean not null default false
);
insert into toolstack_private.library_settings default values;
alter table toolstack_private.library_settings enable row level security;
revoke all on toolstack_private.library_settings from public, anon, authenticated, service_role;
grant select, update on toolstack_private.library_settings to authenticated;
create policy reviewer_manage_settings on toolstack_private.library_settings for all to authenticated
    using ((select toolstack_private.is_reviewer())) with check ((select toolstack_private.is_reviewer()));

create function public.toolstack_collection_taxonomy() returns jsonb
    language plpgsql stable security invoker set search_path = '' as $$
begin
    if not toolstack_private.is_collector() then
        raise exception 'Collector device is not active' using errcode = '42501';
    end if;
    return jsonb_build_object(
        'purposes', (select jsonb_agg(name order by id) from toolstack_private.library_taxonomy where kind='purpose'),
        'forms', (select jsonb_agg(name order by id) from toolstack_private.library_taxonomy where kind='form')
    );
end;
$$;

create function public.toolstack_library_state() returns jsonb
    language plpgsql stable security invoker set search_path = '' as $$
begin
    if not toolstack_private.is_reviewer() then
        raise exception 'Reviewer access required' using errcode = '42501';
    end if;
    return jsonb_build_object(
        'resources', coalesce((select jsonb_agg(to_jsonb(row) order by row.created desc,row.id) from (
            select j.id, coalesce(d.url_override,j.url) as url, d.name, d.description, d.purpose, d.form, d.tags,
                d.deleted, d.is_public as "public", d.revision, d.screenshot_jpeg is not null as "hasScreenshot",
                (extract(epoch from d.created_at)*1000)::bigint as created, coalesce(g.stars,0) as stars
            from toolstack_private.collection_drafts d join toolstack_private.collection_jobs j on j.id=d.job_id
            left join toolstack_private.github_star_counts g on g.repo=toolstack_private.github_repo_key(coalesce(d.url_override,j.url))
        ) row), '[]'::jsonb),
        'taxonomy', (select coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',kind,'name',name) order by id),'[]'::jsonb)
            from toolstack_private.library_taxonomy),
        'blocklist', (select coalesce(jsonb_agg(domain order by domain),'[]'::jsonb) from toolstack_private.blocklist),
        'defaultPublic', (select default_public from toolstack_private.library_settings)
    );
end;
$$;
create policy reviewer_read_stars on toolstack_private.github_star_counts for select to authenticated
    using ((select toolstack_private.is_reviewer()));

create function public.toolstack_library_save(p_id bigint, p_revision integer, p_url text, p_name text,
    p_description text, p_purpose text, p_form text, p_tags text[], p_public boolean, p_clear_screenshot boolean)
    returns boolean language plpgsql volatile security invoker set search_path = '' as $$
declare
    resource_id bigint;
    source_url text := split_part(p_url,'#',1);
    repo_key text := toolstack_private.github_repo_key(p_url);
begin
    if not toolstack_private.is_reviewer() then
        raise exception 'Reviewer access required' using errcode = '42501';
    end if;
    if p_url is null or octet_length(p_url)>2048 or p_url ~ '[[:space:][:cntrl:]\\]'
        or p_url !~ '^https?://([a-z0-9.-]+|\[[a-f0-9:.]+\])(:[0-9]{1,5})?([/?#].*)?$' then
        raise exception 'Invalid resource URL' using errcode = '22023';
    end if;
    if repo_key is not null then
        perform pg_advisory_xact_lock(hashtextextended('toolstack/github/'||repo_key,0));
    end if;
    if exists (select 1 from toolstack_private.collection_jobs j
        left join toolstack_private.collection_drafts d on d.job_id=j.id
        where j.id is distinct from p_id and (j.url=source_url or split_part(d.url_override,'#',1)=source_url
        or (repo_key is not null and (toolstack_private.github_repo_key(j.url)=repo_key
            or toolstack_private.github_repo_key(d.url_override)=repo_key)))) then
        raise exception 'Resource URL already exists' using errcode = '23505';
    end if;
    if p_id is null then
        -- 将手动资源与相同的采集 URL 放在同一唯一约束下。
        insert into toolstack_private.collection_jobs (url, host, title, submitted_by, state, finished_at)
        values (source_url, substring(p_url from '^https?://([a-z0-9.-]+|\[[a-f0-9:.]+\])'),
            btrim(p_name), auth.uid(), 'completed', clock_timestamp()) returning id into resource_id;
        insert into toolstack_private.collection_drafts
            (job_id,name,description,purpose,form,tags,screenshot_jpeg,is_public,url_override)
        values (resource_id,btrim(p_name),btrim(p_description),p_purpose,p_form,p_tags,null,p_public,
            case when strpos(p_url,'#')>0 then p_url end);
        return true;
    end if;
    update toolstack_private.collection_drafts d
    set name=btrim(p_name), description=btrim(p_description), purpose=p_purpose, form=p_form, tags=p_tags,
        is_public=p_public, revision=d.revision+1, url_override=nullif(p_url,j.url),
        screenshot_jpeg=case when p_clear_screenshot or coalesce(d.url_override,j.url)<>p_url then null else d.screenshot_jpeg end
    from toolstack_private.collection_jobs j
    where d.job_id=p_id and j.id=d.job_id and d.revision=p_revision and not d.deleted;
    return found;
end;
$$;

create function public.toolstack_library_bulk(p_ids bigint[], p_operation text, p_purpose text, p_form text)
    returns boolean language plpgsql volatile security invoker set search_path = '' as $$
declare
    valid_count integer;
begin
    if not toolstack_private.is_reviewer() then
        raise exception 'Reviewer access required' using errcode = '42501';
    end if;
    if p_ids is null or cardinality(p_ids) not between 1 and 5000 or p_operation is null
        or p_operation not in ('public','private','category','trash','restore')
        or (p_operation='category' and p_purpose is null and p_form is null) then
        raise exception 'Invalid bulk operation' using errcode = '22023';
    end if;
    select count(*) into valid_count from (
        select job_id from toolstack_private.collection_drafts
        where job_id=any(p_ids) and deleted=(p_operation='restore') order by job_id for update
    ) rows;
    if valid_count <> cardinality(p_ids) then return false; end if;
    update toolstack_private.collection_drafts
    set is_public=case p_operation when 'public' then true when 'private' then false else is_public end,
        deleted=case p_operation when 'trash' then true when 'restore' then false else deleted end,
        purpose=case when p_operation='category' then coalesce(p_purpose,purpose) else purpose end,
        form=case when p_operation='category' then coalesce(p_form,form) else form end,
        revision=revision+1
    where job_id=any(p_ids);
    return true;
end;
$$;

create function public.toolstack_library_taxon(p_operation text, p_id bigint, p_kind text, p_name text) returns boolean
    language plpgsql volatile security invoker set search_path = '' as $$
declare
    item toolstack_private.library_taxonomy%rowtype;
    name_new text := btrim(p_name);
begin
    if not toolstack_private.is_reviewer() then
        raise exception 'Reviewer access required' using errcode = '42501';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('toolstack/library_taxonomy',0));
    if p_operation='add' then
        insert into toolstack_private.library_taxonomy(kind,name) values (p_kind,name_new);
        return true;
    end if;
    select * into item from toolstack_private.library_taxonomy where id=p_id for update;
    if not found then return false; end if;
    if p_operation='rename' then
        update toolstack_private.library_taxonomy set name=name_new where id=p_id;
    elsif p_operation='delete' then
        if item.kind<>'tag' and (select count(*) from toolstack_private.library_taxonomy where kind=item.kind)=1 then
            raise exception 'Must keep a category' using errcode = '22023';
        end if;
        delete from toolstack_private.library_taxonomy where id=p_id;
        name_new := null;
    else
        raise exception 'Invalid taxonomy operation' using errcode = '22023';
    end if;
    if item.kind='tag' then
        update toolstack_private.collection_drafts
        set tags=case when name_new is null then array_remove(tags,item.name) else array_replace(tags,item.name,name_new) end,
            revision=revision+1 where item.name=any(tags);
    elsif p_operation='rename' then
        update toolstack_private.collection_drafts set revision=revision+1
        where (item.kind='purpose' and purpose=name_new) or (item.kind='form' and form=name_new);
    end if;
    return true;
end;
$$;

create function public.toolstack_library_settings(p_default_public boolean) returns boolean
    language plpgsql volatile security invoker set search_path = '' as $$
begin
    if not toolstack_private.is_reviewer() then
        raise exception 'Reviewer access required' using errcode = '42501';
    end if;
    update toolstack_private.library_settings set default_public=p_default_public;
    return found;
end;
$$;

create function public.toolstack_shared_catalog() returns jsonb
    language sql stable security invoker set search_path = '' as $$
    select coalesce(jsonb_agg(to_jsonb(row) order by row.created desc, row.id), '[]'::jsonb) from (
        select j.id, coalesce(d.url_override,j.url) as url, d.name, d.description, d.purpose, d.form, d.tags,
            coalesce(g.stars,0) as stars, d.screenshot_jpeg is not null as "hasScreenshot",
            (extract(epoch from d.created_at)*1000)::bigint as created
        from toolstack_private.collection_drafts d join toolstack_private.collection_jobs j on j.id=d.job_id
        left join toolstack_private.github_star_counts g on g.repo=toolstack_private.github_repo_key(coalesce(d.url_override,j.url))
        where d.is_public and not d.deleted and j.state='completed'
    ) row;
$$;

create function public.toolstack_review_state(p_before bigint default null) returns jsonb
    language sql stable security invoker set search_path = '' as $$
    with state as materialized (select toolstack_private.toolstack_review_state(p_before) as data)
    select state.data || jsonb_build_object(
        'jobs', coalesce((select jsonb_agg(job || jsonb_build_object('deleted',coalesce(d.deleted,false),
            'hasScreenshot',d.screenshot_jpeg is not null,'url',coalesce(d.url_override,job->>'url'))
            order by (job->>'id')::bigint desc)
            from jsonb_array_elements(state.data->'jobs') job
            left join toolstack_private.collection_drafts d on d.job_id=(job->>'id')::bigint),'[]'::jsonb),
        'stars', (select jsonb_build_object('account',github_login,'lastSync',last_sync_at,
            'status',case when lease_until > statement_timestamp() then 'running' else last_status end,
            'scanned',scanned,'queued',queued) from toolstack_private.stars_sync)
    ) from state
$$;

revoke all on function public.toolstack_review_state(bigint), public.toolstack_shared_catalog(),
    public.toolstack_collection_taxonomy(), public.toolstack_library_state(),
    public.toolstack_library_save(bigint,integer,text,text,text,text,text,text[],boolean,boolean),
    public.toolstack_library_bulk(bigint[],text,text,text), public.toolstack_library_taxon(text,bigint,text,text),
    public.toolstack_library_settings(boolean) from public, anon, authenticated, service_role;
grant execute on function public.toolstack_review_state(bigint), public.toolstack_collection_taxonomy(), public.toolstack_library_state(),
    public.toolstack_library_save(bigint,integer,text,text,text,text,text,text[],boolean,boolean),
    public.toolstack_library_bulk(bigint[],text,text,text), public.toolstack_library_taxon(text,bigint,text,text),
    public.toolstack_library_settings(boolean) to authenticated;
grant execute on function public.toolstack_shared_catalog() to anon;
