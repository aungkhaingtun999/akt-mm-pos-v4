-- Staff device registry and key lifecycle (SQLite test-stage draft, 2026-12-19).
-- TEST-ONLY: do not apply to a live database. No server.ts routes use this schema.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS staff_devices (
  device_id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at_ms INTEGER NOT NULL CHECK (created_at_ms >= 0),
  revoked_at_ms INTEGER,
  UNIQUE (tenant_id, device_id),
  CHECK ((status = 'active' AND revoked_at_ms IS NULL)
      OR (status = 'revoked' AND revoked_at_ms IS NOT NULL))
) STRICT;

CREATE TABLE IF NOT EXISTS staff_device_keys (
  key_fingerprint TEXT PRIMARY KEY NOT NULL CHECK (length(key_fingerprint) = 64),
  tenant_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  key_version INTEGER NOT NULL CHECK (key_version >= 1),
  public_key_spki_base64 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
  created_at_ms INTEGER NOT NULL CHECK (created_at_ms >= 0),
  revoked_at_ms INTEGER,
  FOREIGN KEY (tenant_id, device_id)
    REFERENCES staff_devices (tenant_id, device_id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  UNIQUE (tenant_id, device_id, key_version),
  CHECK ((status = 'active' AND revoked_at_ms IS NULL)
      OR (status = 'revoked' AND revoked_at_ms IS NOT NULL))
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS staff_device_one_active_key
  ON staff_device_keys (tenant_id, device_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS staff_device_lifecycle_challenges (
  challenge_id TEXT PRIMARY KEY NOT NULL,
  nonce TEXT NOT NULL CHECK (length(nonce) BETWEEN 32 AND 128),
  tenant_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('register', 'rotate_old', 'rotate_new')),
  request_id TEXT NOT NULL,
  key_fingerprint TEXT NOT NULL CHECK (length(key_fingerprint) = 64),
  issued_at_ms INTEGER NOT NULL CHECK (issued_at_ms >= 0),
  expires_at_ms INTEGER NOT NULL CHECK (expires_at_ms > issued_at_ms),
  consumed_at_ms INTEGER,
  CHECK (expires_at_ms <= issued_at_ms + 300000),
  UNIQUE (tenant_id, device_id, operation, request_id, key_fingerprint)
) STRICT;

CREATE INDEX IF NOT EXISTS staff_device_lifecycle_challenge_pending
  ON staff_device_lifecycle_challenges (expires_at_ms)
  WHERE consumed_at_ms IS NULL;

CREATE TABLE IF NOT EXISTS staff_device_lifecycle_requests (
  tenant_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('register', 'rotate', 'revoke')),
  request_id TEXT NOT NULL,
  request_digest TEXT NOT NULL CHECK (length(request_digest) = 64),
  result_json TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL CHECK (created_at_ms >= 0),
  PRIMARY KEY (tenant_id, device_id, operation, request_id)
) STRICT;

CREATE TABLE IF NOT EXISTS staff_device_audit_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('register', 'rotate', 'revoke')),
  actor_staff_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 10 AND 500),
  old_key_fingerprint TEXT,
  new_key_fingerprint TEXT,
  created_at_ms INTEGER NOT NULL CHECK (created_at_ms >= 0)
) STRICT;

CREATE INDEX IF NOT EXISTS staff_device_audit_tenant_time
  ON staff_device_audit_events (tenant_id, created_at_ms DESC);

-- Device IDs, key fingerprints, and lifecycle history are never deleted.
CREATE TRIGGER IF NOT EXISTS staff_devices_no_delete
BEFORE DELETE ON staff_devices BEGIN
  SELECT RAISE(ABORT, 'staff device records are permanent; revoke instead of deleting');
END;
CREATE TRIGGER IF NOT EXISTS staff_device_keys_no_delete
BEFORE DELETE ON staff_device_keys BEGIN
  SELECT RAISE(ABORT, 'staff device key records are permanent; revoke instead of deleting');
END;
CREATE TRIGGER IF NOT EXISTS staff_device_audit_no_update
BEFORE UPDATE ON staff_device_audit_events BEGIN
  SELECT RAISE(ABORT, 'staff device audit events are immutable');
END;
CREATE TRIGGER IF NOT EXISTS staff_device_audit_no_delete
BEFORE DELETE ON staff_device_audit_events BEGIN
  SELECT RAISE(ABORT, 'staff device audit events are immutable');
END;
