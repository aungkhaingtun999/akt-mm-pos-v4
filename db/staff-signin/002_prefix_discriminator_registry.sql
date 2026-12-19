-- Staff Sign-In ID phonetic-prefix review and discriminator registry.
-- DRAFT ONLY: do not apply to any database without explicit approval.

CREATE TABLE IF NOT EXISTS staff_signin_prefix_reviews (
  phonetic_prefix text PRIMARY KEY
    CHECK (phonetic_prefix ~ '^[A-Z]{3}$'),
  review_status text NOT NULL
    CHECK (review_status IN ('approved', 'rejected')),
  reviewed_by text NOT NULL CHECK (length(btrim(reviewed_by)) BETWEEN 1 AND 256),
  reviewed_at timestamptz NOT NULL,
  review_note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS staff_signin_discriminator_assignments (
  phonetic_prefix text NOT NULL
    REFERENCES staff_signin_prefix_reviews (phonetic_prefix),
  discriminator char(1) NOT NULL
    CHECK (discriminator BETWEEN 'A' AND 'Z'),
  tenant_id text NOT NULL CHECK (length(btrim(tenant_id)) BETWEEN 1 AND 256),
  staff_id text NOT NULL CHECK (length(btrim(staff_id)) BETWEEN 1 AND 256),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (phonetic_prefix, discriminator),
  UNIQUE (tenant_id, staff_id)
);

CREATE INDEX IF NOT EXISTS staff_signin_discriminator_tenant_idx
  ON staff_signin_discriminator_assignments (tenant_id, phonetic_prefix);

-- Idempotent and concurrency-safe allocation.
-- Lock order is always staff identity first, then phonetic prefix.
-- A-Z are never recycled, even if a staff record is later deactivated.
CREATE OR REPLACE FUNCTION reserve_staff_signin_discriminator(
  p_phonetic_prefix text,
  p_tenant_id text,
  p_staff_id text
)
RETURNS TABLE (
  assigned_prefix text,
  assigned_discriminator text,
  was_existing boolean
)
LANGUAGE plpgsql
AS $$
DECLARE
  v_prefix text := upper(btrim(p_phonetic_prefix));
  v_tenant text := btrim(p_tenant_id);
  v_staff text := btrim(p_staff_id);
  v_existing staff_signin_discriminator_assignments%ROWTYPE;
  v_letter text;
  v_inserted integer;
BEGIN
  IF v_prefix IS NULL OR v_prefix !~ '^[A-Z]{3}$' THEN
    RAISE EXCEPTION 'invalid phonetic prefix' USING ERRCODE = '22023';
  END IF;
  IF v_tenant IS NULL OR v_tenant = '' OR length(v_tenant) > 256
     OR v_staff IS NULL OR v_staff = '' OR length(v_staff) > 256 THEN
    RAISE EXCEPTION 'tenant_id and staff_id are required' USING ERRCODE = '22023';
  END IF;

  -- Serialize retries for the same staff identity even if a caller supplies
  -- a different prefix on a later request.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('staff-signin-staff:' || v_tenant || ':' || v_staff, 0)
  );
  -- Serialize allocation of A-Z within this phonetic-prefix group.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('staff-signin-prefix:' || v_prefix, 0)
  );

  SELECT *
    INTO v_existing
    FROM staff_signin_discriminator_assignments
   WHERE tenant_id = v_tenant AND staff_id = v_staff;

  IF FOUND THEN
    IF v_existing.phonetic_prefix <> v_prefix THEN
      RAISE EXCEPTION 'staff discriminator already bound to another prefix'
        USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_existing.phonetic_prefix::text,
                        v_existing.discriminator::text,
                        true;
    RETURN;
  END IF;

  PERFORM 1
    FROM staff_signin_prefix_reviews
   WHERE phonetic_prefix = v_prefix
     AND review_status = 'approved';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'phonetic prefix has not been approved'
      USING ERRCODE = '22023';
  END IF;

  FOR v_letter IN
    SELECT chr(code_point)
      FROM generate_series(ascii('A'), ascii('Z')) AS letters(code_point)
  LOOP
    INSERT INTO staff_signin_discriminator_assignments (
      phonetic_prefix, discriminator, tenant_id, staff_id
    )
    VALUES (v_prefix, v_letter, v_tenant, v_staff)
    ON CONFLICT DO NOTHING;

    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    IF v_inserted = 1 THEN
      RETURN QUERY SELECT v_prefix, v_letter, false;
      RETURN;
    END IF;
  END LOOP;

  RAISE EXCEPTION 'all 26 discriminators exhausted for prefix %', v_prefix
    USING ERRCODE = '54000';
END;
$$;

COMMENT ON FUNCTION reserve_staff_signin_discriminator(text, text, text) IS
  'Allocates a permanent A-Z discriminator for an approved phonetic prefix. Draft; not deployed.';
