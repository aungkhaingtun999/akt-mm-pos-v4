-- Persist tenant-scoped Staff Sign-In ID mappings in the same atomic cloud snapshot.
-- Additive only: existing staff IDs, password hashes, transactions and audit records are untouched.
begin;

alter table public.akt_mm_platform_config
  add column if not exists staff_signin_identities jsonb not null default '[]'::jsonb
  check (jsonb_typeof(staff_signin_identities) = 'array');

create or replace function public.akt_mm_load_state()
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $function$
declare
  v_revision bigint;
  v_app_name text;
  v_state jsonb;
begin
  select revision, app_name
    into v_revision, v_app_name
    from public.akt_mm_database_meta
   where id = 'primary';

  if not found then
    return jsonb_build_object(
      'state', null,
      'revision', 0,
      'appSettings', jsonb_build_object('appName', 'Akt_MM_+959267772367')
    );
  end if;

  select jsonb_build_object(
    'tenants', coalesce((select jsonb_agg(data order by position) from public.akt_mm_tenants), '[]'::jsonb),
    'products', coalesce((select jsonb_agg(data order by position) from public.akt_mm_products), '[]'::jsonb),
    'orders', coalesce((select jsonb_agg(data order by position) from public.akt_mm_orders), '[]'::jsonb),
    'tables', coalesce((select jsonb_agg(data order by position) from public.akt_mm_tables), '[]'::jsonb),
    'shifts', coalesce((select jsonb_agg(data order by position) from public.akt_mm_shifts), '[]'::jsonb),
    'staff', coalesce((select jsonb_agg(data order by position) from public.akt_mm_staff), '[]'::jsonb),
    'customers', coalesce((select jsonb_agg(data order by position) from public.akt_mm_customers), '[]'::jsonb),
    'creditTransactions', coalesce((select jsonb_agg(data order by position) from public.akt_mm_credit_transactions), '[]'::jsonb),
    'itemLedger', coalesce((select jsonb_agg(data order by position) from public.akt_mm_item_ledger), '[]'::jsonb),
    'inventoryApprovalRequests', coalesce((select jsonb_agg(data order by position) from public.akt_mm_inventory_approval_requests), '[]'::jsonb),
    'expenses', coalesce((select jsonb_agg(data order by position) from public.akt_mm_expenses), '[]'::jsonb),
    'heldTickets', coalesce((select jsonb_agg(data order by position) from public.akt_mm_held_tickets), '[]'::jsonb),
    'adminAuditLogs', coalesce((select jsonb_agg(data order by position) from public.akt_mm_admin_audit_logs), '[]'::jsonb),
    'rentalInvoices', coalesce((select jsonb_agg(data order by position) from public.akt_mm_rental_invoices), '[]'::jsonb),
    'platformConfig', coalesce((select data from public.akt_mm_platform_config where id = 'primary'), '{}'::jsonb),
    'staffSignInIdentities', coalesce((select staff_signin_identities from public.akt_mm_platform_config where id = 'primary'), '[]'::jsonb)
  )
  into v_state;

  return jsonb_build_object(
    'state', v_state,
    'revision', v_revision,
    'appSettings', jsonb_build_object('appName', v_app_name)
  );
end;
$function$;

create or replace function public.akt_mm_save_state(
  p_state jsonb,
  p_expected_revision bigint
)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $function$
declare
  v_current_revision bigint;
  v_next_revision bigint;
  v_collection text;
begin
  if p_state is null or jsonb_typeof(p_state) <> 'object' then
    raise exception 'Akt_MM state must be a JSON object' using errcode = '22023';
  end if;

  if jsonb_typeof(p_state->'platformConfig') is distinct from 'object' then
    raise exception 'Akt_MM platformConfig must be a JSON object' using errcode = '22023';
  end if;

  if jsonb_typeof(p_state->'staffSignInIdentities') is distinct from 'array' then
    raise exception 'Akt_MM staffSignInIdentities must be a JSON array' using errcode = '22023';
  end if;

  if jsonb_typeof(p_state->'appSettings') is distinct from 'object'
     or coalesce(length(p_state->'appSettings'->>'appName'), 0) not between 1 and 48 then
    raise exception 'Akt_MM appSettings.appName must contain 1 to 48 characters' using errcode = '22023';
  end if;

  foreach v_collection in array array[
    'tenants',
    'products',
    'orders',
    'tables',
    'shifts',
    'staff',
    'customers',
    'creditTransactions',
    'itemLedger',
    'inventoryApprovalRequests',
    'expenses',
    'heldTickets',
    'adminAuditLogs',
    'rentalInvoices'
  ]
  loop
    if jsonb_typeof(p_state->v_collection) is distinct from 'array' then
      raise exception 'Akt_MM collection % must be a JSON array', v_collection using errcode = '22023';
    end if;
  end loop;

  insert into public.akt_mm_database_meta (id, revision)
  values ('primary', 0)
  on conflict (id) do nothing;

  select revision
    into v_current_revision
    from public.akt_mm_database_meta
   where id = 'primary'
   for update;

  if p_expected_revision is null or p_expected_revision <> v_current_revision then
    raise exception 'AKT_MM_STATE_REVISION_CONFLICT: expected %, current %', p_expected_revision, v_current_revision
      using errcode = '40001';
  end if;

  -- Upsert the tenant parents first. Keep old parents until child collections are synced.
  perform public.akt_mm_sync_collection('akt_mm_tenants', p_state->'tenants', false);

  -- Sync all tenant collections inside this same PostgreSQL transaction.
  perform public.akt_mm_sync_collection('akt_mm_products', p_state->'products', true);
  perform public.akt_mm_sync_collection('akt_mm_orders', p_state->'orders', true);
  perform public.akt_mm_sync_collection('akt_mm_tables', p_state->'tables', true);
  perform public.akt_mm_sync_collection('akt_mm_shifts', p_state->'shifts', true);
  perform public.akt_mm_sync_collection('akt_mm_staff', p_state->'staff', true);
  perform public.akt_mm_sync_collection('akt_mm_customers', p_state->'customers', true);
  perform public.akt_mm_sync_collection('akt_mm_credit_transactions', p_state->'creditTransactions', true);
  perform public.akt_mm_sync_collection('akt_mm_item_ledger', p_state->'itemLedger', true);
  perform public.akt_mm_sync_collection('akt_mm_inventory_approval_requests', p_state->'inventoryApprovalRequests', true);
  perform public.akt_mm_sync_collection('akt_mm_expenses', p_state->'expenses', true);
  perform public.akt_mm_sync_collection('akt_mm_held_tickets', p_state->'heldTickets', true);
  perform public.akt_mm_sync_collection('akt_mm_admin_audit_logs', p_state->'adminAuditLogs', true);
  perform public.akt_mm_sync_collection('akt_mm_rental_invoices', p_state->'rentalInvoices', true);

  -- Parent pruning happens last, after all child rows have been removed or updated.
  delete from public.akt_mm_tenants as target
   where not exists (
     select 1
       from jsonb_array_elements(p_state->'tenants') as source(item)
      where source.item->>'id' = target.id
   );

  insert into public.akt_mm_platform_config (id, data, staff_signin_identities, updated_at)
  values ('primary', p_state->'platformConfig', p_state->'staffSignInIdentities', now())
  on conflict (id) do update
    set data = excluded.data,
        staff_signin_identities = excluded.staff_signin_identities,
        updated_at = excluded.updated_at;

  v_next_revision := v_current_revision + 1;
  update public.akt_mm_database_meta
     set revision = v_next_revision,
         app_name = p_state->'appSettings'->>'appName',
         updated_at = now()
   where id = 'primary';

  return jsonb_build_object('revision', v_next_revision);
end;
$function$;

insert into public.akt_mm_schema_migrations (version)
values ('202612210001_staff_signin_identity_persistence')
on conflict (version) do nothing;

commit;
