-- Akt_MM additive SQLite compatibility fields for lossless JSON migration
-- Migration: 0005_json_migration_compatibility
-- Schema-only. Does not migrate or mutate any customer JSON database.

ALTER TABLE tenants
  ADD COLUMN custom_max_products INTEGER
  CHECK (custom_max_products IS NULL OR custom_max_products >= 0);

ALTER TABLE tenants
  ADD COLUMN custom_max_staff INTEGER
  CHECK (custom_max_staff IS NULL OR custom_max_staff >= 0);

ALTER TABLE tenants
  ADD COLUMN feature_flags_json TEXT
  CHECK (
    feature_flags_json IS NULL OR
    (json_valid(feature_flags_json) AND json_type(feature_flags_json) = 'object')
  );

ALTER TABLE orders
  ADD COLUMN refunded_items_json TEXT NOT NULL DEFAULT '[]'
  CHECK (
    json_valid(refunded_items_json) AND
    json_type(refunded_items_json) = 'array'
  );
