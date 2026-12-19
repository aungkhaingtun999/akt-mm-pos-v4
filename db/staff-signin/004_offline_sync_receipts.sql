-- DRAFT ONLY — do not apply to Neon, Supabase, Render, or production.
-- Authoritative offline Staff Sign-In reservation receipt schema.
-- The application must verify Ed25519 signatures before calling the repository.
-- This schema does not create or activate StaffMember rows.

CREATE TABLE IF NOT EXISTS public.staff_signin_authoritative_leases (
  lease_id text PRIMARY KEY,
  tenant_id text NOT NULL CHECK (length(btrim(tenant_id)) BETWEEN 1 AND 256),
  device_id text NOT NULL CHECK (length(btrim(device_id)) BETWEEN 1 AND 256),
  device_public_key_fingerprint char(64) NOT NULL
    CHECK (device_public_key_fingerprint ~ '^[a-f0-9]{64}$'),
  serial_start integer NOT NULL CHECK (serial_start BETWEEN 1 AND 99999),
  serial_end integer NOT NULL CHECK (serial_end BETWEEN serial_start AND 99999),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > issued_at),
  signed_lease_sha256 char(64) NOT NULL CHECK (signed_lease_sha256 ~ '^[a-f0-9]{64}$'),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT transaction_timestamp()
);

CREATE INDEX IF NOT EXISTS staff_signin_authoritative_leases_device_idx
  ON public.staff_signin_authoritative_leases (tenant_id, device_id, issued_at DESC);

-- One shared serial namespace for every Sign-In ID serial.
-- IMPORTANT: issuing an offline lease MUST pre-claim EVERY serial in its
-- range as claim_kind='offline_lease' in the same transaction that inserts
-- the lease row. Online allocation must use this table too, so it cannot
-- consume a serial already promised to an offline device. On successful sync,
-- the exact lease claim is atomically converted to offline_reservation.
-- Never delete/release a serial claim, including unused or revoked lease slots.
CREATE TABLE IF NOT EXISTS public.staff_signin_global_serial_claims (
  serial_number integer PRIMARY KEY CHECK (serial_number BETWEEN 1 AND 99999),
  claim_kind text NOT NULL CHECK (claim_kind IN ('online_staff', 'offline_lease', 'offline_reservation')),
  claim_ref text NOT NULL UNIQUE CHECK (length(btrim(claim_ref)) BETWEEN 1 AND 256),
  tenant_id text NOT NULL CHECK (length(btrim(tenant_id)) BETWEEN 1 AND 256),
  created_at timestamptz NOT NULL DEFAULT transaction_timestamp()
);

CREATE TABLE IF NOT EXISTS public.staff_signin_offline_sync_receipts (
  receipt_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id text NOT NULL CHECK (length(btrim(tenant_id)) BETWEEN 1 AND 256),
  device_id text NOT NULL CHECK (length(btrim(device_id)) BETWEEN 1 AND 256),
  request_id text NOT NULL CHECK (length(btrim(request_id)) BETWEEN 1 AND 256),
  reservation_id text NOT NULL UNIQUE CHECK (length(btrim(reservation_id)) BETWEEN 1 AND 256),
  lease_id text NOT NULL REFERENCES public.staff_signin_authoritative_leases(lease_id),
  device_public_key_fingerprint char(64) NOT NULL
    CHECK (device_public_key_fingerprint ~ '^[a-f0-9]{64}$'),
  serial_number integer NOT NULL UNIQUE CHECK (serial_number BETWEEN 1 AND 99999)
    REFERENCES public.staff_signin_global_serial_claims(serial_number),
  local_staff_ref text NOT NULL CHECK (length(btrim(local_staff_ref)) BETWEEN 1 AND 256),
  payload_ciphertext text NOT NULL
    CHECK (
      length(payload_ciphertext) BETWEEN 32 AND 65536
      AND payload_ciphertext ~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$'
    ),
  payload_sha256 char(64) NOT NULL CHECK (payload_sha256 ~ '^[a-f0-9]{64}$'),
  device_proof_signature text NOT NULL CHECK (length(btrim(device_proof_signature)) BETWEEN 1 AND 2048),
  device_created_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  receipt_status text NOT NULL DEFAULT 'accepted_for_review'
    CHECK (receipt_status = 'accepted_for_review'),
  CONSTRAINT staff_signin_receipt_request_uq UNIQUE (tenant_id, device_id, request_id),
  CONSTRAINT staff_signin_receipt_tenant_staff_uq UNIQUE (tenant_id, local_staff_ref)
);

CREATE INDEX IF NOT EXISTS staff_signin_offline_receipts_lease_idx
  ON public.staff_signin_offline_sync_receipts (lease_id, received_at);

-- Receipts are immutable evidence. Review/activation state belongs in a
-- separate, permissioned workflow table; never UPDATE a receipt in place.
CREATE OR REPLACE FUNCTION public.reject_staff_signin_receipt_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'staff Sign-In offline receipts are immutable';
END;
$$;

DROP TRIGGER IF EXISTS staff_signin_receipt_immutable
  ON public.staff_signin_offline_sync_receipts;

CREATE TRIGGER staff_signin_receipt_immutable
BEFORE UPDATE OR DELETE ON public.staff_signin_offline_sync_receipts
FOR EACH ROW EXECUTE FUNCTION public.reject_staff_signin_receipt_mutation();

-- Do not grant table writes to application roles here. Add least-privilege
-- grants only after the actual deployment roles and repository service are
-- reviewed. The future repository must be the sole controlled write path.
REVOKE UPDATE, DELETE, TRUNCATE ON public.staff_signin_authoritative_leases
  FROM PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON public.staff_signin_offline_sync_receipts
  FROM PUBLIC;

-- REQUIRED repository transaction (not implemented by this DDL):
-- LEASE ISSUANCE TRANSACTION (not implemented by this DDL):
-- A. Insert the lease row.
-- B. Insert one global_serial_claims row for EVERY integer in the lease range:
--    claim_kind='offline_lease', claim_ref='lease:' || lease_id || ':' || serial.
-- C. Commit lease + all range claims atomically. Any conflict aborts the lease.
-- D. Online allocator must INSERT into this same table; it cannot allocate a
--    serial reserved by an outstanding offline lease.
--
-- OFFLINE REPOSITORY TRANSACTION:
-- 1. SELECT the lease row FOR UPDATE; verify tenant/device/fingerprint,
--    exact signed range/digest, expiry and revoked_at.
-- 2. Compare any existing (tenant_id, device_id, request_id) row against
--    every immutable request field. Exact match => return its receipt_id;
--    any mismatch => quarantine REQUEST_ID_CONFLICT.
-- 3. Convert exactly one pre-reserved serial claim:
--    UPDATE global_serial_claims SET claim_kind='offline_reservation',
--    claim_ref='offline:' || reservation_id WHERE serial_number = requested
--    AND claim_kind='offline_lease'
--    AND claim_ref='lease:' || lease_id || ':' || requested
--    AND tenant_id matches. Require exactly one returned row.
-- 4. Insert immutable receipt. Both the claim conversion and receipt insert
--    commit atomically. Unique constraints arbitrate request, reservation,
--    global serial and tenant/local_staff_ref races.
-- 5. On conflict, ROLLBACK then classify from fresh reads. Never reassign.
-- 6. Do not create StaffMember, set passwords, generate final Sign-In ID,
--    or activate an account.
