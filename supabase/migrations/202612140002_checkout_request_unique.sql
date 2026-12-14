-- Enforce one checkout request key per tenant at the database boundary.
-- This does not replace the state revision CAS; it is a second integrity guard.
begin;

do $preflight$
begin
  if exists (
    select 1
      from public.akt_mm_orders
     where nullif(data->>'checkoutRequestId', '') is not null
     group by tenant_id, data->>'checkoutRequestId'
    having count(*) > 1
  ) then
    raise exception 'Duplicate checkoutRequestId values already exist in akt_mm_orders. Resolve duplicates before applying this migration.';
  end if;
end
$preflight$;

create unique index if not exists akt_mm_orders_tenant_checkout_request_uidx
  on public.akt_mm_orders (tenant_id, (data->>'checkoutRequestId'))
  where nullif(data->>'checkoutRequestId', '') is not null;

insert into public.akt_mm_schema_migrations (version)
values ('202612140002')
on conflict (version) do nothing;

commit;
