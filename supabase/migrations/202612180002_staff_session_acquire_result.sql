-- Upgrade the staff-session acquisition result so callers can distinguish
-- an active-device conflict from the short administrative-revocation guard.
-- Safe to apply after 202612180001_single_active_staff_session.sql.
begin;

create or replace function public.akt_mm_acquire_staff_session_result(
  p_tenant_id text,
  p_user_id text,
  p_session_jti text,
  p_issued_at timestamptz,
  p_expires_at timestamptz
)
returns text
language plpgsql
volatile
security invoker
set search_path = ''
as $function$
declare
  v_inserted integer;
  v_revoked_at timestamptz;
begin
  if coalesce(length(trim(p_tenant_id)), 0) = 0
     or coalesce(length(trim(p_user_id)), 0) = 0
     or coalesce(length(trim(p_session_jti)), 0) < 16
     or p_issued_at is null
     or p_expires_at is null
     or p_expires_at <= now()
     or p_expires_at <= p_issued_at
     or p_expires_at > p_issued_at + interval '12 hours 5 minutes' then
    raise exception 'Invalid staff session parameters' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(trim(p_tenant_id) || ':' || trim(p_user_id), 0));

  select r.revoked_at into v_revoked_at
    from public.akt_mm_staff_session_revocations r
   where r.tenant_id = trim(p_tenant_id) and r.user_id = trim(p_user_id);

  if v_revoked_at is not null and p_issued_at <= v_revoked_at + interval '5 seconds' then
    return 'recently_revoked';
  end if;

  insert into public.akt_mm_active_staff_sessions
    (tenant_id, user_id, session_jti, issued_at, expires_at, last_seen_at)
  values
    (trim(p_tenant_id), trim(p_user_id), trim(p_session_jti), p_issued_at, p_expires_at, now())
  on conflict (tenant_id, user_id) do update
    set session_jti = excluded.session_jti,
        issued_at = excluded.issued_at,
        expires_at = excluded.expires_at,
        last_seen_at = now()
    where public.akt_mm_active_staff_sessions.expires_at <= now();

  get diagnostics v_inserted = row_count;
  if v_inserted = 1 then
    return 'acquired';
  end if;
  return 'already_active';
end;
$function$;

-- Preserve the original boolean RPC for any older internal callers.
create or replace function public.akt_mm_acquire_staff_session(
  p_tenant_id text,
  p_user_id text,
  p_session_jti text,
  p_issued_at timestamptz,
  p_expires_at timestamptz
)
returns boolean
language sql
volatile
security invoker
set search_path = ''
as $function$
  select public.akt_mm_acquire_staff_session_result(
    p_tenant_id, p_user_id, p_session_jti, p_issued_at, p_expires_at
  ) = 'acquired';
$function$;

revoke all on function public.akt_mm_acquire_staff_session_result(text, text, text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.akt_mm_acquire_staff_session_result(text, text, text, timestamptz, timestamptz) to service_role;

commit;
