-- 只有审核员能查看整份设备名单、登记新设备或停用旧设备。
create unique index collector_active_label on toolstack_private.collector_devices (label) where active;
grant insert (user_id, label), update (active) on toolstack_private.collector_devices to authenticated;
alter policy collector_own_registration on toolstack_private.collector_devices
    using (user_id = (select auth.uid()) or (select toolstack_private.is_reviewer()));
create policy reviewer_add_collector on toolstack_private.collector_devices for insert to authenticated
    with check ((select toolstack_private.is_reviewer()) and user_id <> (select auth.uid()));
create policy reviewer_disable_collector on toolstack_private.collector_devices for update to authenticated
    using ((select toolstack_private.is_reviewer())) with check (not active and (select toolstack_private.is_reviewer()));

create function public.toolstack_devices() returns jsonb
    language plpgsql stable security invoker set search_path = '' as $$
begin
    if not toolstack_private.is_reviewer() then
        raise exception 'Reviewer access required' using errcode = '42501';
    end if;
    return coalesce((select jsonb_agg(jsonb_build_object('id', user_id, 'name', label) order by label, user_id)
        from toolstack_private.collector_devices where active), '[]'::jsonb);
end;
$$;

create function public.toolstack_register_collector(p_id uuid, p_name text) returns boolean
    language plpgsql volatile security invoker set search_path = '' as $$
begin
    if not toolstack_private.is_reviewer() then
        raise exception 'Reviewer access required' using errcode = '42501';
    end if;
    if p_name is null or length(btrim(p_name)) not between 1 and 40 or p_name ~ '[[:cntrl:]]' then
        raise exception 'Invalid name' using errcode = '22023';
    end if;
    insert into toolstack_private.collector_devices (user_id,label) values (p_id,btrim(p_name));
    return true;
end;
$$;

create function public.toolstack_disable_collector(p_id uuid) returns boolean
    language plpgsql volatile security invoker set search_path = '' as $$
begin
    if not toolstack_private.is_reviewer() then
        raise exception 'Reviewer access required' using errcode = '42501';
    end if;
    update toolstack_private.collector_devices set active=false where user_id=p_id and active;
    return found;
end;
$$;

revoke all on function public.toolstack_devices(), public.toolstack_register_collector(uuid,text),
    public.toolstack_disable_collector(uuid) from public, anon, authenticated, service_role;
grant execute on function public.toolstack_devices(), public.toolstack_register_collector(uuid,text),
    public.toolstack_disable_collector(uuid) to authenticated;
