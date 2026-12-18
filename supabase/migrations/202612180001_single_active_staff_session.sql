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

revoke all on function public.akt_mm_acquire_staff_session(text, text, text, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.akt_mm_validate_staff_session(text, text, text) from public, anon, authenticated;
revoke all on function public.akt_mm_revoke_staff_session(text, text, text) from public, anon, authenticated;
grant execute on function public.akt_mm_acquire_staff_session(text, text, text, timestamptz, timestamptz) to service_role;
grant execute on function public.akt_mm_validate_staff_session(text, text, text) to service_role;
grant execute on function public.akt_mm_revoke_staff_session(text, text, text) to service_role;


create or replace function public.akt_mm_rotate_staff_session(
  p_tenant_id text,
  p_user_id text,
  p_old_session_jti text,
  p_new_session_jti text,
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
  v_updated integer;
begin
  if coalesce(length(trim(p_tenant_id)), 0) = 0
     or coalesce(length(trim(p_user_id)), 0) = 0
     or coalesce(length(trim(p_old_session_jti)), 0) < 16
     or coalesce(length(trim(p_new_session_jti)), 0) < 16
     or p_issued_at is null or p_expires_at is null
     or p_expires_at <= now() or p_expires_at <= p_issued_at
     or p_expires_at > p_issued_at + interval '12 hours 5 minutes' then
    raise exception 'Invalid staff session rotation parameters' using errcode = '22023';
  end if;

  update public.akt_mm_active_staff_sessions
     set session_jti = trim(p_new_session_jti),
         issued_at = p_issued_at,
         expires_at = p_expires_at,
         last_seen_at = now()
   where tenant_id = trim(p_tenant_id)
     and user_id = trim(p_user_id)
     and session_jti = trim(p_old_session_jti)
     and expires_at > now();
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$function$;

revoke all on function public.akt_mm_rotate_staff_session(text, text, text, text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.akt_mm_rotate_staff_session(text, text, text, text, timestamptz, timestamptz) to service_role;

commit;
