-- 仅已登记的完整采集器会调用。站点先同步，超时后任意电脑可以用同一把锁补上。
create function public.toolstack_stars_fallback() returns jsonb
    language plpgsql stable security invoker set search_path = '' as $$
begin
    if not toolstack_private.is_collector() then
        raise exception 'Collector device is not active' using errcode = '42501';
    end if;
    return coalesce((
        select jsonb_build_object('login', github_login)
        from toolstack_private.stars_sync
        where singleton and github_login is not null
            and (lease_until is null or lease_until <= statement_timestamp())
            and next_sync_at <= statement_timestamp() -
                case when last_status = 'failed' then interval '0' else interval '10 minutes' end
    ), '{}'::jsonb);
end;
$$;
revoke all on function public.toolstack_stars_fallback() from public, anon, authenticated, service_role;
grant execute on function public.toolstack_stars_fallback() to authenticated;
