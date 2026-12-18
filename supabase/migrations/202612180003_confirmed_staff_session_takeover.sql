-- Explicitly confirmed single-device takeover; additive migration only.
begin;
create or replace function public.akt_mm_takeover_staff_session(
 p_tenant_id text, p_user_id text, p_expected_session_jti text, p_session_jti text, p_issued_at timestamptz, p_expires_at timestamptz
) returns boolean language plpgsql volatile security invoker set search_path = ''
as $function$
declare v_updated integer;
begin
 if coalesce(length(trim(p_tenant_id)),0)=0 or coalesce(length(trim(p_user_id)),0)=0
    or coalesce(length(trim(p_expected_session_jti)),0)<16 or coalesce(length(trim(p_session_jti)),0)<16 or p_issued_at is null or p_expires_at is null
    or p_issued_at > now()+interval '30 seconds' or p_expires_at<=now()
    or p_expires_at<=p_issued_at or p_expires_at>p_issued_at+interval '12 hours 5 minutes' then
   raise exception 'Invalid staff session takeover parameters' using errcode='22023';
 end if;
 perform pg_advisory_xact_lock(hashtextextended(trim(p_tenant_id)||':'||trim(p_user_id),0));
 update public.akt_mm_active_staff_sessions
 set session_jti=p_session_jti, issued_at=p_issued_at, expires_at=p_expires_at, last_seen_at=now()
 where tenant_id=trim(p_tenant_id) and user_id=trim(p_user_id)
   and expires_at>now() and session_jti=trim(p_expected_session_jti) and session_jti<>p_session_jti;
 get diagnostics v_updated=row_count;
 return v_updated=1;
end;
$function$;
create or replace function public.akt_mm_get_active_staff_session_jti(p_tenant_id text, p_user_id text)
returns text language sql stable security invoker set search_path = ''
as $function$
 select session_jti from public.akt_mm_active_staff_sessions
 where tenant_id=trim(p_tenant_id) and user_id=trim(p_user_id) and expires_at>now()
$function$;
revoke all on function public.akt_mm_get_active_staff_session_jti(text,text) from public,anon,authenticated;
grant execute on function public.akt_mm_get_active_staff_session_jti(text,text) to service_role;
revoke all on function public.akt_mm_takeover_staff_session(text,text,text,text,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.akt_mm_takeover_staff_session(text,text,text,text,timestamptz,timestamptz) to service_role;
commit;
