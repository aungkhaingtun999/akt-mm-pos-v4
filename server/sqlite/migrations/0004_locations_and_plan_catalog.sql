-- Akt_MM SQLite extension: tenant branch locations and global plan catalog
-- Migration: 0004_locations_and_plan_catalog
-- Plan catalog is platform-global; locations are tenant-scoped.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS branch_locations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  address TEXT,
  phone TEXT,
  is_active INTEGER NOT NULL CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS branch_locations_tenant_active_idx
  ON branch_locations(tenant_id, is_active, name);

-- This is the platform's shared catalog, not tenant-owned subscription state.
-- Tenant assignments remain on tenants.plan_tier.
CREATE TABLE IF NOT EXISTS platform_plan_definitions (
  tier TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  target_audience TEXT NOT NULL,
  monthly_fee_minor INTEGER NOT NULL CHECK (monthly_fee_minor >= 0),
  max_products INTEGER NOT NULL CHECK (max_products >= 0),
  max_staff INTEGER NOT NULL CHECK (max_staff >= 0),
  max_locations INTEGER NOT NULL CHECK (max_locations >= 0),
  offline_sync INTEGER NOT NULL CHECK (offline_sync IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
) STRICT;
