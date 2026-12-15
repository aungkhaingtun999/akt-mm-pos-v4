-- Integration contract for migrations 202612140001 + 202612150001.
-- Run only in a disposable PostgreSQL 17 database.
begin;
set local role service_role;

do $test$
declare
  v_state jsonb;
  v_loaded jsonb;
  v_legacy jsonb;
  v_conflict jsonb;
  v_result jsonb;
  v_conflict_seen boolean := false;
begin
  v_state := jsonb_build_object(
    'tenants', jsonb_build_array(jsonb_build_object('id','tenant_test','name','Integration Tenant')),
    'products', '[]'::jsonb,
    'orders', jsonb_build_array(jsonb_build_object('id','order_test','tenantId','tenant_test','status','paid')),
    'tables', '[]'::jsonb,
    'shifts', '[]'::jsonb,
    'staff', '[]'::jsonb,
    'customers', '[]'::jsonb,
    'creditTransactions', '[]'::jsonb,
    'itemLedger', '[]'::jsonb,
    'inventoryApprovalRequests', '[]'::jsonb,
    'expenses', '[]'::jsonb,
    'heldTickets', '[]'::jsonb,
    'adminAuditLogs', '[]'::jsonb,
    'rentalInvoices', '[]'::jsonb,
    'locations', jsonb_build_array(jsonb_build_object('id','loc_test','tenantId','tenant_test','name','Main','code','MAIN','isActive',true,'createdAt','2026-12-15T00:00:00Z')),
    'pricingRules', jsonb_build_array(jsonb_build_object('id','rule_test','tenantId','tenant_test','productId','p1','variantId','v1','kind','retail','version',1,'status','approved')),
    'planDefinitions', jsonb_build_array(jsonb_build_object('tier','integration','name','Integration Plan','monthlyFeeMmk',0)),
    'refundIdempotencyRecords', jsonb_build_array(jsonb_build_object(
      'tenantId','tenant_test','orderId','order_test','requestId','00000000-0000-4000-8000-000000000001',
      'requestFingerprint','fingerprint-one','responseOrder',jsonb_build_object('id','order_test','tenantId','tenant_test'),
      'refundAmountMmk',100,'createdAt','2026-12-15T00:00:00Z'
    )),
    'platformConfig', '{}'::jsonb,
    'appSettings', jsonb_build_object('appName','Akt_MM_INTEGRATION')
  );

  v_result := public.akt_mm_save_state(v_state, 0);
  if (v_result->>'revision')::bigint <> 1 then
    raise exception 'Expected first state revision 1, got %', v_result;
  end if;

  v_loaded := public.akt_mm_load_state();
  if v_loaded->'state'->'locations'->0->>'id' <> 'loc_test'
     or v_loaded->'state'->'pricingRules'->0->>'id' <> 'rule_test'
     or v_loaded->'state'->'planDefinitions'->0->>'tier' <> 'integration'
     or v_loaded->'state'->'refundIdempotencyRecords'->0->>'requestId' <> '00000000-0000-4000-8000-000000000001' then
    raise exception 'Round-trip load did not return all four optional collections: %', v_loaded->'state';
  end if;

  -- Simulate an older app build that does not send the four optional keys.
  v_legacy := v_state - 'locations' - 'pricingRules' - 'planDefinitions' - 'refundIdempotencyRecords';
  v_result := public.akt_mm_save_state(v_legacy, 1);
  if (v_result->>'revision')::bigint <> 2 then
    raise exception 'Expected legacy save revision 2, got %', v_result;
  end if;
  v_loaded := public.akt_mm_load_state();
  if jsonb_array_length(v_loaded->'state'->'locations') <> 1
     or jsonb_array_length(v_loaded->'state'->'pricingRules') <> 1
     or jsonb_array_length(v_loaded->'state'->'planDefinitions') <> 1
     or jsonb_array_length(v_loaded->'state'->'refundIdempotencyRecords') <> 1 then
    raise exception 'Legacy client save pruned an optional collection: %', v_loaded->'state';
  end if;

  -- A reused refund request key with a different fingerprint must be rejected.
  v_conflict := jsonb_set(
    v_state,
    '{refundIdempotencyRecords,0,requestFingerprint}',
    '"fingerprint-two"'::jsonb
  );
  begin
    perform public.akt_mm_save_state(v_conflict, 2);
  exception when unique_violation then
    v_conflict_seen := true;
  end;
  if not v_conflict_seen then
    raise exception 'Refund request key reuse with a different fingerprint was not rejected';
  end if;

  if to_regclass('public.akt_mm_orders_tenant_checkout_request_uidx') is null then
    raise exception 'Existing checkout request unique index is missing';
  end if;

  if not (select relrowsecurity from pg_class where oid='public.akt_mm_locations'::regclass)
     or not (select relrowsecurity from pg_class where oid='public.akt_mm_pricing_rules'::regclass)
     or not (select relrowsecurity from pg_class where oid='public.akt_mm_plan_definitions'::regclass)
     or not (select relrowsecurity from pg_class where oid='public.akt_mm_refund_receipts'::regclass) then
    raise exception 'RLS is not enabled on all new tables';
  end if;

  if has_table_privilege('anon','public.akt_mm_refund_receipts','SELECT')
     or has_table_privilege('authenticated','public.akt_mm_refund_receipts','SELECT')
     or not has_table_privilege('service_role','public.akt_mm_refund_receipts','SELECT') then
    raise exception 'Refund receipt table privileges do not match the server-only contract';
  end if;
end
$test$;

rollback;
