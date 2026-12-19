-- Staff Sign-In offline lease cursor (SQLite draft, 2026-12-19)
-- Apply only to an isolated local test database after review.
-- Serial numbers are consumed atomically and never recycled.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS staff_signin_offline_leases (
  lease_id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  device_public_key_fingerprint TEXT NOT NULL
    CHECK (length(device_public_key_fingerprint) = 64),
  signed_envelope_json TEXT NOT NULL,
  serial_start INTEGER NOT NULL CHECK (serial_start BETWEEN 1 AND 99999),
  serial_end INTEGER NOT NULL CHECK (serial_end BETWEEN serial_start AND 99999),
  next_serial INTEGER NOT NULL,
  issued_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL CHECK (expires_at_ms > issued_at_ms),
  installed_at_ms INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'active'
    CHECK (state IN ('active', 'exhausted', 'revoked')),
  CHECK (next_serial BETWEEN serial_start AND serial_end + 1)
);

-- Refuse overlapping lease ranges even if a server-side allocator regresses.
CREATE TRIGGER IF NOT EXISTS trg_staff_signin_offline_lease_no_overlap
BEFORE INSERT ON staff_signin_offline_leases
WHEN EXISTS (
  SELECT 1 FROM staff_signin_offline_leases existing
  WHERE NEW.serial_start <= existing.serial_end
    AND NEW.serial_end >= existing.serial_start
)
BEGIN
  SELECT RAISE(ABORT, 'staff Sign-In lease serial range overlaps an installed lease');
END;

CREATE INDEX IF NOT EXISTS idx_staff_signin_offline_leases_device
  ON staff_signin_offline_leases (tenant_id, device_id, state);

-- One row per stable device clock. A backwards wall-clock movement fails closed.
CREATE TABLE IF NOT EXISTS staff_signin_device_clock_guard (
  tenant_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  max_observed_at_ms INTEGER NOT NULL CHECK (max_observed_at_ms >= 0),
  PRIMARY KEY (tenant_id, device_id)
);

-- A reservation is permanent even while staff creation is waiting to sync.
-- The request key is unique per tenant/device; serials are unique per lease.
CREATE TABLE IF NOT EXISTS staff_signin_offline_reservations (
  reservation_id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  lease_id TEXT NOT NULL REFERENCES staff_signin_offline_leases(lease_id),
  request_id TEXT NOT NULL,
  local_staff_ref TEXT NOT NULL,
  pending_staff_payload_ciphertext TEXT NOT NULL CHECK (length(pending_staff_payload_ciphertext) BETWEEN 48 AND 65536 AND substr(pending_staff_payload_ciphertext, 1, 3) = 'v1.'),
  serial_number INTEGER NOT NULL CHECK (serial_number BETWEEN 1 AND 99999),
  state TEXT NOT NULL DEFAULT 'pending_sync'
    CHECK (state IN ('pending_sync', 'synced', 'quarantined')),
  created_at_ms INTEGER NOT NULL,
  synced_at_ms INTEGER,
  quarantine_reason TEXT,
  UNIQUE (tenant_id, device_id, request_id),
  UNIQUE (lease_id, serial_number),
  UNIQUE (serial_number),
  UNIQUE (tenant_id, local_staff_ref),
  CHECK ((state = 'quarantined' AND quarantine_reason IS NOT NULL)
      OR (state <> 'quarantined' AND quarantine_reason IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_staff_signin_offline_reservations_sync
  ON staff_signin_offline_reservations (tenant_id, device_id, state, created_at_ms);

-- Do not delete or reset these tables to "free" serials. A backup restore can
-- roll the cursor backwards; secure anti-rollback requires a hardware-backed
-- monotonic counter or an online reconciliation checkpoint.
