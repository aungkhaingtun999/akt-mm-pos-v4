-- Single active tenant staff session registry.
-- This table is deliberately separate from the POS JSON state snapshot so ordinary
-- business-state saves/restores cannot overwrite authentication state.
begin;

create table if not exists public.akt_mm_active_staff_sessions (
  tenant_id text not null,
  user_id text not null,
  session_jti text not null unique,
  issued_at timestamptz not null,
  expires_at timestamptz not null,
  last_seen_at timestamptz not null default now(),
  constraint akt_mm_active_staff_sessions_pk primary key (tenant_id, user_id),
  constraint akt_mm_active_staff_sessions_expiry_check check (expires_at > issued_at)
);

create table if not exists public.akt_mm_staff_session_revocations (
  tenant_id text not null,
  user_id text not null,
  revoked_at timestamptz not null,
  constraint akt_mm_staff_session_revocations_pk primary key (tenant_id, user_id)
);

alter table public.akt_mm_staff_session_revocations enable row level security;
revoke all on table public.akt_mm_staff_session_revocations from public, anon, authenticated;
grant select, insert, update, delete on table public.akt_mm_staff_session_revocations to service_role;

alter table public.akt_mm_active_staff_sessions enable row level security;
revoke all on table public.akt_mm_active_staff_sessions from public, anon, authenticated;
grant select, insert, update, delete on table public.akt_mm_active_staff_sessions to service_role;

create or replace function public.akt_mm_acquire_staff_session(
  p_tenant_id text,
  p_user_id text,
  p_session_jti text,
  p_issued_at timestamptz,
  p_expires_at timestamptz
)
returns boolean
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

  -- Serialize login acquisition with administrative revocation for this exact tenant/user.
  perform pg_advisory_xact_lock(hashtextextended(trim(p_tenant_id) || ':' || trim(p_user_id), 0));

  select r.revoked_at into v_revoked_at
    from public.akt_mm_staff_session_revocations r
   where r.tenant_id = trim(p_tenant_id) and r.user_id = trim(p_user_id);

  -- Tokens minted before/during an admin password reset or deactivation must not
  -- be allowed to acquire a slot after the revocation transaction commits.
  -- Five seconds absorbs small app/database clock skew; user can retry after that.
  if v_revoked_at is not null and p_issued_at <= v_revoked_at + interval '5 seconds' then
    return false;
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
  return v_inserted = 1;
end;
$function$;

create or replace function public.akt_mm_validate_staff_session(
  p_tenant_id text,
  p_user_id text,
  p_session_jti text
)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $function$
  select exists (
    select 1
      from public.akt_mm_active_staff_sessions s
     where s.tenant_id = p_tenant_id
       and s.user_id = p_user_id
       and s.session_jti = p_session_jti
       and s.expires_at > now()
  );
$function$;

create or replace function public.akt_mm_revoke_staff_session(
  p_tenant_id text,
  p_user_id text,
  p_session_jti text
)
returns boolean
language plpgsql
volatile
security invoker
set search_path = ''
as $function$
declare
  v_deleted integer;
begin
  delete from public.akt_mm_active_staff_sessions
   where tenant_id = p_tenant_id
     and user_id = p_user_id
     and session_jti = p_session_jti;
  get diagnostics v_deleted = row_count;
  return v_deleted = 1;
end;
$function$;


create or replace function public.akt_mm_revoke_staff_sessions_for_user(
  p_tenant_id text,
  p_user_id text
)
returns boolean
language plpgsql
volatile
security invoker
set search_path = ''
as $function$
begin
  if coalesce(length(trim(p_tenant_id)), 0) = 0
     or coalesce(length(trim(p_user_id)), 0) = 0 then
    raise exception 'Invalid staff identity' using errcode = '22023';
  end if;

  -- Same per-user lock as acquisition: an in-flight login cannot slip past
  -- an administrative password reset/deactivation.
  perform pg_advisory_xact_lock(hashtextextended(trim(p_tenant_id) || ':' || trim(p_user_id), 0));

  insert into public.akt_mm_staff_session_revocations (tenant_id, user_id, revoked_at)
  values (trim(p_tenant_id), trim(p_user_id), clock_timestamp())
  on conflict (tenant_id, user_id) do update
    set revoked_at = excluded.revoked_at;

  delete from public.akt_mm_active_staff_sessions
   where tenant_id = trim(p_tenant_id)
     and user_id = trim(p_user_id);
  return true;
end;
$function$;

revoke all on table public.akt_mm_staff_session_revocations from public, anon, authenticated;\nrevoke all on function public.akt_mm_acquire_staff_session(text, text, text, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.akt_mm_validate_staff_session(text, text, text) from public, anon, authenticated;
revoke all on function public.akt_mm_revoke_staff_session(text, text, text) from public, anon, authenticated;
grant execute on function public.akt_mm_acquire_staff_session(text, text, text, timestamptz, timestamptz) to service_role;
grant execute on function public.akt_mm_validate_staff_session(text, text, text) to service_role;
grant execute on function public.akt_mm_revoke_staff_session(text, text, text) to service_role;
revoke all on function public.akt_mm_revoke_staff_sessions_for_user(text, text) from public, anon, authenticated;
grant execute on function public.akt_mm_revoke_staff_sessions_for_user(text, text) to service_role;


commit;
