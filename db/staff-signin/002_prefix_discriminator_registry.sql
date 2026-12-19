-- Staff Sign-In ID phonetic-prefix review and discriminator registry.
-- DRAFT ONLY: do not apply to any database without explicit approval.
-- All objects are schema-qualified; direct writes are revoked from PUBLIC.
-- Grant EXECUTE to a narrowly scoped application role only after role review.

CREATE TABLE IF NOT EXISTS public.staff_signin_phonetic_prefixes (
  phonetic_prefix text PRIMARY KEY
    CHECK (phonetic_prefix ~ '^[A-Z]{3}$'),
  created_at timestamptz NOT NULL DEFAULT transaction_timestamp()
);

CREATE TABLE IF NOT EXISTS public.staff_signin_prefix_review_events (
  review_event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  phonetic_prefix text NOT NULL
    REFERENCES public.staff_signin_phonetic_prefixes (phonetic_prefix),
  review_status text NOT NULL
    CHECK (review_status IN ('approved', 'rejected')),
  reviewed_by text NOT NULL
    CHECK (length(btrim(reviewed_by)) BETWEEN 1 AND 256),
  reviewed_at timestamptz NOT NULL,
  review_note text,
  created_at timestamptz NOT NULL DEFAULT transaction_timestamp()
);

CREATE INDEX IF NOT EXISTS staff_signin_prefix_review_latest_idx
  ON public.staff_signin_prefix_review_events
    (phonetic_prefix, reviewed_at DESC, review_event_id DESC);

CREATE TABLE IF NOT EXISTS public.staff_signin_discriminator_assignments (
  phonetic_prefix text NOT NULL
    REFERENCES public.staff_signin_phonetic_prefixes (phonetic_prefix),
  discriminator char(1) NOT NULL
    CHECK (discriminator BETWEEN 'A' AND 'Z'),
  tenant_id text NOT NULL CHECK (length(btrim(tenant_id)) BETWEEN 1 AND 256),
  staff_id text NOT NULL CHECK (length(btrim(staff_id)) BETWEEN 1 AND 256),
  assigned_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  PRIMARY KEY (phonetic_prefix, discriminator),
  UNIQUE (tenant_id, staff_id)
);

CREATE INDEX IF NOT EXISTS staff_signin_discriminator_tenant_idx
  ON public.staff_signin_discriminator_assignments (tenant_id, phonetic_prefix);

CREATE OR REPLACE FUNCTION public.reject_staff_signin_prefix_review_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'staff Sign-In prefix review events are append-only';
END;
$$;

DROP TRIGGER IF EXISTS staff_signin_prefix_review_immutable
  ON public.staff_signin_prefix_review_events;

CREATE TRIGGER staff_signin_prefix_review_immutable
BEFORE UPDATE OR DELETE ON public.staff_signin_prefix_review_events
FOR EACH ROW EXECUTE FUNCTION public.reject_staff_signin_prefix_review_mutation();

CREATE OR REPLACE FUNCTION public.record_staff_signin_prefix_review(
  p_phonetic_prefix text,
  p_review_status text,
  p_reviewed_by text,
  p_review_note text DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_prefix text := upper(btrim(p_phonetic_prefix));
  v_reviewer text := btrim(p_reviewed_by);
  v_event_id bigint;
BEGIN
  IF v_prefix IS NULL OR v_prefix !~ '^[A-Z]{3}$' THEN
    RAISE EXCEPTION 'invalid phonetic prefix' USING ERRCODE = '22023';
  END IF;
  IF p_review_status IS NULL OR p_review_status NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'invalid prefix review status' USING ERRCODE = '22023';
  END IF;
  IF v_reviewer IS NULL OR v_reviewer = '' OR length(v_reviewer) > 256 THEN
    RAISE EXCEPTION 'reviewer is required' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.staff_signin_phonetic_prefixes (phonetic_prefix)
  VALUES (v_prefix)
  ON CONFLICT DO NOTHING;

  -- Serialize review changes with allocations for this prefix.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('staff-signin-prefix:' || v_prefix, 0)
  );

  INSERT INTO public.staff_signin_prefix_review_events (
    phonetic_prefix, review_status, reviewed_by, reviewed_at, review_note
  )
  VALUES (v_prefix, p_review_status, v_reviewer, transaction_timestamp(), p_review_note)
  RETURNING review_event_id INTO v_event_id;

  RETURN v_event_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.reserve_staff_signin_discriminator(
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
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_prefix text := upper(btrim(p_phonetic_prefix));
  v_tenant text := btrim(p_tenant_id);
  v_staff text := btrim(p_staff_id);
  v_existing public.staff_signin_discriminator_assignments%ROWTYPE;
  v_letter text;
  v_inserted integer;
  v_latest_status text;
BEGIN
  IF v_prefix IS NULL OR v_prefix !~ '^[A-Z]{3}$' THEN
    RAISE EXCEPTION 'invalid phonetic prefix' USING ERRCODE = '22023';
  END IF;
  IF v_tenant IS NULL OR v_tenant = '' OR length(v_tenant) > 256
     OR v_staff IS NULL OR v_staff = '' OR length(v_staff) > 256 THEN
    RAISE EXCEPTION 'tenant_id and staff_id are required' USING ERRCODE = '22023';
  END IF;

  -- Lock order is always staff identity first, then prefix.
  -- This makes retries for one staff identity deterministic across prefixes.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('staff-signin-staff:' || v_tenant || ':' || v_staff, 0)
  );
  PERFORM pg_advisory_xact_lock(
    hashtextextended('staff-signin-prefix:' || v_prefix, 0)
  );

  SELECT *
    INTO v_existing
    FROM public.staff_signin_discriminator_assignments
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

  SELECT review_status
    INTO v_latest_status
    FROM public.staff_signin_prefix_review_events
   WHERE phonetic_prefix = v_prefix
   ORDER BY reviewed_at DESC, review_event_id DESC
   LIMIT 1;

  IF v_latest_status IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'phonetic prefix has not been approved'
      USING ERRCODE = '22023';
  END IF;

  FOR v_letter IN
    SELECT chr(code_point)
      FROM generate_series(ascii('A'), ascii('Z')) AS letters(code_point)
  LOOP
    INSERT INTO public.staff_signin_discriminator_assignments (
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

-- No direct mutation surface for untrusted/application roles. Explicitly
-- grant function execution to reviewed roles in a later deployment migration.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON public.staff_signin_phonetic_prefixes,
     public.staff_signin_prefix_review_events,
     public.staff_signin_discriminator_assignments
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_staff_signin_prefix_review(text, text, text, text)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reserve_staff_signin_discriminator(text, text, text)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reject_staff_signin_prefix_review_mutation()
  FROM PUBLIC;

COMMENT ON FUNCTION public.reserve_staff_signin_discriminator(text, text, text) IS
  'Allocates a permanent A-Z discriminator for an approved phonetic prefix. Draft; not deployed.';
