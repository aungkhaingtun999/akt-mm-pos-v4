-- Neon-only hardening step for the staff-session registry.
-- Prerequisites: apply migrations 202612180001_single_active_staff_session.sql and
-- 202612180002_staff_session_acquire_result.sql in the intended NON-PRODUCTION Neon database first, followed by migration 202612180003_confirmed_staff_session_takeover.sql.
--
-- Run this script as the Neon project/database administrator. It does not
-- create or modify any application/business-data tables. It changes only
-- ownership and grants for the seven staff-session RPCs and their two tables.
--
-- Expected roles:
--   akt_mm_staging_owner      owns the registry tables and SECURITY DEFINER RPCs
--   akt_mm_session_runtime    least-privileged login role used by the app
--
-- Do not run this against production without a separately reviewed rollout.

begin;

do $preflight$
begin
  if to_regclass('public.akt_mm_active_staff_sessions') is null
     or to_regclass('public.akt_mm_staff_session_revocations') is null then
    raise exception 'Staff-session tables are missing; apply the base migration first.';
  end if;

  if to_regprocedure('public.akt_mm_acquire_staff_session(text,text,text,timestamp with time zone,timestamp with time zone)') is null
     or to_regprocedure('public.akt_mm_acquire_staff_session_result(text,text,text,timestamp with time zone,timestamp with time zone)') is null
     or to_regprocedure('public.akt_mm_takeover_staff_session(text,text,text,text,timestamp with time zone,timestamp with time zone)') is null
     or to_regprocedure('public.akt_mm_get_active_staff_session_jti(text,text)') is null
     or to_regprocedure('public.akt_mm_validate_staff_session(text,text,text)') is null
     or to_regprocedure('public.akt_mm_revoke_staff_session(text,text,text)') is null
     or to_regprocedure('public.akt_mm_revoke_staff_sessions_for_user(text,text)') is null then
    raise exception 'One or more staff-session RPCs are missing; apply the base migration first.';
  end if;

  if not exists (select 1 from pg_roles where rolname = 'akt_mm_staging_owner') then
    raise exception 'Required role akt_mm_staging_owner does not exist.';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'akt_mm_session_runtime') then
    raise exception 'Required role akt_mm_session_runtime does not exist.';
  end if;
end;
$preflight$;

-- Keep the data owned by the non-login staging owner, not the app runtime role.
alter table public.akt_mm_active_staff_sessions owner to akt_mm_staging_owner;
alter table public.akt_mm_staff_session_revocations owner to akt_mm_staging_owner;

-- SECURITY DEFINER is required because the runtime role must not read or write
-- the underlying tables directly. Every table reference in these functions is
-- schema-qualified and every function has an empty search_path.
alter function public.akt_mm_acquire_staff_session(text, text, text, timestamptz, timestamptz) security definer;
alter function public.akt_mm_acquire_staff_session_result(text, text, text, timestamptz, timestamptz) security definer;
alter function public.akt_mm_takeover_staff_session(text, text, text, text, timestamptz, timestamptz) security definer;
alter function public.akt_mm_get_active_staff_session_jti(text, text) security definer;
alter function public.akt_mm_validate_staff_session(text, text, text) security definer;
alter function public.akt_mm_revoke_staff_session(text, text, text) security definer;
alter function public.akt_mm_revoke_staff_sessions_for_user(text, text) security definer;

alter function public.akt_mm_acquire_staff_session(text, text, text, timestamptz, timestamptz) owner to akt_mm_staging_owner;
alter function public.akt_mm_acquire_staff_session_result(text, text, text, timestamptz, timestamptz) owner to akt_mm_staging_owner;
alter function public.akt_mm_takeover_staff_session(text, text, text, text, timestamptz, timestamptz) owner to akt_mm_staging_owner;
alter function public.akt_mm_get_active_staff_session_jti(text, text) owner to akt_mm_staging_owner;
alter function public.akt_mm_validate_staff_session(text, text, text) owner to akt_mm_staging_owner;
alter function public.akt_mm_revoke_staff_session(text, text, text) owner to akt_mm_staging_owner;
alter function public.akt_mm_revoke_staff_sessions_for_user(text, text) owner to akt_mm_staging_owner;

-- No direct table access for the runtime role. Access is only through the RPCs.
grant usage on schema public to akt_mm_session_runtime;
revoke create on schema public from akt_mm_session_runtime;
revoke all on table public.akt_mm_active_staff_sessions from public, akt_mm_session_runtime;
revoke all on table public.akt_mm_staff_session_revocations from public, akt_mm_session_runtime;

revoke all on function public.akt_mm_acquire_staff_session(text, text, text, timestamptz, timestamptz) from public;
revoke all on function public.akt_mm_acquire_staff_session_result(text, text, text, timestamptz, timestamptz) from public;
revoke all on function public.akt_mm_takeover_staff_session(text, text, text, text, timestamptz, timestamptz) from public;
revoke all on function public.akt_mm_get_active_staff_session_jti(text, text) from public;
revoke all on function public.akt_mm_validate_staff_session(text, text, text) from public;
revoke all on function public.akt_mm_revoke_staff_session(text, text, text) from public;
revoke all on function public.akt_mm_revoke_staff_sessions_for_user(text, text) from public;

grant execute on function public.akt_mm_acquire_staff_session(text, text, text, timestamptz, timestamptz) to akt_mm_session_runtime;
grant execute on function public.akt_mm_acquire_staff_session_result(text, text, text, timestamptz, timestamptz) to akt_mm_session_runtime;
grant execute on function public.akt_mm_takeover_staff_session(text, text, text, text, timestamptz, timestamptz) to akt_mm_session_runtime;
grant execute on function public.akt_mm_get_active_staff_session_jti(text, text) to akt_mm_session_runtime;
grant execute on function public.akt_mm_validate_staff_session(text, text, text) to akt_mm_session_runtime;
grant execute on function public.akt_mm_revoke_staff_session(text, text, text) to akt_mm_session_runtime;
grant execute on function public.akt_mm_revoke_staff_sessions_for_user(text, text) to akt_mm_session_runtime;

commit;

-- Read-only verification (run separately after the transaction):
-- select routine_name, security_type
-- from information_schema.routines
-- where routine_schema = 'public'
--   and routine_name in (
--    'akt_mm_acquire_staff_session',
--    'akt_mm_acquire_staff_session_result',
--     'akt_mm_takeover_staff_session',
    'akt_mm_get_active_staff_session_jti',
    'akt_mm_validate_staff_session',
--     'akt_mm_revoke_staff_session',
--     'akt_mm_revoke_staff_sessions_for_user'
--   )
-- order by routine_name;
--
-- select grantee, table_name, privilege_type
-- from information_schema.role_table_grants
-- where table_schema = 'public'
--   and table_name in ('akt_mm_active_staff_sessions', 'akt_mm_staff_session_revocations')
--   and grantee = 'akt_mm_session_runtime';
-- Expected: no rows for the runtime role in the table grants query.
