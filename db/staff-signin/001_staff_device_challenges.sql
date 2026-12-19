-- Staff Sign-In ID device challenge persistence.
-- DRAFT ONLY: do not apply to Supabase, Neon, or production without review/approval.
CREATE TABLE IF NOT EXISTS staff_device_challenges (
  challenge_id uuid PRIMARY KEY,
  nonce text NOT NULL CHECK (nonce ~ '^[A-Za-z0-9_-]{32,128}$'),
  lease_id uuid NOT NULL,
  tenant_id text NOT NULL CHECK (length(btrim(tenant_id)) BETWEEN 1 AND 256),
  device_id text NOT NULL CHECK (length(btrim(device_id)) BETWEEN 1 AND 256),
  device_public_key_fingerprint text NOT NULL CHECK (device_public_key_fingerprint ~ '^[a-f0-9]{64} text NOT NULL CHECK (length(btrim(request_id)) BETWEEN 1 AND 256),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT staff_device_challenges_valid_window CHECK (expires_at > issued_at),
  CONSTRAINT staff_device_challenges_max_ttl CHECK (expires_at <= issued_at + interval '5 minutes'),
  CONSTRAINT staff_device_challenges_request_unique UNIQUE (tenant_id, device_id, request_id)
);

CREATE INDEX IF NOT EXISTS staff_device_challenges_expiry_idx
  ON staff_device_challenges (expires_at)
  WHERE consumed_at IS NULL;

COMMENT ON TABLE staff_device_challenges IS
  'Single-use device proof challenges for Staff Sign-In ID lease assignment. Draft schema; not yet deployed.';
),
  request_id text NOT NULL CHECK (length(btrim(request_id)) BETWEEN 1 AND 256),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT staff_device_challenges_valid_window CHECK (expires_at > issued_at),
  CONSTRAINT staff_device_challenges_max_ttl CHECK (expires_at <= issued_at + interval '5 minutes'),
  CONSTRAINT staff_device_challenges_request_unique UNIQUE (tenant_id, device_id, request_id)
);

CREATE INDEX IF NOT EXISTS staff_device_challenges_expiry_idx
  ON staff_device_challenges (expires_at)
  WHERE consumed_at IS NULL;

COMMENT ON TABLE staff_device_challenges IS
  'Single-use device proof challenges for Staff Sign-In ID lease assignment. Draft schema; not yet deployed.';
