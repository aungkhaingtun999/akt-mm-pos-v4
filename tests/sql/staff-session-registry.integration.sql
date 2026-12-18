-- Disposable PostgreSQL integration test for the single-active staff session migration.
-- This runs only against the ephemeral GitHub Actions PostgreSQL service.
begin;

do $test$
declare
  v_now timestamptz := now();
  v_ok boolean;
  v_revoked_at timestamptz;
  v_status text;
begin
  -- First device acquires the staff slot.
  select public.akt_mm_acquire_staff_session(
    'it_tenant_a', 'it_staff_a', 'it-session-device-one-0001',
    v_now, v_now + interval '12 hours'
  ) into v_ok;
  if v_ok is distinct from true then raise exception 'first device must acquire the session'; end if;

  -- A second device for the same tenant/user must be rejected with a distinct result.
  select public.akt_mm_acquire_staff_session_result(
    'it_tenant_a', 'it_staff_a', 'it-session-device-two-0002',
    v_now, v_now + interval '12 hours'
  ) into v_status;
  if v_status is distinct from 'already_active' then raise exception 'active device conflict must be classified as already_active'; end if;

  if not public.akt_mm_validate_staff_session('it_tenant_a', 'it_staff_a', 'it-session-device-one-0001') then
    raise exception 'current session should validate';
  end if;
  if public.akt_mm_validate_staff_session('it_tenant_b', 'it_staff_a', 'it-session-device-one-0001') then
    raise exception 'session must not validate across tenants';
  end if;

  -- Explicit takeover replaces the active session under the same per-user advisory lock.
  select public.akt_mm_takeover_staff_session(
    'it_tenant_a', 'it_staff_a', 'it-session-device-one-0001', 'it-session-device-two-0002',
    v_now + interval '1 second', v_now + interval '12 hours'
  ) into v_ok;
  if v_ok is distinct from true then raise exception 'confirmed takeover should replace the active session'; end if;
  if public.akt_mm_validate_staff_session('it_tenant_a', 'it_staff_a', 'it-session-device-one-0001') then
    raise exception 'previous device must be invalid after takeover';
  end if;
  if public.akt_mm_get_active_staff_session_jti('it_tenant_a', 'it_staff_a') is distinct from 'it-session-device-two-0002' then
    raise exception 'active session lookup must return the current opaque JTI';
  end if;
  if not public.akt_mm_validate_staff_session('it_tenant_a', 'it_staff_a', 'it-session-device-two-0002') then
    raise exception 'new device must validate after takeover';
  end if;
  if public.akt_mm_takeover_staff_session(
    'it_tenant_a', 'it_staff_a', 'it-session-device-one-0001', 'it-session-device-three-0004',
    v_now + interval '2 seconds', v_now + interval '12 hours'
  ) is distinct from false then raise exception 'stale concurrent takeover must not replace the winning session'; end if;

  -- The same staff identifier in another tenant has an independent slot.
  select public.akt_mm_acquire_staff_session(
    'it_tenant_b', 'it_staff_a', 'it-session-tenant-b-0003',
    v_now, v_now + interval '12 hours'
  ) into v_ok;
  if v_ok is distinct from true then raise exception 'another tenant must have an independent session'; end if;

  -- Logout revokes only the exact session; a fresh device can then acquire.
  select public.akt_mm_revoke_staff_session('it_tenant_a', 'it_staff_a', 'it-session-device-two-0002') into v_ok;
  if v_ok is distinct from true then raise exception 'logout should revoke the current session'; end if;
  if public.akt_mm_validate_staff_session('it_tenant_a', 'it_staff_a', 'it-session-device-two-0002') then
    raise exception 'revoked session must not validate';
  end if;
  select public.akt_mm_acquire_staff_session(
    'it_tenant_a', 'it_staff_a', 'it-session-device-three-0004',
    v_now, v_now + interval '12 hours'
  ) into v_ok;
  if v_ok is distinct from true then raise exception 'login after logout should succeed'; end if;

  -- Administrative password reset/deactivation revokes every active device for this tenant/user.
  select public.akt_mm_revoke_staff_sessions_for_user('it_tenant_a', 'it_staff_a') into v_ok;
  if v_ok is distinct from true then raise exception 'administrative user revocation must be confirmed'; end if;
  if public.akt_mm_validate_staff_session('it_tenant_a', 'it_staff_a', 'it-session-device-three-0004') then
    raise exception 'administratively revoked staff session must not validate';
  end if;
  -- A login token minted before/during revocation cannot acquire after the admin operation.
  select revoked_at into v_revoked_at from public.akt_mm_staff_session_revocations
   where tenant_id = 'it_tenant_a' and user_id = 'it_staff_a';
  select public.akt_mm_acquire_staff_session_result(
    'it_tenant_a', 'it_staff_a', 'it-session-raced-before-reset-0006',
    v_revoked_at, v_revoked_at + interval '12 hours'
  ) into v_status;
  if v_status is distinct from 'recently_revoked' then raise exception 'login minted before administrative revocation must be classified as recently_revoked'; end if;

  -- A fresh login after the short clock-skew guard is allowed.
  v_now := v_revoked_at + interval '6 seconds';
  select public.akt_mm_acquire_staff_session_result(
    'it_tenant_a', 'it_staff_a', 'it-session-after-admin-revoke-0007',
    v_now, v_now + interval '12 hours'
  ) into v_status;
  if v_status is distinct from 'acquired' then raise exception 'staff must be able to sign in after administrative revocation'; end if;

  -- Expired registry rows can be atomically replaced by a new session.
  -- Move issued_at back as well, preserving the table's expiry invariant.
  update public.akt_mm_active_staff_sessions
     set issued_at = now() - interval '2 seconds',
         expires_at = now() - interval '1 second',
         last_seen_at = now() - interval '2 seconds'
   where tenant_id = 'it_tenant_a' and user_id = 'it_staff_a';
  select public.akt_mm_acquire_staff_session(
    'it_tenant_a', 'it_staff_a', 'it-session-after-expiry-0005',
    v_now, v_now + interval '12 hours'
  ) into v_ok;
  if v_ok is distinct from true then raise exception 'expired session slot should be reusable'; end if;

  -- Privilege boundary: no browser-facing role may access the registry or RPCs.
  if has_table_privilege('anon', 'public.akt_mm_active_staff_sessions', 'select')
     or has_table_privilege('authenticated', 'public.akt_mm_active_staff_sessions', 'select') then
    raise exception 'browser roles must not have table read access';
  end if;
  if has_function_privilege('anon', 'public.akt_mm_get_active_staff_session_jti(text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.akt_mm_get_active_staff_session_jti(text,text)', 'execute') then
    raise exception 'browser roles must not execute active-session lookup';
  end if;
  if has_function_privilege('anon', 'public.akt_mm_takeover_staff_session(text,text,text,text,timestamptz,timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.akt_mm_takeover_staff_session(text,text,text,text,timestamptz,timestamptz)', 'execute') then
    raise exception 'browser roles must not execute the takeover RPC';
  end if;
  if not has_function_privilege('service_role', 'public.akt_mm_takeover_staff_session(text,text,text,text,timestamptz,timestamptz)', 'execute') then
    raise exception 'service_role must execute the takeover RPC';
  end if;
  if has_function_privilege('anon', 'public.akt_mm_acquire_staff_session(text,text,text,timestamptz,timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.akt_mm_acquire_staff_session(text,text,text,timestamptz,timestamptz)', 'execute') then
    raise exception 'browser roles must not execute registry RPCs';
  end if;
  if has_function_privilege('anon', 'public.akt_mm_revoke_staff_sessions_for_user(text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.akt_mm_revoke_staff_sessions_for_user(text,text)', 'execute') then
    raise exception 'browser roles must not execute administrative session revocation';
  end if;
  if not has_function_privilege('service_role', 'public.akt_mm_revoke_staff_sessions_for_user(text,text)', 'execute') then
    raise exception 'service_role must execute administrative session revocation';
  end if;
  if not has_function_privilege('service_role', 'public.akt_mm_acquire_staff_session(text,text,text,timestamptz,timestamptz)', 'execute') then
    raise exception 'service_role must be able to execute registry RPCs';
  end if;
end;
$test$;

rollback;
