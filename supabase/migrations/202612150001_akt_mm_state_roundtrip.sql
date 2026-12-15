-- Akt_MM PostgreSQL state round-trip extension (version 2).
-- Apply once in the Supabase SQL Editor. All statements are transactional.
-- The Express server is the only data client; browser roles receive no table access.
begin;

-- Additive schema extension. Validate on an isolated PostgreSQL 17 database first.

create table if not exists public.akt_mm_schema_migrations (
  version text primary key,
  applied_at timestamptz not null default now()
);

create table if not exists public.akt_mm_database_meta (
  id text primary key check (id = 'primary'),
  revision bigint not null default 0 check (revision >= 0),
  app_name text not null default 'Akt_MM_+959267772367' check (length(app_name) between 1 and 48),
  updated_at timestamptz not null default now()
);

create table if not exists public.akt_mm_tenants (
  id text primary key,
  tenant_id text,
  position integer not null check (position >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object' and data->>'id' = id)
);

create table if not exists public.akt_mm_products (
  id text primary key,
  tenant_id text not null references public.akt_mm_tenants(id) on delete cascade,
  position integer not null check (position >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object' and data->>'id' = id and data->>'tenantId' = tenant_id)
);

create table if not exists public.akt_mm_orders (
  id text primary key,
  tenant_id text not null references public.akt_mm_tenants(id) on delete cascade,
  position integer not null check (position >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object' and data->>'id' = id and data->>'tenantId' = tenant_id)
);

create table if not exists public.akt_mm_tables (
  id text primary key,
  tenant_id text not null references public.akt_mm_tenants(id) on delete cascade,
  position integer not null check (position >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object' and data->>'id' = id and data->>'tenantId' = tenant_id)
);

create table if not exists public.akt_mm_shifts (
  id text primary key,
  tenant_id text not null references public.akt_mm_tenants(id) on delete cascade,
  position integer not null check (position >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object' and data->>'id' = id and data->>'tenantId' = tenant_id)
);

create table if not exists public.akt_mm_staff (
  id text primary key,
  tenant_id text not null references public.akt_mm_tenants(id) on delete cascade,
  position integer not null check (position >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object' and data->>'id' = id and data->>'tenantId' = tenant_id)
);

create table if not exists public.akt_mm_customers (
  id text primary key,
  tenant_id text not null references public.akt_mm_tenants(id) on delete cascade,
  position integer not null check (position >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object' and data->>'id' = id and data->>'tenantId' = tenant_id)
);

create table if not exists public.akt_mm_credit_transactions (
  id text primary key,
  tenant_id text not null references public.akt_mm_tenants(id) on delete cascade,
  position integer not null check (position >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object' and data->>'id' = id and data->>'tenantId' = tenant_id)
);

create table if not exists public.akt_mm_item_ledger (
  id text primary key,
  tenant_id text not null references public.akt_mm_tenants(id) on delete cascade,
  position integer not null check (position >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object' and data->>'id' = id and data->>'tenantId' = tenant_id)
);

create table if not exists public.akt_mm_inventory_approval_requests (
  id text primary key,
  tenant_id text not null references public.akt_mm_tenants(id) on delete cascade,
  position integer not null check (position >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object' and data->>'id' = id and data->>'tenantId' = tenant_id)
);

create table if not exists public.akt_mm_expenses (
  id text primary key,
  tenant_id text not null references public.akt_mm_tenants(id) on delete cascade,
  position integer not null check (position >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object' and data->>'id' = id and data->>'tenantId' = tenant_id)
);

create table if not exists public.akt_mm_held_tickets (
  id text primary key,
  tenant_id text not null references public.akt_mm_tenants(id) on delete cascade,
  position integer not null check (position >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object' and data->>'id' = id and data->>'tenantId' = tenant_id)
);

create table if not exists public.akt_mm_admin_audit_logs (
  id text primary key,
  tenant_id text,
  position integer not null check (position >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object' and data->>'id' = id and nullif(data->>'tenantId', '') is not distinct from tenant_id)
);

create table if not exists public.akt_mm_rental_invoices (
  id text primary key,
  tenant_id text not null,
  position integer not null check (position >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object' and data->>'id' = id and data->>'tenantId' = tenant_id)
);

create table if not exists public.akt_mm_locations (
  id text primary key,
  tenant_id text not null references public.akt_mm_tenants(id) on delete cascade,
  position integer not null check (position >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object' and data->>'id' = id and data->>'tenantId' = tenant_id)
);

create table if not exists public.akt_mm_pricing_rules (
  id text primary key,
  tenant_id text not null references public.akt_mm_tenants(id) on delete cascade,
  position integer not null check (position >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object' and data->>'id' = id and data->>'tenantId' = tenant_id)
);

create table if not exists public.akt_mm_plan_definitions (
  tier text primary key,
  position integer not null check (position >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object' and data->>'tier' = tier)
);

create table if not exists public.akt_mm_refund_receipts (
  tenant_id text not null references public.akt_mm_tenants(id) on delete cascade,
  request_id text not null check (length(request_id) between 1 and 200),
  order_id text not null,
  request_fingerprint text not null,
  response_order jsonb not null check (jsonb_typeof(response_order) = 'object'),
  refund_amount_mmk numeric(18,2) not null check (refund_amount_mmk >= 0),
  created_at timestamptz not null,
  primary key (tenant_id, request_id)
);

create table if not exists public.akt_mm_platform_config (
  id text primary key check (id = 'primary'),
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  updated_at timestamptz not null default now()
);

create index if not exists akt_mm_locations_tenant_position_idx on public.akt_mm_locations (tenant_id, position);
create index if not exists akt_mm_pricing_rules_tenant_position_idx on public.akt_mm_pricing_rules (tenant_id, position);
create index if not exists akt_mm_products_tenant_position_idx on public.akt_mm_products (tenant_id, position);
create index if not exists akt_mm_orders_tenant_position_idx on public.akt_mm_orders (tenant_id, position);
create index if not exists akt_mm_tables_tenant_position_idx on public.akt_mm_tables (tenant_id, position);
create index if not exists akt_mm_shifts_tenant_position_idx on public.akt_mm_shifts (tenant_id, position);
create index if not exists akt_mm_staff_tenant_position_idx on public.akt_mm_staff (tenant_id, position);
create index if not exists akt_mm_customers_tenant_position_idx on public.akt_mm_customers (tenant_id, position);
create index if not exists akt_mm_credit_transactions_tenant_position_idx on public.akt_mm_credit_transactions (tenant_id, position);
create index if not exists akt_mm_item_ledger_tenant_position_idx on public.akt_mm_item_ledger (tenant_id, position);
create index if not exists akt_mm_inventory_approval_tenant_position_idx on public.akt_mm_inventory_approval_requests (tenant_id, position);
create index if not exists akt_mm_expenses_tenant_position_idx on public.akt_mm_expenses (tenant_id, position);
create index if not exists akt_mm_held_tickets_tenant_position_idx on public.akt_mm_held_tickets (tenant_id, position);

-- RLS is enabled on every exposed application table. Only the server's service key
-- can read/write them; browser anon/authenticated roles have no table grants.
do $rls$
declare
  table_name text;
begin
  foreach table_name in array array[
    'akt_mm_schema_migrations',
    'akt_mm_database_meta',
    'akt_mm_tenants',
    'akt_mm_products',
    'akt_mm_orders',
    'akt_mm_tables',
    'akt_mm_shifts',
    'akt_mm_staff',
    'akt_mm_customers',
    'akt_mm_credit_transactions',
    'akt_mm_item_ledger',
    'akt_mm_inventory_approval_requests',
    'akt_mm_expenses',
    'akt_mm_held_tickets',
    'akt_mm_admin_audit_logs',
    'akt_mm_rental_invoices',
    'akt_mm_platform_config',
    'akt_mm_locations',
    'akt_mm_pricing_rules',
    'akt_mm_plan_definitions',
    'akt_mm_refund_receipts'
  ]
  loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('revoke all on table public.%I from public, anon, authenticated', table_name);
    execute format('grant select, insert, update, delete on table public.%I to service_role', table_name);
  end loop;
end
$rls$;

grant usage on schema public to service_role;

-- Whitelisted collection synchronizer. Dynamic SQL only accepts table names
-- explicitly listed here; every payload row is validated before it is written.
create or replace function public.akt_mm_sync_collection(
  p_table_name text,
  p_rows jsonb,
  p_prune_missing boolean default true
)
returns void
language plpgsql
security invoker
set search_path = ''
as $function$
begin
  if p_table_name not in (
    'akt_mm_tenants',
    'akt_mm_products',
    'akt_mm_orders',
    'akt_mm_tables',
    'akt_mm_shifts',
    'akt_mm_staff',
    'akt_mm_customers',
    'akt_mm_credit_transactions',
    'akt_mm_item_ledger',
    'akt_mm_inventory_approval_requests',
    'akt_mm_expenses',
    'akt_mm_held_tickets',
    'akt_mm_admin_audit_logs',
    'akt_mm_rental_invoices',
    'akt_mm_locations',
    'akt_mm_pricing_rules'
  ) then
    raise exception 'Unsupported Akt_MM collection: %', p_table_name using errcode = '22023';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Collection % must be a JSON array', p_table_name using errcode = '22023';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_rows) as row_data(item)
    where jsonb_typeof(row_data.item) is distinct from 'object'
       or coalesce(row_data.item->>'id', '') = ''
  ) then
    raise exception 'Collection % contains a row without an id', p_table_name using errcode = '22023';
  end if;

  execute format(
    'insert into public.%I (id, tenant_id, position, data)
     select item->>''id'',
            nullif(item->>''tenantId'', ''''),
            (ordinality - 1)::integer,
            item
     from jsonb_array_elements($1) with ordinality as source(item, ordinality)
     on conflict (id) do update
       set tenant_id = excluded.tenant_id,
           position = excluded.position,
           data = excluded.data',
    p_table_name
  ) using p_rows;

  if p_prune_missing then
    execute format(
      'delete from public.%I as target
       where not exists (
         select 1
         from jsonb_array_elements($1) as source(item)
         where source.item->>''id'' = target.id
       )',
      p_table_name
    ) using p_rows;
  end if;
end;
$function$;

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
    'locations', coalesce((select jsonb_agg(data order by position) from public.akt_mm_locations), '[]'::jsonb),
    'pricingRules', coalesce((select jsonb_agg(data order by position) from public.akt_mm_pricing_rules), '[]'::jsonb),
    'planDefinitions', coalesce((select jsonb_agg(data order by position) from public.akt_mm_plan_definitions), '[]'::jsonb),
    'refundIdempotencyRecords', coalesce((select jsonb_agg(jsonb_build_object(
      'tenantId', tenant_id, 'requestId', request_id, 'orderId', order_id,
      'requestFingerprint', request_fingerprint, 'responseOrder', response_order,
      'refundAmountMmk', refund_amount_mmk, 'createdAt', created_at
    ) order by created_at, tenant_id, request_id) from public.akt_mm_refund_receipts), '[]'::jsonb),
    'platformConfig', coalesce((select data from public.akt_mm_platform_config where id = 'primary'), '{}'::jsonb)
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
    'rentalInvoices',
    'locations',
    'pricingRules',
    'planDefinitions',
    'refundIdempotencyRecords'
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
  perform public.akt_mm_sync_collection('akt_mm_locations', p_state->'locations', true);
  perform public.akt_mm_sync_collection('akt_mm_pricing_rules', p_state->'pricingRules', true);

  -- Parent pruning happens last, after all child rows have been removed or updated.
  delete from public.akt_mm_tenants as target
   where not exists (
     select 1
       from jsonb_array_elements(p_state->'tenants') as source(item)
      where source.item->>'id' = target.id
   );

  if exists (
    select 1 from jsonb_array_elements(p_state->'planDefinitions') as src(item)
    where jsonb_typeof(item) is distinct from 'object'
       or coalesce(item->>'tier', '') = ''
  ) then
    raise exception 'Akt_MM planDefinitions contains an invalid row' using errcode = '22023';
  end if;
  if exists (
    select item->>'tier' from jsonb_array_elements(p_state->'planDefinitions') as src(item)
    group by item->>'tier' having count(*) > 1
  ) then
    raise exception 'Akt_MM planDefinitions contains duplicate tiers' using errcode = '22023';
  end if;
  insert into public.akt_mm_plan_definitions (tier, position, data)
  select item->>'tier', (ordinality - 1)::integer, item
  from jsonb_array_elements(p_state->'planDefinitions') with ordinality as src(item, ordinality)
  on conflict (tier) do update set position = excluded.position, data = excluded.data;
  delete from public.akt_mm_plan_definitions target
  where not exists (select 1 from jsonb_array_elements(p_state->'planDefinitions') src(item) where src.item->>'tier' = target.tier);

  if exists (
    select 1 from jsonb_array_elements(p_state->'refundIdempotencyRecords') as src(item)
    where jsonb_typeof(item) is distinct from 'object'
       or coalesce(item->>'tenantId', '') = ''
       or coalesce(item->>'requestId', '') = ''
       or coalesce(item->>'orderId', '') = ''
       or coalesce(item->>'requestFingerprint', '') = ''
       or jsonb_typeof(item->'responseOrder') is distinct from 'object'
       or coalesce(item->>'createdAt', '') = ''
       or coalesce(item->>'refundAmountMmk', '') !~ '^[0-9]+(\\.[0-9]{1,2})?
  values ('primary', p_state->'platformConfig', now())
  on conflict (id) do update
    set data = excluded.data,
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

-- No browser role can execute the RPCs or access the underlying rows.
revoke all on function public.akt_mm_sync_collection(text, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.akt_mm_load_state() from public, anon, authenticated;
revoke all on function public.akt_mm_save_state(jsonb, bigint) from public, anon, authenticated;

grant execute on function public.akt_mm_sync_collection(text, jsonb, boolean) to service_role;
grant execute on function public.akt_mm_load_state() to service_role;
grant execute on function public.akt_mm_save_state(jsonb, bigint) to service_role;

insert into public.akt_mm_schema_migrations (version)
values ('202612150001')
on conflict (version) do nothing;

commit;

  ) then
    raise exception 'Akt_MM refundIdempotencyRecords contains an invalid row' using errcode = '22023';
  end if;
  if exists (
    select item->>'tenantId', item->>'requestId'
    from jsonb_array_elements(p_state->'refundIdempotencyRecords') as src(item)
    group by item->>'tenantId', item->>'requestId' having count(*) > 1
  ) then
    raise exception 'Akt_MM refundIdempotencyRecords contains duplicate tenant/request ids' using errcode = '22023';
  end if;
  if exists (
    select 1
    from public.akt_mm_refund_receipts existing
    join jsonb_array_elements(p_state->'refundIdempotencyRecords') as src(item)
      on src.item->>'tenantId' = existing.tenant_id
     and src.item->>'requestId' = existing.request_id
    where existing.request_fingerprint is distinct from src.item->>'requestFingerprint'
  ) then
    raise exception 'AKT_MM_REFUND_IDEMPOTENCY_CONFLICT: request id already belongs to a different payload'
      using errcode = '23505';
  end if;
  insert into public.akt_mm_refund_receipts
    (tenant_id, request_id, order_id, request_fingerprint, response_order, refund_amount_mmk, created_at)
  select item->>'tenantId', item->>'requestId', item->>'orderId',
         item->>'requestFingerprint', item->'responseOrder',
         (item->>'refundAmountMmk')::numeric(18,2), (item->>'createdAt')::timestamptz
  from jsonb_array_elements(p_state->'refundIdempotencyRecords') as src(item)
  on conflict (tenant_id, request_id) do update
    set order_id = excluded.order_id, request_fingerprint = excluded.request_fingerprint,
        response_order = excluded.response_order, refund_amount_mmk = excluded.refund_amount_mmk,
        created_at = excluded.created_at;
  delete from public.akt_mm_refund_receipts target
  where not exists (
    select 1 from jsonb_array_elements(p_state->'refundIdempotencyRecords') src(item)
    where src.item->>'tenantId' = target.tenant_id and src.item->>'requestId' = target.request_id
  );

  insert into public.akt_mm_platform_config (id, data, updated_at)
  values ('primary', p_state->'platformConfig', now())
  on conflict (id) do update
    set data = excluded.data,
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

-- No browser role can execute the RPCs or access the underlying rows.
revoke all on function public.akt_mm_sync_collection(text, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.akt_mm_load_state() from public, anon, authenticated;
revoke all on function public.akt_mm_save_state(jsonb, bigint) from public, anon, authenticated;

grant execute on function public.akt_mm_sync_collection(text, jsonb, boolean) to service_role;
grant execute on function public.akt_mm_load_state() to service_role;
grant execute on function public.akt_mm_save_state(jsonb, bigint) to service_role;

insert into public.akt_mm_schema_migrations (version)
values ('202612140001')
on conflict (version) do nothing;

commit;
