import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';
import crypto from 'crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { SupabaseStateStore } from './server/supabase-store.ts';
import { persistDatabaseCandidateAtomically, runStaffSignInMigrationExclusive } from './server/atomic-database-persistence.ts';
import { resolveStaffLoginCandidates } from './server/staff-signin-identity-resolver.ts';
import { createStaffSignInId } from './server/staff-signin-id.ts';
import { allocateStaffSignInId } from './server/staff-signin-id-allocator.ts';
import { createServer as createViteServer } from 'vite';
import { createInitialDatabase } from './server/seed.ts';
import { getOrderStatusMutationError } from './server/order-status-guard.ts';
import { resolveCheckoutReplay } from './server/checkout-idempotency.ts';
import { appendTenantSyncChange, readTenantSyncChanges } from './server/tenant-sync.ts';
import { resolveRefundUnitCostMmk } from './server/refund-cost.ts';
import { applyApprovedStockDelta, canReviewInventoryApproval, canSubmitInventoryApproval, getDirectCatalogMutationBlock, getInventoryApprovalReviewError, hasApprovalSnapshotConflict } from './server/inventory-approval-guard.ts';
import { validateVariantIdentityUniqueness } from './server/inventory-identity-guard.ts';
import { parsePositiveWholeRestockQuantity, resolveExistingCsvVariant, resolveExistingInventoryTarget } from './server/csv-import-identity.ts';
import { consumeFifoBatches, getUnexpiredBatchQuantity, receiveInventoryBatch, restoreBatchAllocations } from './server/inventory-batches.ts';
import {
  checkLoginLockout,
  clearFailedLogins,
  hashPassword,
  invalidateSubjectSessions,
  recordFailedLogin,
  revokeSessionToken,
  sanitizeDatabaseForUser,
  sanitizeStaff,
  signSessionToken,
  validatePasswordStrength,
  verifyPassword,
  verifySecretConstantTime,
  verifySessionToken,
} from './server/auth.ts';
import type {
  AdminAuditLog,
  AuthUser,
  BusinessMode,
  CartItem,
  CreditTransaction,
  Customer,
  ExpenseCategory,
  ExpenseRecord,
  HeldTicket,
  ItemLedgerEntry,
  ItemLedgerEntryType,
  InventoryApprovalRequest,
  InventoryBatch,
  InventoryBatchAllocation,
  KitchenStatus,
  OperatorRole,
  Order,
  OrderLineItem,
  OrderStatus,
  PaymentMethod,
  PlanTier,
  PlanDefinition,
  PlatformConfig,
  PosDatabase,
  Product,
  ProductModifierGroup,
  ProductVariant,
  PricingRule,
  RefundSettlementMethod,
  RefundIdempotencyRecord,
  RentalInvoice,
  RestaurantTable,
  StaffMember,
  StaffPermissions,
  ShiftSession,
  Tenant,
  TenantFeatureFlags,
  TenantStatus,
} from './src/types/pos.ts';
import { PLAN_CATALOG } from './src/types/pos.ts';
import { validatePricingRuleDraft, validatePricingRuleIdentity, validatePricingRuleVersion } from './server/pricing-rule-guard.ts';
import { calculatePriceFromRules } from './src/core/pricing-rules.ts';
import { minimumPriceForGrossMargin, roundMmk } from './src/core/pricing.ts';
import {
  createTotpProvisioningUri,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  parseTotpEncryptionKey,
  verifyRecoveryCode,
  verifyTotpCode,
} from './server/super-admin-2fa.ts';

const TEST_MODE = process.env.AKT_MM_POS_TEST_MODE === '1';
const PRODUCTION_DATA_DIR = path.resolve(process.cwd(), '.data');
const DATA_DIR = path.resolve(
  process.env.AKT_MM_POS_DATA_DIR?.trim() ||
    (TEST_MODE ? path.join(process.cwd(), '.data-mc10-test') : PRODUCTION_DATA_DIR),
);
const PORT = TEST_MODE ? Number(process.env.AKT_MM_POS_PORT?.trim() || '3301') : 3000;
const AUTO_BACKUP_ENABLED = !TEST_MODE;

if (TEST_MODE) {
  const relative = path.relative(PRODUCTION_DATA_DIR, DATA_DIR);
  const targetsProductionData = relative === '' ||
    (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
  if (targetsProductionData) {
    throw new Error('MC-10 safety guard: Test DATA_DIR must be outside production .data.');
  }
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
    throw new Error('MC-10 safety guard: Invalid test port.');
  }
}
const DB_FILE = path.join(DATA_DIR, 'kala-pos-db.json');
const APP_SETTINGS_FILE = path.join(DATA_DIR, 'app-settings.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const AUTO_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const AUTO_BACKUP_RETENTION = 30;

function getPlanCatalog(db: PosDatabase): Record<string, PlanDefinition> {
  // Keep built-in tiers available for legacy/partial catalogs while allowing persisted definitions to override them.
  const definitions = [...Object.values(PLAN_CATALOG), ...(Array.isArray(db.planDefinitions) ? db.planDefinitions : [])];
  return Object.fromEntries(definitions.map((plan) => [plan.tier, plan]));
}

function isPlanActive(plan: PlanDefinition | undefined): boolean {
  return Boolean(plan) && plan!.isActive !== false;
}

function ensureTenantLocations(db: PosDatabase, tenantId?: string): boolean {
  if (!Array.isArray(db.locations)) db.locations = [];
  let changed = false;
  for (const tenant of db.tenants.filter((item) => !tenantId || item.id === tenantId)) {
    if (db.locations.some((location) => location.tenantId === tenant.id && location.isActive)) continue;
    const id = tenant.stockLocationId || `sloc_${tenant.id.slice(-8).toUpperCase()}`;
    const main = db.locations.find((location) => location.id === id && location.tenantId === tenant.id);
    if (main) {
      if (!main.isActive) { main.isActive = true; changed = true; }
    } else {
      db.locations.push({
        id, tenantId: tenant.id, name: 'Main Branch', code: 'MAIN',
        isActive: true, createdAt: tenant.createdAt || new Date(0).toISOString(),
      });
      changed = true;
    }
  }
  return changed;
}

const SUPABASE_URL = process.env.SUPABASE_URL?.trim() || '';
const SUPABASE_SERVER_KEY =
  process.env.SUPABASE_SECRET_KEY?.trim() ||
  process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
  process.env.SUPABASE_KEY?.trim() ||
  '';
const SUPABASE_REQUIRED = !TEST_MODE && (process.env.AKT_MM_POS_SUPABASE_REQUIRED === '1' || (process.env.NODE_ENV === 'production' && process.env.AKT_MM_POS_SUPABASE_REQUIRED !== '0'));
const SUPABASE_BOOTSTRAP = process.env.AKT_MM_POS_SUPABASE_BOOTSTRAP?.trim().toLowerCase() || '';
const requestPersistenceContext = new AsyncLocalStorage<{ pending: Promise<number> | null }>();
let supabaseStore: SupabaseStateStore | null = null;
let supabasePersistenceFailure: string | null = null;

const FULL_PERMISSIONS: StaffPermissions = {
  viewCostPrice: true,
  applyDiscount: true,
  processRefund: true,
  manageCatalog: true,
  closeShift: true,
  editSettings: true,
};

function getEnvSuperAdminPassword(): string {
  return process.env.SUPER_ADMIN_PASSWORD?.trim() || '';
}

type SuperAdminChallengePurpose = 'enroll' | 'verify';
interface SuperAdminChallenge {
  id: string;
  name: string;
  purpose: SuperAdminChallengePurpose;
  secret?: string;
  createdAt: number;
  expiresAt: number;
  attempts: number;
}
const superAdminChallenges = new Map<string, SuperAdminChallenge>();
const superAdminEnrollmentReceipts = new Map<string, { name: string; expiresAt: number }>();
const SUPER_ADMIN_MFA_RATE_PREFIX = 'super-admin-mfa::';
const SUPER_ADMIN_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const SUPER_ADMIN_CHALLENGE_MAX_ATTEMPTS = 5;

function validateSuperAdminName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/\s+/g, ' ');
  if (name.length < 3 || name.length > 48 || /[<>\r\n]/.test(name)) return null;
  return name;
}

function readSuperAdminTotpEncryptionKey(): Buffer | null {
  try {
    return parseTotpEncryptionKey();
  } catch {
    return null;
  }
}

function createSuperAdminChallenge(
  name: string,
  purpose: SuperAdminChallengePurpose,
): SuperAdminChallenge {
  const now = Date.now();
  for (const [id, challenge] of superAdminChallenges) {
    if (challenge.expiresAt <= now) superAdminChallenges.delete(id);
  }
  while (superAdminChallenges.size >= 1000) {
    const oldest = superAdminChallenges.keys().next().value as string | undefined;
    if (!oldest) break;
    superAdminChallenges.delete(oldest);
  }
  const challenge: SuperAdminChallenge = {
    id: crypto.randomBytes(32).toString('base64url'),
    name,
    purpose,
    secret: purpose === 'enroll' ? generateTotpSecret() : undefined,
    createdAt: now,
    expiresAt: now + SUPER_ADMIN_CHALLENGE_TTL_MS,
    attempts: 0,
  };
  superAdminChallenges.set(challenge.id, challenge);
  return challenge;
}

function getSuperAdminChallenge(
  id: unknown,
  purpose: SuperAdminChallengePurpose,
): SuperAdminChallenge | null {
  if (typeof id !== 'string' || id.length < 32 || id.length > 128) return null;
  const challenge = superAdminChallenges.get(id);
  if (!challenge || challenge.purpose !== purpose || challenge.expiresAt <= Date.now()) {
    if (challenge) superAdminChallenges.delete(id);
    return null;
  }
  return challenge;
}

function failSuperAdminChallenge(challenge: SuperAdminChallenge): void {
  challenge.attempts += 1;
  if (challenge.attempts >= SUPER_ADMIN_CHALLENGE_MAX_ATTEMPTS) {
    superAdminChallenges.delete(challenge.id);
  }
}

function createSuperAdminUser(name: string): AuthUser {
  return {
    id: 'super_admin',
    role: 'super_admin',
    name,
    permissions: FULL_PERMISSIONS,
  };
}

function recordSuperAdminAudit(db: PosDatabase, action: string, detail: string, actorName?: string): void {
  db.adminAuditLogs.unshift({
    id: `aud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    actorName: actorName || 'Platform Super Admin',
    actorRole: 'super_admin',
    tenantName: 'Platform Global',
    action,
    detail,
    createdAt: new Date().toISOString(),
  });
  db.adminAuditLogs = db.adminAuditLogs.slice(0, 100);
}

function ensureDb(): PosDatabase {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_FILE)) {
    const initial = createInitialDatabase();
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2), 'utf-8');
    return initial;
  }
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<PosDatabase>;
    const seed = createInitialDatabase();

    // Migrate & strip any legacy plaintext PIN fields
    let dirty = !Array.isArray(parsed.inventoryApprovalRequests) || !Array.isArray(parsed.pricingRules) || !Array.isArray(parsed.refundIdempotencyRecords);
    const staff = (parsed.staff || seed.staff).map((member) => {
      const legacy = member as StaffMember & { pin?: string };
      const permissions = {
        ...member.permissions,
        requestCatalogChanges: member.permissions?.requestCatalogChanges ?? member.role === 'manager',
        approveCatalogChanges: member.permissions?.approveCatalogChanges ?? member.role === 'store_owner',
      };
      if (member.permissions?.requestCatalogChanges === undefined || member.permissions?.approveCatalogChanges === undefined) dirty = true;
      if (legacy.pin !== undefined) {
        dirty = true;
        const { pin: _removedPin, ...clean } = legacy;
        return { ...clean, permissions };
      }
      return { ...member, permissions };
    });

    const rawConfig = (parsed.platformConfig || seed.platformConfig) as PlatformConfig & {
      superAdminPin?: string;
    };
    let platformConfig = rawConfig;
    if (rawConfig.superAdminPin !== undefined) {
      dirty = true;
      const { superAdminPin: _removedSuperPin, ...cleanConfig } = rawConfig;
      platformConfig = cleanConfig;
    }

    const products = parsed.products || seed.products;
    let itemLedger = parsed.itemLedger;
    if (!Array.isArray(itemLedger)) {
      dirty = true;
      itemLedger = products.flatMap((prod) =>
        prod.variants.map((v) => ({
          id: `led_init_${v.id}`,
          tenantId: prod.tenantId,
          productId: prod.id,
          productTitle: prod.title,
          variantId: v.id,
          variantTitle: v.title,
          sku: v.sku,
          type: 'opening_stock' as const,
          qtyDelta: v.inventoryQty,
          balanceAfter: v.inventoryQty,
          unitCostMmk: v.costMmk,
          unitPriceMmk: v.priceMmk,
          referenceId: 'INIT',
          note: 'Baseline stock balance',
          actorName: 'System',
          createdAt: prod.createdAt,
        }))
      );
    }

    const creditTransactions = Array.isArray(parsed.creditTransactions)
      ? parsed.creditTransactions
      : seed.creditTransactions;
    if (!Array.isArray(parsed.creditTransactions)) {
      dirty = true;
    }

    const db: PosDatabase = {
      tenants: parsed.tenants || seed.tenants,
      planDefinitions: Array.isArray(parsed.planDefinitions) ? parsed.planDefinitions : Object.values(PLAN_CATALOG),
      products,
      orders: parsed.orders || seed.orders,
      tables: parsed.tables || seed.tables,
      shifts: parsed.shifts || seed.shifts,
      staff,
      staffSignInIdentities: Array.isArray(parsed.staffSignInIdentities) ? parsed.staffSignInIdentities : [],
      customers: parsed.customers || seed.customers,
      creditTransactions,
      itemLedger,
      inventoryBatches: Array.isArray(parsed.inventoryBatches) ? parsed.inventoryBatches : [],
      inventoryBatchAllocations: Array.isArray(parsed.inventoryBatchAllocations) ? parsed.inventoryBatchAllocations : [],
      inventoryApprovalRequests: Array.isArray(parsed.inventoryApprovalRequests) ? parsed.inventoryApprovalRequests : [],
      pricingRules: Array.isArray(parsed.pricingRules) ? parsed.pricingRules : [],
      refundIdempotencyRecords: Array.isArray(parsed.refundIdempotencyRecords) ? parsed.refundIdempotencyRecords : [],
      locations: Array.isArray(parsed.locations) ? parsed.locations : [],
      expenses: parsed.expenses || seed.expenses,
      heldTickets: parsed.heldTickets || seed.heldTickets,
      adminAuditLogs: parsed.adminAuditLogs || seed.adminAuditLogs,
      rentalInvoices: parsed.rentalInvoices || seed.rentalInvoices,
      platformConfig,
      tenantSyncRevisions: parsed.tenantSyncRevisions && typeof parsed.tenantSyncRevisions === 'object' ? parsed.tenantSyncRevisions : {},
      tenantSyncChanges: Array.isArray(parsed.tenantSyncChanges) ? parsed.tenantSyncChanges : [],
    };

    if (!Array.isArray(parsed.inventoryBatches)) {
      // One-time legacy opening layer: preserve aggregate quantity without inventing historic lot details.
      db.inventoryBatches = products.flatMap((product) => product.variants
        .filter((variant) => Number.isSafeInteger(variant.inventoryQty) && variant.inventoryQty > 0)
        .map((variant) => ({
          id: `legacy_${product.tenantId}_${variant.id}`,
          tenantId: product.tenantId, productId: product.id, variantId: variant.id,
          receivedAt: product.createdAt || new Date(0).toISOString(),
          receivedQty: variant.inventoryQty, remainingQty: variant.inventoryQty,
          unitCostMmk: variant.costMmk, referenceId: 'LEGACY-OPENING',
          source: 'legacy_opening' as const,
        })));
      dirty = true;
    }
    if (!Array.isArray(parsed.inventoryBatchAllocations)) {
      db.inventoryBatchAllocations = [];
      dirty = true;
    }
    if (dirty) {
      fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf-8');
    }
    return db;
  } catch (error) {
    // Never overwrite an unreadable business database with demo/seed data.
    // Preserve the damaged file for recovery and stop startup visibly.
    const quarantine = `${DB_FILE}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try { fs.copyFileSync(DB_FILE, quarantine); } catch { /* retain original in place */ }
    throw new Error(`POS database could not be read. No new database was created. Original data was preserved${fs.existsSync(quarantine) ? ` at ${quarantine}` : ''}. Check the database file and restore a verified backup. Cause: ${error instanceof Error ? error.message : 'Unknown parse/read error'}`);
  }
}

function writeLocalDatabaseMirror(db: PosDatabase): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tempPath = `${DB_FILE}.tmp`;
  const serialized = JSON.stringify(db, null, 2);
  fs.writeFileSync(tempPath, serialized, { encoding: 'utf-8', flag: 'w' });
  JSON.parse(fs.readFileSync(tempPath, 'utf-8'));
  fs.renameSync(tempPath, DB_FILE);
}

function scheduleSupabasePersistence(db: PosDatabase): void {
  if (!supabaseStore) return;
  const snapshot = JSON.parse(JSON.stringify(db)) as PosDatabase;
  const pending = supabaseStore.save(snapshot, readAppSettings().appName);
  const context = requestPersistenceContext.getStore();
  if (context) {
    context.pending = pending;
  } else {
    void pending.catch((error) => {
      console.error('Supabase background persistence failed:', error instanceof Error ? error.message : 'Unknown error');
    });
  }
}

function saveDb(db: PosDatabase): void {
  writeLocalDatabaseMirror(db);
  scheduleSupabasePersistence(db);
}

/**
 * Commit a high-risk identity migration without exposing uncommitted data in
 * the local mirror. Cloud state is authoritative whenever Supabase is enabled.
 */
async function persistDatabaseCandidate(db: PosDatabase): Promise<void> {
  await persistDatabaseCandidateAtomically({
    candidate: db,
    saveCloud: supabaseStore
      ? (candidate) => supabaseStore!.save(candidate, readAppSettings().appName)
      : undefined,
    writeLocal: writeLocalDatabaseMirror,
    onFailure: (message) => { supabasePersistenceFailure = message; },
  });
}

function persistRestoredDatabase(db: PosDatabase): void {
  writeLocalDatabaseMirror(db);
  scheduleSupabasePersistence(db);
}

async function initializeSupabaseDatabase(): Promise<void> {
  if (TEST_MODE) return;

  const hasUrl = Boolean(SUPABASE_URL);
  const hasKey = Boolean(SUPABASE_SERVER_KEY);
  if (!hasUrl && !hasKey) {
    if (SUPABASE_REQUIRED) {
      throw new Error('Supabase persistence is required. Configure SUPABASE_URL and a server-only SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY before starting the service.');
    }
    return;
  }
  if (!hasUrl || !hasKey) {
    throw new Error('Incomplete Supabase configuration. Both SUPABASE_URL and a server-only key are required.');
  }

  supabaseStore = new SupabaseStateStore({ url: SUPABASE_URL, apiKey: SUPABASE_SERVER_KEY });
  const loaded = await supabaseStore.load();

  if (loaded.state) {
    writeLocalDatabaseMirror(loaded.state);
    writeAppSettings(loaded.appName);
    console.log(`Supabase database loaded (revision ${loaded.revision}).`);
    return;
  }

  if (SUPABASE_BOOTSTRAP !== 'local' && SUPABASE_BOOTSTRAP !== 'seed') {
    throw new Error('Supabase database is empty. Set AKT_MM_POS_SUPABASE_BOOTSTRAP=local to import an existing local database, or =seed to initialize demo data. No data was written.');
  }

  let initial: PosDatabase;
  if (SUPABASE_BOOTSTRAP === 'local') {
    if (!fs.existsSync(DB_FILE)) {
      throw new Error('Supabase bootstrap mode is local, but no local database file exists. Refusing to seed or overwrite data.');
    }
    initial = ensureDb();
  } else {
    initial = createInitialDatabase();
  }

  const revision = await supabaseStore.save(initial, readAppSettings().appName);
  writeLocalDatabaseMirror(initial);
  console.log(`Supabase database initialized from ${SUPABASE_BOOTSTRAP} (revision ${revision}).`);
}

function buildBackupPayload(db: PosDatabase, backupType: 'manual' | 'automatic') {
  const database = JSON.parse(JSON.stringify(db));
  const canonical = JSON.stringify(database, null, 2);
  return { format: 'KALA_POS_BACKUP', version: 1, backupType, createdAt: new Date().toISOString(), appName: readAppSettings().appName, sha256: crypto.createHash('sha256').update(canonical, 'utf-8').digest('hex'), database };
}


const TENANT_BACKUP_COLLECTIONS = [
  'products', 'orders', 'tables', 'shifts', 'staff', 'customers',
  'creditTransactions', 'itemLedger', 'inventoryBatches', 'inventoryBatchAllocations',
  'inventoryApprovalRequests', 'expenses', 'heldTickets',
] as const;

function buildTenantBackupPayload(db: PosDatabase, tenantId: string) {
  const tenant = db.tenants.find((item) => item.id === tenantId);
  if (!tenant) throw new Error('Tenant not found.');
  const tenantData: Record<string, unknown> = { tenant: JSON.parse(JSON.stringify(tenant)) };
  for (const key of TENANT_BACKUP_COLLECTIONS) {
    const rows = (db as unknown as Record<string, unknown>)[key];
    tenantData[key] = Array.isArray(rows)
      ? JSON.parse(JSON.stringify(rows.filter((row: any) => row && row.tenantId === tenantId)))
      : [];
  }
  const canonical = JSON.stringify(tenantData, null, 2);
  return {
    format: 'KALA_POS_TENANT_BACKUP',
    version: 1,
    tenantId,
    tenantName: tenant.name,
    createdAt: new Date().toISOString(),
    sha256: crypto.createHash('sha256').update(canonical, 'utf-8').digest('hex'),
    tenantData,
  };
}

function runAutomaticBackup(): void {
  const db = ensureDb();
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const files = fs.readdirSync(BACKUP_DIR).filter((name) => name.startsWith('auto-') && name.endsWith('.json'));
  const newest = files.map((name) => fs.statSync(path.join(BACKUP_DIR, name)).mtimeMs).sort((a, b) => b - a)[0] || 0;
  if (newest && Date.now() - newest < AUTO_BACKUP_INTERVAL_MS) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(BACKUP_DIR, `auto-${stamp}.json`);
  const temp = `${target}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(buildBackupPayload(db, 'automatic'), null, 2), 'utf-8');
  JSON.parse(fs.readFileSync(temp, 'utf-8'));
  fs.renameSync(temp, target);
  const sorted = fs.readdirSync(BACKUP_DIR).filter((name) => name.startsWith('auto-') && name.endsWith('.json'))
    .map((name) => ({ name, mtime: fs.statSync(path.join(BACKUP_DIR, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  for (const old of sorted.slice(AUTO_BACKUP_RETENTION)) fs.rmSync(path.join(BACKUP_DIR, old.name), { force: true });
}

function readAppSettings(): { appName: string } {
  try {
    const parsed = JSON.parse(fs.readFileSync(APP_SETTINGS_FILE, 'utf-8')) as { appName?: string };
    return { appName: typeof parsed.appName === 'string' && parsed.appName.trim() ? parsed.appName.trim() : 'Akt_MM_+959267772367' };
  } catch {
    return { appName: 'Akt_MM_+959267772367' };
  }
}

function writeAppSettings(appName: string): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const temp = `${APP_SETTINGS_FILE}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ appName }, null, 2), 'utf-8');
  fs.renameSync(temp, APP_SETTINGS_FILE);
}

function defaultPermissionsForRole(role: Exclude<OperatorRole, 'super_admin'>): StaffPermissions {
  if (role === 'store_owner') {
    return {
      viewCostPrice: true,
      applyDiscount: true,
      processRefund: true,
      manageCatalog: true,
      requestCatalogChanges: false,
      approveCatalogChanges: true,
      closeShift: true,
      editSettings: true,
    };
  }
  if (role === 'manager') {
    return {
      viewCostPrice: true,
      applyDiscount: true,
      processRefund: true,
      manageCatalog: true,
      requestCatalogChanges: true,
      approveCatalogChanges: false,
      closeShift: true,
      editSettings: false,
    };
  }
  return {
    viewCostPrice: false,
    applyDiscount: false,
    processRefund: false,
    manageCatalog: false,
    requestCatalogChanges: false,
    approveCatalogChanges: false,
    closeShift: true,
    editSettings: false,
  };
}

interface AuthenticatedRequest extends express.Request {
  auth?: AuthUser;
}

function extractBearerToken(req: express.Request): string {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  return '';
}

function resolveAuthUser(req: express.Request, db: PosDatabase): AuthUser | null {
  const token = extractBearerToken(req);
  if (!token) return null;
  const session = verifySessionToken(token);
  if (!session) return null;

  if (session.role === 'super_admin') {
    // All legacy Super Admin sessions are rejected until a verified 2FA session is issued.
    if (!session.twoFactorVerified || db.platformConfig.superAdminTotpEnabled !== true) return null;
    return {
      id: 'super_admin',
      role: 'super_admin',
      name: db.platformConfig.superAdminName || session.name || 'Platform Super Admin',
      permissions: FULL_PERMISSIONS,
    };
  }

  const member = db.staff.find((s) => s.id === session.sub && s.active);
  if (!member) return null;

  return {
    id: member.id,
    role: member.role,
    tenantId: member.tenantId,
    name: member.name,
    email: member.email,
    permissions: member.permissions,
  };
}

function requireAuth(
  req: AuthenticatedRequest,
  res: express.Response,
  db: PosDatabase
): AuthUser | null {
  const user = resolveAuthUser(req, db);
  if (!user) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return null;
  }
  req.auth = user;
  return user;
}

function assertTenantAccess(auth: AuthUser, tenantId: string, res: express.Response): boolean {
  if (auth.role === 'super_admin') return true;
  if (auth.tenantId === tenantId) return true;
  res.status(403).json({ error: 'Access denied for this store tenant.' });
  return false;
}

function assertCustomerStoreOperator(auth: AuthUser, res: express.Response): boolean {
  if (auth.role !== 'super_admin') return true;
  res.status(403).json({
    error: 'Platform App Owner accounts cannot perform customer store operations. Sign in with an authorized tenant staff account.',
    code: 'PLATFORM_OWNER_STORE_OPERATION_BLOCKED',
  });
  return false;
}

function hasPermission(auth: AuthUser, key: keyof StaffPermissions): boolean {
  if (auth.role === 'super_admin') return true;
  return Boolean(auth.permissions[key]);
}

function rejectDirectCatalogMutation(res: express.Response, action: string): boolean {
  res.status(409).json(getDirectCatalogMutationBlock(action));
  return true;
}

function recordAudit(
  db: PosDatabase,
  req: AuthenticatedRequest,
  entry: { tenantId?: string; tenantName: string; action: string; detail: string }
): void {
  const actorName = req.auth?.name || 'System';
  const actorRole: OperatorRole = req.auth?.role || 'super_admin';
  const log: AdminAuditLog = {
    id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    actorName,
    actorRole,
    tenantId: entry.tenantId,
    tenantName: entry.tenantName,
    action: entry.action,
    detail: entry.detail,
    createdAt: new Date().toISOString(),
  };
  db.adminAuditLogs.unshift(log);
  if (db.adminAuditLogs.length > 100) {
    db.adminAuditLogs = db.adminAuditLogs.slice(0, 100);
  }
}

function recordInventoryBatchReceipt(
  db: PosDatabase,
  product: Product,
  variant: ProductVariant,
  quantity: number,
  referenceId: string,
  source: 'legacy_opening' | 'purchase_in' | 'return_restock' | 'adjustment',
  metadata: { supplier?: string; batchNo?: string; expiryDate?: string } = {},
): void {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) return;
  if (!Array.isArray(db.inventoryBatches)) db.inventoryBatches = [];
  db.inventoryBatches.push(receiveInventoryBatch({
    tenantId: product.tenantId, productId: product.id, variantId: variant.id,
    receivedAt: new Date().toISOString(), receivedQty: quantity, unitCostMmk: variant.costMmk,
    referenceId, source, ...metadata,
  }));
}

function consumeInventoryBatchQuantity(
  db: PosDatabase,
  tenantId: string,
  productId: string,
  variantId: string,
  quantity: number,
  referenceId: string,
  includeExpired = true,
): void {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new Error('Batch depletion quantity must be a positive whole number.');
  const result = consumeFifoBatches(db.inventoryBatches || [], {
    tenantId, productId, variantId, quantity, referenceId,
    orderLineId: `adjustment_${crypto.randomUUID()}`, includeExpired,
  });
  db.inventoryBatches = result.batches;
}

function appendItemLedger(
  db: PosDatabase,
  entry: Omit<ItemLedgerEntry, 'id' | 'createdAt'> & { createdAt?: string }
): ItemLedgerEntry {
  const full: ItemLedgerEntry = {
    ...entry,
    id: `led_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: entry.createdAt || new Date().toISOString(),
  };
  db.itemLedger.unshift(full);
  if (db.itemLedger.length > 3000) {
    db.itemLedger = db.itemLedger.slice(0, 3000);
  }
  return full;
}

type InventoryApprovalDecision = 'approve' | 'reject';

function cloneForApproval<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function applyInventoryApproval(
  db: PosDatabase,
  approval: InventoryApprovalRequest,
  checkerName: string,
): void {
  const payload = approval.payload as Record<string, any>;
  const tenant = db.tenants.find((item) => item.id === approval.tenantId);
  if (!tenant) throw new Error('Tenant no longer exists.');
  if (tenant.status === 'suspended') throw new Error('Store subscription is suspended.');
  if (db.platformConfig?.maintenanceReadOnly) throw new Error('Platform is in read-only maintenance mode.');

  const productById = (id: unknown): Product => {
    const product = db.products.find((item) => item.id === id && item.tenantId === approval.tenantId);
    if (!product) throw new Error('Product no longer exists in this tenant.');
    return product;
  };
  const ledger = (
    product: Product, variant: ProductVariant, type: ItemLedgerEntryType, delta: number,
    referenceId: string, note: string, unitCostMmk = variant.costMmk,
    intakeMetadata?: { supplier?: string; batchNo?: string; expiryDate?: string },
  ) => {
    const balance = variant.inventoryQty;
    appendItemLedger(db, {
      tenantId: product.tenantId, productId: product.id, productTitle: product.title,
      variantId: variant.id, variantTitle: variant.title, sku: variant.sku, type,
      qtyDelta: delta, balanceAfter: balance, unitCostMmk, unitPriceMmk: variant.priceMmk,
      referenceId, note, actorName: checkerName,
      ...(intakeMetadata?.supplier ? { supplier: intakeMetadata.supplier } : {}),
      ...(intakeMetadata?.batchNo ? { batchNo: intakeMetadata.batchNo } : {}),
      ...(intakeMetadata?.expiryDate ? { expiryDate: intakeMetadata.expiryDate } : {}),
    });
  };

  switch (approval.action) {
    case 'product_create': {
      const body = payload;
      const title = String(body.title || '').trim();
      const basePrice = Number(body.variants?.[0]?.priceMmk ?? body.priceMmk ?? 0);
      if (!title || !Number.isFinite(basePrice) || basePrice <= 0) throw new Error('Product title and valid price are required.');
      const plan = getPlanCatalog(db)[tenant.planTier];
      const maxProducts = tenant.customMaxProducts || plan.maxProducts;
      if (db.platformConfig?.enforcePlanLimits !== false && db.products.filter((p) => p.tenantId === tenant.id).length >= maxProducts) {
        throw new Error(`Plan product limit reached (${maxProducts}).`);
      }
      const stamp = Date.now();
      const variants: ProductVariant[] = Array.isArray(body.variants) && body.variants.length
        ? body.variants.map((v: Partial<ProductVariant>, idx: number) => {
            const price = Math.max(100, Math.round(Number(v.priceMmk) || basePrice));
            return { id: `var_${stamp}_${idx}`, title: v.title?.trim() || 'Standard', sku: v.sku?.trim() || `SKU-${String(stamp).slice(-4)}-${idx + 1}`,
              barcode: v.barcode?.trim() || `${Math.floor(8850000 + Math.random() * 999999)}`, priceMmk: price,
              costMmk: Math.max(0, Math.round(Number(v.costMmk) || price * 0.6)), inventoryQty: Math.max(0, Math.round(Number(v.inventoryQty) || 0)),
              lowStockThreshold: Math.max(1, Math.round(Number(v.lowStockThreshold) || 5)), options: v.options || { Variant: v.title?.trim() || 'Standard' } };
          })
        : [{ id: `var_${stamp}`, title: String(body.variantTitle || 'Standard').trim(), sku: String(body.sku || `SKU-${String(stamp).slice(-5)}`).trim(),
            barcode: String(body.barcode || `${Math.floor(8850000 + Math.random() * 999999)}`), priceMmk: Math.round(basePrice),
            costMmk: Math.round(Number(body.costMmk) || basePrice * 0.6), inventoryQty: Math.max(0, Math.round(Number(body.inventoryQty) || 0)),
            lowStockThreshold: Math.max(1, Math.round(Number(body.lowStockThreshold) || 5)), options: body.options || { Variant: body.variantTitle || 'Standard' } }];
      const identityError = validateVariantIdentityUniqueness(db.products, tenant.id, variants);
      if (identityError) throw new Error(identityError);
      const product: Product = { id: `prod_${stamp}_${crypto.randomBytes(3).toString('hex')}`, tenantId: tenant.id, title,
        handle: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), category: String(body.category || 'General').trim(), unit: String(body.unit || 'pcs').trim(),
        supplier: body.supplier || undefined, batchNo: body.batchNo || undefined, description: body.description || undefined,
        taxExempt: Boolean(body.taxExempt), expiryDate: body.expiryDate || undefined, modifiers: body.modifiers?.length ? body.modifiers : undefined,
        variants, createdAt: new Date().toISOString() };
      db.products.push(product);
      for (const variant of variants) {
        recordInventoryBatchReceipt(db, product, variant, variant.inventoryQty, 'MC-APPROVED-CREATE', 'legacy_opening');
        ledger(product, variant, 'opening_stock', variant.inventoryQty, 'MC-APPROVED-CREATE', 'Initial stock via approved product creation');
      }
      break;
    }
    case 'product_update': {
      const product = productById(payload.productId);
      if (!approval.beforeSnapshot || hasApprovalSnapshotConflict(product, approval.beforeSnapshot)) {
        throw new Error('Product changed after the request was submitted. Refresh and submit a new request.');
      }
      const changes = payload.changes || {};
      if (changes.title?.trim()) product.title = changes.title.trim();
      if (changes.category?.trim()) product.category = changes.category.trim();
      if (changes.unit !== undefined) product.unit = changes.unit?.trim() || undefined;
      if (changes.supplier !== undefined) product.supplier = changes.supplier?.trim() || undefined;
      if (changes.batchNo !== undefined) product.batchNo = changes.batchNo?.trim() || undefined;
      if (changes.description !== undefined) product.description = changes.description?.trim() || undefined;
      if (typeof changes.taxExempt === 'boolean') product.taxExempt = changes.taxExempt;
      if (changes.expiryDate !== undefined) product.expiryDate = changes.expiryDate?.trim() || undefined;
      if (Array.isArray(changes.variants) && changes.variants.length) {
        const oldVariants = product.variants;
        const oldQty = new Map(oldVariants.map((v) => [v.id, v.inventoryQty]));
        const updatedVariants: ProductVariant[] = changes.variants.map((v: ProductVariant, idx: number) => ({
          id: v.id || `var_${Date.now()}_${idx}`, title: v.title?.trim() || 'Standard', sku: v.sku?.trim() || `SKU-${Date.now()}-${idx}`,
          barcode: v.barcode?.trim() || `${Math.floor(8850000 + Math.random() * 999999)}`, priceMmk: Math.max(100, Math.round(Number(v.priceMmk) || 1000)),
          costMmk: Math.max(0, Math.round(Number(v.costMmk) || 0)), inventoryQty: Math.max(0, Math.round(Number(v.inventoryQty) || 0)),
          lowStockThreshold: Math.max(1, Math.round(Number(v.lowStockThreshold) || 5)), options: v.options || { Variant: v.title || 'Standard' },
        }));
        const updatedIds = new Set(updatedVariants.map((variant) => variant.id));
        if (updatedIds.size !== updatedVariants.length) throw new Error('Variant IDs must be unique within a product.');
        for (const removed of oldVariants.filter((variant) => !updatedIds.has(variant.id))) {
          const variantBatches = (db.inventoryBatches || []).filter((batch) =>
            batch.tenantId === tenant.id && batch.productId === product.id && batch.variantId === removed.id
          );
          const batchBalance = variantBatches.reduce((total, batch) => total + batch.remainingQty, 0);
          const hasAllocationHistory = (db.inventoryBatchAllocations || []).some((allocation) =>
            allocation.tenantId === tenant.id && allocation.productId === product.id && allocation.variantId === removed.id
          );
          if (removed.inventoryQty > 0 || variantBatches.length > 0 || hasAllocationHistory) {
            throw new Error(`Cannot remove variant "${removed.title}" while inventory batch or sale allocation history exists. Keep the variant to preserve audit and restore integrity.`);
          }
        }
        const identityError = validateVariantIdentityUniqueness(db.products, tenant.id, updatedVariants, product.id);
        if (identityError) throw new Error(identityError);
        product.variants = updatedVariants;
        for (const variant of product.variants) {
          const previous = oldQty.get(variant.id);
          if (previous === undefined) {
            if (variant.inventoryQty > 0) {
              recordInventoryBatchReceipt(db, product, variant, variant.inventoryQty, 'MC-APPROVED-EDIT', 'adjustment');
              ledger(product, variant, 'adjustment', variant.inventoryQty, 'MC-APPROVED-EDIT', 'Approved product edit added a new variant with opening stock');
            }
            continue;
          }
          const delta = variant.inventoryQty - previous;
          if (delta !== 0) {
            const batchBalance = (db.inventoryBatches || []).filter((batch) =>
              batch.tenantId === tenant.id && batch.productId === product.id && batch.variantId === variant.id
            ).reduce((total, batch) => total + batch.remainingQty, 0);
            if (batchBalance !== previous) {
              throw new Error(`Cannot change stock for "${variant.title}" because its FIFO batch balance (${batchBalance}) does not match the catalog balance (${previous}). Reconcile inventory first.`);
            }
            if (delta > 0) {
              recordInventoryBatchReceipt(db, product, variant, delta, 'MC-APPROVED-EDIT', 'adjustment');
            } else {
              const consumed = consumeFifoBatches(db.inventoryBatches || [], {
                tenantId: tenant.id, productId: product.id, variantId: variant.id,
                quantity: Math.abs(delta), referenceId: 'MC-APPROVED-EDIT',
                orderLineId: approval.id, includeExpired: true,
              });
              db.inventoryBatches = consumed.batches;
            }
            ledger(product, variant, 'adjustment', delta, 'MC-APPROVED-EDIT', `Approved product edit stock update (${previous} -> ${variant.inventoryQty})`);
          }
        }
      }
      if (changes.modifiers !== undefined) product.modifiers = changes.modifiers.length ? changes.modifiers : undefined;
      break;
    }
    case 'product_delete': {
      const product = productById(payload.productId);
      if (!approval.beforeSnapshot || hasApprovalSnapshotConflict(product, approval.beforeSnapshot)) {
        throw new Error('Product changed after the request was submitted. Refresh and submit a new request.');
      }
      // Retain catalog identity while any FIFO lot or sale allocation references it.
      // Deleting these rows would orphan batch provenance and make a valid tenant backup unrestorable.
      const hasInventoryHistory = (db.inventoryBatches || []).some((batch) =>
        batch.tenantId === tenant.id && batch.productId === product.id
      ) || (db.inventoryBatchAllocations || []).some((allocation) =>
        allocation.tenantId === tenant.id && allocation.productId === product.id
      );
      if (hasInventoryHistory) {
        throw new Error('Cannot delete this product because inventory batch or sale allocation history exists. Keep the product record to preserve audit and restore integrity.');
      }
      db.products = db.products.filter((item) => item.id !== product.id);
      break;
    }
    case 'stock_adjustment': {
      const product = productById(payload.productId);
      const variant = product.variants.find((item) => item.id === payload.variantId) || product.variants[0];
      const delta = Number(payload.delta);
      if (!variant || !Number.isSafeInteger(delta) || delta === 0) throw new Error('A valid non-zero stock delta is required.');
      if (delta > 0) {
        if (!Array.isArray(db.inventoryBatches)) db.inventoryBatches = [];
        db.inventoryBatches.push(receiveInventoryBatch({
          tenantId: tenant.id, productId: product.id, variantId: variant.id,
          receivedAt: new Date().toISOString(), receivedQty: delta, unitCostMmk: variant.costMmk,
          referenceId: 'MC-APPROVED-STOCK', source: 'adjustment',
        }));
      } else {
        const consumed = consumeFifoBatches(db.inventoryBatches || [], {
          tenantId: tenant.id, productId: product.id, variantId: variant.id, quantity: Math.abs(delta),
          referenceId: 'MC-APPROVED-STOCK', orderLineId: approval.id, includeExpired: true,
        });
        db.inventoryBatches = consumed.batches;
      }
      variant.inventoryQty = applyApprovedStockDelta(variant.inventoryQty, delta);
      ledger(product, variant, delta > 0 ? 'purchase_in' : 'adjustment', delta, 'MC-APPROVED-STOCK', String(payload.note || 'Approved stock adjustment'));
      break;
    }
    case 'ledger_entry': {
      const product = productById(payload.productId);
      const variant = product.variants.find((item) => item.id === payload.variantId) || product.variants[0];
      const allowed: ItemLedgerEntryType[] = ['opening_stock', 'purchase_in', 'damage_out', 'adjustment'];
      if (!variant || !allowed.includes(payload.type)) throw new Error('Invalid item ledger entry.');
      let delta = Math.round(Number(payload.qtyDelta) || 0);
      if (payload.type === 'purchase_in' || payload.type === 'opening_stock') delta = Math.abs(delta);
      if (payload.type === 'damage_out') delta = -Math.abs(delta);
      if (!delta) throw new Error('Invalid quantity change or insufficient stock.');
      const ledgerUnitCost = Number.isSafeInteger(Number(payload.unitCostMmk)) && Number(payload.unitCostMmk) >= 0 ? Number(payload.unitCostMmk) : variant.costMmk;
      if (delta > 0) {
        if (!Array.isArray(db.inventoryBatches)) db.inventoryBatches = [];
        db.inventoryBatches.push(receiveInventoryBatch({
          tenantId: tenant.id, productId: product.id, variantId: variant.id,
          receivedAt: new Date().toISOString(), receivedQty: delta, unitCostMmk: ledgerUnitCost,
          referenceId: String(payload.referenceId || 'MC-APPROVED-LEDGER'),
          source: payload.type === 'opening_stock' ? 'legacy_opening' : 'adjustment',
        }));
      } else {
        const consumed = consumeFifoBatches(db.inventoryBatches || [], {
          tenantId: tenant.id, productId: product.id, variantId: variant.id, quantity: Math.abs(delta),
          referenceId: String(payload.referenceId || 'MC-APPROVED-LEDGER'), orderLineId: approval.id, includeExpired: true,
        });
        db.inventoryBatches = consumed.batches;
      }
      variant.inventoryQty = applyApprovedStockDelta(variant.inventoryQty, delta);
      if (payload.type === 'purchase_in' && Number.isFinite(Number(payload.unitCostMmk)) && Number(payload.unitCostMmk) >= 0) variant.costMmk = Math.round(Number(payload.unitCostMmk));
      ledger(product, variant, payload.type, delta, String(payload.referenceId || 'MC-APPROVED-LEDGER'), String(payload.note || `Approved ${payload.type}`), Number.isFinite(Number(payload.unitCostMmk)) ? Math.max(0, Math.round(Number(payload.unitCostMmk))) : variant.costMmk);
      break;
    }
    case 'bulk_price_update': {
      const items = payload.items;
      const minimumMarginPct = Number(payload.minimumMarginPct ?? 0);
      if (!Array.isArray(items) || items.length < 1 || items.length > 500) throw new Error('Bulk price update must contain 1 to 500 variants.');
      if (!Number.isFinite(minimumMarginPct) || minimumMarginPct < 0 || minimumMarginPct >= 100) throw new Error('Minimum gross margin must be at least 0 and less than 100 percent.');
      const seen = new Set<string>();
      const resolved: Array<{ variant: ProductVariant; nextPrice: number }> = [];
      for (const item of items) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Each bulk price item must be an object.');
        if (typeof item.productId !== 'string' || !item.productId.trim() || typeof item.variantId !== 'string' || !item.variantId.trim()) {
          throw new Error('Each bulk price item requires productId and variantId.');
        }
        if (![item.expectedPriceMmk, item.expectedCostMmk, item.priceMmk].every((value) => typeof value === 'number' && Number.isFinite(value))) {
          throw new Error('Each bulk price item requires finite numeric price and cost values.');
        }
        const key = `${String(item.productId)}:${String(item.variantId)}`;
        if (seen.has(key)) throw new Error('Bulk price update contains a duplicate product variant.');
        seen.add(key);
        const product = productById(item.productId);
        const variant = product.variants.find((candidate) => candidate.id === item.variantId);
        if (!variant) throw new Error(`Variant ${String(item.variantId)} no longer exists in this tenant.`);
        if (variant.priceMmk !== Number(item.expectedPriceMmk) || variant.costMmk !== Number(item.expectedCostMmk)) {
          throw new Error(`${product.title} / ${variant.title} changed after the bulk request was submitted. Refresh the preview and submit again.`);
        }
        const nextPrice = roundMmk(Number(item.priceMmk));
        if (!Number.isFinite(nextPrice) || nextPrice <= 0) throw new Error('Every new retail price must be greater than zero.');
        const requiredFloor = minimumPriceForGrossMargin(variant.costMmk, minimumMarginPct);
        if (nextPrice < requiredFloor) throw new Error(`${product.title} / ${variant.title} is below cost plus the required minimum margin.`);
        resolved.push({ variant, nextPrice });
      }
      // Validate the entire batch before mutating any variant: approval is all-or-nothing.
      for (const item of resolved) item.variant.priceMmk = item.nextPrice;
      break;
    }
    case 'pricing_rule_upsert': {
      const ruleId = String(payload.ruleId || '').trim();
      const version = Number(payload.version);
      const kind = payload.kind;
      const existingIndex = (db.pricingRules || []).findIndex((rule) => rule.id === ruleId && rule.tenantId === tenant.id);
      const existing = existingIndex >= 0 ? db.pricingRules![existingIndex] : undefined;
      const versionError = validatePricingRuleVersion(existing, ruleId, version);
      if (versionError) throw new Error(versionError);
      if (existing && (!approval.beforeSnapshot || hasApprovalSnapshotConflict(existing, approval.beforeSnapshot))) throw new Error('Pricing rule changed after the request was submitted. Refresh and submit a new version.');
      const identityError = validatePricingRuleIdentity(existing, {
        productId: String(payload.productId), variantId: String(payload.variantId), kind,
        ...(kind === 'customer_special' ? { customerId: String(payload.customerId || '') } : {}),
        ...(kind === 'wholesale' ? { minQuantity: Number(payload.minQuantity) } : {}),
      });
      if (identityError) throw new Error(identityError);
      if (!existing && approval.beforeSnapshot) throw new Error('Pricing rule snapshot is invalid.');
      if (kind === 'customer_special' && !db.customers.some((customer) => customer.id === payload.customerId && customer.tenantId === tenant.id)) throw new Error('Customer special price customer does not belong to this tenant.');
      const product = productById(payload.productId);
      const variant = product.variants.find((item) => item.id === payload.variantId);
      if (!variant) throw new Error('Pricing rule variant does not exist in this product.');
      const price = Number(payload.unitPriceMmk);
      const minimum = Number(payload.minimumSellingPriceMmk);
      const draftError = validatePricingRuleDraft({
        ruleId, version, kind, productId: String(payload.productId), variantId: String(payload.variantId),
        ...(payload.unitPriceMmk !== undefined ? { unitPriceMmk: price } : {}),
        ...(payload.minimumSellingPriceMmk !== undefined ? { minimumSellingPriceMmk: minimum } : {}),
        ...(payload.minQuantity !== undefined ? { minQuantity: Number(payload.minQuantity) } : {}),
        ...(payload.customerId !== undefined ? { customerId: String(payload.customerId) } : {}),
        ...(payload.effectiveFrom !== undefined ? { effectiveFrom: String(payload.effectiveFrom) } : {}),
        ...(payload.effectiveTo !== undefined ? { effectiveTo: String(payload.effectiveTo) } : {}),
      });
      if (draftError) throw new Error(draftError);
      const from = Date.parse(String(payload.effectiveFrom));
      const to = payload.effectiveTo ? Date.parse(String(payload.effectiveTo)) : undefined;
      const now = new Date().toISOString();
      const next: PricingRule = {
        id: ruleId, tenantId: tenant.id, productId: product.id, variantId: variant.id,
        kind, version, status: 'approved',
        ...(kind === 'minimum' ? { minimumSellingPriceMmk: minimum } : { unitPriceMmk: price }),
        ...(payload.customerId ? { customerId: String(payload.customerId).trim() } : {}),
        ...(kind === 'wholesale' ? { minQuantity: Number(payload.minQuantity) } : {}),
        effectiveFrom: new Date(from).toISOString(),
        ...(to !== undefined ? { effectiveTo: new Date(to).toISOString() } : {}),
        createdAt: existing?.createdAt || now, updatedAt: now,
      };
      if (!Array.isArray(db.pricingRules)) db.pricingRules = [];
      if (existingIndex >= 0) db.pricingRules[existingIndex] = next;
      else db.pricingRules.push(next);
      break;
    }
    case 'bulk_import': {
      const rows = payload.rows;
      if (!Array.isArray(rows) || rows.length === 0 || rows.length > 2000) throw new Error('CSV import must contain 1 to 2,000 rows.');
      // Legacy requests retain SKU snapshot protection. Restock requests resolve
      // identities again at approval time and fail closed if SKU/barcode now disagree.
      const expected = payload.beforeBySku || {};
      for (const row of rows) {
        const sku = String(row.sku || '').trim().toLowerCase();
        if (!sku || !Object.prototype.hasOwnProperty.call(expected, sku)) continue;
        const current = db.products.flatMap((p) => p.variants.map((v) => ({ p, v }))).find(({ p, v }) => p.tenantId === tenant.id && v.sku.toLowerCase() === sku);
        if (!current || JSON.stringify(current.v) !== JSON.stringify(expected[sku])) throw new Error(`SKU ${sku} changed after CSV request submission. Submit a fresh import request.`);
      }
      const now = Date.now();
      let productCount = db.products.filter((p) => p.tenantId === tenant.id).length;
      const maxProducts = tenant.customMaxProducts || getPlanCatalog(db)[tenant.planTier].maxProducts;
      for (const [index, row] of rows.entries()) {
        const incomingSku = String(row.sku || '').trim() || `CSV-${now}-${index}`;
        const incomingBarcode = String(row.barcode || '').trim();
        const importMode = String(payload.importMode || 'create_new');
        if (importMode === 'restock_existing' || importMode === 'restock_or_create') {
          const hasSelectedCatalogIds = Boolean(row.productId || row.variantId);
          const resolved = hasSelectedCatalogIds
            ? resolveExistingInventoryTarget(db.products, tenant.id, row)
            : resolveExistingCsvVariant(db.products, tenant.id, row);
          if (resolved.error) throw new Error(`CSV row ${index + 1}: ${resolved.error}`);
          if (resolved.match) {
            const qtyToAdd = parsePositiveWholeRestockQuantity(row.inventoryQty);
            if (qtyToAdd === null) throw new Error(`CSV row ${index + 1}: Restock quantity must be a positive whole number.`);
            const currentQty = resolved.match.variant.inventoryQty;
            const unitCostMmk = Number(row.costMmk);
            if (!Number.isSafeInteger(unitCostMmk) || unitCostMmk < 0) {
              throw new Error(`CSV row ${index + 1}: Unit cost must be a non-negative whole number.`);
            }
            const supplier = String(row.supplier || '').trim();
            const batchNo = String(row.batchNo || '').trim();
            const expiryDate = String(row.expiryDate || '').trim();
            if (supplier.length > 120) throw new Error(`CSV row ${index + 1}: Supplier must be 120 characters or fewer.`);
            if (batchNo.length > 100) throw new Error(`CSV row ${index + 1}: Batch / lot number must be 100 characters or fewer.`);
            if (expiryDate && (!/^\d{4}-\d{2}-\d{2}$/.test(expiryDate) || Number.isNaN(Date.parse(`${expiryDate}T00:00:00Z`)) || new Date(`${expiryDate}T00:00:00Z`).toISOString().slice(0, 10) !== expiryDate)) {
              throw new Error(`CSV row ${index + 1}: Expiry date must be a valid YYYY-MM-DD date.`);
            }
            resolved.match.variant.inventoryQty = applyApprovedStockDelta(currentQty, qtyToAdd);
            if (!Array.isArray(db.inventoryBatches)) db.inventoryBatches = [];
            db.inventoryBatches.push(receiveInventoryBatch({
              tenantId: tenant.id, productId: resolved.match.product.id, variantId: resolved.match.variant.id,
              batchNo: batchNo || undefined, supplier: supplier || undefined, expiryDate: expiryDate || undefined,
              receivedAt: new Date().toISOString(), receivedQty: qtyToAdd, unitCostMmk,
              referenceId: String(payload.importReference || approval.id), source: 'purchase_in',
            }));
            ledger(
              resolved.match.product, resolved.match.variant, 'purchase_in', qtyToAdd,
              String(payload.importReference || approval.id), `Approved CSV restock (+${qtyToAdd})`,
              unitCostMmk,
              { ...(supplier ? { supplier } : {}), ...(batchNo ? { batchNo } : {}), ...(expiryDate ? { expiryDate } : {}) },
            );
            continue;
          }
          if (importMode === 'restock_existing') {
            throw new Error(`CSV row ${index + 1}: No existing product matched by SKU or barcode. Choose "Restock or create new" or correct the identifiers.`);
          }
        }
        const title = String(row.title || '').trim();
        const price = Math.round(Number(row.priceMmk) || 0);
        if (!title || price <= 0) throw new Error(`CSV row ${index + 1} has invalid title or price.`);
        const sku = String(row.sku || '').trim();
        const qty = Math.max(0, Math.round(Number(row.inventoryQty) || 0));
        const cost = Math.max(0, Math.round(Number(row.costMmk) || price * 0.6));
        const existing = sku ? db.products.flatMap((p) => p.variants.map((v) => ({ p, v }))).find(({ p, v }) => p.tenantId === tenant.id && v.sku.toLowerCase() === sku.toLowerCase()) : undefined;
        const isExistingSkuUpsert = Boolean(existing && payload.upsertBySku !== false);
        if (!isExistingSkuUpsert) {
          const identityCandidates = importMode === 'create_new'
            ? [
                ...rows.slice(0, index).map((prior: Record<string, any>, priorIndex: number) => ({
                  id: `csv-pending-${priorIndex}`,
                  sku: String(prior.sku || '').trim() || `CSV-${now}-${priorIndex}`,
                  barcode: String(prior.barcode || '').trim() || '',
                })),
                { id: `csv-incoming-${index}`, sku: incomingSku, barcode: incomingBarcode },
              ]
            : [{ id: `csv-incoming-${index}`, sku: incomingSku, barcode: incomingBarcode }];
          const identityError = validateVariantIdentityUniqueness(db.products, tenant.id, identityCandidates);
          if (identityError) throw new Error(`CSV row ${index + 1}: ${identityError}`);
        }
        if (existing && payload.upsertBySku !== false) {
          const oldQty = existing.v.inventoryQty;
          const stockDelta = qty - oldQty;
          const supplier = String(row.supplier || '').trim();
          const batchNo = String(row.batchNo || '').trim();
          const expiryDate = String(row.expiryDate || '').trim();
          if (supplier.length > 120) throw new Error(`CSV row ${index + 1}: Supplier must be 120 characters or fewer.`);
          if (batchNo.length > 100) throw new Error(`CSV row ${index + 1}: Batch / lot number must be 100 characters or fewer.`);

          // Keep the explicit lot balances aligned with the approved absolute
          // stock quantity when a CSV row upserts an existing SKU.
          if (stockDelta > 0) {
            if (!Array.isArray(db.inventoryBatches)) db.inventoryBatches = [];
            db.inventoryBatches.push(receiveInventoryBatch({
              tenantId: tenant.id, productId: existing.p.id, variantId: existing.v.id,
              supplier: supplier || undefined, batchNo: batchNo || undefined,
              expiryDate: expiryDate || undefined, receivedAt: new Date().toISOString(),
              receivedQty: stockDelta, unitCostMmk: cost,
              referenceId: 'MC-APPROVED-CSV', source: 'purchase_in',
            }));
          } else if (stockDelta < 0) {
            const depleted = consumeFifoBatches(db.inventoryBatches || [], {
              tenantId: tenant.id, productId: existing.p.id, variantId: existing.v.id,
              quantity: Math.abs(stockDelta), referenceId: 'MC-APPROVED-CSV',
              orderLineId: approval.id, includeExpired: true,
            });
            db.inventoryBatches = depleted.batches;
          }

          existing.v.title = String(row.variantTitle || 'Standard');
          existing.v.priceMmk = Math.max(100, price);
          existing.v.costMmk = cost;
          existing.v.inventoryQty = qty;
          if (stockDelta !== 0) {
            ledger(existing.p, existing.v, 'csv_import', stockDelta, 'MC-APPROVED-CSV',
              `Approved CSV stock update (${oldQty} -> ${qty})`, cost,
              { ...(supplier ? { supplier } : {}), ...(batchNo ? { batchNo } : {}), ...(expiryDate ? { expiryDate } : {}) });
          }
          continue;
        }
        const product = db.products.find((p) => p.tenantId === tenant.id && p.title.toLowerCase() === title.toLowerCase() && p.category.toLowerCase() === String(row.category || 'General').toLowerCase());
        const variant: ProductVariant = { id: `var_${now}_${index}`, title: String(row.variantTitle || 'Standard'), sku: sku || `CSV-${now}-${index}`, barcode: String(row.barcode || `${Math.floor(8850000 + Math.random() * 999999)}`), priceMmk: Math.max(100, price), costMmk: cost, inventoryQty: qty, lowStockThreshold: Math.max(1, Math.round(Number(row.lowStockThreshold) || 5)), options: { Variant: String(row.variantTitle || 'Standard') } };
        if (product) {
          product.variants.push(variant);
          recordInventoryBatchReceipt(db, product, variant, qty, 'MC-APPROVED-CSV', 'purchase_in', {
            supplier: String(row.supplier || '').trim() || undefined,
            batchNo: String(row.batchNo || '').trim() || undefined,
            expiryDate: String(row.expiryDate || '').trim() || undefined,
          });
          ledger(product, variant, 'csv_import', qty, 'MC-APPROVED-CSV', 'Approved CSV variant import');
        } else {
          if (db.platformConfig?.enforcePlanLimits !== false && productCount >= maxProducts) throw new Error(`CSV import exceeds plan quota (${maxProducts}).`);
          const created: Product = { id: `prod_${now}_${index}`, tenantId: tenant.id, title, handle: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), category: String(row.category || 'General'), unit: String(row.unit || 'pcs'), supplier: row.supplier || undefined, batchNo: row.batchNo || undefined, description: row.description || undefined, taxExempt: Boolean(row.taxExempt), expiryDate: row.expiryDate || undefined, variants: [variant], createdAt: new Date().toISOString() };
          db.products.push(created); productCount += 1;
          recordInventoryBatchReceipt(db, created, variant, qty, 'MC-APPROVED-CSV', 'purchase_in', {
            supplier: String(row.supplier || '').trim() || undefined,
            batchNo: String(row.batchNo || '').trim() || undefined,
            expiryDate: String(row.expiryDate || '').trim() || undefined,
          });
          ledger(created, variant, 'csv_import', qty, 'MC-APPROVED-CSV', 'Approved CSV product import');
        }
      }
      break;
    }
    default:
      throw new Error('Unsupported inventory approval action.');
  }
}

function createStarterProductsForTenant(tenant: Tenant): Product[] {
  const now = new Date().toISOString();
  const prefix = tenant.id.slice(-4).toUpperCase();
  if (tenant.businessMode === 'restaurant') {
    return [
      {
        id: `prod_${Date.now()}_1`,
        tenantId: tenant.id,
        title: 'House Milk Tea',
        handle: `house-milk-tea-${prefix.toLowerCase()}`,
        category: 'Drinks',
        thumbnailUrl: '/src/assets/images/pos_coffee_latte_1797061699876.jpg',
        modifiers: [
          {
            id: 'mod_sw',
            name: 'Sweetness',
            required: true,
            options: [
              { id: 'sw_1', label: 'Regular', extraMmk: 0 },
              { id: 'sw_2', label: 'Less Sugar', extraMmk: 0 },
            ],
          },
        ],
        variants: [
          {
            id: `var_${Date.now()}_1`,
            title: 'Iced Cup',
            sku: `${prefix}-TEA-ICE`,
            barcode: `${Math.floor(8800000 + Math.random() * 99999)}`,
            priceMmk: 3500,
            costMmk: 1200,
            inventoryQty: 60,
            lowStockThreshold: 10,
            options: { Serving: 'Iced' },
          },
        ],
        createdAt: now,
      },
      {
        id: `prod_${Date.now()}_2`,
        tenantId: tenant.id,
        title: 'Chef Special Noodle Bowl',
        handle: `chef-noodle-${prefix.toLowerCase()}`,
        category: 'Mains',
        thumbnailUrl: '/src/assets/images/pos_bistro_dish_1797061700098.jpg',
        variants: [
          {
            id: `var_${Date.now()}_2`,
            title: 'Standard',
            sku: `${prefix}-NDL-01`,
            barcode: `${Math.floor(8800000 + Math.random() * 99999)}`,
            priceMmk: 8500,
            costMmk: 3800,
            inventoryQty: 30,
            lowStockThreshold: 8,
            options: { Portion: 'Standard' },
          },
        ],
        createdAt: now,
      },
    ];
  }

  if (tenant.businessMode === 'fashion') {
    return [
      {
        id: `prod_${Date.now()}_1`,
        tenantId: tenant.id,
        title: 'Everyday Linen Shirt',
        handle: `everyday-linen-${prefix.toLowerCase()}`,
        category: 'Shirts',
        thumbnailUrl: '/src/assets/images/pos_fashion_shirt_1797061698820.jpg',
        variants: [
          {
            id: `var_${Date.now()}_1`,
            title: 'M / Sage',
            sku: `${prefix}-LIN-M-SAG`,
            barcode: `${Math.floor(7700000 + Math.random() * 99999)}`,
            priceMmk: 42000,
            costMmk: 22000,
            inventoryQty: 10,
            lowStockThreshold: 3,
            options: { Size: 'M', Color: 'Sage' },
          },
          {
            id: `var_${Date.now()}_2`,
            title: 'L / Ivory',
            sku: `${prefix}-LIN-L-IVR`,
            barcode: `${Math.floor(7700000 + Math.random() * 99999)}`,
            priceMmk: 42000,
            costMmk: 22000,
            inventoryQty: 8,
            lowStockThreshold: 3,
            options: { Size: 'L', Color: 'Ivory' },
          },
        ],
        createdAt: now,
      },
    ];
  }

  return [
    {
      id: `prod_${Date.now()}_1`,
      tenantId: tenant.id,
      title: 'Cold-Brew Green Tea',
      handle: `cold-brew-tea-${prefix.toLowerCase()}`,
      category: 'Beverages',
      thumbnailUrl: '/src/assets/images/pos_retail_beverage_1797061698429.jpg',
      expiryDate: '2027-08-01',
      variants: [
        {
          id: `var_${Date.now()}_1`,
          title: '500ml Bottle',
          sku: `${prefix}-TEA-500`,
          barcode: `${Math.floor(8850000 + Math.random() * 99999)}`,
          priceMmk: 3000,
          costMmk: 1900,
          inventoryQty: 40,
          lowStockThreshold: 10,
          options: { Pack: 'Single' },
        },
      ],
      createdAt: now,
    },
  ];
}

export async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '50mb' }));
  app.use((req, res, next) => {
    if (supabasePersistenceFailure && req.path.startsWith('/api/')) {
      res.status(503).json({
        error: 'Cloud database persistence is temporarily blocked after a failed write. Restart the service to reload the committed cloud state before continuing.',
        code: 'SUPABASE_PERSISTENCE_BLOCKED',
      });
      return;
    }
    requestPersistenceContext.run({ pending: null }, () => {
      const originalJson = res.json.bind(res);
      res.json = ((body?: unknown) => {
        const context = requestPersistenceContext.getStore();
        const pending = context?.pending;
        if (!pending) return originalJson(body);
        context.pending = null;
        void pending.then(
          () => originalJson(body),
          (error) => {
            const message = error instanceof Error ? error.message : 'Unknown error';
            supabasePersistenceFailure = message;
            console.error('Supabase persistence failed before response:', message);
            if (!res.headersSent) {
              res.statusCode = 503;
              res.setHeader('Retry-After', '5');
              return originalJson({
                error: 'Cloud database save failed. Do not retry this transaction until the database state has been checked.',
                code: 'SUPABASE_PERSISTENCE_FAILED',
              });
            }
            return res;
          },
        );
        return res;
      }) as typeof res.json;
      next();
    });
  });

  // Public auth status (returns only configuration booleans + optional public store name)
  app.get('/api/auth/status', (req, res) => {
    const db = ensureDb();
    const envPass = getEnvSuperAdminPassword();
    const superAdminConfigured =
      Boolean(envPass) || Boolean(db.platformConfig?.superAdminPasswordHash);
    const storeId = typeof req.query.store === 'string' ? req.query.store.trim() : '';
    const store = storeId ? db.tenants.find((t) => t.id === storeId) : undefined;
    res.json({
      superAdminConfigured,
      superAdminEnvControlled: Boolean(envPass),
      superAdminTwoFactorEnabled: db.platformConfig.superAdminTotpEnabled === true,
      superAdminNameConfigured: Boolean(db.platformConfig.superAdminName),
      appName: readAppSettings().appName,
      storePreview: store
        ? {
            id: store.id,
            name: store.name,
            city: store.city,
            businessMode: store.businessMode,
          }
        : undefined,
    });
  });

  // First-run password setup never issues an authenticated session.
  app.post('/api/auth/setup-super-admin', (req, res) => {
    const db = ensureDb();
    const body = req.body as { name?: string; password?: string; setupToken?: string };
    if (getEnvSuperAdminPassword() || db.platformConfig?.superAdminPasswordHash) {
      res.status(409).json({ error: 'Super Admin credentials are already configured.' });
      return;
    }
    const expectedSetupToken = process.env.SUPER_ADMIN_SETUP_TOKEN?.trim() || '';
    if (Buffer.byteLength(expectedSetupToken, 'utf8') < 32) {
      res.status(503).json({ error: 'First-run setup is disabled. Configure SUPER_ADMIN_SETUP_TOKEN with at least 32 characters.' });
      return;
    }

    const suppliedSetupToken = typeof body.setupToken === 'string' ? body.setupToken.trim() : '';
    if (!verifySecretConstantTime(suppliedSetupToken, expectedSetupToken)) {
      res.status(401).json({ error: 'Invalid first-run setup authorization.' });
      return;
    }
    const name = validateSuperAdminName(body.name);
    if (!name) {
      res.status(400).json({ error: 'Super Admin name must be 3–48 characters.' });
      return;
    }
    const strengthErr = validatePasswordStrength(body.password || '');
    if (strengthErr) {
      res.status(400).json({ error: strengthErr });
      return;
    }
    const encryptionKey = readSuperAdminTotpEncryptionKey();
    if (!encryptionKey) {
      res.status(503).json({ error: 'Super Admin 2FA is not configured. Set SUPER_ADMIN_2FA_ENCRYPTION_KEY before first-time setup.' });
      return;
    }
    const challenge = createSuperAdminChallenge(name, 'enroll');
    db.platformConfig.superAdminName = name;
    db.platformConfig.superAdminPasswordHash = hashPassword(body.password!);
    recordSuperAdminAudit(db, 'Super Admin Credentials Created', 'Initial Super Admin name and password were created; 2FA enrollment is pending.', name);
    saveDb(db);
    res.status(201).json({
      challengeId: challenge.id,
      challengePurpose: challenge.purpose,
      name,
      secret: challenge.secret,
      provisioningUri: createTotpProvisioningUri(challenge.secret!, name),
      expiresInSeconds: Math.floor(SUPER_ADMIN_CHALLENGE_TTL_MS / 1000),
    });
  });

  // Password stage for Staff or Super Admin. Super Admin always proceeds to MFA/enrollment.
  app.post('/api/auth/login', (req, res) => {
    const db = ensureDb();
    const body = req.body as {
      mode?: 'super_admin' | 'staff';
      name?: string;
      email?: string;
      identifier?: string;
      signInId?: string;
      password?: string;
      storeId?: string;
    };
    const mode = body.mode === 'super_admin' ? 'super_admin' : 'staff';
    const password = typeof body.password === 'string' ? body.password : '';
    const suppliedStaffIdentifier = typeof body.signInId === 'string'
      ? body.signInId
      : typeof body.identifier === 'string'
        ? body.identifier
        : (body.email || '');
    const identifier = mode === 'super_admin'
      ? 'super_admin'
      : suppliedStaffIdentifier.trim();
    const rateKey = `${req.ip || 'local'}::${identifier || 'unknown'}`;
    const lock = checkLoginLockout(rateKey);
    if (lock.locked) {
      res.status(429).json({ error: `Too many failed sign-in attempts. Try again in ${lock.retryAfterSec} seconds.` });
      return;
    }
    if (!password) {
      res.status(400).json({ error: 'Password is required.' });
      return;
    }

    if (mode === 'super_admin') {
      const suppliedName = validateSuperAdminName(body.name);
      if (!suppliedName) {
        res.status(400).json({ error: 'Super Admin name is required.' });
        return;
      }
      const envPass = getEnvSuperAdminPassword();
      const validPassword = envPass
        ? verifySecretConstantTime(password, envPass)
        : verifyPassword(password, db.platformConfig?.superAdminPasswordHash);
      const savedName = db.platformConfig.superAdminName;
      const nameMatches = !savedName || savedName.toLocaleLowerCase() === suppliedName.toLocaleLowerCase();
      if (!validPassword || !nameMatches) {
        const fail = recordFailedLogin(rateKey);
        res.status(fail.locked ? 429 : 401).json({
          error: fail.locked
            ? `Too many failed sign-in attempts. Locked for ${fail.retryAfterSec} seconds.`
            : 'Invalid Super Admin name or password.',
        });
        return;
      }
      const encryptionKey = readSuperAdminTotpEncryptionKey();
      if (!encryptionKey) {
        res.status(503).json({ error: 'Super Admin 2FA is unavailable. Configure SUPER_ADMIN_2FA_ENCRYPTION_KEY before signing in.' });
        return;
      }
      clearFailedLogins(rateKey);
      if (db.platformConfig.superAdminTotpEnabled === true) {
        const challenge = createSuperAdminChallenge(savedName || suppliedName, 'verify');
        res.json({
          requiresTwoFactor: true,
          challengeId: challenge.id,
          challengePurpose: challenge.purpose,
          name: challenge.name,
          expiresInSeconds: Math.floor(SUPER_ADMIN_CHALLENGE_TTL_MS / 1000),
        });
        return;
      }
      const challenge = createSuperAdminChallenge(savedName || suppliedName, 'enroll');
      res.json({
        requiresEnrollment: true,
        challengeId: challenge.id,
        challengePurpose: challenge.purpose,
        name: challenge.name,
        secret: challenge.secret,
        provisioningUri: createTotpProvisioningUri(challenge.secret!, challenge.name),
        expiresInSeconds: Math.floor(SUPER_ADMIN_CHALLENGE_TTL_MS / 1000),
      });
      return;
    }

    if (!identifier) {
      res.status(400).json({ error: 'Staff Sign-In ID is required.' });
      return;
    }
    // Staff login is Sign-In ID only. Email remains contact metadata, never an authentication identifier.
    const candidates = resolveStaffLoginCandidates({
      staff: db.staff,
      mappings: Array.isArray(db.staffSignInIdentities) ? db.staffSignInIdentities : [],
      identifier,
      tenantId: body.storeId,
    });
    // When an identifier resolves to exactly one staff account, share a
    // staff-ID lockout key across email and Sign-In ID to prevent alias hopping.
    const accountRateKey = candidates.length === 1
      ? `${req.ip || 'local'}::staff::${candidates[0]!.id}`
      : null;
    if (accountRateKey) {
      const accountLock = checkLoginLockout(accountRateKey);
      if (accountLock.locked) {
        res.status(429).json({ error: `Too many failed sign-in attempts. Try again in ${accountLock.retryAfterSec} seconds.` });
        return;
      }
    }
    const matched = candidates.find((s) => verifyPassword(password, s.passwordHash));
    if (!matched) {
      const fail = recordFailedLogin(rateKey);
      const accountFail = accountRateKey ? recordFailedLogin(accountRateKey) : fail;
      const locked = fail.locked || accountFail.locked;
      const retryAfterSec = Math.max(fail.retryAfterSec, accountFail.retryAfterSec);
      res.status(locked ? 429 : 401).json({
        error: locked ? `Too many failed attempts. Locked for ${retryAfterSec} seconds.` :
          `Invalid Sign-In ID or password (${Math.min(fail.remainingAttempts, accountFail.remainingAttempts)} attempts left).`,
      });
      return;
    }
    if (!matched.active) {
      res.status(403).json({ error: 'This staff account has been disabled by an Admin.' });
      return;
    }
    clearFailedLogins(rateKey);
    if (accountRateKey) clearFailedLogins(accountRateKey);
    const user: AuthUser = {
      id: matched.id,
      role: matched.role,
      tenantId: matched.tenantId,
      name: matched.name,
      email: matched.email,
      permissions: matched.permissions,
    };
    const token = signSessionToken(user);
    res.json({ token, user });
  });

  // Read-only Super Admin MFA recovery diagnostics. Requires the recovery token;
  // never changes the database, MFA state, token-consumption state, or password.
  app.post('/api/auth/super-admin/2fa/diagnostics', (req, res) => {
    const db = ensureDb();
    const rateKey = `${SUPER_ADMIN_MFA_RATE_PREFIX}recovery::${req.ip || 'local'}`;
    const lock = checkLoginLockout(rateKey);
    if (lock.locked) {
      res.status(429).json({ error: 'Recovery diagnostics are temporarily rate limited.' });
      return;
    }

    const body = req.body as { password?: string; recoveryToken?: string };
    const configuredToken = process.env.SUPER_ADMIN_2FA_RECOVERY_TOKEN?.trim() || '';
    if (Buffer.byteLength(configuredToken, 'utf8') < 32) {
      res.status(503).json({ error: 'Recovery token is not configured with the required length.' });
      return;
    }

    const suppliedToken = typeof body.recoveryToken === 'string' ? body.recoveryToken.trim() : '';
    if (!verifySecretConstantTime(suppliedToken, configuredToken)) {
      res.status(401).json({ error: 'Recovery diagnostics authorization failed.' });
      return;
    }

    const tokenHash = crypto.createHash('sha256').update(configuredToken, 'utf8').digest('hex');
    const tokenUnused = !db.platformConfig.superAdminRecoveryTokenHash ||
      !verifySecretConstantTime(tokenHash, db.platformConfig.superAdminRecoveryTokenHash);
    const suppliedPassword = typeof body.password === 'string' ? body.password : '';
    const envPass = getEnvSuperAdminPassword();
    const passwordConfigured = Boolean(envPass || db.platformConfig?.superAdminPasswordHash);
    const passwordMatches = envPass
      ? verifySecretConstantTime(suppliedPassword, envPass)
      : verifyPassword(suppliedPassword, db.platformConfig?.superAdminPasswordHash);

    res.json({
      ok: true,
      readOnly: true,
      checks: {
        recoveryTokenConfigured: true,
        recoveryTokenMatches: true,
        recoveryTokenUnused: tokenUnused,
        superAdminPasswordConfigured: passwordConfigured,
        superAdminPasswordMatches: passwordMatches,
        superAdminTwoFactorEnabled: db.platformConfig.superAdminTotpEnabled === true,
        encryptionKeyPresent: Boolean(process.env.SUPER_ADMIN_2FA_ENCRYPTION_KEY?.trim()),
      },
      note: 'No credentials, secrets, database records, or MFA settings were changed.',
    });
  });

  // Explicit, one-time Super Admin MFA recovery. This resets only MFA enrollment;
  // it never changes the password or creates an authenticated session.
  app.post('/api/auth/super-admin/2fa/recover', (req, res) => {
    const db = ensureDb();
    const rateKey = `${SUPER_ADMIN_MFA_RATE_PREFIX}recovery::${req.ip || 'local'}`;
    const lock = checkLoginLockout(rateKey);
    if (lock.locked) {
      res.status(429).json({ error: `Too many recovery attempts. Try again in ${lock.retryAfterSec} seconds.` });
      return;
    }

    const body = req.body as {
      password?: string;
      recoveryToken?: string;
      confirmationText?: string;
    };
    const configuredToken = process.env.SUPER_ADMIN_2FA_RECOVERY_TOKEN?.trim() || '';
    if (Buffer.byteLength(configuredToken, 'utf8') < 32) {
      res.status(503).json({ error: 'Super Admin recovery is not configured. Set SUPER_ADMIN_2FA_RECOVERY_TOKEN to a random value of at least 32 characters.' });
      return;
    }

    const suppliedToken = typeof body.recoveryToken === 'string' ? body.recoveryToken.trim() : '';
    const suppliedPassword = typeof body.password === 'string' ? body.password : '';
    const tokenHash = crypto.createHash('sha256').update(configuredToken, 'utf8').digest('hex');
    const tokenValid = verifySecretConstantTime(suppliedToken, configuredToken);
    const tokenUnused = !db.platformConfig.superAdminRecoveryTokenHash ||
      !verifySecretConstantTime(tokenHash, db.platformConfig.superAdminRecoveryTokenHash);
    const envPass = getEnvSuperAdminPassword();
    const passwordValid = envPass
      ? verifySecretConstantTime(suppliedPassword, envPass)
      : verifyPassword(suppliedPassword, db.platformConfig?.superAdminPasswordHash);

    if (body.confirmationText !== 'RESET SUPER ADMIN 2FA' ||
        !tokenValid || !tokenUnused || !passwordValid ||
        db.platformConfig.superAdminTotpEnabled !== true) {
      const fail = recordFailedLogin(rateKey);
      res.status(fail.locked ? 429 : 401).json({
        error: fail.locked
          ? `Too many recovery attempts. Locked for ${fail.retryAfterSec} seconds.`
          : 'Super Admin recovery authorization failed.',
      });
      return;
    }

    // Persist the consumed-token hash with the MFA reset so the same token cannot
    // be replayed after a server restart. A newly generated token is required
    // for any later recovery operation.
    db.platformConfig.superAdminRecoveryTokenHash = tokenHash;
    db.platformConfig.superAdminTotpEnabled = false;
    delete db.platformConfig.superAdminTotpSecretEncrypted;
    delete db.platformConfig.superAdminTotpSecretIv;
    delete db.platformConfig.superAdminTotpSecretAuthTag;
    delete db.platformConfig.superAdminTotpLastCounter;
    delete db.platformConfig.superAdminRecoveryCodeHashes;
    clearFailedLogins(rateKey);
    recordSuperAdminAudit(
      db,
      'Super Admin 2FA Recovery Authorized',
      'A one-time environment recovery token and the existing Super Admin password were verified. Previous MFA credentials were invalidated; password credentials were retained.',
      db.platformConfig.superAdminName,
    );
    saveDb(db);
    res.json({ ok: true, requiresEnrollment: true, message: 'MFA recovery completed. Sign in with the existing Super Admin password to enroll a new authenticator.' });
  });

  // Confirm a first-time or migrated Super Admin authenticator enrollment.
  app.post('/api/auth/super-admin/2fa/enroll/confirm', (req, res) => {
    const db = ensureDb();
    const rateKey = `${SUPER_ADMIN_MFA_RATE_PREFIX}${req.ip || 'local'}`;
    const lock = checkLoginLockout(rateKey);
    if (lock.locked) {
      res.status(429).json({ error: `Too many 2FA attempts. Try again in ${lock.retryAfterSec} seconds.` });
      return;
    }
    const body = req.body as { challengeId?: string; code?: string };
    const challenge = getSuperAdminChallenge(body.challengeId, 'enroll');
    if (!challenge || !challenge.secret) {
      res.status(401).json({ error: 'Enrollment challenge expired. Sign in again.' });
      return;
    }
    const key = readSuperAdminTotpEncryptionKey();
    if (!key) {
      res.status(503).json({ error: 'Super Admin 2FA encryption key is unavailable.' });
      return;
    }
    const counter = verifyTotpCode(challenge.secret, typeof body.code === 'string' ? body.code.trim() : '');
    if (counter === null || (db.platformConfig.superAdminTotpLastCounter !== undefined &&
        counter <= db.platformConfig.superAdminTotpLastCounter)) {
      failSuperAdminChallenge(challenge);
      recordFailedLogin(rateKey);
      const remaining = Math.max(0, SUPER_ADMIN_CHALLENGE_MAX_ATTEMPTS - challenge.attempts);
      res.status(401).json({ error: remaining ? `Invalid authenticator code. ${remaining} attempts remaining.` : 'Enrollment challenge locked. Sign in again.' });
      return;
    }
    const encrypted = encryptTotpSecret(challenge.secret, key);
    const recoveryCodes = generateRecoveryCodes(10);
    clearFailedLogins(rateKey);
    db.platformConfig.superAdminName = challenge.name;
    db.platformConfig.superAdminTotpSecretEncrypted = encrypted.ciphertext;
    db.platformConfig.superAdminTotpSecretIv = encrypted.iv;
    db.platformConfig.superAdminTotpSecretAuthTag = encrypted.authTag;
    db.platformConfig.superAdminTotpLastCounter = counter;
    db.platformConfig.superAdminRecoveryCodeHashes = recoveryCodes.map(hashRecoveryCode);
    db.platformConfig.superAdminTotpEnabled = true;
    const receiptId = crypto.randomBytes(32).toString('base64url');
    superAdminEnrollmentReceipts.set(receiptId, {
      name: challenge.name,
      expiresAt: Date.now() + SUPER_ADMIN_CHALLENGE_TTL_MS,
    });
    superAdminChallenges.delete(challenge.id);
    recordSuperAdminAudit(db, 'Super Admin 2FA Enabled', 'Authenticator-based two-factor authentication enabled and recovery codes generated.', challenge.name);
    saveDb(db);
    res.json({ recoveryCodes, receiptId, name: challenge.name });
  });

  // Recovery codes are shown once; only acknowledgement creates the full Admin session.
  app.post('/api/auth/super-admin/2fa/enroll/complete', (req, res) => {
    const body = req.body as { receiptId?: string };
    const id = typeof body.receiptId === 'string' ? body.receiptId : '';
    const receipt = superAdminEnrollmentReceipts.get(id);
    if (!receipt || receipt.expiresAt <= Date.now()) {
      if (receipt) superAdminEnrollmentReceipts.delete(id);
      res.status(401).json({ error: 'Enrollment receipt expired. Sign in with your authenticator code.' });
      return;
    }
    superAdminEnrollmentReceipts.delete(id);
    const user = createSuperAdminUser(receipt.name);
    const token = signSessionToken(user, true);
    res.json({ token, user });
  });

  // Second login factor: TOTP or a one-time recovery code.
  app.post('/api/auth/super-admin/2fa/verify', (req, res) => {
    const db = ensureDb();
    const rateKey = `${SUPER_ADMIN_MFA_RATE_PREFIX}${req.ip || 'local'}`;
    const lock = checkLoginLockout(rateKey);
    if (lock.locked) {
      res.status(429).json({ error: `Too many 2FA attempts. Try again in ${lock.retryAfterSec} seconds.` });
      return;
    }
    const body = req.body as { challengeId?: string; code?: string; recoveryCode?: string };
    const challenge = getSuperAdminChallenge(body.challengeId, 'verify');
    if (!challenge) {
      res.status(401).json({ error: '2FA challenge expired. Sign in again.' });
      return;
    }
    const encryptionKey = readSuperAdminTotpEncryptionKey();
    const encryptedFields = db.platformConfig;
    if (!encryptionKey || !encryptedFields.superAdminTotpSecretEncrypted ||
        !encryptedFields.superAdminTotpSecretIv || !encryptedFields.superAdminTotpSecretAuthTag) {
      res.status(503).json({ error: 'Stored Super Admin 2FA configuration is unavailable.' });
      return;
    }
    let authenticated = false;
    if (typeof body.recoveryCode === 'string' && body.recoveryCode.trim()) {
      const hashes = encryptedFields.superAdminRecoveryCodeHashes || [];
      const index = hashes.findIndex((hash) => verifyRecoveryCode(body.recoveryCode!, hash));
      if (index >= 0) {
        hashes.splice(index, 1);
        encryptedFields.superAdminRecoveryCodeHashes = hashes;
        authenticated = true;
        recordSuperAdminAudit(db, 'Super Admin Recovery Code Used', 'A one-time recovery code was consumed.', challenge.name);
      }
    } else {
      try {
        const secret = decryptTotpSecret({
          ciphertext: encryptedFields.superAdminTotpSecretEncrypted,
          iv: encryptedFields.superAdminTotpSecretIv,
          authTag: encryptedFields.superAdminTotpSecretAuthTag,
        }, encryptionKey);
        const counter = verifyTotpCode(secret, typeof body.code === 'string' ? body.code.trim() : '');
        if (counter !== null && counter > (encryptedFields.superAdminTotpLastCounter ?? -1)) {
          encryptedFields.superAdminTotpLastCounter = counter;
          authenticated = true;
        }
      } catch {
        res.status(503).json({ error: 'Unable to decrypt Super Admin 2FA configuration. Verify the encryption key.' });
        return;
      }
    }
    if (!authenticated) {
      failSuperAdminChallenge(challenge);
      recordFailedLogin(rateKey);
      const remaining = Math.max(0, SUPER_ADMIN_CHALLENGE_MAX_ATTEMPTS - challenge.attempts);
      res.status(401).json({ error: remaining ? `Invalid two-factor code. ${remaining} attempts remaining.` : '2FA challenge locked. Sign in again.' });
      return;
    }
    superAdminChallenges.delete(challenge.id);
    clearFailedLogins(rateKey);
    clearFailedLogins(`${req.ip || 'local'}::super_admin`);
    recordSuperAdminAudit(db, 'Super Admin 2FA Sign-In', 'Super Admin completed the second authentication factor.', challenge.name);
    saveDb(db);
    const user = createSuperAdminUser(db.platformConfig.superAdminName || challenge.name);
    const token = signSessionToken(user, true);
    res.json({ token, user, remainingRecoveryCodes: (db.platformConfig.superAdminRecoveryCodeHashes || []).length });
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = extractBearerToken(req);
    if (token) revokeSessionToken(token);
    res.json({ ok: true });
  });

  app.post('/api/auth/update-super-admin-profile', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'super_admin') {
      res.status(403).json({ error: 'Super Admin role required.' });
      return;
    }
    const body = req.body as { name?: string; currentPassword?: string };
    const name = validateSuperAdminName(body.name);
    if (!name) {
      res.status(400).json({ error: 'Name must be 3–48 characters.' });
      return;
    }
    const envPass = getEnvSuperAdminPassword();
    const passwordValid = envPass
      ? verifySecretConstantTime(body.currentPassword || '', envPass)
      : verifyPassword(body.currentPassword || '', db.platformConfig?.superAdminPasswordHash);
    if (!passwordValid) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }
    const previousName = db.platformConfig.superAdminName || auth.name;
    if (name === previousName) {
      res.status(400).json({ error: 'The new name is the same as the current name.' });
      return;
    }
    db.platformConfig.superAdminName = name;
    invalidateSubjectSessions('super_admin');
    const user = { ...auth, name };
    const token = signSessionToken(user, true);
    recordAudit(db, req, {
      tenantName: 'Platform Global',
      action: 'Super Admin Profile Renamed',
      detail: `Super Admin display/login name changed from "${previousName}" to "${name}".`,
    });
    saveDb(db);
    res.json({ ok: true, token, user });
  });

  app.post('/api/auth/change-password', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;

    const body = req.body as { currentPassword?: string; newPassword?: string };
    const strengthErr = validatePasswordStrength(body.newPassword || '');
    if (strengthErr) {
      res.status(400).json({ error: strengthErr });
      return;
    }

    if (auth.role === 'super_admin') {
      const envPass = getEnvSuperAdminPassword();
      if (envPass) {
        res.status(400).json({
          error: 'Super Admin password is controlled by SUPER_ADMIN_PASSWORD in server environment.',
        });
        return;
      }
      if (!verifyPassword(body.currentPassword || '', db.platformConfig?.superAdminPasswordHash)) {
        res.status(401).json({ error: 'Current password is incorrect.' });
        return;
      }
      db.platformConfig.superAdminPasswordHash = hashPassword(body.newPassword!);
      invalidateSubjectSessions('super_admin');
      const token = signSessionToken({
        ...auth,
        name: db.platformConfig.superAdminName || auth.name,
      }, true);
      recordAudit(db, req, {
        tenantName: 'Platform Global',
        action: 'Master Password Changed',
        detail: 'Super Admin master password rotated.',
      });
      saveDb(db);
      res.json({ ok: true, token });
      return;
    }

    const member = db.staff.find((s) => s.id === auth.id);
    if (!member || !verifyPassword(body.currentPassword || '', member.passwordHash)) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }
    member.passwordHash = hashPassword(body.newPassword!);
    invalidateSubjectSessions(member.id);
    const token = signSessionToken(auth);
    const tenant = db.tenants.find((t) => t.id === member.tenantId);
    recordAudit(db, req, {
      tenantId: member.tenantId,
      tenantName: tenant?.name || member.tenantId,
      action: 'Password Changed',
      detail: `${member.name} updated their account password.`,
    });
    saveDb(db);
    res.json({ ok: true, token });
  });

  // Application branding is stored separately from tenant/business records.
  app.put('/api/app-settings', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'super_admin') {
      res.status(403).json({ error: 'Only the Application Owner (Platform Super Admin) can change application branding.' });
      return;
    }
    const appName = typeof req.body?.appName === 'string' ? req.body.appName.trim() : '';
    if (!appName || appName.length > 48 || /[<>\r\n]/.test(appName)) {
      res.status(400).json({ error: 'App name must be 1–48 characters and cannot contain markup or line breaks.' });
      return;
    }
    writeAppSettings(appName);
    scheduleSupabasePersistence(ensureDb());
    res.json({ ok: true, appName });
  });

  // Tenant-scoped backup: Store Owner can export only their own tenant records.
  app.get('/api/tenant-backup', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'store_owner' || !auth.tenantId) {
      res.status(403).json({ error: 'Only the Store Owner can create a backup for their own shop.' });
      return;
    }
    try {
      const payload = buildTenantBackupPayload(db, auth.tenantId);
      const safeTenant = auth.tenantId.replace(/[^a-zA-Z0-9_-]/g, '_');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="Akt_MM-tenant-${safeTenant}-${new Date().toISOString().replace(/[:.]/g, '-')}.json"`);
      res.send(JSON.stringify(payload, null, 2));
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Tenant backup failed.' });
    }
  });

  // Tenant restore replaces only records belonging to the authenticated tenant.
  app.post('/api/tenant-backup/restore', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'store_owner' || !auth.tenantId) {
      res.status(403).json({ error: 'Only the Store Owner can restore their own shop backup.' });
      return;
    }

    const backup = req.body as {
      format?: string; version?: number; tenantId?: string; sha256?: string;
      tenantData?: Record<string, unknown>;
    };
    if (backup?.format !== 'KALA_POS_TENANT_BACKUP' || backup.version !== 1 ||
        backup.tenantId !== auth.tenantId || !backup.tenantData || typeof backup.tenantData !== 'object') {
      res.status(400).json({ error: 'Invalid tenant backup or tenant identity mismatch. This backup belongs to a different shop or format.' });
      return;
    }
    const rawTenantData = backup.tenantData;
    const incomingTenant = rawTenantData.tenant as Record<string, unknown> | undefined;
    if (!incomingTenant || incomingTenant.id !== auth.tenantId) {
      res.status(400).json({ error: 'Backup tenant identity validation failed.' });
      return;
    }
    const hasInventoryBatches = rawTenantData.inventoryBatches !== undefined;
    const hasInventoryBatchAllocations = rawTenantData.inventoryBatchAllocations !== undefined;
    // Legacy version-1 backups omit both FIFO collections. A partial FIFO snapshot
    // is unsafe because it could silently discard batch-level sale/refund provenance.
    if (hasInventoryBatches !== hasInventoryBatchAllocations) {
      res.status(400).json({ error: 'Backup validation failed: inventory batches and FIFO allocations must both be present, or both be omitted for a legacy backup.' });
      return;
    }
    for (const key of TENANT_BACKUP_COLLECTIONS) {
      const rows = rawTenantData[key];
      // Older version-1 tenant backups omit both FIFO collections; reconstruct them safely below.
      if (rows === undefined && !hasInventoryBatches && !hasInventoryBatchAllocations &&
          (key === 'inventoryBatches' || key === 'inventoryBatchAllocations')) continue;
      if (!Array.isArray(rows) || rows.some((row: any) => !row || row.tenantId !== auth.tenantId)) {
        res.status(400).json({ error: `Backup validation failed: ${key} is missing or contains records outside this tenant.` });
        return;
      }
    }
    const backupProducts = rawTenantData.products as Product[];
    const invalidProductStock = backupProducts.some((product) =>
      !product || typeof product.id !== 'string' || !product.id ||
      !Array.isArray(product.variants) || product.variants.some((variant) =>
        !variant || typeof variant.id !== 'string' || !variant.id ||
        !Number.isSafeInteger(variant.inventoryQty) || variant.inventoryQty < 0
      )
    );
    if (invalidProductStock) {
      res.status(400).json({ error: 'Backup validation failed: products must contain valid variants with non-negative whole-number stock quantities.' });
      return;
    }
    const backupProductById = new Map(backupProducts.map((product) => [product.id, product]));
    const backupBatches = (rawTenantData.inventoryBatches ?? []) as InventoryBatch[];
    const backupBatchIds = new Set<string>();
    const validExpiry = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
      new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
    const invalidBatch = backupBatches.some((batch) => {
      const product = backupProductById.get(batch.productId);
      const variant = product?.variants.find((item) => item.id === batch.variantId);
      const invalid = !batch || typeof batch.id !== 'string' || !batch.id ||
        backupBatchIds.has(batch.id) || !product || product.tenantId !== auth.tenantId || !variant ||
        !Number.isSafeInteger(batch.receivedQty) || batch.receivedQty <= 0 ||
        !Number.isSafeInteger(batch.remainingQty) || batch.remainingQty < 0 || batch.remainingQty > batch.receivedQty ||
        !Number.isSafeInteger(batch.unitCostMmk) || batch.unitCostMmk < 0 ||
        typeof batch.receivedAt !== 'string' || Number.isNaN(Date.parse(batch.receivedAt)) ||
        typeof batch.referenceId !== 'string' || !batch.referenceId ||
        !['legacy_opening', 'purchase_in', 'return_restock', 'adjustment'].includes(batch.source) ||
        (batch.expiryDate !== undefined && !validExpiry(batch.expiryDate)) ||
        (batch.batchNo !== undefined && typeof batch.batchNo !== 'string') ||
        (batch.supplier !== undefined && typeof batch.supplier !== 'string');
      if (!invalid) backupBatchIds.add(batch.id);
      return invalid;
    });
    if (invalidBatch) {
      res.status(400).json({ error: 'Backup validation failed: inventory batches contain duplicate IDs, invalid quantities/costs, or mismatched tenant/product/variant references.' });
      return;
    }
    if (rawTenantData.inventoryBatches !== undefined) {
      const remainingByVariant = new Map<string, number>();
      for (const batch of backupBatches) {
        const key = `${batch.productId}::${batch.variantId}`;
        remainingByVariant.set(key, (remainingByVariant.get(key) || 0) + batch.remainingQty);
      }
      const stockMismatch = backupProducts.some((product) => product.variants.some((variant) =>
        (remainingByVariant.get(`${product.id}::${variant.id}`) || 0) !== variant.inventoryQty
      ));
      if (stockMismatch) {
        res.status(400).json({ error: 'Backup validation failed: FIFO batch balances do not match product stock quantities. Reconcile inventory before restoring.' });
        return;
      }
    }
    const backupAllocations = (rawTenantData.inventoryBatchAllocations ?? []) as InventoryBatchAllocation[];
    const allocationIds = new Set<string>();
    const unreturnedQuantityByBatch = new Map<string, number>();
    const invalidAllocation = backupAllocations.some((allocation) => {
      const batch = backupBatches.find((item) => item.id === allocation.batchId);
      const invalid = !allocation || typeof allocation.id !== 'string' || !allocation.id ||
        allocationIds.has(allocation.id) || !batch ||
        allocation.tenantId !== auth.tenantId || allocation.tenantId !== batch.tenantId ||
        allocation.productId !== batch.productId || allocation.variantId !== batch.variantId ||
        !Number.isSafeInteger(allocation.quantity) || allocation.quantity <= 0 ||
        (allocation.restoredQty !== undefined &&
          (!Number.isSafeInteger(allocation.restoredQty) || allocation.restoredQty < 0 || allocation.restoredQty > allocation.quantity)) ||
        !Number.isSafeInteger(allocation.unitCostMmk) || allocation.unitCostMmk < 0 ||
        allocation.unitCostMmk !== batch.unitCostMmk ||
        typeof allocation.referenceId !== 'string' || !allocation.referenceId ||
        typeof allocation.orderLineId !== 'string' || !allocation.orderLineId ||
        typeof allocation.createdAt !== 'string' || Number.isNaN(Date.parse(allocation.createdAt));
      if (!invalid) {
        allocationIds.add(allocation.id);
        const unreturned = allocation.quantity - (allocation.restoredQty || 0);
        unreturnedQuantityByBatch.set(allocation.batchId,
          (unreturnedQuantityByBatch.get(allocation.batchId) || 0) + unreturned);
      }
      return invalid;
    });
    const allocationExceedsBatchDepletion = backupBatches.some((batch) =>
      (unreturnedQuantityByBatch.get(batch.id) || 0) > batch.receivedQty - batch.remainingQty
    );

    // The order-line snapshot and allocation ledger are two copies of the same
    // sale provenance. Validate both directions so a re-checksummed backup cannot
    // silently detach a refund from its original FIFO lots.
    const backupOrders = (rawTenantData.orders ?? []) as Order[];
    const orderByDisplayId = new Map<string, Order>();
    let invalidOrderAllocationSnapshot = false;
    for (const order of backupOrders) {
      if (!order || order.tenantId !== auth.tenantId || typeof order.displayId !== 'string' ||
          orderByDisplayId.has(order.displayId) || !Array.isArray(order.items)) {
        invalidOrderAllocationSnapshot = true;
        continue;
      }
      orderByDisplayId.set(order.displayId, order);
    }
    const ledgerByOrderLine = new Map<string, Map<string, { quantity: number; unitCostMmk: number }>>();
    for (const allocation of backupAllocations) {
      const order = orderByDisplayId.get(allocation.referenceId);
      const line = order?.items.find((item) => item.id === allocation.orderLineId);
      if (!order || !line || line.productId !== allocation.productId ||
          line.variantId !== allocation.variantId || line.quantity < allocation.quantity) {
        invalidOrderAllocationSnapshot = true;
        continue;
      }
      const lineKey = `${allocation.referenceId}::${allocation.orderLineId}`;
      const byBatch = ledgerByOrderLine.get(lineKey) || new Map<string, { quantity: number; unitCostMmk: number }>();
      const existing = byBatch.get(allocation.batchId);
      if (existing && existing.unitCostMmk !== allocation.unitCostMmk) {
        invalidOrderAllocationSnapshot = true;
      }
      byBatch.set(allocation.batchId, {
        quantity: (existing?.quantity || 0) + allocation.quantity,
        unitCostMmk: allocation.unitCostMmk,
      });
      ledgerByOrderLine.set(lineKey, byBatch);
    }
    for (const order of backupOrders) {
      for (const line of order.items) {
        const lineKey = `${order.displayId}::${line.id}`;
        const ledgerAllocations = ledgerByOrderLine.get(lineKey) || new Map<string, { quantity: number; unitCostMmk: number }>();
        const snapshot = Array.isArray(line.batchAllocations) ? line.batchAllocations : [];
        const snapshotByBatch = new Map<string, { quantity: number; unitCostMmk: number }>();
        for (const allocation of snapshot) {
          if (!allocation || typeof allocation.batchId !== 'string' ||
              !Number.isSafeInteger(allocation.quantity) || allocation.quantity <= 0 ||
              !Number.isSafeInteger(allocation.unitCostMmk) || allocation.unitCostMmk < 0) {
            invalidOrderAllocationSnapshot = true;
            continue;
          }
          const existing = snapshotByBatch.get(allocation.batchId);
          snapshotByBatch.set(allocation.batchId, {
            quantity: (existing?.quantity || 0) + allocation.quantity,
            unitCostMmk: allocation.unitCostMmk,
          });
        }
        if (ledgerAllocations.size !== snapshotByBatch.size) {
          if (ledgerAllocations.size > 0 || snapshotByBatch.size > 0) invalidOrderAllocationSnapshot = true;
          continue;
        }
        for (const [batchId, ledgerAllocation] of ledgerAllocations) {
          const orderSnapshot = snapshotByBatch.get(batchId);
          if (!orderSnapshot || orderSnapshot.quantity !== ledgerAllocation.quantity ||
              orderSnapshot.unitCostMmk !== ledgerAllocation.unitCostMmk) {
            invalidOrderAllocationSnapshot = true;
          }
        }
        if (snapshotByBatch.size > 0 &&
            [...snapshotByBatch.values()].reduce((total, item) => total + item.quantity, 0) !== line.quantity) {
          invalidOrderAllocationSnapshot = true;
        }
      }
    }
    if (invalidAllocation || allocationExceedsBatchDepletion || invalidOrderAllocationSnapshot) {
      res.status(400).json({ error: 'Backup validation failed: FIFO allocations contain duplicate IDs, invalid quantities/costs, or mismatched source-batch references.' });
      return;
    }
    const restoredStaff = rawTenantData.staff as any[];
    const validRoles = new Set(['store_owner', 'manager', 'cashier']);
    const staffInvalid = restoredStaff.some((member: any) =>
      typeof member.id !== 'string' || !member.id ||
      !validRoles.has(member.role) ||
      typeof member.active !== 'boolean' ||
      !member.permissions || typeof member.permissions !== 'object' ||
      ['viewCostPrice', 'applyDiscount', 'processRefund', 'manageCatalog', 'closeShift', 'editSettings']
        .some((key) => typeof member.permissions[key] !== 'boolean')
    );
    const authenticatedOwnerRestored = restoredStaff.some((member: any) =>
      member.id === auth.id && member.role === 'store_owner' && member.active === true
    );
    if (staffInvalid || !authenticatedOwnerRestored) {
      res.status(400).json({ error: 'Staff validation failed. Backup must contain valid non-platform staff roles and the currently signed-in active Store Owner account.' });
      return;
    }
    const canonical = JSON.stringify(rawTenantData, null, 2);
    const digest = crypto.createHash('sha256').update(canonical, 'utf-8').digest('hex');
    if (typeof backup.sha256 !== 'string' || backup.sha256 !== digest) {
      res.status(400).json({ error: 'Tenant backup checksum mismatch. The file may be damaged or modified.' });
      return;
    }

    const tenantData: Record<string, unknown> = { ...rawTenantData };
    if (tenantData.inventoryBatches === undefined) {
      const restoredProducts = tenantData.products as Product[];
      tenantData.inventoryBatches = restoredProducts.flatMap((product) => product.variants
        .filter((variant) => Number.isSafeInteger(variant.inventoryQty) && variant.inventoryQty > 0)
        .map((variant) => ({
          id: `legacy_${product.tenantId}_${variant.id}`,
          tenantId: product.tenantId, productId: product.id, variantId: variant.id,
          receivedAt: product.createdAt || new Date(0).toISOString(),
          receivedQty: variant.inventoryQty, remainingQty: variant.inventoryQty,
          unitCostMmk: Number.isSafeInteger(variant.costMmk) && variant.costMmk >= 0 ? variant.costMmk : 0,
          referenceId: 'LEGACY-TENANT-RESTORE', source: 'legacy_opening',
        })));
    }
    if (tenantData.inventoryBatchAllocations === undefined) tenantData.inventoryBatchAllocations = [];

    try {
      const existingTenant = db.tenants.find((item) => item.id === auth.tenantId);
      if (!existingTenant) {
        res.status(404).json({ error: 'This shop no longer exists. Tenant backup cannot create or provision a tenant.' });
        return;
      }

      // Keep platform-controlled subscription/plan fields from the live database.
      const restoredTenant = incomingTenant as unknown as Tenant;
      const nextDb = JSON.parse(JSON.stringify(db)) as PosDatabase;
      const targetTenant = nextDb.tenants.find((item) => item.id === auth.tenantId)!;
      targetTenant.name = String(restoredTenant.name || targetTenant.name).slice(0, 100);
      targetTenant.city = String(restoredTenant.city || targetTenant.city).slice(0, 100);
      targetTenant.ownerName = String(restoredTenant.ownerName || targetTenant.ownerName).slice(0, 100);
      targetTenant.ownerEmail = String(restoredTenant.ownerEmail || targetTenant.ownerEmail).slice(0, 254);
      if (['retail', 'restaurant', 'fashion'].includes(String(restoredTenant.businessMode))) {
        targetTenant.businessMode = restoredTenant.businessMode;
      }
      if (typeof restoredTenant.taxRatePercent === 'number' && restoredTenant.taxRatePercent >= 0 && restoredTenant.taxRatePercent <= 30) {
        targetTenant.taxRatePercent = restoredTenant.taxRatePercent;
      }
      targetTenant.receiptFooter = String(restoredTenant.receiptFooter || '').slice(0, 500);
      targetTenant.salesChannelId = targetTenant.salesChannelId;
      targetTenant.stockLocationId = targetTenant.stockLocationId;

      // Platform audit history and rental invoices are deliberately not tenant-restorable.
      // Keep them from the live database; only tenant-operational collections are replaced.
      for (const key of TENANT_BACKUP_COLLECTIONS) {
        const currentRows = (nextDb as unknown as Record<string, any[]>)[key] || [];
        const preserved = currentRows.filter((row: any) => row?.tenantId !== auth.tenantId);
        const restoredRows = tenantData[key] as any[];
        (nextDb as unknown as Record<string, any[]>)[key] = [...preserved, ...restoredRows];
      }
      targetTenant.staffCount = nextDb.staff.filter((member) => member.tenantId === auth.tenantId).length;

      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const safeName = auth.tenantId.replace(/[^a-zA-Z0-9_-]/g, '_');
      const safetyName = `tenant-${safeName}-pre-restore-${stamp}.json`;
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
      const safetyPayload = buildTenantBackupPayload(db, auth.tenantId);
      const safetyPath = path.join(BACKUP_DIR, safetyName);
      const safetyTemp = `${safetyPath}.tmp`;
      fs.writeFileSync(safetyTemp, JSON.stringify(safetyPayload, null, 2), 'utf-8');
      JSON.parse(fs.readFileSync(safetyTemp, 'utf-8'));
      fs.renameSync(safetyTemp, safetyPath);

      recordAudit(nextDb, req, {
        tenantId: auth.tenantId,
        tenantName: targetTenant.name,
        action: 'Tenant Backup Restored',
        detail: 'Store Owner restored a verified tenant-scoped backup. Platform subscription settings and other tenants were preserved.',
      });
      saveDb(nextDb);
      res.json({
        ok: true,
        safetyBackup: safetyName,
        message: 'This shop backup was restored. Other shops and platform subscription settings were preserved. Please sign in again.',
      });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Tenant restore failed.' });
    }
  });

  // Full database backup. This is intentionally restricted to Store Owner / Super Admin.
  app.get('/api/backup', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'super_admin') {
      res.status(403).json({ error: 'Only the Application Owner can create a full application backup.' });
      return;
    }
    const payload = buildBackupPayload(db, 'manual');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="Akt_MM-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json"`);
    res.send(JSON.stringify(payload, null, 2));
  });

  app.get('/api/backup/status', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'super_admin') {
      res.status(403).json({ error: 'Only the Application Owner can view global backup status.' });
      return;
    }
    let backups: Array<{ name: string; createdAt: string; sizeBytes: number }> = [];
    if (fs.existsSync(BACKUP_DIR)) {
      backups = fs.readdirSync(BACKUP_DIR).filter((name) => name.endsWith('.json')).map((name) => {
        const stat = fs.statSync(path.join(BACKUP_DIR, name));
        return { name, createdAt: stat.mtime.toISOString(), sizeBytes: stat.size };
      }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
    res.json({ automaticBackupEnabled: AUTO_BACKUP_ENABLED, intervalHours: 24, retentionCount: AUTO_BACKUP_RETENTION, backups });
  });

  // Restore is explicit and creates a verified safety copy before replacing the live DB.
  app.post('/api/backup/restore', (req: AuthenticatedRequest, res) => {
    const currentDb = ensureDb();
    const auth = requireAuth(req, res, currentDb);
    if (!auth) return;
    if (auth.role !== 'super_admin') {
      res.status(403).json({ error: 'Only the Application Owner can restore a full application backup.' });
      return;
    }
    const backup = req.body as { format?: string; version?: number; sha256?: string; database?: unknown; appName?: string; reason?: string; confirmationText?: string };
    if (backup.confirmationText !== 'RESTORE FULL APPLICATION BACKUP') {
      res.status(400).json({ error: 'Type exactly RESTORE FULL APPLICATION BACKUP to confirm this destructive action.' });
      return;
    }
    if (typeof backup.reason !== 'string' || backup.reason.trim().length < 10 || backup.reason.trim().length > 500) {
      res.status(400).json({ error: 'A reason of 10–500 characters is required for full application restore.' });
      return;
    }
    if (backup?.format !== 'KALA_POS_BACKUP' || backup.version !== 1 || !backup.database || typeof backup.database !== 'object') {
      res.status(400).json({ error: 'Unsupported or invalid backup file.' });
      return;
    }
    const database = backup.database as Record<string, unknown>;
    if (!Array.isArray(database.tenants) || !Array.isArray(database.products) ||
        !Array.isArray(database.orders) || !Array.isArray(database.staff)) {
      res.status(400).json({ error: 'Backup validation failed: required business data collections are missing.' });
      return;
    }
    const canonical = JSON.stringify(backup.database, null, 2);
    const digest = crypto.createHash('sha256').update(canonical, 'utf-8').digest('hex');
    // Validate the digest against the exact canonical database object before restore.
    if (typeof backup.sha256 !== 'string' || backup.sha256 !== digest) {
      res.status(400).json({ error: 'Backup checksum mismatch. The file may be damaged or modified.' });
      return;
    }
    const restoredDatabase = backup.database as PosDatabase;
    // Full business restore must never roll back the currently active Super Admin
    // credentials or MFA state. Backups may be older than a later password/2FA
    // enrollment, rotation, recovery-code use, or replay-counter update.
    const currentSecurity = currentDb.platformConfig;
    const restoredPlatformConfig = { ...restoredDatabase.platformConfig };
    const securityKeys = [
      'superAdminPasswordHash',
      'superAdminPasswordConfigured',
      'superAdminEnvControlled',
      'superAdminName',
      'superAdminTotpEnabled',
      'superAdminTotpSecretEncrypted',
      'superAdminTotpSecretIv',
      'superAdminTotpSecretAuthTag',
      'superAdminTotpLastCounter',
      'superAdminRecoveryCodeHashes',
      'superAdminRecoveryTokenHash',
    ] as const;
    for (const key of securityKeys) {
      const currentValue = currentSecurity?.[key];
      if (currentValue === undefined) delete restoredPlatformConfig[key];
      else restoredPlatformConfig[key] = currentValue as never;
    }
    restoredDatabase.platformConfig = restoredPlatformConfig;
    recordAudit(restoredDatabase, req, {
      tenantName: 'Platform Global',
      action: 'Full Application Backup Restored',
      detail: `Full application backup restored. Reason: ${backup.reason.trim()}.`,
    });
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const safetyName = `pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
      const safetyPath = path.join(DATA_DIR, safetyName);
      fs.copyFileSync(DB_FILE, safetyPath);
      const tempPath = `${DB_FILE}.restore.tmp`;
      fs.writeFileSync(tempPath, JSON.stringify(backup.database, null, 2), 'utf-8');
      JSON.parse(fs.readFileSync(tempPath, 'utf-8'));
      fs.renameSync(tempPath, DB_FILE);
      if (typeof backup.appName === 'string' && backup.appName.trim() && backup.appName.length <= 48) {
        writeAppSettings(backup.appName.trim());
      }
      persistRestoredDatabase(ensureDb());
      res.json({ ok: true, safetyBackup: safetyName, message: 'Backup restored. Please sign in again to reload the restored data.' });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Restore failed.' });
    }
  });

  app.get('/api/sync/changes', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    const tenantId = auth.tenantId;
    if (!tenantId || !db.tenants.some((tenant) => tenant.id === tenantId)) {
      res.status(403).json({ error: 'An authenticated tenant staff account is required for sync downlink.' });
      return;
    }
    const cursorRaw = typeof req.query.cursor === 'string' ? req.query.cursor : '0';
    const limitRaw = typeof req.query.limit === 'string' ? req.query.limit : '100';
    if (!/^\d+$/.test(cursorRaw) || !/^\d+$/.test(limitRaw)) {
      res.status(400).json({ error: 'Sync cursor and page size must be non-negative whole numbers.' });
      return;
    }
    const cursor = Number(cursorRaw);
    const limit = Number(limitRaw);
    let page;
    try {
      page = readTenantSyncChanges(db, tenantId, cursor, limit);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid sync cursor.' });
      return;
    }
    const projected = sanitizeDatabaseForUser(db, auth, Boolean(getEnvSuperAdminPassword()));
    const changes = page.changes.map((change) => {
      const isTenantScopedDelete = change.operation === 'delete' &&
        Boolean(change.payload) && typeof change.payload === 'object' &&
        (change.payload as { tenantId?: string; id?: string }).tenantId === tenantId &&
        (change.payload as { id?: string }).id === change.aggregateId;
      if (change.aggregateType === 'order') {
        const order = projected.orders.find((item) => item.id === change.aggregateId);
        return order ? { ...change, payload: order } : null;
      }
      if (change.aggregateType === 'product') {
        if (change.operation === 'delete') {
          if (!isTenantScopedDelete) return null;
          const tombstoneDb = {
            ...db,
            products: [...db.products.filter((item) => item.id !== change.aggregateId), change.payload as Product],
          } as PosDatabase;
          const deletedProduct = sanitizeDatabaseForUser(
            tombstoneDb, auth, Boolean(getEnvSuperAdminPassword()),
          ).products.find((item) => item.id === change.aggregateId);
          return deletedProduct ? { ...change, payload: deletedProduct } : null;
        }
        const product = projected.products.find((item) => item.id === change.aggregateId);
        return product ? { ...change, payload: product } : null;
      }
      if (change.aggregateType === 'customer') {
        if (change.operation === 'delete') {
          if (!isTenantScopedDelete) return null;
          const tombstoneDb = {
            ...db,
            customers: [...db.customers.filter((item) => item.id !== change.aggregateId), change.payload as Customer],
          } as PosDatabase;
          const deletedCustomer = sanitizeDatabaseForUser(
            tombstoneDb, auth, Boolean(getEnvSuperAdminPassword()),
          ).customers.find((item) => item.id === change.aggregateId);
          return deletedCustomer ? { ...change, payload: deletedCustomer } : null;
        }
        const customer = projected.customers.find((item) => item.id === change.aggregateId);
        return customer ? { ...change, payload: customer } : null;
      }
      if (change.aggregateType === 'customer_credit') {
        const transaction = projected.creditTransactions.find((item) => item.id === change.aggregateId);
        return transaction ? { ...change, payload: transaction } : null;
      }
      if (change.aggregateType === 'expense') {
        const expense = projected.expenses.find((item) => item.id === change.aggregateId);
        return expense ? { ...change, payload: expense } : null;
      }
      if (change.aggregateType === 'held_ticket') {
        if (change.operation === 'delete') return isTenantScopedDelete ? change : null;
        const ticket = projected.heldTickets.find((item) => item.id === change.aggregateId);
        return ticket ? { ...change, payload: ticket } : null;
      }
      if (change.aggregateType === 'shift') {
        const shift = projected.shifts.find((item) => item.id === change.aggregateId);
        return shift ? { ...change, payload: shift } : null;
      }
      if (change.aggregateType === 'table') {
        if (change.operation === 'delete') return isTenantScopedDelete ? change : null;
        const table = projected.tables.find((item) => item.id === change.aggregateId);
        return table ? { ...change, payload: table } : null;
      }
      if (change.aggregateType === 'approval_request') {
        const approval = projected.inventoryApprovalRequests.find((item) => item.id === change.aggregateId);
        if (!approval || (!canReviewInventoryApproval(auth) && approval.makerId !== auth.id)) return null;
        return { ...change, payload: approval };
      }
      if (change.aggregateType === 'stock_movement') return change;
      return null;
    }).filter((change): change is NonNullable<typeof change> => change !== null);
    res.json({
      tenantId,
      changes,
      nextCursor: page.nextCursor,
      latestRevision: page.latestRevision,
      hasMore: page.hasMore,
      supportedAggregates: ['order', 'product', 'stock_movement', 'customer', 'shift', 'table', 'approval_request', 'customer_credit', 'expense', 'held_ticket'],
    });
  });

  app.get('/api/bootstrap', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    // Ensure legacy tenant branch metadata exists before returning the tenant-scoped bootstrap.
    if (auth.tenantId && ensureTenantLocations(db, auth.tenantId)) saveDb(db);
    const cleanDb = sanitizeDatabaseForUser(db, auth, Boolean(getEnvSuperAdminPassword()));
    const staffWithSignInIds = cleanDb.staff.map((member) => ({
      ...member,
      signInId: auth.role === 'store_owner' || auth.role === 'super_admin'
        ? (db.staffSignInIdentities || []).find((mapping) =>
            mapping.staffId === member.id && mapping.tenantId === member.tenantId && mapping.status === 'active'
          )?.signInId
        : undefined,
    }));
    res.json({ ...cleanDb, staff: staffWithSignInIds, currentUser: auth });
  });


  app.get('/api/plans', (req: AuthenticatedRequest, res) => {
    const db = ensureDb(); const auth = requireAuth(req, res, db); if (!auth) return;
    if (auth.role !== 'super_admin') { res.status(403).json({ error: 'Super Admin role required.' }); return; }
    res.json({ plans: Object.values(getPlanCatalog(db)) });
  });
  app.post('/api/plans', (req: AuthenticatedRequest, res) => {
    const db = ensureDb(); const auth = requireAuth(req, res, db); if (!auth) return;
    if (auth.role !== 'super_admin') { res.status(403).json({ error: 'Super Admin role required.' }); return; }
    const body = req.body as Partial<PlanDefinition> & { reason?: string; confirmationText?: string };
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'A valid plan creation object is required.' }); return;
    }
    if (typeof body.tier !== 'string' || typeof body.name !== 'string' || typeof body.reason !== 'string' ||
        (body.targetAudience !== undefined && typeof body.targetAudience !== 'string')) {
      res.status(400).json({ error: 'Plan code, name, reason, and target audience must be text values.' }); return;
    }
    const tier = body.tier.trim().toLowerCase(), name = body.name.trim(), reason = body.reason.trim();
    if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(tier) || getPlanCatalog(db)[tier]) { res.status(400).json({ error: 'Plan code must be unique (2–40 lowercase letters, numbers, _ or -).' }); return; }
    if (!name || name.length > 60 || reason.length < 10 || reason.length > 500 || body.confirmationText !== `CREATE PLAN ${tier.toUpperCase()}`) { res.status(400).json({ error: 'Plan name, reason (10–500 chars), and exact confirmation are required.' }); return; }
    if (body.targetAudience !== undefined && body.targetAudience.length > 120) {
      res.status(400).json({ error: 'Target audience must be text of at most 120 characters.' }); return;
    }
    const nums = [body.monthlyFeeMmk, body.maxProducts, body.maxStaff, body.maxLocations];
    if (nums.some(v => typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) || typeof body.offlineSync !== 'boolean') { res.status(400).json({ error: 'Price and limits must be positive whole numbers.' }); return; }
    const plan: PlanDefinition = { tier, name, targetAudience: String(body.targetAudience || '').trim().slice(0,120), monthlyFeeMmk: body.monthlyFeeMmk!, maxProducts: body.maxProducts!, maxStaff: body.maxStaff!, maxLocations: body.maxLocations!, offlineSync: body.offlineSync!, isActive: true };
    db.planDefinitions = [...Object.values(getPlanCatalog(db)), plan];
    recordAudit(db, req, { tenantName: 'Platform Global', action: 'Subscription Plan Created', detail: `Created ${name} (${tier}). Reason: ${reason}` });
    saveDb(db); res.status(201).json({ plan });
  });
  app.patch('/api/plans/:tier', (req: AuthenticatedRequest, res) => {
    const db = ensureDb(); const auth = requireAuth(req, res, db); if (!auth) return;
    if (auth.role !== 'super_admin') { res.status(403).json({ error: 'Super Admin role required.' }); return; }
    const body = req.body as Partial<PlanDefinition> & { reason?: string; confirmationText?: string };
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'A valid plan update object is required.' }); return;
    }
    const tier = String(req.params.tier || '').toLowerCase(), catalog = getPlanCatalog(db), current = catalog[tier];
    if (!current) { res.status(404).json({ error: 'Plan not found.' }); return; }
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 10 || reason.length > 500 || body.confirmationText !== `SAVE PLAN ${tier.toUpperCase()}`) {
      res.status(400).json({ error: 'Reason and exact confirmation are required.' }); return;
    }
    if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 60)) {
      res.status(400).json({ error: 'Plan name must be a non-empty string of at most 60 characters.' }); return;
    }
    if (body.targetAudience !== undefined && (typeof body.targetAudience !== 'string' || body.targetAudience.length > 120)) {
      res.status(400).json({ error: 'Target audience must be text of at most 120 characters.' }); return;
    }
    if (body.offlineSync !== undefined && typeof body.offlineSync !== 'boolean') {
      res.status(400).json({ error: 'Offline Sync must be a boolean value.' }); return;
    }
    const numericFields: Array<keyof Pick<PlanDefinition, 'monthlyFeeMmk' | 'maxProducts' | 'maxStaff' | 'maxLocations'>> =
      ['monthlyFeeMmk', 'maxProducts', 'maxStaff', 'maxLocations'];
    for (const field of numericFields) {
      const value = body[field];
      if (value !== undefined && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)) {
        res.status(400).json({ error: 'Price and limits must be positive whole numbers.' }); return;
      }
    }
    const next: PlanDefinition = {
      ...current,
      ...(body.name !== undefined ? { name: body.name.trim() } : {}),
      ...(body.targetAudience !== undefined ? { targetAudience: body.targetAudience.trim() } : {}),
      ...(body.monthlyFeeMmk !== undefined ? { monthlyFeeMmk: body.monthlyFeeMmk } : {}),
      ...(body.maxProducts !== undefined ? { maxProducts: body.maxProducts } : {}),
      ...(body.maxStaff !== undefined ? { maxStaff: body.maxStaff } : {}),
      ...(body.maxLocations !== undefined ? { maxLocations: body.maxLocations } : {}),
      ...(body.offlineSync !== undefined ? { offlineSync: body.offlineSync } : {}),
    };
    db.planDefinitions = Object.values({ ...catalog, [tier]: next });
    recordAudit(db, req, { tenantName: 'Platform Global', action: 'Subscription Plan Updated', detail: `Updated ${next.name} (${tier}). Reason: ${reason}` });
    saveDb(db); res.json({ plan: next });
  });
  app.post('/api/plans/:tier/deactivate', (req: AuthenticatedRequest, res) => {
    const db = ensureDb(); const auth = requireAuth(req, res, db); if (!auth) return;
    if (auth.role !== 'super_admin') { res.status(403).json({ error: 'Super Admin role required.' }); return; }
    const tier = String(req.params.tier || '').toLowerCase(), catalog = getPlanCatalog(db), current = catalog[tier];
    if (!current) { res.status(404).json({ error: 'Plan not found.' }); return; }
    if (!isPlanActive(current)) { res.status(409).json({ error: 'Plan is already deactivated.' }); return; }
    const body = req.body as { reason?: string; confirmationText?: string };
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'A valid plan deactivation object is required.' }); return;
    }
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 10 || reason.length > 500 || body.confirmationText !== `DEACTIVATE PLAN ${tier.toUpperCase()}`) {
      res.status(400).json({ error: 'A reason (10–500 characters) and exact deactivation confirmation are required.' }); return;
    }
    const activePlanCount = Object.values(catalog).filter((plan) => isPlanActive(plan)).length;
    if (activePlanCount <= 1) { res.status(409).json({ error: 'At least one active subscription plan must remain available.' }); return; }
    const assignedTenantCount = db.tenants.filter((tenant) => tenant.planTier === tier).length;
    const next = { ...current, isActive: false };
    db.planDefinitions = Object.values({ ...catalog, [tier]: next });
    recordAudit(db, req, { tenantName: 'Platform Global', action: 'Subscription Plan Deactivated', detail: `Deactivated ${current.name} (${tier}); ${assignedTenantCount} existing tenant(s) retain their assignment. Reason: ${reason}` });
    saveDb(db); res.json({ plan: next, assignedTenantCount });
  });

  app.get('/api/tenants/:id/locations', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    const tenant = db.tenants.find((item) => item.id === req.params.id);
    if (!tenant) { res.status(404).json({ error: 'Tenant not found.' }); return; }
    if (!assertTenantAccess(auth, tenant.id, res)) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    const changed = ensureTenantLocations(db, tenant.id);
    if (changed) saveDb(db);
    res.json({ locations: (db.locations || []).filter((item) => item.tenantId === tenant.id) });
  });

  app.post('/api/tenants/:id/locations', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    const tenant = db.tenants.find((item) => item.id === req.params.id);
    if (!tenant) { res.status(404).json({ error: 'Tenant not found.' }); return; }
    if (!assertTenantAccess(auth, tenant.id, res)) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (!hasPermission(auth, 'editSettings')) { res.status(403).json({ error: 'Store settings permission is required to manage branches.' }); return; }
    const body = req.body as { name?: unknown; code?: unknown; address?: unknown; phone?: unknown; confirmationText?: unknown };
    const name = typeof body?.name === 'string' ? body.name.trim().replace(/\\s+/g, ' ') : '';
    const code = typeof body?.code === 'string' ? body.code.trim().toUpperCase() : '';
    const address = typeof body?.address === 'string' ? body.address.trim() : '';
    const phone = typeof body?.phone === 'string' ? body.phone.trim() : '';
    if (name.length < 2 || name.length > 80 || !/^[A-Z0-9][A-Z0-9_-]{1,19}$/.test(code) || address.length > 200 || phone.length > 32) {
      res.status(400).json({ error: 'Branch name (2–80 chars), code (2–20 letters/numbers/_/-), address (max 200), or phone (max 32) is invalid.' }); return;
    }
    if (body.confirmationText !== `CREATE BRANCH ${name}`) {
      res.status(400).json({ error: `Type exactly "CREATE BRANCH ${name}" to confirm this branch.` }); return;
    }
    ensureTenantLocations(db, tenant.id);
    const locations = (db.locations || []).filter((item) => item.tenantId === tenant.id);
    if (locations.some((item) => item.code.toUpperCase() === code)) { res.status(409).json({ error: 'A branch with this code already exists in this tenant.' }); return; }
    const plan = getPlanCatalog(db)[tenant.planTier];
    const activeCount = locations.filter((item) => item.isActive).length;
    if (!plan || activeCount >= plan.maxLocations) {
      res.status(409).json({ error: `Branch limit reached. Your assigned plan allows ${plan?.maxLocations ?? 0} active branch(es).`, code: 'LOCATION_LIMIT_REACHED' }); return;
    }
    const location = {
      id: `loc_${crypto.randomUUID()}`, tenantId: tenant.id, name, code,
      ...(address ? { address } : {}), ...(phone ? { phone } : {}),
      isActive: true, createdAt: new Date().toISOString(),
    };
    db.locations!.push(location);
    recordAudit(db, req, { tenantId: tenant.id, tenantName: tenant.name, action: 'Branch Created', detail: `Created branch ${name} (${code}).` });
    saveDb(db);
    res.status(201).json({ location });
  });

  app.patch('/api/tenants/:id/locations/:locationId', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    const tenant = db.tenants.find((item) => item.id === req.params.id);
    if (!tenant) { res.status(404).json({ error: 'Tenant not found.' }); return; }
    if (!assertTenantAccess(auth, tenant.id, res)) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (!hasPermission(auth, 'editSettings')) { res.status(403).json({ error: 'Store settings permission is required to manage branches.' }); return; }
    const body = req.body as { isActive?: unknown; confirmationText?: unknown };
    if (typeof body?.isActive !== 'boolean') { res.status(400).json({ error: 'isActive must be a boolean.' }); return; }
    const location = (db.locations || []).find((item) => item.id === req.params.locationId && item.tenantId === tenant.id);
    if (!location) { res.status(404).json({ error: 'Branch not found in this tenant.' }); return; }
    const verb = body.isActive ? 'ACTIVATE' : 'DEACTIVATE';
    if (body.confirmationText !== `${verb} BRANCH ${location.code}`) {
      res.status(400).json({ error: `Type exactly "${verb} BRANCH ${location.code}" to confirm.` }); return;
    }
    if (!body.isActive && location.isActive) {
      const activeCount = (db.locations || []).filter((item) => item.tenantId === tenant.id && item.isActive).length;
      if (activeCount <= 1) { res.status(409).json({ error: 'The final active branch cannot be deactivated.' }); return; }
    }
    if (body.isActive && !location.isActive) {
      const plan = getPlanCatalog(db)[tenant.planTier];
      const activeCount = (db.locations || []).filter((item) => item.tenantId === tenant.id && item.isActive).length;
      if (!plan || activeCount >= plan.maxLocations) {
        res.status(409).json({ error: `Branch limit reached. Your assigned plan allows ${plan?.maxLocations ?? 0} active branch(es).`, code: 'LOCATION_LIMIT_REACHED' }); return;
      }
    }
    location.isActive = body.isActive;
    recordAudit(db, req, { tenantId: tenant.id, tenantName: tenant.name, action: body.isActive ? 'Branch Activated' : 'Branch Deactivated', detail: `${body.isActive ? 'Activated' : 'Deactivated'} branch ${location.name} (${location.code}).` });
    saveDb(db);
    res.json({ location });
  });

  app.post('/api/tenants', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'super_admin') {
      res.status(403).json({ error: 'Super Admin role required to provision new tenants.' });
      return;
    }
    const body = req.body as {
      name?: string;
      city?: string;
      ownerName?: string;
      ownerEmail?: string;
      ownerPassword?: string;
      businessMode?: BusinessMode;
      planTier?: PlanTier;
    };

    if (!body.name?.trim() || !body.ownerName?.trim()) {
      res.status(400).json({ error: 'Store name and owner name are required.' });
      return;
    }

    if (body.ownerPassword) {
      const pwErr = validatePasswordStrength(body.ownerPassword);
      if (pwErr) {
        res.status(400).json({ error: pwErr });
        return;
      }
    }

    const planTier: PlanTier = body.planTier || 'starter';
    const plan = getPlanCatalog(db)[planTier];
    if (!isPlanActive(plan)) {
      res.status(400).json({ error: 'Choose an active subscription plan before creating a tenant.' });
      return;
    }
    const businessMode: BusinessMode =
      body.businessMode === 'restaurant' || body.businessMode === 'fashion' ? body.businessMode : 'retail';
    const id = `ten_${Date.now()}`;
    const expires = new Date();
    expires.setDate(expires.getDate() + (db.platformConfig?.defaultTrialDays || 30));

    const newTenant: Tenant = {
      id,
      name: body.name.trim(),
      city: body.city?.trim() || 'Yangon',
      ownerName: body.ownerName.trim(),
      ownerEmail: body.ownerEmail?.trim() || `owner@${id}.mm`,
      businessMode,
      planTier,
      status: 'active',
      expiresAt: expires.toISOString(),
      monthlyFeeMmk: plan.monthlyFeeMmk,
      taxRatePercent: 5,
      receiptFooter: `Thank you for visiting ${body.name.trim()}.`,
      salesChannelId: `sc_${id.slice(-6).toUpperCase()}`,
      stockLocationId: `sloc_${id.slice(-6).toUpperCase()}`,
      staffCount: 1,
      createdAt: new Date().toISOString(),
    };

    db.tenants.push(newTenant);
    if (!Array.isArray(db.locations)) db.locations = [];
    db.locations.push({ id: newTenant.stockLocationId, tenantId: newTenant.id, name: 'Main Branch', code: 'MAIN', isActive: true, createdAt: newTenant.createdAt });
    const starterProducts = createStarterProductsForTenant(newTenant);
    db.products.push(...starterProducts);
    for (const product of starterProducts) for (const variant of product.variants) {
      recordInventoryBatchReceipt(db, product, variant, variant.inventoryQty, 'TENANT-STARTER-OPENING', 'legacy_opening');
    }

    const ownerStaff: StaffMember = {
      id: `stf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      tenantId: newTenant.id,
      name: newTenant.ownerName,
      email: newTenant.ownerEmail,
      role: 'store_owner',
      passwordHash: body.ownerPassword ? hashPassword(body.ownerPassword) : undefined,
      active: true,
      permissions: defaultPermissionsForRole('store_owner'),
      createdAt: new Date().toISOString(),
    };
    const ownerSignInId = allocateStaffSignInId(db.staffSignInIdentities || []);
    db.staff.push(ownerStaff);
    db.staffSignInIdentities = [...(db.staffSignInIdentities || []), {
      signInId: ownerSignInId, tenantId: newTenant.id, staffId: ownerStaff.id,
      status: 'active', formatVersion: 1, assignedAt: ownerStaff.createdAt,
    }];

    if (businessMode === 'restaurant') {
      for (let i = 1; i <= 4; i++) {
        db.tables.push({
          id: `tbl_${id}_${i}`,
          tenantId: id,
          label: `Table 0${i}`,
          seats: i <= 2 ? 2 : 4,
          status: 'available',
        });
      }
    }

    recordAudit(db, req, {
      tenantId: newTenant.id,
      tenantName: newTenant.name,
      action: 'Tenant Provisioned',
      detail: `Created ${plan.name} plan in ${businessMode} mode.`,
    });

    saveDb(db);
    res.status(201).json({ tenant: newTenant, ownerSignInId, products: starterProducts });
  });

  app.patch('/api/tenants/:id', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    const tenant = db.tenants.find((t) => t.id === req.params.id);
    if (!tenant) {
      res.status(404).json({ error: 'Tenant not found.' });
      return;
    }
    if (!assertTenantAccess(auth, tenant.id, res)) return;

    const body = req.body as {
      reason?: string;
      planTier?: PlanTier;
      status?: TenantStatus;
      renewDays?: number;
      businessMode?: BusinessMode;
      taxRatePercent?: number;
      receiptFooter?: string;
      name?: string;
      city?: string;
      ownerName?: string;
      ownerEmail?: string;
      monthlyFeeMmk?: number;
      expiresAt?: string;
      customMaxProducts?: number | null;
      customMaxStaff?: number | null;
      featureFlags?: Partial<TenantFeatureFlags>;
      confirmationText?: string;
    };

    const requiresTenantConfirmation =
      auth.role === 'super_admin' && (
        body.planTier !== undefined ||
        body.status !== undefined ||
        body.renewDays !== undefined ||
        body.monthlyFeeMmk !== undefined ||
        body.expiresAt !== undefined ||
        body.customMaxProducts !== undefined ||
        body.customMaxStaff !== undefined ||
        body.featureFlags !== undefined ||
        body.businessMode !== undefined ||
        body.name !== undefined ||
        body.city !== undefined ||
        body.ownerName !== undefined ||
        body.ownerEmail !== undefined ||
        body.taxRatePercent !== undefined ||
        body.receiptFooter !== undefined
      );
    if (body.status !== undefined && body.renewDays !== undefined) {
      res.status(400).json({ error: 'Choose either a status change or a renewal action, not both in one request.' });
      return;
    }
    if (auth.role === 'super_admin' && tenant.id !== auth.tenantId && (typeof body.reason !== 'string' || body.reason.trim().length < 10 || body.reason.trim().length > 500)) {
      res.status(400).json({ error: 'A reason of 10–500 characters is required for every change to another tenant.' });
      return;
    }
    if (requiresTenantConfirmation && body.confirmationText !== `SAVE ${tenant.name}`) {
      res.status(400).json({ error: `Type exactly "SAVE ${tenant.name}" to confirm this tenant change.` });
      return;
    }

    const isPlanOrStatusEdit =
      body.planTier !== undefined ||
      body.status !== undefined ||
      body.renewDays !== undefined ||
      body.monthlyFeeMmk !== undefined ||
      body.expiresAt !== undefined ||
      body.customMaxProducts !== undefined ||
      body.customMaxStaff !== undefined ||
      body.featureFlags !== undefined;
    if (isPlanOrStatusEdit && auth.role !== 'super_admin') {
      res.status(403).json({ error: 'Only Super Admin can change subscription plan, status, or module flags.' });
      return;
    }
    if (!isPlanOrStatusEdit && !hasPermission(auth, 'editSettings')) {
      res.status(403).json({ error: 'Your role does not have permission to modify store settings.' });
      return;
    }

    if (body.planTier) {
      const selectedPlan = getPlanCatalog(db)[body.planTier];
      if (!selectedPlan) { res.status(400).json({ error: 'Selected subscription plan does not exist.' }); return; }
      if (body.planTier !== tenant.planTier && !isPlanActive(selectedPlan)) {
        res.status(400).json({ error: 'A deactivated plan cannot be newly assigned to a tenant.' }); return;
      }
      tenant.planTier = body.planTier;
      if (typeof body.monthlyFeeMmk !== 'number') {
        tenant.monthlyFeeMmk = selectedPlan.monthlyFeeMmk;
      }
      recordAudit(db, req, {
        tenantId: tenant.id,
        tenantName: tenant.name,
        action: 'Plan Updated',
        detail: `Switched subscription plan to ${selectedPlan.name}.`,
      });
    }
    if (typeof body.monthlyFeeMmk === 'number' && body.monthlyFeeMmk >= 0) {
      tenant.monthlyFeeMmk = Math.round(body.monthlyFeeMmk);
    }
    if (typeof body.expiresAt === 'string' && !Number.isNaN(Date.parse(body.expiresAt))) {
      tenant.expiresAt = new Date(body.expiresAt).toISOString();
    }
    if (typeof body.city === 'string' && body.city.trim()) {
      tenant.city = body.city.trim();
    }
    if (typeof body.ownerName === 'string' && body.ownerName.trim()) {
      tenant.ownerName = body.ownerName.trim();
    }
    if (typeof body.ownerEmail === 'string' && body.ownerEmail.trim()) {
      tenant.ownerEmail = body.ownerEmail.trim();
    }
    if (body.status && ['active', 'trial', 'suspended'].includes(body.status)) {
      tenant.status = body.status;
      recordAudit(db, req, {
        tenantId: tenant.id,
        tenantName: tenant.name,
        action: body.status === 'suspended' ? 'Tenant Suspended' : 'Tenant Activated',
        detail: `Subscription status changed to ${body.status}.`,
      });
    }
    if (typeof body.renewDays === 'number' && body.renewDays > 0) {
      const currentExpiry = new Date(tenant.expiresAt);
      const base = currentExpiry > new Date() ? currentExpiry : new Date();
      base.setDate(base.getDate() + body.renewDays);
      tenant.expiresAt = base.toISOString();
      tenant.status = 'active';
      recordAudit(db, req, {
        tenantId: tenant.id,
        tenantName: tenant.name,
        action: 'Subscription Renewed',
        detail: `Extended rental by +${body.renewDays} days.`,
      });
    }
    if (body.customMaxProducts !== undefined) {
      tenant.customMaxProducts =
        typeof body.customMaxProducts === 'number' && body.customMaxProducts > 0
          ? Math.round(body.customMaxProducts)
          : undefined;
    }
    if (body.customMaxStaff !== undefined) {
      tenant.customMaxStaff =
        typeof body.customMaxStaff === 'number' && body.customMaxStaff > 0
          ? Math.round(body.customMaxStaff)
          : undefined;
    }
    if (body.featureFlags) {
      const currentFlags: TenantFeatureFlags = tenant.featureFlags || {
        retailMode: true,
        restaurantMode: true,
        fashionMode: true,
        receiptPrinting: true,
        staffRbac: true,
      };
      tenant.featureFlags = { ...currentFlags, ...body.featureFlags };
      recordAudit(db, req, {
        tenantId: tenant.id,
        tenantName: tenant.name,
        action: 'Feature Modules Updated',
        detail: `Updated allowed modules for ${tenant.name}.`,
      });
    }
    if (body.businessMode && ['retail', 'restaurant', 'fashion'].includes(body.businessMode)) {
      tenant.businessMode = body.businessMode;
      if (body.businessMode === 'restaurant' && !db.tables.some((tbl) => tbl.tenantId === tenant.id)) {
        for (let i = 1; i <= 4; i++) {
          db.tables.push({
            id: `tbl_${tenant.id}_${i}`,
            tenantId: tenant.id,
            label: `Table 0${i}`,
            seats: i <= 2 ? 2 : 4,
            status: 'available',
          });
        }
      }
      recordAudit(db, req, {
        tenantId: tenant.id,
        tenantName: tenant.name,
        action: 'Store Mode Switched',
        detail: `Business mode changed to ${body.businessMode}.`,
      });
    }
    if (typeof body.taxRatePercent === 'number' && body.taxRatePercent >= 0 && body.taxRatePercent <= 30) {
      tenant.taxRatePercent = body.taxRatePercent;
    }
    if (typeof body.receiptFooter === 'string') {
      tenant.receiptFooter = body.receiptFooter.trim();
    }
    if (typeof body.name === 'string' && body.name.trim()) {
      tenant.name = body.name.trim();
    }

    if (auth.role === 'super_admin' && tenant.id !== auth.tenantId) {
      recordAudit(db, req, {
        tenantId: tenant.id,
        tenantName: tenant.name,
        action: 'Cross-Tenant Administration',
        detail: `Reason: ${body.reason!.trim()}. Updated tenant settings.`,
      });
    }
    saveDb(db);
    res.json({ tenant });
  });

  app.delete('/api/tenants/:id', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'super_admin') {
      res.status(403).json({ error: 'Super Admin role required to delete tenants.' });
      return;
    }
    const idx = db.tenants.findIndex((t) => t.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Tenant not found.' });
      return;
    }
    const tenantToDelete = db.tenants[idx];
    const deleteBody = req.body as { confirmationText?: unknown; reason?: unknown };
    if (typeof deleteBody.reason !== 'string' || deleteBody.reason.trim().length < 10 || deleteBody.reason.trim().length > 500) {
      res.status(400).json({ error: 'A reason of 10–500 characters is required before deleting a tenant.' });
      return;
    }
    const confirmationText = (req.body as { confirmationText?: unknown } | undefined)?.confirmationText;
    if (confirmationText !== `DELETE ${tenantToDelete.name}`) {
      res.status(400).json({ error: `Type exactly "DELETE ${tenantToDelete.name}" to confirm tenant deletion.` });
      return;
    }
    if (db.tenants.length <= 1) {
      res.status(400).json({ error: 'Cannot delete the last remaining tenant store.' });
      return;
    }
    const archived = tenantToDelete;
    archived.status = 'suspended';
    recordAudit(db, req, {
      tenantId: archived.id,
      tenantName: archived.name,
      action: 'Tenant Archived',
      detail: `Archived shop ${archived.name} (${archived.city}); all operational, financial, staff and invoice history retained. Reason: ${deleteBody.reason.trim()}.`,
    });
    saveDb(db);
    res.json({ ok: true, archived: true, tenant: archived });
  });

  // Maker–Checker request lifecycle. These APIs never mutate inventory on submission.
  app.post('/api/inventory-approvals', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (!canSubmitInventoryApproval(auth)) {
      res.status(403).json({ error: 'Maker permission required to submit catalog or inventory changes.' });
      return;
    }
    const body = req.body as { action?: InventoryApprovalRequest['action']; tenantId?: string; productId?: string; summary?: string; payload?: Record<string, unknown>; syncEventId?: string };
    const actions: InventoryApprovalRequest['action'][] = ['product_create', 'product_update', 'product_delete', 'bulk_import', 'stock_adjustment', 'ledger_entry', 'pricing_rule_upsert', 'bulk_price_update'];
    if (!body.action || !actions.includes(body.action) || !body.payload || typeof body.payload !== 'object' || Array.isArray(body.payload)) {
      res.status(400).json({ error: 'A supported action and object payload are required.' });
      return;
    }
    const payload = body.payload as Record<string, any>;
    const productId = body.productId || payload.productId || (body.action === 'product_update' || body.action === 'product_delete' ? payload.id : undefined);
    const product = productId ? db.products.find((item) => item.id === productId) : undefined;
    const tenantId = body.tenantId || payload.tenantId || product?.tenantId;
    const tenant = db.tenants.find((item) => item.id === tenantId);
    if (!tenant) { res.status(404).json({ error: 'Store tenant not found.' }); return; }
    if (!assertTenantAccess(auth, tenant.id, res)) return;
    const syncEventId = typeof body.syncEventId === 'string' && body.syncEventId.trim()
      ? body.syncEventId.trim()
      : crypto.randomUUID();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(syncEventId)) {
      res.status(400).json({ error: 'Sync event ID must be a UUID.' }); return;
    }
    const requestFingerprint = crypto.createHash('sha256').update(JSON.stringify({
      action: body.action, tenantId: tenant.id, productId: body.productId || payload.productId,
      summary: String(body.summary || `${body.action.replaceAll('_', ' ')} request`).trim().slice(0, 240),
      payload,
    })).digest('hex');
    const previousChange = (db.tenantSyncChanges || []).find(
      (change) => change.tenantId === tenant.id && change.eventId === syncEventId,
    );
    if (previousChange) {
      if (previousChange.payloadFingerprint !== requestFingerprint) {
        res.status(409).json({ error: 'Sync event ID was already used with different inventory approval details.' }); return;
      }
      const previousRequest = (db.inventoryApprovalRequests || []).find((item) => item.id === previousChange.aggregateId);
      if (!previousRequest) { res.status(409).json({ error: 'Previously accepted inventory approval request is no longer available.' }); return; }
      res.status(200).json({
        request: previousRequest, idempotentReplay: true,
        syncReceipt: { eventId: syncEventId, tenantId: tenant.id, acceptedRevision: previousChange.revision },
      });
      return;
    }
    if (db.platformConfig?.maintenanceReadOnly) { res.status(403).json({ error: 'Platform is currently in global read-only maintenance mode.' }); return; }
    if (tenant.status === 'suspended') { res.status(403).json({ error: 'Store subscription is suspended.' }); return; }
    if (productId && (!product || product.tenantId !== tenant.id)) { res.status(404).json({ error: 'Product not found in this tenant.' }); return; }
    if (body.action === 'product_update' || body.action === 'product_delete' || body.action === 'stock_adjustment' || body.action === 'ledger_entry' || body.action === 'pricing_rule_upsert') {
      if (!product) { res.status(400).json({ error: 'This action requires an existing productId.' }); return; }
    }
    let identityCandidates: Array<{ sku: string; barcode: string }> = [];
    let identityExcludeProductId: string | undefined;
    if (body.action === 'product_create') {
      const proposed = Array.isArray(payload.variants) && payload.variants.length ? payload.variants : [payload];
      identityCandidates = proposed.map((item: Record<string, unknown>) => ({
        sku: String(item.sku || ''),
        barcode: String(item.barcode || ''),
      }));
    } else if (body.action === 'product_update' && Array.isArray(payload.changes?.variants)) {
      identityExcludeProductId = product!.id;
      identityCandidates = payload.changes.variants.map((item: Record<string, unknown>) => ({
        sku: String(item.sku || ''),
        barcode: String(item.barcode || ''),
      }));
    } else if (body.action === 'bulk_import' && Array.isArray(payload.rows)) {
      const importMode = String(payload.importMode || 'create_new');
      if (!['create_new', 'restock_existing', 'restock_or_create'].includes(importMode)) {
        res.status(400).json({ error: 'Invalid CSV import mode.' }); return;
      }
      const unmatchedRows: Array<{ sku: string; barcode: string }> = [];
      const matchedVariantIds = new Set<string>();
      for (const [index, row] of payload.rows.entries()) {
        if (importMode === 'create_new') {
          // SKU upsert is an intentional update to the selected existing variant,
          // not a new identity claim. Keep duplicate-identity checks for genuinely
          // new rows and for callers that explicitly disable upsert.
          const existingSku = payload.upsertBySku !== false && String(row.sku || '').trim()
            ? db.products.flatMap((item) => item.variants.map((variant) => ({ product: item, variant })))
                .find(({ product: item, variant }) =>
                  item.tenantId === tenant.id &&
                  variant.sku.toLowerCase() === String(row.sku).trim().toLowerCase())
            : undefined;
          if (!existingSku) {
            unmatchedRows.push({ sku: String(row.sku || ''), barcode: String(row.barcode || '') });
          } else if (row.barcode && existingSku.variant.barcode &&
            String(row.barcode).trim() !== existingSku.variant.barcode) {
            res.status(409).json({ error: `CSV row ${index + 1}: Barcode does not match the existing SKU target.` });
            return;
          }
          continue;
        }
        const hasSelectedCatalogIds = Boolean(row.productId || row.variantId);
        const resolved = hasSelectedCatalogIds
          ? resolveExistingInventoryTarget(db.products, tenant.id, row)
          : resolveExistingCsvVariant(db.products, tenant.id, row);
        if (resolved.error) { res.status(409).json({ error: `CSV row ${index + 1}: ${resolved.error}` }); return; }
        if ((importMode === 'restock_existing' || importMode === 'restock_or_create') &&
            parsePositiveWholeRestockQuantity(row.inventoryQty) === null) {
          res.status(400).json({ error: `CSV row ${index + 1}: Restock quantity must be a positive whole number.` }); return;
        }
        if (resolved.match) {
          // Explicit Inventory In selections may repeat the same variant for distinct lots.
          // CSV restock rows remain consolidated to avoid ambiguous duplicate lines.
          if (!hasSelectedCatalogIds) {
            const matchedKey = `${resolved.match.product.id}:${resolved.match.variant.id}`;
            if (matchedVariantIds.has(matchedKey)) {
              res.status(409).json({ error: `CSV rows contain more than one restock line for the same existing variant (${resolved.match.variant.sku || resolved.match.variant.barcode || resolved.match.variant.title}). Combine quantities into one row.` }); return;
            }
            matchedVariantIds.add(matchedKey);
          }
        } else if (importMode === 'restock_existing') {
          res.status(409).json({ error: `CSV row ${index + 1}: No existing product matched by SKU or barcode.` }); return;
        } else {
          unmatchedRows.push({ sku: String(row.sku || ''), barcode: String(row.barcode || '') });
        }
      }
      identityCandidates = unmatchedRows;
    }
    if (identityCandidates.length) {
      const identityError = validateVariantIdentityUniqueness(db.products, tenant.id, identityCandidates, identityExcludeProductId);
      if (identityError) { res.status(409).json({ error: identityError }); return; }
    }
    const serialized = JSON.stringify(payload);
    if (serialized.length > 500_000) { res.status(413).json({ error: 'Approval request payload exceeds 500 KB.' }); return; }
    const request: InventoryApprovalRequest = {
      id: `iar_${crypto.randomUUID()}`, tenantId: tenant.id, action: body.action, status: 'pending',
      makerId: auth.id, makerName: auth.name, makerRole: auth.role,
      summary: String(body.summary || `${body.action.replaceAll('_', ' ')} request`).trim().slice(0, 240),
      payload: cloneForApproval(payload),
      beforeSnapshot: product && ['product_update', 'product_delete'].includes(body.action) ? cloneForApproval(product) as unknown as Record<string, unknown> : undefined,
      createdAt: new Date().toISOString(),
    };
    if (body.action === 'pricing_rule_upsert') {
      const ruleId = String(payload.ruleId || '').trim();
      const version = Number(payload.version);
      if (!ruleId || !Number.isSafeInteger(version) || version < 1) { res.status(400).json({ error: 'A stable ruleId and positive integer version are required.' }); return; }
      const existingRule = (db.pricingRules || []).find((rule) => rule.id === ruleId && rule.tenantId === tenant.id);
      const pendingVersionRequest = (db.inventoryApprovalRequests || []).find((item) =>
        item.tenantId === tenant.id && item.action === 'pricing_rule_upsert' && item.status === 'pending'
        && String(item.payload?.ruleId || '') === ruleId
      );
      if (pendingVersionRequest) { res.status(409).json({ error: 'A pricing rule change is already pending Checker review. Wait for the decision before submitting another version.' }); return; }
      if (existingRule ? version !== existingRule.version + 1 : version !== 1) { res.status(409).json({ error: 'Pricing rule version is stale or does not start at version 1.' }); return; }
      const variant = product?.variants.find((item) => item.id === payload.variantId);
      if (!variant) { res.status(400).json({ error: 'Pricing rule requires a valid variantId belonging to productId.' }); return; }
      if (!['customer_special', 'promotion', 'wholesale', 'minimum'].includes(String(payload.kind))) { res.status(400).json({ error: 'Unsupported pricing rule kind.' }); return; }
      if (existingRule && (existingRule.productId !== product!.id || existingRule.variantId !== variant.id || existingRule.kind !== payload.kind)) { res.status(409).json({ error: 'Pricing rule identity fields cannot change across versions.' }); return; }
      if (payload.kind === 'customer_special' && !db.customers.some((customer) => customer.id === payload.customerId && customer.tenantId === tenant.id)) { res.status(400).json({ error: 'Customer special price requires a customerId belonging to this tenant.' }); return; }
      const draftError = validatePricingRuleDraft({
        ruleId, version, kind: payload.kind as PricingRule['kind'],
        productId: product!.id, variantId: variant.id,
        ...(payload.unitPriceMmk !== undefined ? { unitPriceMmk: Number(payload.unitPriceMmk) } : {}),
        ...(payload.minimumSellingPriceMmk !== undefined ? { minimumSellingPriceMmk: Number(payload.minimumSellingPriceMmk) } : {}),
        ...(payload.minQuantity !== undefined ? { minQuantity: Number(payload.minQuantity) } : {}),
        ...(payload.customerId !== undefined ? { customerId: String(payload.customerId) } : {}),
        ...(payload.effectiveFrom !== undefined ? { effectiveFrom: String(payload.effectiveFrom) } : {}),
        ...(payload.effectiveTo !== undefined ? { effectiveTo: String(payload.effectiveTo) } : {}),
      });
      if (draftError) { res.status(400).json({ error: draftError }); return; }

      // Selector-based rules must be unique per tenant/product/variant. A new ruleId
      // must not bypass the existing customer-special or wholesale-tier identity.
      if (payload.kind === 'customer_special' || payload.kind === 'wholesale') {
        const sameSelector = (candidate: Record<string, any>) =>
          candidate.tenantId === tenant.id &&
          candidate.productId === product!.id &&
          candidate.variantId === variant.id &&
          candidate.kind === payload.kind &&
          (payload.kind === 'customer_special'
            ? String(candidate.customerId || '') === String(payload.customerId || '')
            : Number(candidate.minQuantity) === Number(payload.minQuantity));
        const approvedConflict = (db.pricingRules || []).some((rule) =>
          rule.id !== ruleId && sameSelector(rule as unknown as Record<string, any>)
        );
        const pendingConflict = (db.inventoryApprovalRequests || []).some((item) =>
          item.action === 'pricing_rule_upsert' && item.status === 'pending' &&
          String(item.payload?.ruleId || '') !== ruleId &&
          sameSelector({ ...item.payload, tenantId: item.tenantId } as Record<string, any>)
        );
        if (approvedConflict || pendingConflict) {
          res.status(409).json({ error: payload.kind === 'customer_special'
            ? 'A customer-special rule already exists or is pending for this customer and variant. Submit a new version of that rule instead.'
            : 'A wholesale tier already exists or is pending for this minimum quantity and variant. Submit a new version of that rule instead.' });
          return;
        }
      }
      request.beforeSnapshot = existingRule ? cloneForApproval(existingRule) as unknown as Record<string, unknown> : undefined;
    }
    if (body.action === 'bulk_price_update') {
      const items = payload.items;
      const minimumMarginPct = Number(payload.minimumMarginPct ?? 0);
      if (!Array.isArray(items) || items.length < 1 || items.length > 500) { res.status(400).json({ error: 'Bulk price update must contain 1 to 500 variants.' }); return; }
      if (!Number.isFinite(minimumMarginPct) || minimumMarginPct < 0 || minimumMarginPct >= 100) { res.status(400).json({ error: 'Minimum gross margin must be at least 0 and less than 100 percent.' }); return; }
      const seen = new Set<string>();
      for (const item of items) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) { res.status(400).json({ error: 'Each bulk price item must be an object.' }); return; }
        if (typeof item.productId !== 'string' || !item.productId.trim() || typeof item.variantId !== 'string' || !item.variantId.trim()) {
          res.status(400).json({ error: 'Each bulk price item requires productId and variantId.' }); return;
        }
        if (![item.expectedPriceMmk, item.expectedCostMmk, item.priceMmk].every((value) => typeof value === 'number' && Number.isFinite(value))) {
          res.status(400).json({ error: 'Each bulk price item requires finite numeric price and cost values.' }); return;
        }
        const key = `${String(item.productId)}:${String(item.variantId)}`;
        if (seen.has(key)) { res.status(400).json({ error: 'Bulk price update contains a duplicate product variant.' }); return; }
        seen.add(key);
        const targetProduct = db.products.find((candidate) => candidate.id === item.productId && candidate.tenantId === tenant.id);
        const targetVariant = targetProduct?.variants.find((candidate) => candidate.id === item.variantId);
        if (!targetProduct || !targetVariant) { res.status(400).json({ error: 'Every product and variant must belong to this tenant.' }); return; }
        const nextPrice = Number(item.priceMmk);
        if (targetVariant.priceMmk !== Number(item.expectedPriceMmk) || targetVariant.costMmk !== Number(item.expectedCostMmk)) {
          res.status(409).json({ error: `${targetProduct.title} / ${targetVariant.title} changed while preparing the request. Refresh and preview again.` }); return;
        }
        if (!Number.isFinite(nextPrice) || nextPrice <= 0 || roundMmk(nextPrice) <= 0) { res.status(400).json({ error: 'Every new retail price must be greater than zero after MMK rounding.' }); return; }
        if (roundMmk(nextPrice) < minimumPriceForGrossMargin(targetVariant.costMmk, minimumMarginPct)) {
          res.status(400).json({ error: `${targetProduct.title} / ${targetVariant.title} is below cost plus the required minimum margin.` }); return;
        }
        const overlappingPending = (db.inventoryApprovalRequests || []).some((pending) =>
          pending.tenantId === tenant.id && pending.action === 'bulk_price_update' && pending.status === 'pending' &&
          Array.isArray(pending.payload?.items) && pending.payload.items.some((entry: Record<string, unknown>) =>
            entry.productId === item.productId && entry.variantId === item.variantId
          )
        );
        if (overlappingPending) { res.status(409).json({ error: `${targetProduct.title} / ${targetVariant.title} already has a pending bulk price change.` }); return; }
      }
    }
    if (body.action === 'bulk_import') {
      const rows = (payload.rows as Array<Record<string, unknown>> | undefined) || [];
      if (!rows.length || rows.length > 2000) { res.status(400).json({ error: 'CSV import must contain 1 to 2,000 rows.' }); return; }
      const beforeBySku: Record<string, ProductVariant> = {};
      for (const row of rows) {
        // Inventory In rows already carry tenant-scoped product/variant IDs and
        // are revalidated against their selected catalog snapshot at approval.
        // Do not apply the legacy SKU-only snapshot guard to these rows: duplicate
        // SKUs can legitimately belong to a different explicitly selected variant.
        if (row.productId || row.variantId) continue;
        const sku = String(row.sku || '').trim().toLowerCase();
        if (!sku) continue;
        const match = db.products.flatMap((p) => p.variants.map((v) => ({ p, v }))).find(({ p, v }) => p.tenantId === tenant.id && v.sku.toLowerCase() === sku);
        if (match) beforeBySku[sku] = cloneForApproval(match.v);
      }
      request.payload = { ...request.payload, beforeBySku };
    }
    db.inventoryApprovalRequests.unshift(request);
    recordAudit(db, req, { tenantId: tenant.id, tenantName: tenant.name, action: 'Inventory Approval Requested', detail: `${request.summary} (${request.id}) submitted by ${auth.name}.` });
    const acceptedChange = appendTenantSyncChange(db, {
      tenantId: tenant.id, eventId: syncEventId, aggregateType: 'approval_request',
      aggregateId: request.id, operation: 'create', actorId: auth.id, actorRole: auth.role,
      occurredAt: request.createdAt, payload: request, payloadFingerprint: requestFingerprint,
    });
    saveDb(db);
    res.status(201).json({ request, syncReceipt: { eventId: acceptedChange.eventId, tenantId: tenant.id, acceptedRevision: acceptedChange.revision } });
  });

  app.get('/api/inventory-approvals', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    const canMake = canSubmitInventoryApproval(auth);
    const canCheck = canReviewInventoryApproval(auth);
    if (!canMake && !canCheck) { res.status(403).json({ error: 'Maker or Checker permission required.' }); return; }
    const requestedTenantId = typeof req.query.tenantId === 'string' ? req.query.tenantId : auth.tenantId;
    if (!requestedTenantId && auth.role !== 'super_admin') { res.status(400).json({ error: 'Tenant context is required.' }); return; }
    if (requestedTenantId && !assertTenantAccess(auth, requestedTenantId, res)) return;
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    if (status && !['pending', 'approved', 'rejected'].includes(status)) { res.status(400).json({ error: 'Invalid approval status filter.' }); return; }
    const rows = (db.inventoryApprovalRequests || []).filter((item) =>
      (!requestedTenantId || item.tenantId === requestedTenantId) &&
      (!status || item.status === status) &&
      (canCheck || item.makerId === auth.id)
    ).slice(0, 500);
    res.json({ requests: rows });
  });

  app.post('/api/inventory-approvals/:id/review', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (!canReviewInventoryApproval(auth)) {
      res.status(403).json({ error: 'Checker permission required to review inventory changes.' });
      return;
    }
    const approval = (db.inventoryApprovalRequests || []).find((item) => item.id === req.params.id);
    if (!approval) { res.status(404).json({ error: 'Approval request not found.' }); return; }
    if (!assertTenantAccess(auth, approval.tenantId, res)) return;
    const reviewError = getInventoryApprovalReviewError(approval, auth.id);
    if (reviewError) { res.status(approval.makerId === auth.id ? 403 : 409).json({ error: reviewError }); return; }
    const body = req.body as { decision?: InventoryApprovalDecision; note?: string; itemKey?: string };
    if (body.decision !== 'approve' && body.decision !== 'reject') { res.status(400).json({ error: 'Decision must be approve or reject.' }); return; }
    const nextDb = cloneForApproval(db);
    const nextApproval = nextDb.inventoryApprovalRequests.find((item) => item.id === approval.id)!;
    const tenant = nextDb.tenants.find((item) => item.id === approval.tenantId);
    const reviewNote = String(body.note || '').trim().slice(0, 1000);
    const reviewedAt = new Date().toISOString();

    if (body.itemKey !== undefined && approval.action === 'bulk_import') {
      if (typeof body.itemKey !== 'string' || !/^row:\d+$/.test(body.itemKey)) {
        res.status(400).json({ error: 'A valid CSV row key is required.' }); return;
      }
      const rowIndex = Number(body.itemKey.slice(4));
      const rows = Array.isArray(nextApproval.payload.rows) ? nextApproval.payload.rows as Array<Record<string, unknown>> : [];
      const targetRow = rows[rowIndex];
      if (!targetRow) { res.status(404).json({ error: 'CSV row was not found in this request.' }); return; }
      const itemReviews = nextApproval.itemReviews || {};
      if (itemReviews[body.itemKey]) { res.status(409).json({ error: 'This CSV row has already been reviewed.' }); return; }
      if (body.decision === 'approve') {
        try {
          const singleRowApproval: InventoryApprovalRequest = { ...nextApproval, payload: { ...nextApproval.payload, rows: [targetRow] } };
          applyInventoryApproval(nextDb, singleRowApproval, auth.name);
        } catch (error) {
          res.status(409).json({ error: error instanceof Error ? error.message : 'CSV row approval could not be applied.' }); return;
        }
      }
      nextApproval.itemReviews = { ...itemReviews, [body.itemKey]: {
        status: body.decision === 'approve' ? 'approved' : 'rejected',
        checkerId: auth.id, checkerName: auth.name, reviewedAt,
        ...(reviewNote ? { reviewNote } : {}),
        ...(body.decision === 'approve' ? { appliedAt: reviewedAt } : {}),
      } };
      const allDecided = rows.every((_row, index) => Boolean(nextApproval.itemReviews?.[`row:${index}`]));
      nextApproval.status = allDecided ? (rows.every((_row, index) => nextApproval.itemReviews?.[`row:${index}`]?.status === 'approved') ? 'approved' : 'rejected') : 'pending';
      nextApproval.checkerId = auth.id; nextApproval.checkerName = auth.name; nextApproval.reviewedAt = reviewedAt; nextApproval.reviewNote = reviewNote;
      if (allDecided && nextApproval.status === 'approved') nextApproval.appliedAt = reviewedAt;
      recordAudit(nextDb, req, { tenantId: approval.tenantId, tenantName: tenant?.name || approval.tenantId,
        action: body.decision === 'approve' ? 'CSV Import Row Approved' : 'CSV Import Row Rejected',
        detail: `${approval.id} row ${rowIndex + 1} ${body.decision} by ${auth.name}. ${reviewNote.slice(0, 300)}` });
    } else if (body.itemKey !== undefined) {
      if (approval.action !== 'bulk_price_update' || typeof body.itemKey !== 'string' || !body.itemKey.trim()) {
        res.status(400).json({ error: 'A valid variant item key is only supported for bulk price requests.' }); return;
      }
      const items = Array.isArray(nextApproval.payload.items) ? nextApproval.payload.items as Array<Record<string, unknown>> : [];
      const targetItem = items.find((item) => `${String(item.productId)}:${String(item.variantId)}` === body.itemKey);
      if (!targetItem) { res.status(404).json({ error: 'Bulk pricing variant was not found in this request.' }); return; }
      const itemReviews = nextApproval.itemReviews || {};
      if (itemReviews[body.itemKey]) { res.status(409).json({ error: 'This variant has already been reviewed.' }); return; }

      if (body.decision === 'approve') {
        try {
          const singleItemApproval: InventoryApprovalRequest = {
            ...nextApproval,
            payload: { ...nextApproval.payload, items: [targetItem] },
          };
          applyInventoryApproval(nextDb, singleItemApproval, auth.name);
        } catch (error) {
          res.status(409).json({ error: error instanceof Error ? error.message : 'Variant approval could not be applied.' });
          return;
        }
      }

      nextApproval.itemReviews = {
        ...itemReviews,
        [body.itemKey]: {
          status: body.decision === 'approve' ? 'approved' : 'rejected',
          checkerId: auth.id,
          checkerName: auth.name,
          reviewedAt,
          ...(reviewNote ? { reviewNote } : {}),
          ...(body.decision === 'approve' ? { appliedAt: reviewedAt } : {}),
        },
      };
      const allDecided = items.every((item) => {
        const key = `${String(item.productId)}:${String(item.variantId)}`;
        return Boolean(nextApproval.itemReviews?.[key]);
      });
      nextApproval.status = allDecided
        ? (items.every((item) => nextApproval.itemReviews?.[`${String(item.productId)}:${String(item.variantId)}`]?.status === 'approved') ? 'approved' : 'rejected')
        : 'pending';
      nextApproval.checkerId = auth.id;
      nextApproval.checkerName = auth.name;
      nextApproval.reviewedAt = reviewedAt;
      nextApproval.reviewNote = reviewNote;
      if (allDecided && nextApproval.status === 'approved') nextApproval.appliedAt = reviewedAt;

      recordAudit(nextDb, req, {
        tenantId: approval.tenantId,
        tenantName: tenant?.name || approval.tenantId,
        action: body.decision === 'approve' ? 'Bulk Pricing Variant Approved' : 'Bulk Pricing Variant Rejected',
        detail: `${approval.id} ${String(targetItem.productId)}:${String(targetItem.variantId)} ${body.decision} by ${auth.name}. ${reviewNote.slice(0, 300)}`,
      });
    } else {
      if (approval.itemReviews && Object.keys(approval.itemReviews).length > 0) {
        res.status(409).json({ error: 'This bulk request has per-variant decisions. Review the remaining variants individually.' }); return;
      }
      if (body.decision === 'reject') {
        nextApproval.status = 'rejected';
        nextApproval.checkerId = auth.id;
        nextApproval.checkerName = auth.name;
        nextApproval.reviewedAt = reviewedAt;
        nextApproval.reviewNote = reviewNote;
      } else {
        try {
          applyInventoryApproval(nextDb, nextApproval, auth.name);
        } catch (error) {
          res.status(409).json({ error: error instanceof Error ? error.message : 'Approval could not be applied.' });
          return;
        }
        nextApproval.status = 'approved';
        nextApproval.checkerId = auth.id;
        nextApproval.checkerName = auth.name;
        nextApproval.reviewedAt = reviewedAt;
        nextApproval.appliedAt = reviewedAt;
        nextApproval.reviewNote = reviewNote;
      }
      recordAudit(nextDb, req, {
        tenantId: approval.tenantId,
        tenantName: tenant?.name || approval.tenantId,
        action: body.decision === 'approve' ? 'Inventory Approval Approved' : 'Inventory Approval Rejected',
        detail: `${approval.id} ${body.decision} by ${auth.name}. ${reviewNote.slice(0, 300)}`,
      });
    }
    const approvalChangeEventId = `${approval.id}:review:${reviewedAt}`;
    appendTenantSyncChange(nextDb, {
      tenantId: approval.tenantId, eventId: approvalChangeEventId, aggregateType: 'approval_request',
      aggregateId: approval.id, operation: 'update', actorId: auth.id, actorRole: auth.role,
      occurredAt: reviewedAt, payload: nextApproval,
    });
    const changedProducts = nextDb.products.filter((candidate) => {
      const previous = db.products.find((item) => item.id === candidate.id && item.tenantId === candidate.tenantId);
      return candidate.tenantId === approval.tenantId && (!previous || JSON.stringify(previous) !== JSON.stringify(candidate));
    });
    for (const product of changedProducts) {
      appendTenantSyncChange(nextDb, {
        tenantId: approval.tenantId, eventId: `${approvalChangeEventId}:product:${product.id}`,
        aggregateType: 'product', aggregateId: product.id, operation: db.products.some((item) => item.id === product.id) ? 'update' : 'create',
        actorId: auth.id, actorRole: auth.role, occurredAt: reviewedAt, payload: product,
      });
    }
    const removedProducts = db.products.filter((previous) =>
      previous.tenantId === approval.tenantId && !nextDb.products.some((candidate) => candidate.id === previous.id)
    );
    for (const product of removedProducts) {
      appendTenantSyncChange(nextDb, {
        tenantId: approval.tenantId, eventId: `${approvalChangeEventId}:product-delete:${product.id}`,
        aggregateType: 'product', aggregateId: product.id, operation: 'delete',
        actorId: auth.id, actorRole: auth.role, occurredAt: reviewedAt,
        payload: { id: product.id, tenantId: product.tenantId },
      });
    }
    const previousLedgerIds = new Set(db.itemLedger.map((entry) => entry.id));
    for (const entry of nextDb.itemLedger.filter((item) => item.tenantId === approval.tenantId && !previousLedgerIds.has(item.id))) {
      appendTenantSyncChange(nextDb, {
        tenantId: approval.tenantId, eventId: `${approvalChangeEventId}:stock:${entry.id}`,
        aggregateType: 'stock_movement', aggregateId: entry.id, operation: 'create',
        actorId: auth.id, actorRole: auth.role, occurredAt: entry.createdAt || reviewedAt,
        payload: {
          productId: entry.productId, variantId: entry.variantId, quantityDelta: entry.qtyDelta,
          balanceAfter: entry.balanceAfter, referenceId: entry.referenceId, ledgerEntryId: entry.id,
          makerId: approval.makerId, checkerId: auth.id,
        },
      });
    }
    saveDb(nextDb);
    res.json({ request: nextApproval });
  });

  app.post('/api/products', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (!hasPermission(auth, 'manageCatalog')) {
      res.status(403).json({ error: 'Catalog management permission required.' });
      return;
    }
    if (rejectDirectCatalogMutation(res, 'Product creation')) return;
    const body = req.body as {
      tenantId?: string;
      title?: string;
      category?: string;
      unit?: string;
      supplier?: string;
      batchNo?: string;
      description?: string;
      taxExempt?: boolean;
      sku?: string;
      barcode?: string;
      variantTitle?: string;
      priceMmk?: number;
      costMmk?: number;
      inventoryQty?: number;
      lowStockThreshold?: number;
      expiryDate?: string;
      options?: Record<string, string>;
      variants?: Array<Partial<ProductVariant>>;
      modifiers?: ProductModifierGroup[];
    };


    const tenant = db.tenants.find((t) => t.id === body.tenantId);
    if (!tenant) {
      res.status(404).json({ error: 'Store tenant not found.' });
      return;
    }
    if (!assertTenantAccess(auth, tenant.id, res)) return;

    if (db.platformConfig?.maintenanceReadOnly) {
      res.status(403).json({ error: 'Platform is currently in global read-only maintenance mode.' });
      return;
    }

    if (tenant.status === 'suspended') {
      res.status(403).json({ error: 'Store subscription is suspended. Renew plan to add catalog items.' });
      return;
    }

    const plan = getPlanCatalog(db)[tenant.planTier];
    const maxProducts = tenant.customMaxProducts || plan.maxProducts;
    const currentCount = db.products.filter((p) => p.tenantId === tenant.id).length;
    if (db.platformConfig?.enforcePlanLimits !== false && currentCount >= maxProducts) {
      res.status(403).json({
        error: `${plan.name} plan limit reached (${maxProducts} products). Upgrade plan or adjust tenant quota.`,
      });
      return;
    }

    const basePrice = body.variants?.[0]?.priceMmk ?? body.priceMmk ?? 0;
    if (!body.title?.trim() || typeof basePrice !== 'number' || basePrice <= 0) {
      res.status(400).json({ error: 'Product title and valid price are required.' });
      return;
    }

    const id = `prod_${Date.now()}`;
    const variants: ProductVariant[] =
      body.variants && body.variants.length > 0
        ? body.variants.map((v, idx) => {
            const p = Math.max(100, Math.round(Number(v.priceMmk) || basePrice));
            return {
              id: `var_${Date.now()}_${idx}`,
              title: v.title?.trim() || 'Standard',
              sku: v.sku?.trim() || `SKU-${Date.now().toString().slice(-4)}-${idx + 1}`,
              barcode: v.barcode?.trim() || `${Math.floor(8850000 + Math.random() * 999999)}`,
              priceMmk: p,
              costMmk: Math.max(0, Math.round(Number(v.costMmk) || p * 0.6)),
              inventoryQty: Math.max(0, Math.round(Number(v.inventoryQty) ?? 20)),
              lowStockThreshold: Math.max(1, Math.round(Number(v.lowStockThreshold) || 5)),
              options: v.options || { Variant: v.title?.trim() || 'Standard' },
            };
          })
        : [
            {
              id: `var_${Date.now()}`,
              title: body.variantTitle?.trim() || 'Standard',
              sku: body.sku?.trim() || `SKU-${Date.now().toString().slice(-5)}`,
              barcode: body.barcode?.trim() || `${Math.floor(8850000 + Math.random() * 999999)}`,
              priceMmk: Math.round(basePrice),
              costMmk: Math.round(body.costMmk || basePrice * 0.6),
              inventoryQty: Math.max(0, Math.round(body.inventoryQty ?? 20)),
              lowStockThreshold: Math.max(1, Math.round(body.lowStockThreshold || 5)),
              options: body.options || { Variant: body.variantTitle?.trim() || 'Standard' },
            },
          ];

    const newProduct: Product = {
      id,
      tenantId: tenant.id,
      title: body.title.trim(),
      handle: body.title.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      category: body.category?.trim() || 'General',
      unit: body.unit?.trim() || 'pcs',
      supplier: body.supplier?.trim() || undefined,
      batchNo: body.batchNo?.trim() || undefined,
      description: body.description?.trim() || undefined,
      taxExempt: Boolean(body.taxExempt),
      expiryDate: body.expiryDate?.trim() || undefined,
      modifiers: body.modifiers && body.modifiers.length > 0 ? body.modifiers : undefined,
      variants,
      createdAt: new Date().toISOString(),
    };

    db.products.push(newProduct);
    for (const v of newProduct.variants) {
      recordInventoryBatchReceipt(db, newProduct, v, v.inventoryQty, 'PRODUCT-CREATE-OPENING', 'legacy_opening');
      appendItemLedger(db, {
        tenantId: tenant.id,
        productId: newProduct.id,
        productTitle: newProduct.title,
        variantId: v.id,
        variantTitle: v.title,
        sku: v.sku,
        type: 'opening_stock',
        qtyDelta: v.inventoryQty,
        balanceAfter: v.inventoryQty,
        unitCostMmk: v.costMmk,
        unitPriceMmk: v.priceMmk,
        referenceId: 'CREATE',
        note: 'Initial product creation',
        actorName: auth.name,
      });
    }
    saveDb(db);
    res.status(201).json({ product: newProduct });
  });

  app.post('/api/products/bulk', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (!hasPermission(auth, 'manageCatalog')) {
      res.status(403).json({ error: 'Catalog management permission required for bulk import.' });
      return;
    }
    if (rejectDirectCatalogMutation(res, 'Bulk catalog import')) return;

    const body = req.body as {
      tenantId?: string;
      upsertBySku?: boolean;
      rows?: Array<{
        title?: string;
        category?: string;
        variantTitle?: string;
        sku?: string;
        barcode?: string;
        unit?: string;
        supplier?: string;
        batchNo?: string;
        description?: string;
        taxExempt?: boolean;
        priceMmk?: number;
        costMmk?: number;
        inventoryQty?: number;
        lowStockThreshold?: number;
        expiryDate?: string;
      }>;
    };

    const tenant = db.tenants.find((t) => t.id === body.tenantId);
    if (!tenant) {
      res.status(404).json({ error: 'Store tenant not found.' });
      return;
    }
    if (!assertTenantAccess(auth, tenant.id, res)) return;
    if (db.platformConfig?.maintenanceReadOnly) {
      res.status(403).json({ error: 'Platform is currently in global read-only maintenance mode.' });
      return;
    }
    if (tenant.status === 'suspended') {
      res.status(403).json({ error: 'Store subscription is suspended. Renew plan to import catalog items.' });
      return;
    }
    if (!Array.isArray(body.rows) || body.rows.length === 0) {
      res.status(400).json({ error: 'CSV rows array is empty.' });
      return;
    }

    const plan = getPlanCatalog(db)[tenant.planTier];
    const maxProducts = tenant.customMaxProducts || plan.maxProducts;
    let currentProductCount = db.products.filter((p) => p.tenantId === tenant.id).length;
    const upsertBySku = body.upsertBySku !== false;

    let createdProducts = 0;
    let createdVariants = 0;
    let updatedVariants = 0;
    let skippedRows = 0;
    const errors: string[] = [];

    const nowMs = Date.now();

    body.rows.forEach((row, index) => {
      const title = row.title?.trim();
      const priceMmk = Math.round(Number(row.priceMmk) || 0);
      if (!title || priceMmk <= 0) {
        skippedRows += 1;
        errors.push(`Row ${index + 1}: missing product title or valid price.`);
        return;
      }

      const category = row.category?.trim() || 'General';
      const variantTitle = row.variantTitle?.trim() || 'Standard';
      const cleanSku = row.sku?.trim();
      const cleanBarcode = row.barcode?.trim() || `${Math.floor(8850000 + Math.random() * 999999)}`;
      const costMmk = Math.max(0, Math.round(Number(row.costMmk) || Math.round(priceMmk * 0.6)));
      const inventoryQty = Math.max(0, Math.round(Number(row.inventoryQty) ?? 0));
      const lowStockThreshold = Math.max(1, Math.round(Number(row.lowStockThreshold) || 5));

      // 1. Check SKU upsert against existing tenant products
      if (upsertBySku && cleanSku) {
        const existingProd = db.products.find(
          (p) =>
            p.tenantId === tenant.id &&
            p.variants.some((v) => v.sku.toLowerCase() === cleanSku.toLowerCase())
        );
        if (existingProd) {
          const existingVar = existingProd.variants.find(
            (v) => v.sku.toLowerCase() === cleanSku.toLowerCase()
          )!;
          const prevQty = existingVar.inventoryQty;
          existingVar.title = variantTitle || existingVar.title;
          existingVar.priceMmk = Math.max(100, priceMmk);
          existingVar.costMmk = costMmk;
          existingVar.inventoryQty = inventoryQty;
          existingVar.lowStockThreshold = lowStockThreshold;
          if (row.barcode?.trim()) existingVar.barcode = row.barcode.trim();

          if (row.unit?.trim()) existingProd.unit = row.unit.trim();
          if (row.supplier?.trim()) existingProd.supplier = row.supplier.trim();
          if (row.batchNo?.trim()) existingProd.batchNo = row.batchNo.trim();
          if (row.description?.trim()) existingProd.description = row.description.trim();
          if (row.expiryDate?.trim()) existingProd.expiryDate = row.expiryDate.trim();
          if (typeof row.taxExempt === 'boolean') existingProd.taxExempt = row.taxExempt;

          if (inventoryQty !== prevQty) {
            appendItemLedger(db, {
              tenantId: tenant.id,
              productId: existingProd.id,
              productTitle: existingProd.title,
              variantId: existingVar.id,
              variantTitle: existingVar.title,
              sku: existingVar.sku,
              type: 'csv_import',
              qtyDelta: inventoryQty - prevQty,
              balanceAfter: inventoryQty,
              unitCostMmk: costMmk,
              unitPriceMmk: existingVar.priceMmk,
              referenceId: 'CSV-UPSERT',
              note: `CSV catalog update (${prevQty} -> ${inventoryQty})`,
              actorName: auth.name,
            });
          }

          updatedVariants += 1;
          return;
        }
      }

      // 2. Group into an existing product of same title & category (multi-variant CSV rows)
      const sameProduct = db.products.find(
        (p) =>
          p.tenantId === tenant.id &&
          p.title.toLowerCase() === title.toLowerCase() &&
          p.category.toLowerCase() === category.toLowerCase()
      );

      const newVariant: ProductVariant = {
        id: `var_${nowMs}_${index}`,
        title: variantTitle,
        sku: cleanSku || `CSV-${nowMs.toString().slice(-4)}-${index + 1}`,
        barcode: cleanBarcode,
        priceMmk: Math.max(100, priceMmk),
        costMmk,
        inventoryQty,
        lowStockThreshold,
        options: { Variant: variantTitle },
      };

      if (sameProduct) {
        sameProduct.variants.push(newVariant);
        if (row.expiryDate?.trim() && !sameProduct.expiryDate) {
          sameProduct.expiryDate = row.expiryDate.trim();
        }
        if (row.unit?.trim() && !sameProduct.unit) sameProduct.unit = row.unit.trim();
        if (row.supplier?.trim() && !sameProduct.supplier) sameProduct.supplier = row.supplier.trim();
        if (row.batchNo?.trim() && !sameProduct.batchNo) sameProduct.batchNo = row.batchNo.trim();
        appendItemLedger(db, {
          tenantId: tenant.id,
          productId: sameProduct.id,
          productTitle: sameProduct.title,
          variantId: newVariant.id,
          variantTitle: newVariant.title,
          sku: newVariant.sku,
          type: 'csv_import',
          qtyDelta: inventoryQty,
          balanceAfter: inventoryQty,
          unitCostMmk: costMmk,
          unitPriceMmk: newVariant.priceMmk,
          referenceId: 'CSV-VAR',
          note: 'Added variant via CSV import',
          actorName: auth.name,
        });
        createdVariants += 1;
        return;
      }

      // 3. Enforce tenant plan quota for new products
      if (db.platformConfig?.enforcePlanLimits !== false && currentProductCount >= maxProducts) {
        skippedRows += 1;
        errors.push(`Row ${index + 1} (${title}): plan quota limit (${maxProducts}) reached.`);
        return;
      }

      const newProduct: Product = {
        id: `prod_${nowMs}_${index}`,
        tenantId: tenant.id,
        title,
        handle: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        category,
        unit: row.unit?.trim() || 'pcs',
        supplier: row.supplier?.trim() || undefined,
        batchNo: row.batchNo?.trim() || undefined,
        description: row.description?.trim() || undefined,
        taxExempt: Boolean(row.taxExempt),
        expiryDate: row.expiryDate?.trim() || undefined,
        variants: [newVariant],
        createdAt: new Date().toISOString(),
      };
      db.products.push(newProduct);
      appendItemLedger(db, {
        tenantId: tenant.id,
        productId: newProduct.id,
        productTitle: newProduct.title,
        variantId: newVariant.id,
        variantTitle: newVariant.title,
        sku: newVariant.sku,
        type: 'csv_import',
        qtyDelta: inventoryQty,
        balanceAfter: inventoryQty,
        unitCostMmk: costMmk,
        unitPriceMmk: newVariant.priceMmk,
        referenceId: 'CSV-NEW',
        note: 'Initial stock via CSV import',
        actorName: auth.name,
      });
      currentProductCount += 1;
      createdProducts += 1;
      createdVariants += 1;
    });

    recordAudit(db, req, {
      tenantId: tenant.id,
      tenantName: tenant.name,
      action: 'CSV Catalog Import',
      detail: `Created ${createdProducts} products (${createdVariants} variants), updated ${updatedVariants}, skipped ${skippedRows}.`,
    });

    saveDb(db);
    res.status(201).json({
      createdProducts,
      createdVariants,
      updatedVariants,
      skippedRows,
      errors,
    });
  });

  app.patch('/api/products/:id', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (!hasPermission(auth, 'manageCatalog')) {
      res.status(403).json({ error: 'Catalog management permission required.' });
      return;
    }
    if (rejectDirectCatalogMutation(res, 'Product and pricing update')) return;
    const product = db.products.find((p) => p.id === req.params.id);
    if (!product) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    if (!assertTenantAccess(auth, product.tenantId, res)) return;
    const body = req.body as {
      title?: string;
      category?: string;
      unit?: string | null;
      supplier?: string | null;
      batchNo?: string | null;
      description?: string | null;
      taxExempt?: boolean;
      expiryDate?: string | null;
      variants?: ProductVariant[];
      modifiers?: ProductModifierGroup[];
    };
    if (body.title?.trim()) product.title = body.title.trim();
    if (body.category?.trim()) product.category = body.category.trim();
    if (body.unit !== undefined) product.unit = body.unit?.trim() || undefined;
    if (body.supplier !== undefined) product.supplier = body.supplier?.trim() || undefined;
    if (body.batchNo !== undefined) product.batchNo = body.batchNo?.trim() || undefined;
    if (body.description !== undefined) product.description = body.description?.trim() || undefined;
    if (typeof body.taxExempt === 'boolean') product.taxExempt = body.taxExempt;
    if (body.expiryDate !== undefined) {
      product.expiryDate = body.expiryDate?.trim() || undefined;
    }
    if (Array.isArray(body.variants) && body.variants.length > 0) {
      const oldVariantQty = new Map(product.variants.map((v) => [v.id, v.inventoryQty]));
      product.variants = body.variants.map((v, idx) => ({
        id: v.id || `var_${Date.now()}_${idx}`,
        title: v.title?.trim() || 'Standard',
        sku: v.sku?.trim() || `SKU-${Date.now().toString().slice(-4)}-${idx + 1}`,
        barcode: v.barcode?.trim() || `${Math.floor(8850000 + Math.random() * 999999)}`,
        priceMmk: Math.max(100, Math.round(Number(v.priceMmk) || 1000)),
        costMmk: Math.max(0, Math.round(Number(v.costMmk) || 0)),
        inventoryQty: Math.max(0, Math.round(Number(v.inventoryQty) || 0)),
        lowStockThreshold: Math.max(1, Math.round(Number(v.lowStockThreshold) || 5)),
        options: v.options || { Variant: v.title?.trim() || 'Standard' },
      }));
      for (const v of product.variants) {
        const prev = oldVariantQty.get(v.id);
        if (prev === undefined && v.inventoryQty > 0) {
          recordInventoryBatchReceipt(db, product, v, v.inventoryQty, 'VARIANT-NEW', 'legacy_opening');
          appendItemLedger(db, {
            tenantId: product.tenantId,
            productId: product.id,
            productTitle: product.title,
            variantId: v.id,
            variantTitle: v.title,
            sku: v.sku,
            type: 'opening_stock',
            qtyDelta: v.inventoryQty,
            balanceAfter: v.inventoryQty,
            unitCostMmk: v.costMmk,
            unitPriceMmk: v.priceMmk,
            referenceId: 'VARIANT-NEW',
            note: 'Added variant in product editor',
            actorName: auth.name,
          });
        } else if (prev !== undefined && v.inventoryQty !== prev) {
          const delta = v.inventoryQty - prev;
          if (delta > 0) recordInventoryBatchReceipt(db, product, v, delta, 'EDIT-PROD', 'adjustment');
          else consumeInventoryBatchQuantity(db, product.tenantId, product.id, v.id, Math.abs(delta), 'EDIT-PROD', true);
          appendItemLedger(db, {
            tenantId: product.tenantId,
            productId: product.id,
            productTitle: product.title,
            variantId: v.id,
            variantTitle: v.title,
            sku: v.sku,
            type: 'adjustment',
            qtyDelta: v.inventoryQty - prev,
            balanceAfter: v.inventoryQty,
            unitCostMmk: v.costMmk,
            unitPriceMmk: v.priceMmk,
            referenceId: 'EDIT-PROD',
            note: `Product edit stock update (${prev} -> ${v.inventoryQty})`,
            actorName: auth.name,
          });
        }
      }
    }
    if (body.modifiers !== undefined) {
      product.modifiers = body.modifiers.length > 0 ? body.modifiers : undefined;
    }
    saveDb(db);
    res.json({ product });
  });

  app.delete('/api/products/:id', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (!hasPermission(auth, 'manageCatalog')) {
      res.status(403).json({ error: 'Catalog management permission required to delete items.' });
      return;
    }
    if (rejectDirectCatalogMutation(res, 'Product deletion')) return;
    const idx = db.products.findIndex((p) => p.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    if (!assertTenantAccess(auth, db.products[idx].tenantId, res)) return;
    db.products.splice(idx, 1);
    saveDb(db);
    res.json({ ok: true });
  });

  app.patch('/api/products/:id/stock', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (!hasPermission(auth, 'manageCatalog')) {
      res.status(403).json({ error: 'Catalog management permission required to update stock.' });
      return;
    }
    if (rejectDirectCatalogMutation(res, 'Manual stock adjustment')) return;
    const product = db.products.find((p) => p.id === req.params.id);
    if (!product) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    if (!assertTenantAccess(auth, product.tenantId, res)) return;
    const body = req.body as { variantId?: string; delta?: number; inventoryQty?: number; note?: string };
    const variant = product.variants.find((v) => v.id === body.variantId) || product.variants[0];
    if (!variant) {
      res.status(404).json({ error: 'Variant not found.' });
      return;
    }

    const prevQty = variant.inventoryQty;
    if (typeof body.inventoryQty === 'number') {
      variant.inventoryQty = Math.max(0, Math.round(body.inventoryQty));
    } else if (typeof body.delta === 'number') {
      variant.inventoryQty = Math.max(0, variant.inventoryQty + Math.round(body.delta));
    }

    const actualDelta = variant.inventoryQty - prevQty;
    if (actualDelta !== 0) {
      appendItemLedger(db, {
        tenantId: product.tenantId,
        productId: product.id,
        productTitle: product.title,
        variantId: variant.id,
        variantTitle: variant.title,
        sku: variant.sku,
        type: actualDelta > 0 ? 'purchase_in' : 'adjustment',
        qtyDelta: actualDelta,
        balanceAfter: variant.inventoryQty,
        unitCostMmk: variant.costMmk,
        unitPriceMmk: variant.priceMmk,
        referenceId: 'QUICK-ADJ',
        note: body.note?.trim() || `Quick stock adjustment (${actualDelta > 0 ? '+' : ''}${actualDelta})`,
        actorName: auth.name,
      });
    }

    saveDb(db);
    res.json({ product });
  });

  // Per-Item Stock Ledger Entry Creation
  app.post('/api/products/:id/ledger', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (!hasPermission(auth, 'manageCatalog')) {
      res.status(403).json({ error: 'Catalog management permission required to post item ledger entries.' });
      return;
    }
    if (rejectDirectCatalogMutation(res, 'Manual inventory ledger entry')) return;
    const product = db.products.find((p) => p.id === req.params.id);
    if (!product) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    if (!assertTenantAccess(auth, product.tenantId, res)) return;
    const tenant = db.tenants.find((t) => t.id === product.tenantId);
    if (db.platformConfig?.maintenanceReadOnly) {
      res.status(403).json({ error: 'Platform is currently in global read-only maintenance mode.' });
      return;
    }
    if (tenant?.status === 'suspended') {
      res.status(403).json({ error: 'Store subscription is suspended.' });
      return;
    }

    const body = req.body as {
      variantId?: string;
      type?: ItemLedgerEntryType;
      qtyDelta?: number;
      unitCostMmk?: number;
      referenceId?: string;
      note?: string;
    };

    const variant = product.variants.find((v) => v.id === body.variantId) || product.variants[0];
    if (!variant) {
      res.status(404).json({ error: 'Variant not found.' });
      return;
    }

    const allowedTypes: ItemLedgerEntryType[] = [
      'opening_stock',
      'purchase_in',
      'damage_out',
      'adjustment',
    ];
    const entryType: ItemLedgerEntryType =
      body.type && allowedTypes.includes(body.type) ? body.type : 'adjustment';

    let delta = Math.round(Number(body.qtyDelta) || 0);
    if (entryType === 'purchase_in' || entryType === 'opening_stock') {
      delta = Math.abs(delta);
    } else if (entryType === 'damage_out') {
      delta = -Math.abs(delta);
    }

    if (delta === 0) {
      res.status(400).json({ error: 'Quantity change must be non-zero.' });
      return;
    }

    const nextBalance = variant.inventoryQty + delta;
    if (nextBalance < 0) {
      res.status(400).json({
        error: `Cannot reduce stock below 0 (current: ${variant.inventoryQty}, change: ${delta}).`,
      });
      return;
    }

    variant.inventoryQty = nextBalance;
    if (
      entryType === 'purchase_in' &&
      typeof body.unitCostMmk === 'number' &&
      body.unitCostMmk >= 0
    ) {
      variant.costMmk = Math.round(body.unitCostMmk);
    }

    const entry = appendItemLedger(db, {
      tenantId: product.tenantId,
      productId: product.id,
      productTitle: product.title,
      variantId: variant.id,
      variantTitle: variant.title,
      sku: variant.sku,
      type: entryType,
      qtyDelta: delta,
      balanceAfter: nextBalance,
      unitCostMmk:
        typeof body.unitCostMmk === 'number' && body.unitCostMmk >= 0
          ? Math.round(body.unitCostMmk)
          : variant.costMmk,
      unitPriceMmk: variant.priceMmk,
      referenceId: body.referenceId?.trim() || undefined,
      note: body.note?.trim() || `Manual ${entryType.replace('_', ' ')}`,
      actorName: auth.name,
    });

    recordAudit(db, req, {
      tenantId: product.tenantId,
      tenantName: tenant?.name || product.tenantId,
      action: 'Item Ledger Entry',
      detail: `${product.title} (${variant.sku}) ${delta > 0 ? '+' : ''}${delta} -> bal ${nextBalance} (${entryType})`,
    });

    saveDb(db);
    res.status(201).json({ product, entry });
  });

  app.post('/api/orders', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    const body = req.body as {
      tenantId?: string;
      checkoutRequestId?: string;
      shiftId?: string | null;
      customerId?: string;
      customerName?: string;
      customerPhone?: string;
      customerAddress?: string;
      tableId?: string;
      serviceType?: 'dine_in' | 'takeaway';
      paymentMethod?: PaymentMethod;
      paymentReferenceNo?: string;
      cashTenderedMmk?: number;
      splitCashMmk?: number;
      splitDigitalMmk?: number;
      upfrontPaidMmk?: number;
      discountMmk?: number;
      expectedTotalMmk?: number;
      items?: Array<{
        productId: string;
        variantId: string;
        quantity: number;
        expectedUnitPriceMmk?: number;
        modifiers?: Array<{ groupName: string; optionLabel: string; extraMmk: number }>;
        note?: string;
      }>;
    };

    const requestId = body.checkoutRequestId?.trim();
    if (!requestId || !/^[0-9a-f-]{36}$/i.test(requestId)) {
      res.status(400).json({ error: 'A valid checkoutRequestId is required.' });
      return;
    }

    // Authorize the requested tenant before looking up any idempotent order replay.
    // A request ID is not an authorization credential.
    const tenant = db.tenants.find((t) => t.id === body.tenantId);
    if (!tenant) {
      res.status(404).json({ error: 'Tenant not found.' });
      return;
    }
    if (!assertTenantAccess(auth, tenant.id, res)) return;

    const requestFingerprint = JSON.stringify({
      tenantId: body.tenantId, customerId: body.customerId, customerName: body.customerName,
      customerPhone: body.customerPhone, customerAddress: body.customerAddress,
      tableId: body.tableId, serviceType: body.serviceType, shiftId: body.shiftId,
      paymentMethod: body.paymentMethod, paymentReferenceNo: body.paymentReferenceNo,
      cashTenderedMmk: body.cashTenderedMmk,
      splitCashMmk: body.splitCashMmk, splitDigitalMmk: body.splitDigitalMmk,
      upfrontPaidMmk: body.upfrontPaidMmk, discountMmk: body.discountMmk,
      expectedTotalMmk: body.expectedTotalMmk, items: body.items,
    });
    const replay = resolveCheckoutReplay(db.orders, tenant.id, requestId, requestFingerprint);
    if (replay.kind === 'conflict') {
      res.status(409).json({ error: 'Checkout request ID was already used with different order details. Start a new checkout attempt.' });
      return;
    }
    if (replay.kind === 'replay') {
      const acceptedChange = (db.tenantSyncChanges || []).find(
        (change) => change.tenantId === tenant.id && change.eventId === requestId,
      ) || (() => {
        const originalActor = db.staff.find((member) => member.id === replay.order.cashierId && member.tenantId === tenant.id);
        return appendTenantSyncChange(db, {
          tenantId: tenant.id, eventId: requestId, aggregateType: 'order', aggregateId: replay.order.id,
          operation: 'create', actorId: replay.order.cashierId || auth.id, actorRole: originalActor?.role || auth.role,
          occurredAt: replay.order.createdAt, payload: replay.order,
        });
      })();
      saveDb(db);
      res.status(200).json({ order: replay.order, idempotentReplay: true, syncReceipt: { eventId: requestId, tenantId: tenant.id, acceptedRevision: acceptedChange.revision } });
      return;
    }
    // A supplied shiftId is the cashier's checkout-time snapshot. Never silently
    // attach a delayed offline sale to a different shift that happens to be open now.
    let checkoutShift: ShiftSession | undefined;
    if (body.shiftId === null) {
      checkoutShift = undefined;
    } else if (typeof body.shiftId === 'string') {
      if (!body.shiftId.trim()) {
        res.status(400).json({ error: 'Checkout shift ID cannot be empty.' });
        return;
      }
      checkoutShift = db.shifts.find((shift) =>
        shift.id === body.shiftId && shift.tenantId === tenant.id &&
        shift.status === 'open' &&
        (shift.cashierId ? shift.cashierId === auth.id : shift.cashierName === auth.name)
      );
      if (!checkoutShift) {
        res.status(409).json({
          error: 'The cash shift recorded when this checkout was created is no longer open or does not belong to this staff account. The checkout remains pending for manual shift reconciliation; it will not be moved to another shift.',
          code: 'CHECKOUT_SHIFT_CONFLICT',
        });
        return;
      }
    } else if (body.shiftId === undefined) {
      // Compatibility for older online clients. New POS clients always send
      // an explicit shift ID or null; legacy pending offline intents are
      // blocked by the client until their original shift is reviewed.
      checkoutShift = db.shifts.find((shift) =>
        shift.tenantId === tenant.id && shift.status === 'open' &&
        (shift.cashierId === auth.id || (!shift.cashierId && shift.cashierName === auth.name))
      );
    } else {
      res.status(400).json({ error: 'Checkout shift ID must be a string or null.' });
      return;
    }

    if ((body.discountMmk || 0) > 0 && !hasPermission(auth, 'applyDiscount')) {
      res.status(403).json({ error: 'Your role does not have permission to apply discounts.' });
      return;
    }
    if (db.platformConfig?.maintenanceReadOnly) {
      res.status(403).json({ error: 'Platform is in global maintenance read-only mode. Checkout disabled.' });
      return;
    }
    if (tenant.status === 'suspended') {
      res.status(403).json({ error: 'Subscription suspended. Checkout is locked until plan renewal.' });
      return;
    }
    if (!body.items || body.items.length === 0) {
      res.status(400).json({ error: 'Cart cannot be empty.' });
      return;
    }

    const requestedDiscountMmk = body.discountMmk === undefined ? 0 : body.discountMmk;
    if (typeof requestedDiscountMmk !== 'number' || !Number.isFinite(requestedDiscountMmk) || requestedDiscountMmk < 0) {
      res.status(400).json({ error: 'Order discount must be a finite non-negative amount.' });
      return;
    }

    const lineItems: OrderLineItem[] = [];
    // Aggregate repeated cart rows for the same variant before validating stock.
    // Otherwise two rows can each pass against the same batch balance and the later
    // FIFO deduction can fail after checkout has begun mutating its working snapshot.
    const requestedBatchQtyByVariant = new Map<string, number>();
    let subtotalMmk = 0;
    let exemptSubtotalMmk = 0;
    let maximumDiscountMinorUnits = 0;
    const pricingAsOf = new Date().toISOString();
    const pricingCustomerId = body.customerId && db.customers.some(
      (customer) => customer.id === body.customerId && customer.tenantId === tenant.id
    ) ? body.customerId : undefined;
    if (body.customerId !== undefined && (!pricingCustomerId || typeof body.customerId !== 'string' || !body.customerId.trim())) {
      res.status(400).json({ error: 'Selected customer is no longer available in this store. Refresh the customer list and try again.' });
      return;
    }

    for (const reqItem of body.items) {
      const product = db.products.find((p) => p.id === reqItem.productId && p.tenantId === tenant.id);
      const variant = product?.variants.find((v) => v.id === reqItem.variantId);
      if (!product || !variant) {
        res.status(400).json({ error: 'One or more cart items are no longer available.' });
        return;
      }
      if (!Number.isSafeInteger(reqItem.quantity) || reqItem.quantity <= 0) {
        res.status(400).json({ error: 'Item quantity must be a positive whole number.' });
        return;
      }
      const qty = reqItem.quantity;
      const stockKey = `${product.id}:${variant.id}`;
      const cumulativeRequestedQty = (requestedBatchQtyByVariant.get(stockKey) || 0) + qty;
      requestedBatchQtyByVariant.set(stockKey, cumulativeRequestedQty);
      const batchAvailable = getUnexpiredBatchQuantity(db.inventoryBatches || [], tenant.id, product.id, variant.id);
      if (batchAvailable < cumulativeRequestedQty) {
        res.status(400).json({
          error: `Insufficient unexpired batch stock for ${product.title} (${variant.title}). Available: ${batchAvailable}; requested across cart lines: ${cumulativeRequestedQty}.`,
        });
        return;
      }

      const modifiers = reqItem.modifiers ?? [];
      if (!Array.isArray(modifiers) || modifiers.some((modifier) =>
        !modifier || typeof modifier !== 'object' ||
        typeof modifier.groupName !== 'string' || typeof modifier.optionLabel !== 'string' ||
        typeof modifier.extraMmk !== 'number' || !Number.isFinite(modifier.extraMmk)
      )) {
        res.status(400).json({ error: 'Modifier price adjustments must be finite, and modifier selections must contain valid group and option fields.' });
        return;
      }
      const configuredGroups = product.modifiers || [];
      if (modifiers.length && !configuredGroups.length) {
        res.status(400).json({ error: 'This product does not have configurable modifiers.' });
        return;
      }
      const seenModifierOptions = new Set<string>();
      for (const modifier of modifiers) {
        const group = configuredGroups.find((candidate) => candidate.name === modifier.groupName);
        const option = group?.options.find((candidate) => candidate.label === modifier.optionLabel);
        const selector = group && option ? `${group.id}:${option.id}` : '';
        if (!group || !option || !selector ||
            seenModifierOptions.has(selector) ||
            roundMmk(modifier.extraMmk) !== roundMmk(option.extraMmk)) {
          res.status(400).json({ error: 'One or more modifier selections are invalid or their prices have changed. Refresh the product and try again.' });
          return;
        }
        seenModifierOptions.add(selector);
      }
      const missingRequiredGroup = configuredGroups.find((group) =>
        group.required && !modifiers.some((modifier) => modifier.groupName === group.name)
      );
      if (missingRequiredGroup) {
        res.status(400).json({ error: `Choose an option for the required modifier group: ${missingRequiredGroup.name}.` });
        return;
      }
      const modExtra = modifiers.reduce((acc, modifier) => acc + roundMmk(modifier.extraMmk), 0);
      let pricing;
      try {
        pricing = calculatePriceFromRules({
          rules: db.pricingRules || [],
          tenantId: tenant.id,
          productId: product.id,
          variantId: variant.id,
          customerId: pricingCustomerId,
          retailPriceMmk: variant.priceMmk,
          quantity: qty,
          asOf: pricingAsOf,
        });
      } catch (error) {
        res.status(400).json({
          error: error instanceof Error ? error.message : 'Unable to calculate an eligible selling price.',
        });
        return;
      }
      const unitPriceMmk = roundMmk(pricing.unitPriceMmk + modExtra);
      if (reqItem.expectedUnitPriceMmk !== undefined) {
        if (typeof reqItem.expectedUnitPriceMmk !== 'number' || !Number.isFinite(reqItem.expectedUnitPriceMmk) || reqItem.expectedUnitPriceMmk < 0) {
          res.status(400).json({ error: 'Expected checkout unit price is invalid.' });
          return;
        }
        if (roundMmk(reqItem.expectedUnitPriceMmk) !== unitPriceMmk) {
          res.status(409).json({
            error: `Selling price changed for ${product.title} (${variant.title}). Review the current price before syncing this checkout.`,
          });
          return;
        }
      }
      const minimumUnitPriceMmk = pricing.minimumSellingPriceMmk ?? 0;
      if (unitPriceMmk < minimumUnitPriceMmk) {
        res.status(400).json({ error: 'Selected price including modifiers is below the minimum selling price.' });
        return;
      }
      maximumDiscountMinorUnits += Math.max(0, Math.round((unitPriceMmk - minimumUnitPriceMmk) * 100)) * qty;
      const lineTotal = unitPriceMmk * qty;
      subtotalMmk += lineTotal;
      if (product.taxExempt) exemptSubtotalMmk += lineTotal;

      lineItems.push({
        id: `li_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        productId: product.id,
        variantId: variant.id,
        title: product.title,
        variantTitle: variant.title,
        sku: variant.sku,
        quantity: qty,
        unitPriceMmk,
        ...(pricing.appliedRuleId ? {
          appliedPricingRuleId: pricing.appliedRuleId,
          appliedPricingRuleVersion: pricing.appliedRuleVersion,
          pricingSource: pricing.source,
        } : { pricingSource: 'retail' as const }),
        unitCostMmk: variant.costMmk,
        totalMmk: lineTotal,
        modifiers: reqItem.modifiers || [],
        note: reqItem.note?.trim() || undefined,
      });
    }

    const discountMmk = Math.min(subtotalMmk, roundMmk(requestedDiscountMmk));
    if (Math.round(discountMmk * 100) > maximumDiscountMinorUnits) {
      res.status(400).json({ error: 'Order discount would reduce the total below the combined minimum selling price floors.' });
      return;
    }
    const netTotalAfterDiscount = Math.max(0, subtotalMmk - discountMmk);
    const taxablePortion = Math.max(0, netTotalAfterDiscount - exemptSubtotalMmk);
    const taxMmk = Math.round((taxablePortion * tenant.taxRatePercent) / 100);
    const totalMmk = netTotalAfterDiscount + taxMmk;
    if (body.expectedTotalMmk !== undefined) {
      if (typeof body.expectedTotalMmk !== 'number' || !Number.isFinite(body.expectedTotalMmk) || body.expectedTotalMmk < 0) {
        res.status(400).json({ error: 'Expected checkout total is invalid.' });
        return;
      }
      if (roundMmk(body.expectedTotalMmk) !== roundMmk(totalMmk)) {
        res.status(409).json({
          error: 'Checkout total changed after this offline checkout was saved. Review the current total and obtain customer approval before syncing.',
        });
        return;
      }
    }
    const paymentMethod: PaymentMethod = body.paymentMethod || 'cash';

    const cleanPhone = body.customerPhone?.trim();
    const cleanName = body.customerName?.trim();
    const cleanCustomerAddress = body.customerAddress?.trim();
    const cleanPaymentReferenceNo = body.paymentReferenceNo?.trim();
    let linkedCustomerId = body.customerId;

    let existingCreditCust: Customer | undefined;
    let upfrontPaidMmk: number | undefined;
    let creditDueMmk: number | undefined;

    if (paymentMethod === 'credit') {
      existingCreditCust = db.customers.find(
        (c) =>
          c.tenantId === tenant.id &&
          (linkedCustomerId ? c.id === linkedCustomerId : Boolean(cleanPhone && c.phone === cleanPhone))
      );
      if (!existingCreditCust && (!cleanName || !cleanPhone)) {
        res.status(400).json({
          error: 'Credit checkout requires selecting a customer or entering both Name and Phone.',
        });
        return;
      }
      upfrontPaidMmk = Math.min(totalMmk, Math.max(0, Math.round(body.upfrontPaidMmk || 0)));
      creditDueMmk = Math.max(0, totalMmk - upfrontPaidMmk);
      if (
        existingCreditCust?.creditLimitMmk &&
        existingCreditCust.creditLimitMmk > 0 &&
        existingCreditCust.creditBalanceMmk + creditDueMmk > existingCreditCust.creditLimitMmk
      ) {
        res.status(400).json({
          error: `Credit limit (${existingCreditCust.creditLimitMmk.toLocaleString()} Ks) exceeded for ${existingCreditCust.name}.`,
        });
        return;
      }
    }

    const orderNum = 1042 + db.orders.length;
    const prefix = tenant.businessMode === 'restaurant' ? 'KOT' : 'POS';
    const displayId = `${prefix}-${orderNum}`;
    const orderId = `ord_${Date.now()}`;

    // Deduct stock after validation and record Item Ledger entries
    for (const li of lineItems) {
      const product = db.products.find((p) => p.id === li.productId && p.tenantId === tenant.id);
      const variant = product?.variants.find((v) => v.id === li.variantId);
      if (product && variant) {
        const allocationResult = consumeFifoBatches(db.inventoryBatches || [], {
          tenantId: tenant.id, productId: product.id, variantId: variant.id,
          quantity: li.quantity, referenceId: displayId, orderLineId: li.id,
        });
        db.inventoryBatches = allocationResult.batches;
        if (!Array.isArray(db.inventoryBatchAllocations)) db.inventoryBatchAllocations = [];
        db.inventoryBatchAllocations.push(...allocationResult.allocations);
        li.batchAllocations = allocationResult.allocations.map((allocation) => ({
          batchId: allocation.batchId, quantity: allocation.quantity, unitCostMmk: allocation.unitCostMmk,
        }));
        li.unitCostMmk = Math.round(
          allocationResult.allocations.reduce((total, allocation) => total + allocation.quantity * allocation.unitCostMmk, 0) / li.quantity,
        );
        variant.inventoryQty = Math.max(0, variant.inventoryQty - li.quantity);
        appendItemLedger(db, {
          tenantId: tenant.id,
          productId: product.id,
          productTitle: product.title,
          variantId: variant.id,
          variantTitle: variant.title,
          sku: variant.sku,
          type: 'sale',
          qtyDelta: -li.quantity,
          balanceAfter: variant.inventoryQty,
          // Use the FIFO-derived line cost, not the variant's current master cost.
          unitCostMmk: li.unitCostMmk,
          unitPriceMmk: li.unitPriceMmk,
          referenceId: displayId,
          note: `POS Sale (${paymentMethod})`,
          actorName: auth.name,
        });
      }
    }

    const cashTenderedMmk =
      paymentMethod === 'cash' ? Math.max(totalMmk, Math.round(body.cashTenderedMmk || totalMmk)) : undefined;
    const changeMmk = cashTenderedMmk !== undefined ? Math.max(0, cashTenderedMmk - totalMmk) : undefined;

    const table = body.tableId ? db.tables.find((t) => t.id === body.tableId && t.tenantId === tenant.id) : undefined;

    // Update or auto-register Customer Loyalty & Credit Balance
    if (linkedCustomerId || cleanPhone) {
      let cust = db.customers.find(
        (c) =>
          c.tenantId === tenant.id &&
          (linkedCustomerId ? c.id === linkedCustomerId : Boolean(cleanPhone && c.phone === cleanPhone))
      );
      const ptsEarned = Math.floor(totalMmk / 1000);
      if (cust) {
        if (cleanCustomerAddress) cust.address = cleanCustomerAddress;
        cust.visitCount += 1;
        cust.totalSpentMmk += totalMmk;
        cust.loyaltyPoints += ptsEarned;
        if (paymentMethod === 'credit' && creditDueMmk && creditDueMmk > 0) {
          cust.creditBalanceMmk += creditDueMmk;
          db.creditTransactions.unshift({
            id: `ct_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            tenantId: tenant.id,
            customerId: cust.id,
            customerName: cust.name,
            type: 'credit_sale',
            amountMmk: creditDueMmk,
            balanceAfterMmk: cust.creditBalanceMmk,
            orderId,
            orderDisplayId: displayId,
            note: upfrontPaidMmk
              ? `POS credit sale (paid ${upfrontPaidMmk.toLocaleString()} Ks upfront)`
              : `POS credit sale`,
            recordedBy: auth.name,
            createdAt: new Date().toISOString(),
          });
        }
        linkedCustomerId = cust.id;
      } else if (cleanPhone && cleanName) {
        const initCredit = paymentMethod === 'credit' && creditDueMmk ? creditDueMmk : 0;
        cust = {
          id: `cust_${Date.now()}`,
          tenantId: tenant.id,
          name: cleanName,
          phone: cleanPhone,
          address: cleanCustomerAddress || undefined,
          loyaltyPoints: ptsEarned,
          totalSpentMmk: totalMmk,
          visitCount: 1,
          creditBalanceMmk: initCredit,
          createdAt: new Date().toISOString(),
        };
        db.customers.unshift(cust);
        if (initCredit > 0) {
          db.creditTransactions.unshift({
            id: `ct_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            tenantId: tenant.id,
            customerId: cust.id,
            customerName: cust.name,
            type: 'credit_sale',
            amountMmk: initCredit,
            balanceAfterMmk: initCredit,
            orderId,
            orderDisplayId: displayId,
            note: upfrontPaidMmk
              ? `POS credit sale (paid ${upfrontPaidMmk.toLocaleString()} Ks upfront)`
              : `POS credit sale`,
            recordedBy: auth.name,
            createdAt: new Date().toISOString(),
          });
        }
        linkedCustomerId = cust.id;
      }
    }

    const newOrder: Order = {
      id: orderId,
      checkoutRequestId: requestId,
      checkoutRequestFingerprint: requestFingerprint,
      displayId,
      tenantId: tenant.id,
      salesChannelId: tenant.salesChannelId,
      cashierId: auth.id,
      cashierName: auth.name,
      shiftId: checkoutShift?.id,
      customerId: linkedCustomerId,
      customerName: cleanName || (table ? `${table.label} Guest` : 'Walk-in Customer'),
      customerPhone: cleanPhone || undefined,
      customerAddress: cleanCustomerAddress || undefined,
      businessMode: tenant.businessMode,
      tableId: table?.id,
      tableLabel: table?.label,
      serviceType: tenant.businessMode === 'restaurant' ? body.serviceType || (table ? 'dine_in' : 'takeaway') : undefined,
      kitchenStatus: tenant.businessMode === 'restaurant' ? 'pending' : undefined,
      status: 'completed',
      paymentMethod,
      paymentReferenceNo: cleanPaymentReferenceNo || undefined,
      cashTenderedMmk,
      changeMmk,
      splitCashMmk: paymentMethod === 'split' ? Math.round(body.splitCashMmk || 0) : undefined,
      splitDigitalMmk: paymentMethod === 'split' ? Math.round(body.splitDigitalMmk || 0) : undefined,
      upfrontPaidMmk,
      creditDueMmk,
      subtotalMmk,
      discountMmk,
      taxMmk,
      totalMmk,
      items: lineItems,
      createdAt: new Date().toISOString(),
    };

    db.orders.unshift(newOrder);

    if (table) {
      table.status = 'occupied';
      table.activeOrderId = newOrder.id;
    }

    if (checkoutShift) {
      checkoutShift.orderCount += 1;
      if (paymentMethod === 'cash') {
        checkoutShift.cashSalesMmk += totalMmk;
        checkoutShift.expectedCashMmk += totalMmk;
      } else if (paymentMethod === 'split') {
        const cashPart = Math.round(body.splitCashMmk || 0);
        const digitalPart = Math.max(0, totalMmk - cashPart);
        checkoutShift.cashSalesMmk += cashPart;
        checkoutShift.digitalSalesMmk += digitalPart;
        checkoutShift.expectedCashMmk += cashPart;
      } else if (paymentMethod === 'credit') {
        const cashUpfront = upfrontPaidMmk || 0;
        const creditPortion = creditDueMmk || 0;
        checkoutShift.cashSalesMmk += cashUpfront;
        checkoutShift.expectedCashMmk += cashUpfront;
        checkoutShift.creditSalesMmk = (checkoutShift.creditSalesMmk || 0) + creditPortion;
      } else {
        checkoutShift.digitalSalesMmk += totalMmk;
      }
    }

    const acceptedChange = appendTenantSyncChange(db, {
      tenantId: tenant.id, eventId: requestId, aggregateType: 'order', aggregateId: newOrder.id,
      operation: 'create', actorId: auth.id, actorRole: auth.role,
      occurredAt: newOrder.createdAt, payload: newOrder,
    });
    // Publish the accepted order and every related shared-state mutation in the
    // same persisted database snapshot. Replays are deduplicated by stable event IDs.
    for (const productId of [...new Set(lineItems.map((item) => item.productId))]) {
      const product = db.products.find((item) => item.id === productId && item.tenantId === tenant.id);
      if (product) {
        appendTenantSyncChange(db, {
          tenantId: tenant.id, eventId: `${requestId}:product:${product.id}`,
          aggregateType: 'product', aggregateId: product.id, operation: 'update',
          actorId: auth.id, actorRole: auth.role, occurredAt: newOrder.createdAt, payload: product,
        });
      }
    }
    for (const line of lineItems) {
      const product = db.products.find((item) => item.id === line.productId && item.tenantId === tenant.id);
      const variant = product?.variants.find((item) => item.id === line.variantId);
      if (product && variant) {
        appendTenantSyncChange(db, {
          tenantId: tenant.id, eventId: `${requestId}:stock:${line.id}`,
          aggregateType: 'stock_movement', aggregateId: `${newOrder.id}:${line.id}`,
          operation: 'create', actorId: auth.id, actorRole: auth.role,
          occurredAt: newOrder.createdAt,
          payload: {
            productId: product.id, variantId: variant.id, quantityDelta: -line.quantity,
            balanceAfter: variant.inventoryQty, referenceId: displayId, orderId: newOrder.id,
            orderLineId: line.id, actorId: auth.id,
          },
        });
      }
    }
    if (linkedCustomerId) {
      const changedCustomer = db.customers.find((item) => item.id === linkedCustomerId && item.tenantId === tenant.id);
      if (changedCustomer) appendTenantSyncChange(db, {
        tenantId: tenant.id, eventId: `${requestId}:customer:${changedCustomer.id}`,
        aggregateType: 'customer', aggregateId: changedCustomer.id, operation: 'update',
        actorId: auth.id, actorRole: auth.role, occurredAt: newOrder.createdAt, payload: changedCustomer,
      });
    }
    if (checkoutShift) appendTenantSyncChange(db, {
      tenantId: tenant.id, eventId: `${requestId}:shift:${checkoutShift.id}`,
      aggregateType: 'shift', aggregateId: checkoutShift.id, operation: 'update',
      actorId: auth.id, actorRole: auth.role, occurredAt: newOrder.createdAt, payload: checkoutShift,
    });
    if (table) appendTenantSyncChange(db, {
      tenantId: tenant.id, eventId: `${requestId}:table:${table.id}`,
      aggregateType: 'table', aggregateId: table.id, operation: 'update',
      actorId: auth.id, actorRole: auth.role, occurredAt: newOrder.createdAt, payload: table,
    });

    saveDb(db);
    res.status(201).json({ order: newOrder, syncReceipt: { eventId: requestId, tenantId: tenant.id, acceptedRevision: acceptedChange.revision } });
  });

  // Detailed Full / Partial Refund & Exchange Processing
  app.post('/api/orders/:id/refund', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (!hasPermission(auth, 'processRefund')) {
      res.status(403).json({ error: 'Refund / Exchange permission required.' });
      return;
    }
    const order = db.orders.find((o) => o.id === req.params.id);
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }
    if (!assertTenantAccess(auth, order.tenantId, res)) return;
    if (db.platformConfig?.maintenanceReadOnly) {
      res.status(403).json({ error: 'Platform is in global maintenance read-only mode.' });
      return;
    }
    const body = req.body as {
      action?: 'refund' | 'exchange';
      reason?: string;
      settlement?: RefundSettlementMethod;
      restockItems?: boolean;
      idempotencyKey?: string;
      items?: Array<{ orderLineId?: string; productId: string; variantId: string; quantity: number }>;
    };

    const idempotencyKey = body.idempotencyKey?.trim() || '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
      res.status(400).json({ error: 'A valid refund idempotency key is required.' });
      return;
    }

    const action = body.action === 'exchange' ? 'exchange' : 'refund';
    const reason =
      body.reason?.trim() || (action === 'exchange' ? 'Customer size/item exchange' : 'Customer return');
    const restockItems = body.restockItems !== false;
    const settlement: RefundSettlementMethod =
      body.settlement && ['cash', 'digital', 'credit_offset'].includes(body.settlement)
        ? body.settlement
        : order.paymentMethod === 'credit'
        ? 'credit_offset'
        : 'cash';

    const hasExplicitItems = Object.prototype.hasOwnProperty.call(body, 'items');
    if (hasExplicitItems && (!Array.isArray(body.items) || body.items.length === 0)) {
      res.status(400).json({ error: 'Select at least one valid sale line to refund.' });
      return;
    }
    if (hasExplicitItems && body.items!.some((item) =>
      !item || typeof item !== 'object' ||
      typeof item.productId !== 'string' || !item.productId.trim() ||
      typeof item.variantId !== 'string' || !item.variantId.trim() ||
      !Number.isSafeInteger(item.quantity) || item.quantity <= 0 ||
      (item.orderLineId !== undefined && (typeof item.orderLineId !== 'string' || !item.orderLineId.trim()))
    )) {
      res.status(400).json({ error: 'Each refund item must include valid product, variant, positive whole quantity, and an optional sale line ID.' });
      return;
    }
    const normalizedItems = (hasExplicitItems ? body.items! : [])
      .map((item) => ({
        orderLineId: String(item.orderLineId || ''),
        productId: item.productId,
        variantId: item.variantId,
        quantity: item.quantity,
      }))
      .sort((a, b) => a.orderLineId.localeCompare(b.orderLineId) ||
        a.productId.localeCompare(b.productId) || a.variantId.localeCompare(b.variantId));
    if (new Set(normalizedItems.map((item) => item.orderLineId || `${item.productId}::${item.variantId}`)).size !== normalizedItems.length) {
      res.status(400).json({ error: 'A sale line can only appear once in a refund request.' });
      return;
    }
    const requestFingerprint = crypto.createHash('sha256').update(JSON.stringify({
      actorId: auth.id, action, reason, settlement, restockItems, items: normalizedItems,
    })).digest('hex');
    if (!Array.isArray(db.refundIdempotencyRecords)) db.refundIdempotencyRecords = [];
    const previousReceipt = db.refundIdempotencyRecords.find((receipt) =>
      receipt.tenantId === order.tenantId &&
      receipt.orderId === order.id &&
      receipt.requestId === idempotencyKey
    );
    if (previousReceipt) {
      if (previousReceipt.requestFingerprint !== requestFingerprint) {
        res.status(409).json({ error: 'This refund idempotency key was already used with a different request. Start a new refund request.' });
        return;
      }
      res.json({
        order: structuredClone(previousReceipt.responseOrder),
        refundAmountMmk: previousReceipt.refundAmountMmk,
        replayed: true,
      });
      return;
    }

    if (order.status === 'refunded' || order.status === 'exchanged') {
      res.status(400).json({ error: `Order ${order.displayId} is already ${order.status}.` });
      return;
    }

    const lineCountByPair = new Map<string, number>();
    for (const line of order.items) {
      const pair = `${line.productId}::${line.variantId}`;
      lineCountByPair.set(pair, (lineCountByPair.get(pair) || 0) + 1);
    }
    const refundedByLine = new Map<string, number>();
    const legacyRefundedByPair = new Map<string, number>();
    for (const refunded of order.refundedItems || []) {
      const pair = `${refunded.productId}::${refunded.variantId}`;
      if (refunded.orderLineId) {
        refundedByLine.set(refunded.orderLineId, (refundedByLine.get(refunded.orderLineId) || 0) + refunded.quantity);
      } else {
        legacyRefundedByPair.set(pair, (legacyRefundedByPair.get(pair) || 0) + refunded.quantity);
      }
    }
    for (const [pair, qty] of legacyRefundedByPair) {
      if (qty > 0 && (lineCountByPair.get(pair) || 0) > 1) {
        res.status(409).json({ error: 'This order has legacy refunds without sale-line identity for repeated variants. Manual reconciliation is required before another refund.' });
        return;
      }
    }

    const requestedItems = hasExplicitItems
      ? normalizedItems
      : order.items.map((line) => ({
          orderLineId: line.id,
          productId: line.productId,
          variantId: line.variantId,
          quantity: Math.max(0, line.quantity - (refundedByLine.get(line.id) || 0) -
            (legacyRefundedByPair.get(`${line.productId}::${line.variantId}`) || 0)),
        }));

    const processedItems: Array<{
      orderLineId: string;
      productId: string;
      variantId: string;
      title: string;
      variantTitle: string;
      quantity: number;
      amountMmk: number;
      restocked: boolean;
    }> = [];

    let returningGrossSubtotal = 0;
    for (const reqRet of requestedItems) {
      const matchingLines = order.items.filter((line) =>
        line.productId === reqRet.productId && line.variantId === reqRet.variantId
      );
      const origLine = reqRet.orderLineId
        ? order.items.find((line) => line.id === reqRet.orderLineId)
        : matchingLines.length === 1 ? matchingLines[0] : undefined;
      if (!origLine || origLine.productId !== reqRet.productId || origLine.variantId !== reqRet.variantId) {
        res.status(400).json({
          error: matchingLines.length > 1 && !reqRet.orderLineId
            ? 'Refund must identify the exact sale line when the same variant appears more than once.'
            : 'The requested sale line does not belong to this order or does not match the selected product and variant.',
        });
        return;
      }
      const pair = `${origLine.productId}::${origLine.variantId}`;
      const legacyQty = lineCountByPair.get(pair) === 1 ? (legacyRefundedByPair.get(pair) || 0) : 0;
      const alreadyRefunded = (refundedByLine.get(origLine.id) || 0) + legacyQty;
      const remainingQty = Math.max(0, origLine.quantity - alreadyRefunded);
      if (reqRet.quantity > remainingQty) {
        res.status(409).json({ error: `Requested refund quantity exceeds the remaining quantity for sale line ${origLine.id}.` });
        return;
      }
      const returnQty = reqRet.quantity;
      if (returnQty <= 0) continue;

      const grossLineAmt = origLine.unitPriceMmk * returnQty;
      returningGrossSubtotal += grossLineAmt;
      refundedByLine.set(origLine.id, (refundedByLine.get(origLine.id) || 0) + returnQty);
      processedItems.push({
        orderLineId: origLine.id, productId: origLine.productId, variantId: origLine.variantId,
        title: origLine.title, variantTitle: origLine.variantTitle,
        quantity: returnQty, amountMmk: grossLineAmt, restocked: restockItems,
      });
    }

    if (processedItems.length === 0) {
      res.status(400).json({ error: 'Select at least one valid item quantity to refund.' });
      return;
    }

    const allItemsReturnedNow = order.items.every((line) => {
      const pair = `${line.productId}::${line.variantId}`;
      const legacyQty = lineCountByPair.get(pair) === 1 ? (legacyRefundedByPair.get(pair) || 0) : 0;
      return (refundedByLine.get(line.id) || 0) + legacyQty >= line.quantity;
    });

    const alreadyRefundedAmount = order.refundedAmountMmk || 0;
    const maxRemainingRefundable = Math.max(0, order.totalMmk - alreadyRefundedAmount);
    const refundAmountMmk = allItemsReturnedNow
      ? maxRemainingRefundable
      : Math.min(
          maxRemainingRefundable,
          Math.max(1, Math.round((returningGrossSubtotal / Math.max(1, order.subtotalMmk)) * order.totalMmk))
        );

    for (const item of processedItems) {
      const prod = db.products.find((p) => p.id === item.productId);
      const variant = prod?.variants.find((v) => v.id === item.variantId);
      if (prod && variant) {
        if (restockItems) {
          const originalLine = order.items.find((line) => line.id === item.orderLineId);
          if (originalLine?.batchAllocations?.length && Array.isArray(db.inventoryBatchAllocations)) {
            const restored = restoreBatchAllocations(
              db.inventoryBatches || [], db.inventoryBatchAllocations,
              { tenantId: order.tenantId, productId: prod.id, variantId: variant.id, orderLineId: item.orderLineId, quantity: item.quantity },
            );
            db.inventoryBatches = restored.batches;
            db.inventoryBatchAllocations = restored.allocations;
          } else {
            // Pre-FIFO orders have no source-lot provenance. Record a clearly marked return lot;
            // never claim it came from the original supplier or expiry batch.
            if (!Array.isArray(db.inventoryBatches)) db.inventoryBatches = [];
            db.inventoryBatches.push(receiveInventoryBatch({
              tenantId: order.tenantId, productId: prod.id, variantId: variant.id,
              batchNo: `RETURN-${order.displayId}`, receivedAt: new Date().toISOString(),
              receivedQty: item.quantity,
              unitCostMmk: resolveRefundUnitCostMmk(originalLine?.unitCostMmk, variant.costMmk),
              referenceId: order.displayId, source: 'return_restock',
            }));
          }
          variant.inventoryQty += item.quantity;
          appendItemLedger(db, {
            tenantId: order.tenantId,
            productId: prod.id,
            productTitle: prod.title,
            variantId: variant.id,
            variantTitle: variant.title,
            sku: variant.sku,
            type: 'return_restock',
            qtyDelta: item.quantity,
            balanceAfter: variant.inventoryQty,
            unitCostMmk: resolveRefundUnitCostMmk(
              order.items.find((line) => line.id === item.orderLineId)?.unitCostMmk,
              variant.costMmk,
            ),
            unitPriceMmk: variant.priceMmk,
            referenceId: order.displayId,
            note: `${action === 'exchange' ? 'Exchange' : 'Refund'} restock: ${reason}`,
            actorName: auth.name,
          });
        } else {
          appendItemLedger(db, {
            tenantId: order.tenantId,
            productId: prod.id,
            productTitle: prod.title,
            variantId: variant.id,
            variantTitle: variant.title,
            sku: variant.sku,
            type: 'damage_out',
            qtyDelta: 0,
            balanceAfter: variant.inventoryQty,
            unitCostMmk: resolveRefundUnitCostMmk(
              order.items.find((line) => line.id === item.orderLineId)?.unitCostMmk,
              variant.costMmk,
            ),
            unitPriceMmk: variant.priceMmk,
            referenceId: order.displayId,
            note: `Returned damaged / non-restocked (${item.quantity} qty): ${reason}`,
            actorName: auth.name,
          });
        }
      }
    }

    let affectedShift: ShiftSession | undefined;
    if (settlement === 'cash') {
      affectedShift = db.shifts.find((s) => s.tenantId === order.tenantId && s.status === 'open' && (s.cashierId === auth.id || (!s.cashierId && s.cashierName === auth.name)));
      if (affectedShift) {
        affectedShift.expectedCashMmk = Math.max(0, affectedShift.expectedCashMmk - refundAmountMmk);
        affectedShift.refundCashMmk = (affectedShift.refundCashMmk || 0) + refundAmountMmk;
      }
    } else if (settlement === 'credit_offset' && order.customerId) {
      const cust = db.customers.find((c) => c.id === order.customerId && c.tenantId === order.tenantId);
      if (cust && cust.creditBalanceMmk > 0) {
        const offsetAmt = Math.min(cust.creditBalanceMmk, refundAmountMmk);
        cust.creditBalanceMmk -= offsetAmt;
        db.creditTransactions.unshift({
          id: `ct_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          tenantId: order.tenantId,
          customerId: cust.id,
          customerName: cust.name,
          type: 'refund_offset',
          amountMmk: offsetAmt,
          balanceAfterMmk: cust.creditBalanceMmk,
          orderId: order.id,
          orderDisplayId: order.displayId,
          note: `Credit balance offset from refund (${reason})`,
          recordedBy: auth.name,
          createdAt: new Date().toISOString(),
        });
      }
    }

    order.refundedAmountMmk = alreadyRefundedAmount + refundAmountMmk;
    order.refundedItems = [...(order.refundedItems || []), ...processedItems];
    order.refundReason = reason;
    order.refundSettlement = settlement;
    order.refundedAt = new Date().toISOString();
    order.refundedBy = auth.name;
    order.status =
      action === 'exchange'
        ? 'exchanged'
        : allItemsReturnedNow || order.refundedAmountMmk >= order.totalMmk
        ? 'refunded'
        : 'partial_refund';

    const tenantObj = db.tenants.find((t) => t.id === order.tenantId);
    recordAudit(db, req, {
      tenantId: order.tenantId,
      tenantName: tenantObj?.name || order.tenantId,
      action: `Order ${order.status}`,
      detail: `${order.displayId} ${action}: ${refundAmountMmk.toLocaleString()} Ks via ${settlement} (${reason})`,
    });

    const receipt: RefundIdempotencyRecord = {
      tenantId: order.tenantId,
      orderId: order.id,
      requestId: idempotencyKey,
      requestFingerprint,
      responseOrder: structuredClone(order),
      refundAmountMmk,
      createdAt: new Date().toISOString(),
    };
    db.refundIdempotencyRecords.push(receipt);

    const refundEventBase = `refund:${order.id}:${idempotencyKey}`;
    appendTenantSyncChange(db, {
      tenantId: order.tenantId,
      eventId: `${refundEventBase}:order`,
      aggregateType: 'order',
      aggregateId: order.id,
      operation: 'update',
      actorId: auth.id,
      actorRole: auth.role,
      occurredAt: order.refundedAt,
      payload: order,
      payloadFingerprint: requestFingerprint,
    });
    if (affectedShift) appendTenantSyncChange(db, {
      tenantId: order.tenantId,
      eventId: `${refundEventBase}:shift:${affectedShift.id}`,
      aggregateType: 'shift',
      aggregateId: affectedShift.id,
      operation: 'update',
      actorId: auth.id,
      actorRole: auth.role,
      occurredAt: order.refundedAt,
      payload: affectedShift,
    });

    saveDb(db);
    res.json({ order, refundAmountMmk, replayed: false });
  });

  app.patch('/api/orders/:id/status', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    const order = db.orders.find((o) => o.id === req.params.id);
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }
    if (!assertTenantAccess(auth, order.tenantId, res)) return;
    const body = req.body as {
      kitchenStatus?: KitchenStatus;
      status?: OrderStatus;
      baseKitchenStatus?: KitchenStatus;
      syncEventId?: string;
    };
    const syncEventId = body.syncEventId?.trim();
    let requestFingerprint: string | undefined;
    if (syncEventId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(syncEventId) ||
          !body.kitchenStatus || !body.baseKitchenStatus ||
          !['pending', 'preparing', 'ready', 'served'].includes(body.kitchenStatus) ||
          !['pending', 'preparing', 'ready', 'served'].includes(body.baseKitchenStatus)) {
        res.status(400).json({ error: 'Kitchen status sync requires a UUID, base status, and target status.' }); return;
      }
      requestFingerprint = crypto.createHash('sha256').update(JSON.stringify({
        orderId: order.id, tenantId: order.tenantId,
        baseKitchenStatus: body.baseKitchenStatus, kitchenStatus: body.kitchenStatus,
      })).digest('hex');
      const previous = (db.tenantSyncChanges || []).find((change) =>
        change.tenantId === order.tenantId && change.eventId === syncEventId
      );
      if (previous) {
        if (previous.aggregateType !== 'order' || previous.actorId !== auth.id ||
            previous.aggregateId !== order.id || previous.payloadFingerprint !== requestFingerprint) {
          res.status(409).json({ error: 'Kitchen status event ID was reused with different details, domain, or actor.' }); return;
        }
        res.status(200).json({
          order, idempotentReplay: true,
          syncReceipt: { eventId: syncEventId, tenantId: order.tenantId, acceptedRevision: previous.revision },
        });
        return;
      }
      if ((order.kitchenStatus || 'pending') !== body.baseKitchenStatus) {
        res.status(409).json({ error: `Kitchen status changed on another device (expected ${body.baseKitchenStatus}, current ${order.kitchenStatus || 'pending'}). Review before retrying.` });
        return;
      }
    }

    // Refunds and exchanges must use the dedicated endpoint so refundedItems,
    // settlement, permissions, and stock restocking are processed exactly once.
    const statusMutationError = getOrderStatusMutationError(body.status);
    if (statusMutationError) {
      res.status(400).json({ error: statusMutationError });
      return;
    }

    if (body.kitchenStatus) {
      order.kitchenStatus = body.kitchenStatus;
      if (body.kitchenStatus === 'served' && order.tableId) {
        const tbl = db.tables.find((t) => t.id === order.tableId);
        if (tbl) {
          tbl.status = 'available';
          tbl.activeOrderId = undefined;
        }
      }
    }
    if (body.status === 'completed') {
      order.status = body.status;
      const tenantObj = db.tenants.find((t) => t.id === order.tenantId);
      recordAudit(db, req, {
        tenantId: order.tenantId,
        tenantName: tenantObj?.name || order.tenantId,
        action: `Order ${body.status}`,
        detail: `${order.displayId} marked as ${body.status} (${order.totalMmk} Ks).`,
      });
    }

    let syncReceipt: { eventId: string; tenantId: string; acceptedRevision: number } | undefined;
    if (syncEventId && requestFingerprint) {
      const accepted = appendTenantSyncChange(db, {
        tenantId: order.tenantId, eventId: syncEventId, aggregateType: 'order',
        aggregateId: order.id, operation: 'update', actorId: auth.id, actorRole: auth.role,
        occurredAt: new Date().toISOString(), payload: order, payloadFingerprint: requestFingerprint,
      });
      if (body.kitchenStatus === 'served' && order.tableId) {
        const servedTable = db.tables.find((item) => item.id === order.tableId && item.tenantId === order.tenantId);
        if (servedTable) appendTenantSyncChange(db, {
          tenantId: order.tenantId, eventId: `${syncEventId}:table:${servedTable.id}`,
          aggregateType: 'table', aggregateId: servedTable.id, operation: 'update',
          actorId: auth.id, actorRole: auth.role, occurredAt: new Date().toISOString(), payload: servedTable,
        });
      }
      syncReceipt = { eventId: syncEventId, tenantId: order.tenantId, acceptedRevision: accepted.revision };
    }
    saveDb(db);
    res.json({ order, ...(syncReceipt ? { syncReceipt } : {}) });
  });

  app.patch('/api/tables/:id', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    const table = db.tables.find((t) => t.id === req.params.id);
    if (!table) {
      res.status(404).json({ error: 'Table not found.' });
      return;
    }
    if (!assertTenantAccess(auth, table.tenantId, res)) return;
    const body = req.body as {
      status?: 'available' | 'occupied' | 'billing';
      label?: string;
      seats?: number;
      baseStatus?: 'available' | 'occupied' | 'billing';
      syncEventId?: string;
    };
    const syncEventId = body.syncEventId?.trim();
    let requestFingerprint: string | undefined;
    if (syncEventId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(syncEventId) ||
          !body.status || !body.baseStatus) {
        res.status(400).json({ error: 'Table status sync requires a UUID, base status, and target status.' }); return;
      }
      requestFingerprint = crypto.createHash('sha256').update(JSON.stringify({
        tableId: table.id, tenantId: table.tenantId, baseStatus: body.baseStatus, status: body.status,
      })).digest('hex');
      const previous = (db.tenantSyncChanges || []).find((change) =>
        change.tenantId === table.tenantId && change.eventId === syncEventId
      );
      if (previous) {
        if (previous.aggregateType !== 'table' || previous.actorId !== auth.id ||
            previous.aggregateId !== table.id || previous.payloadFingerprint !== requestFingerprint) {
          res.status(409).json({ error: 'Table status event ID was reused with different details, domain, or actor.' }); return;
        }
        res.status(200).json({
          table, idempotentReplay: true,
          syncReceipt: { eventId: syncEventId, tenantId: table.tenantId, acceptedRevision: previous.revision },
        });
        return;
      }
      if (table.status !== body.baseStatus) {
        res.status(409).json({ error: `Table status changed on another device (expected ${body.baseStatus}, current ${table.status}). Review before retrying.` });
        return;
      }
    }
    if (body.status && ['available', 'occupied', 'billing'].includes(body.status)) {
      table.status = body.status;
      if (body.status === 'available') {
        table.activeOrderId = undefined;
      }
    }
    if (body.label?.trim()) table.label = body.label.trim();
    if (typeof body.seats === 'number' && body.seats > 0) table.seats = Math.round(body.seats);
    let syncReceipt: { eventId: string; tenantId: string; acceptedRevision: number } | undefined;
    if (syncEventId && requestFingerprint) {
      const accepted = appendTenantSyncChange(db, {
        tenantId: table.tenantId, eventId: syncEventId, aggregateType: 'table',
        aggregateId: table.id, operation: 'update', actorId: auth.id, actorRole: auth.role,
        occurredAt: new Date().toISOString(), payload: table, payloadFingerprint: requestFingerprint,
      });
      syncReceipt = { eventId: syncEventId, tenantId: table.tenantId, acceptedRevision: accepted.revision };
    }
    saveDb(db);
    res.json({ table, ...(syncReceipt ? { syncReceipt } : {}) });
  });

  app.post('/api/tables', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (!hasPermission(auth, 'editSettings')) {
      res.status(403).json({ error: 'Store settings permission required to add tables.' });
      return;
    }
    const body = req.body as { tenantId?: string; label?: string; seats?: number };
    const tenant = db.tenants.find((t) => t.id === body.tenantId);
    if (!tenant) {
      res.status(404).json({ error: 'Tenant not found.' });
      return;
    }
    if (!assertTenantAccess(auth, tenant.id, res)) return;
    if (!body.label?.trim()) {
      res.status(400).json({ error: 'Table label is required.' });
      return;
    }
    const newTable: RestaurantTable = {
      id: `tbl_${crypto.randomUUID()}`,
      tenantId: tenant.id,
      label: body.label.trim(),
      seats: Math.max(1, Math.round(body.seats || 4)),
      status: 'available',
    };
    db.tables.push(newTable);
    const syncChange = appendTenantSyncChange(db, {
      tenantId: tenant.id, eventId: `table-create:${newTable.id}`,
      aggregateType: 'table', aggregateId: newTable.id, operation: 'create',
      actorId: auth.id, actorRole: auth.role, occurredAt: new Date().toISOString(), payload: newTable,
    });
    recordAudit(db, req, {
      tenantId: tenant.id, tenantName: tenant.name,
      action: 'Restaurant Table Created', detail: `Created table ${newTable.label} (${newTable.id}).`,
    });
    saveDb(db);
    res.status(201).json({
      table: newTable,
      syncReceipt: { eventId: syncChange.eventId, tenantId: tenant.id, acceptedRevision: syncChange.revision },
    });
  });

  app.delete('/api/tables/:id', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (!hasPermission(auth, 'editSettings')) {
      res.status(403).json({ error: 'Store settings permission required to remove tables.' });
      return;
    }
    const idx = db.tables.findIndex((t) => t.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Table not found.' });
      return;
    }
    if (!assertTenantAccess(auth, db.tables[idx].tenantId, res)) return;
    const removedTable = db.tables[idx];
    if (removedTable.status !== 'available' || removedTable.activeOrderId) {
      res.status(409).json({ error: 'Only an available table with no active order can be removed.' });
      return;
    }
    db.tables.splice(idx, 1);
    const syncChange = appendTenantSyncChange(db, {
      tenantId: removedTable.tenantId,
      eventId: `table-delete:${removedTable.id}:${crypto.randomUUID()}`,
      aggregateType: 'table', aggregateId: removedTable.id, operation: 'delete',
      actorId: auth.id, actorRole: auth.role, occurredAt: new Date().toISOString(), payload: removedTable,
    });
    recordAudit(db, req, {
      tenantId: removedTable.tenantId,
      tenantName: db.tenants.find((tenant) => tenant.id === removedTable.tenantId)?.name || removedTable.tenantId,
      action: 'Restaurant Table Removed', detail: `Removed table ${removedTable.label} (${removedTable.id}).`,
    });
    saveDb(db);
    res.json({
      ok: true,
      syncReceipt: { eventId: syncChange.eventId, tenantId: removedTable.tenantId, acceptedRevision: syncChange.revision },
    });
  });

  // Held Tickets (Park / Recall Bills)
  app.post('/api/held-tickets', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    const body = req.body as {
      tenantId?: string;
      label?: string;
      customerName?: string;
      customerPhone?: string;
      tableId?: string;
      serviceType?: 'dine_in' | 'takeaway';
      discountMmk?: number;
      items?: CartItem[];
      syncEventId?: string;
    };
    if (!body.tenantId || !body.items || body.items.length === 0) {
      res.status(400).json({ error: 'Held ticket requires tenant and at least one item.' });
      return;
    }
    if (!assertTenantAccess(auth, body.tenantId, res)) return;
    const syncEventId = body.syncEventId?.trim();
    let requestFingerprint: string | undefined;
    if (syncEventId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(syncEventId)) {
        res.status(400).json({ error: 'Sync event ID must be a UUID.' }); return;
      }
      requestFingerprint = crypto.createHash('sha256').update(JSON.stringify({
        tenantId: body.tenantId, label: body.label?.trim() || body.customerName?.trim() || 'Held Ticket',
        customerName: body.customerName?.trim() || 'Walk-in Customer', customerPhone: body.customerPhone?.trim() || undefined,
        tableId: body.tableId || undefined, serviceType: body.serviceType,
        discountMmk: Math.max(0, Math.round(body.discountMmk || 0)), items: body.items,
      })).digest('hex');
      const previous = (db.tenantSyncChanges || []).find((change) =>
        change.tenantId === body.tenantId && change.eventId === syncEventId
      );
      if (previous) {
        if (previous.aggregateType !== 'held_ticket' || previous.actorId !== auth.id ||
            previous.payloadFingerprint !== requestFingerprint) {
          res.status(409).json({ error: 'Held ticket sync event ID was reused with different details, domain, or actor.' }); return;
        }
        const existingTicket = db.heldTickets.find((item) => item.id === previous.aggregateId);
        if (!existingTicket) { res.status(409).json({ error: 'Previously accepted held ticket is unavailable.' }); return; }
        res.status(200).json({
          ticket: existingTicket, idempotentReplay: true,
          syncReceipt: { eventId: syncEventId, tenantId: body.tenantId, acceptedRevision: previous.revision },
        });
        return;
      }
    }
    const ticket: HeldTicket = {
      id: syncEventId ? `hold_${syncEventId}` : `hold_${Date.now()}`,
      tenantId: body.tenantId,
      label: body.label?.trim() || body.customerName?.trim() || 'Held Ticket',
      customerName: body.customerName?.trim() || 'Walk-in Customer',
      customerPhone: body.customerPhone?.trim() || undefined,
      tableId: body.tableId || undefined,
      serviceType: body.serviceType,
      discountMmk: Math.max(0, Math.round(body.discountMmk || 0)),
      items: body.items,
      createdAt: new Date().toISOString(),
    };
    db.heldTickets.unshift(ticket);
    let syncReceipt: { eventId: string; tenantId: string; acceptedRevision: number } | undefined;
    if (syncEventId && requestFingerprint) {
      const accepted = appendTenantSyncChange(db, {
        tenantId: body.tenantId, eventId: syncEventId, aggregateType: 'held_ticket',
        aggregateId: ticket.id, operation: 'create', actorId: auth.id, actorRole: auth.role,
        occurredAt: ticket.createdAt, payload: ticket, payloadFingerprint: requestFingerprint,
      });
      syncReceipt = { eventId: syncEventId, tenantId: body.tenantId, acceptedRevision: accepted.revision };
    }
    saveDb(db);
    res.status(201).json({ ticket, ...(syncReceipt ? { syncReceipt } : {}) });
  });

  app.delete('/api/held-tickets/:id', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    const idx = db.heldTickets.findIndex((h) => h.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Held ticket not found.' });
      return;
    }
    if (!assertTenantAccess(auth, db.heldTickets[idx].tenantId, res)) return;
    const removedTicket = db.heldTickets[idx];
    db.heldTickets.splice(idx, 1);
    const syncChange = appendTenantSyncChange(db, {
      tenantId: removedTicket.tenantId,
      eventId: `held-ticket-delete:${removedTicket.id}:${crypto.randomUUID()}`,
      aggregateType: 'held_ticket', aggregateId: removedTicket.id, operation: 'delete',
      actorId: auth.id, actorRole: auth.role, occurredAt: new Date().toISOString(), payload: removedTicket,
    });
    recordAudit(db, req, {
      tenantId: removedTicket.tenantId,
      tenantName: db.tenants.find((tenant) => tenant.id === removedTicket.tenantId)?.name || removedTicket.tenantId,
      action: 'Held Ticket Deleted', detail: `Deleted held ticket ${removedTicket.label} (${removedTicket.id}).`,
    });
    saveDb(db);
    res.json({
      ok: true,
      syncReceipt: { eventId: syncChange.eventId, tenantId: removedTicket.tenantId, acceptedRevision: syncChange.revision },
    });
  });

  // Customers & Loyalty CRM + Credit Ledger
  app.post('/api/customers', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    const body = req.body as {
      tenantId?: string;
      name?: string;
      phone?: string;
      address?: string;
      email?: string;
      notes?: string;
      creditBalanceMmk?: number;
      creditLimitMmk?: number;
      syncEventId?: string;
    };
    if (!body.tenantId || !body.name?.trim() || !body.phone?.trim()) {
      res.status(400).json({ error: 'Customer name and phone are required.' });
      return;
    }
    if (!assertTenantAccess(auth, body.tenantId, res)) return;
    const syncEventId = body.syncEventId?.trim();
    let requestFingerprint: string | undefined;
    if (syncEventId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(syncEventId)) {
        res.status(400).json({ error: 'Sync event ID must be a UUID.' }); return;
      }
      requestFingerprint = crypto.createHash('sha256').update(JSON.stringify({
        tenantId: body.tenantId, name: body.name.trim(), phone: body.phone.trim(),
        address: body.address?.trim() || undefined, email: body.email?.trim() || undefined,
        notes: body.notes?.trim() || undefined, creditBalanceMmk: body.creditBalanceMmk || 0,
        creditLimitMmk: body.creditLimitMmk,
      })).digest('hex');
      const previous = (db.tenantSyncChanges || []).find((change) =>
        change.tenantId === body.tenantId && change.eventId === syncEventId
      );
      if (previous) {
        if (previous.aggregateType !== 'customer' || previous.actorId !== auth.id || previous.payloadFingerprint !== requestFingerprint) {
          res.status(409).json({ error: 'Customer sync event ID was already used with a different domain, details, or actor.' }); return;
        }
        const existingCustomer = db.customers.find((item) => item.id === previous.aggregateId);
        if (!existingCustomer) { res.status(409).json({ error: 'Previously accepted customer is unavailable.' }); return; }
        res.status(200).json({
          customer: existingCustomer, idempotentReplay: true,
          syncReceipt: { eventId: syncEventId, tenantId: body.tenantId, acceptedRevision: previous.revision },
        });
        return;
      }
    }
    const initCredit = Math.max(0, Math.round(body.creditBalanceMmk || 0));
    const customer: Customer = {
      id: syncEventId ? `cust_${syncEventId}` : `cust_${Date.now()}`,
      tenantId: body.tenantId,
      name: body.name.trim(),
      phone: body.phone.trim(),
      address: body.address?.trim() || undefined,
      email: body.email?.trim() || undefined,
      loyaltyPoints: 0,
      totalSpentMmk: 0,
      visitCount: 0,
      creditBalanceMmk: initCredit,
      creditLimitMmk:
        typeof body.creditLimitMmk === 'number' && body.creditLimitMmk > 0
          ? Math.round(body.creditLimitMmk)
          : undefined,
      notes: body.notes?.trim() || undefined,
      createdAt: new Date().toISOString(),
    };
    db.customers.unshift(customer);
    let openingCredit: CreditTransaction | undefined;
    if (initCredit > 0) {
      openingCredit = {
        id: `ct_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        tenantId: body.tenantId,
        customerId: customer.id,
        customerName: customer.name,
        type: 'manual_adjustment',
        amountMmk: initCredit,
        balanceAfterMmk: initCredit,
        note: 'Opening customer credit balance',
        recordedBy: auth.name,
        createdAt: new Date().toISOString(),
      };
      db.creditTransactions.unshift(openingCredit);
    }
    let syncReceipt: { eventId: string; tenantId: string; acceptedRevision: number } | undefined;
    if (syncEventId && requestFingerprint) {
      const accepted = appendTenantSyncChange(db, {
        tenantId: body.tenantId, eventId: syncEventId, aggregateType: 'customer',
        aggregateId: customer.id, operation: 'create', actorId: auth.id, actorRole: auth.role,
        occurredAt: customer.createdAt, payload: customer, payloadFingerprint: requestFingerprint,
      });
      syncReceipt = { eventId: syncEventId, tenantId: body.tenantId, acceptedRevision: accepted.revision };
      if (openingCredit) appendTenantSyncChange(db, {
        tenantId: body.tenantId, eventId: `${syncEventId}:opening-credit`,
        aggregateType: 'customer_credit', aggregateId: openingCredit.id, operation: 'create',
        actorId: auth.id, actorRole: auth.role, occurredAt: openingCredit.createdAt,
        payload: openingCredit, payloadFingerprint: `${requestFingerprint}:opening-credit`,
      });
    }
    saveDb(db);
    res.status(201).json({ customer, ...(syncReceipt ? { syncReceipt } : {}) });
  });

  app.patch('/api/customers/:id', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    const customer = db.customers.find((c) => c.id === req.params.id);
    if (!customer) {
      res.status(404).json({ error: 'Customer not found.' });
      return;
    }
    if (!assertTenantAccess(auth, customer.tenantId, res)) return;
    const body = req.body as Partial<Customer> & { syncEventId?: string };
    const syncEventId = body.syncEventId?.trim();
    let requestFingerprint: string | undefined;
    if (syncEventId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(syncEventId)) {
        res.status(400).json({ error: 'Sync event ID must be a UUID.' }); return;
      }
      const patch = {
        name: body.name, phone: body.phone, address: body.address,
        email: body.email, notes: body.notes, creditLimitMmk: body.creditLimitMmk,
      };
      requestFingerprint = crypto.createHash('sha256').update(JSON.stringify({
        customerId: customer.id, tenantId: customer.tenantId, patch,
      })).digest('hex');
      const previous = (db.tenantSyncChanges || []).find((change) =>
        change.tenantId === customer.tenantId && change.eventId === syncEventId
      );
      if (previous) {
        if (previous.aggregateType !== 'customer' || previous.actorId !== auth.id || previous.aggregateId !== customer.id ||
            previous.payloadFingerprint !== requestFingerprint) {
          res.status(409).json({ error: 'Customer update sync event ID was already used with a different domain, details, or actor.' }); return;
        }
        const currentCustomer = db.customers.find((item) => item.id === customer.id);
        if (!currentCustomer) { res.status(409).json({ error: 'Previously updated customer is unavailable.' }); return; }
        res.status(200).json({
          customer: currentCustomer, idempotentReplay: true,
          syncReceipt: { eventId: syncEventId, tenantId: customer.tenantId, acceptedRevision: previous.revision },
        });
        return;
      }
    }
    if (body.name?.trim()) customer.name = body.name.trim();
    if (body.phone?.trim()) customer.phone = body.phone.trim();
    if (body.address !== undefined) customer.address = body.address?.trim() || undefined;
    if (body.email !== undefined) customer.email = body.email?.trim() || undefined;
    if (body.notes !== undefined) customer.notes = body.notes?.trim() || undefined;
    if (typeof body.loyaltyPoints === 'number' && body.loyaltyPoints >= 0) {
      customer.loyaltyPoints = Math.round(body.loyaltyPoints);
    }
    if (typeof body.creditLimitMmk === 'number') {
      customer.creditLimitMmk = body.creditLimitMmk > 0 ? Math.round(body.creditLimitMmk) : undefined;
    }
    if (typeof body.creditBalanceMmk === 'number' && body.creditBalanceMmk >= 0) {
      customer.creditBalanceMmk = Math.round(body.creditBalanceMmk);
    }
    let syncReceipt: { eventId: string; tenantId: string; acceptedRevision: number } | undefined;
    if (syncEventId && requestFingerprint) {
      const accepted = appendTenantSyncChange(db, {
        tenantId: customer.tenantId, eventId: syncEventId, aggregateType: 'customer',
        aggregateId: customer.id, operation: 'update', actorId: auth.id, actorRole: auth.role,
        occurredAt: new Date().toISOString(), payload: customer, payloadFingerprint: requestFingerprint,
      });
      syncReceipt = { eventId: syncEventId, tenantId: customer.tenantId, acceptedRevision: accepted.revision };
    }
    saveDb(db);
    res.json({ customer, ...(syncReceipt ? { syncReceipt } : {}) });
  });

  // Record Customer Credit Repayment or Manual Adjustment
  app.post('/api/customers/:id/credit', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    const customer = db.customers.find((c) => c.id === req.params.id);
    if (!customer) {
      res.status(404).json({ error: 'Customer not found.' });
      return;
    }
    if (!assertTenantAccess(auth, customer.tenantId, res)) return;

    const body = req.body as {
      type?: 'repayment' | 'credit_sale' | 'manual_adjustment';
      amountMmk?: number;
      deltaSign?: 1 | -1;
      paymentChannel?: 'cash' | 'kbzpay' | 'wavepay' | 'bank_transfer';
      note?: string;
      syncEventId?: string;
    };

    const actionType =
      body.type === 'credit_sale' || body.type === 'manual_adjustment' ? body.type : 'repayment';
    const amt = Math.round(Number(body.amountMmk) || 0);
    const syncEventId = body.syncEventId?.trim();
    let requestFingerprint: string | undefined;
    if (syncEventId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(syncEventId)) {
        res.status(400).json({ error: 'Sync event ID must be a UUID.' }); return;
      }
      requestFingerprint = crypto.createHash('sha256').update(JSON.stringify({
        customerId: customer.id, tenantId: customer.tenantId, type: actionType,
        amountMmk: amt, deltaSign: body.deltaSign === -1 ? -1 : 1,
        paymentChannel: body.paymentChannel || 'cash', note: body.note?.trim() || '',
      })).digest('hex');
      const previous = (db.tenantSyncChanges || []).find((change) =>
        change.tenantId === customer.tenantId && change.eventId === syncEventId
      );
      if (previous) {
        if (previous.aggregateType !== 'customer_credit' || previous.actorId !== auth.id || previous.payloadFingerprint !== requestFingerprint) {
          res.status(409).json({ error: 'Credit sync event ID was already used with a different domain, details, or actor.' }); return;
        }
        const transaction = db.creditTransactions.find((item) => item.id === previous.aggregateId);
        if (!transaction) { res.status(409).json({ error: 'Previously accepted credit transaction is unavailable.' }); return; }
        res.status(200).json({
          customer, transaction, idempotentReplay: true,
          syncReceipt: { eventId: syncEventId, tenantId: customer.tenantId, acceptedRevision: previous.revision },
        });
        return;
      }
    }
    if (db.platformConfig?.maintenanceReadOnly) {
      res.status(403).json({ error: 'Platform is in global maintenance read-only mode.' });
      return;
    }
    if (amt <= 0) {
      res.status(400).json({ error: 'Amount must be greater than 0 MMK.' });
      return;
    }

    if (actionType !== 'repayment' && auth.role === 'cashier') {
      res.status(403).json({ error: 'Only Manager or Store Owner can post manual credit adjustments.' });
      return;
    }

    const tenant = db.tenants.find((t) => t.id === customer.tenantId);

    if (actionType === 'repayment') {
      if (amt > customer.creditBalanceMmk) {
        res.status(400).json({
          error: `Repayment (${amt.toLocaleString()} Ks) exceeds outstanding credit balance (${customer.creditBalanceMmk.toLocaleString()} Ks).`,
        });
        return;
      }
      customer.creditBalanceMmk -= amt;
      const channel = body.paymentChannel || 'cash';
      if (channel === 'cash') {
        const openShift = db.shifts.find((s) => s.tenantId === customer.tenantId && s.status === 'open' && (s.cashierId === auth.id || (!s.cashierId && s.cashierName === auth.name)));
        if (openShift) {
          openShift.expectedCashMmk += amt;
          openShift.creditCollectedCashMmk = (openShift.creditCollectedCashMmk || 0) + amt;
          if (syncEventId) appendTenantSyncChange(db, {
            tenantId: customer.tenantId, eventId: `${syncEventId}:shift:${openShift.id}`,
            aggregateType: 'shift', aggregateId: openShift.id, operation: 'update',
            actorId: auth.id, actorRole: auth.role, occurredAt: new Date().toISOString(), payload: openShift,
          });
        }
      }
      const tx: CreditTransaction = {
        id: `ct_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        tenantId: customer.tenantId,
        customerId: customer.id,
        customerName: customer.name,
        type: 'repayment',
        amountMmk: amt,
        balanceAfterMmk: customer.creditBalanceMmk,
        paymentChannel: channel,
        note: body.note?.trim() || `Credit payment collected (${channel.toUpperCase()})`,
        recordedBy: auth.name,
        createdAt: new Date().toISOString(),
      };
      db.creditTransactions.unshift(tx);
      recordAudit(db, req, {
        tenantId: customer.tenantId,
        tenantName: tenant?.name || customer.tenantId,
        action: 'Credit Repayment Collected',
        detail: `${customer.name} paid ${amt.toLocaleString()} Ks via ${channel}; bal ${customer.creditBalanceMmk.toLocaleString()} Ks.`,
      });
      let syncReceipt: { eventId: string; tenantId: string; acceptedRevision: number } | undefined;
      if (syncEventId && requestFingerprint) {
        const accepted = appendTenantSyncChange(db, {
          tenantId: customer.tenantId, eventId: syncEventId, aggregateType: 'customer_credit',
          aggregateId: tx.id, operation: 'create', actorId: auth.id, actorRole: auth.role,
          occurredAt: tx.createdAt, payload: tx, payloadFingerprint: requestFingerprint,
        });
        appendTenantSyncChange(db, {
          tenantId: customer.tenantId, eventId: `${syncEventId}:customer`,
          aggregateType: 'customer', aggregateId: customer.id, operation: 'update',
          actorId: auth.id, actorRole: auth.role, occurredAt: tx.createdAt, payload: customer,
        });
        syncReceipt = { eventId: syncEventId, tenantId: customer.tenantId, acceptedRevision: accepted.revision };
      }
      saveDb(db);
      res.status(201).json({ customer, transaction: tx, ...(syncReceipt ? { syncReceipt } : {}) });
      return;
    }

    const sign = actionType === 'credit_sale' ? 1 : body.deltaSign === -1 ? -1 : 1;
    if (
      sign > 0 &&
      customer.creditLimitMmk &&
      customer.creditLimitMmk > 0 &&
      customer.creditBalanceMmk + amt > customer.creditLimitMmk
    ) {
      res.status(400).json({
        error: `Exceeds customer credit limit (${customer.creditLimitMmk.toLocaleString()} Ks).`,
      });
      return;
    }
    customer.creditBalanceMmk = Math.max(0, customer.creditBalanceMmk + sign * amt);
    const tx: CreditTransaction = {
      id: `ct_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      tenantId: customer.tenantId,
      customerId: customer.id,
      customerName: customer.name,
      type: actionType,
      amountMmk: amt,
      balanceAfterMmk: customer.creditBalanceMmk,
      note: body.note?.trim() || `Manual credit ${sign > 0 ? 'charge' : 'reduction'}`,
      recordedBy: auth.name,
      createdAt: new Date().toISOString(),
    };
    db.creditTransactions.unshift(tx);
    recordAudit(db, req, {
      tenantId: customer.tenantId,
      tenantName: tenant?.name || customer.tenantId,
      action: 'Credit Balance Adjusted',
      detail: `${customer.name} ${sign > 0 ? '+' : '-'}${amt.toLocaleString()} Ks -> bal ${customer.creditBalanceMmk.toLocaleString()} Ks.`,
    });
    let syncReceipt: { eventId: string; tenantId: string; acceptedRevision: number } | undefined;
    if (syncEventId && requestFingerprint) {
      const accepted = appendTenantSyncChange(db, {
        tenantId: customer.tenantId, eventId: syncEventId, aggregateType: 'customer_credit',
        aggregateId: tx.id, operation: 'create', actorId: auth.id, actorRole: auth.role,
        occurredAt: tx.createdAt, payload: tx, payloadFingerprint: requestFingerprint,
      });
      appendTenantSyncChange(db, {
        tenantId: customer.tenantId, eventId: `${syncEventId}:customer`,
        aggregateType: 'customer', aggregateId: customer.id, operation: 'update',
        actorId: auth.id, actorRole: auth.role, occurredAt: tx.createdAt, payload: customer,
      });
      syncReceipt = { eventId: syncEventId, tenantId: customer.tenantId, acceptedRevision: accepted.revision };
    }
    saveDb(db);
    res.status(201).json({ customer, transaction: tx, ...(syncReceipt ? { syncReceipt } : {}) });
  });

  app.delete('/api/customers/:id', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (auth.role === 'cashier') {
      res.status(403).json({ error: 'Cashier role cannot delete customer records.' });
      return;
    }
    const idx = db.customers.findIndex((c) => c.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Customer not found.' });
      return;
    }
    if (!assertTenantAccess(auth, db.customers[idx].tenantId, res)) return;
    const removedCust = db.customers[idx];
    const hasCreditHistory = (db.creditTransactions || []).some((transaction) =>
      transaction.tenantId === removedCust.tenantId && transaction.customerId === removedCust.id
    );
    const hasOrderHistory = db.orders.some((order) =>
      order.tenantId === removedCust.tenantId && order.customerId === removedCust.id
    );
    const hasLoyaltyHistory = (removedCust.loyaltyPoints || 0) > 0 ||
      (removedCust.totalSpentMmk || 0) > 0 || (removedCust.visitCount || 0) > 0;
    if ((removedCust.creditBalanceMmk || 0) > 0 || hasCreditHistory || hasOrderHistory || hasLoyaltyHistory) {
      res.status(409).json({
        error: 'Customer has credit, loyalty, or transaction history and cannot be deleted. Preserve the customer record; use an approved archive workflow instead.',
      });
      return;
    }
    db.customers.splice(idx, 1);
    const syncChange = appendTenantSyncChange(db, {
      tenantId: removedCust.tenantId,
      eventId: `customer-delete:${removedCust.id}:${crypto.randomUUID()}`,
      aggregateType: 'customer', aggregateId: removedCust.id, operation: 'delete',
      actorId: auth.id, actorRole: auth.role, occurredAt: new Date().toISOString(), payload: removedCust,
    });
    recordAudit(db, req, {
      tenantId: removedCust.tenantId,
      tenantName: db.tenants.find((tenant) => tenant.id === removedCust.tenantId)?.name || removedCust.tenantId,
      action: 'Customer Deleted', detail: `Deleted customer ${removedCust.name} (${removedCust.id}) with no transaction history.`,
    });
    saveDb(db);
    res.json({
      ok: true,
      syncReceipt: { eventId: syncChange.eventId, tenantId: removedCust.tenantId, acceptedRevision: syncChange.revision },
    });
  });

  // Operating Expenses / Cash-Out Ledger
  app.post('/api/expenses', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (auth.role === 'cashier') {
      res.status(403).json({ error: 'Cashier role cannot record operating expenses.' });
      return;
    }
    const body = req.body as {
      tenantId?: string;
      category?: ExpenseCategory;
      title?: string;
      amountMmk?: number;
      paidFromCashDrawer?: boolean;
      syncEventId?: string;
    };
    const tenant = db.tenants.find((t) => t.id === body.tenantId);
    if (!tenant) {
      res.status(404).json({ error: 'Tenant not found.' });
      return;
    }
    if (!assertTenantAccess(auth, tenant.id, res)) return;
    const syncEventId = body.syncEventId?.trim();
    let requestFingerprint: string | undefined;
    if (syncEventId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(syncEventId)) {
        res.status(400).json({ error: 'Sync event ID must be a UUID.' }); return;
      }
      requestFingerprint = crypto.createHash('sha256').update(JSON.stringify({
        tenantId: tenant.id, category: body.category || 'other', title: body.title?.trim(),
        amountMmk: Math.round(Number(body.amountMmk) || 0), paidFromCashDrawer: Boolean(body.paidFromCashDrawer),
      })).digest('hex');
      const previous = (db.tenantSyncChanges || []).find((change) =>
        change.tenantId === tenant.id && change.eventId === syncEventId
      );
      if (previous) {
        if (previous.aggregateType !== 'expense' || previous.actorId !== auth.id ||
            previous.payloadFingerprint !== requestFingerprint) {
          res.status(409).json({ error: 'Expense sync event ID was already used with a different domain, details, or actor.' }); return;
        }
        const existingExpense = db.expenses.find((item) => item.id === previous.aggregateId);
        if (!existingExpense) { res.status(409).json({ error: 'Previously accepted expense is unavailable.' }); return; }
        res.status(200).json({
          expense: existingExpense, idempotentReplay: true,
          syncReceipt: { eventId: syncEventId, tenantId: tenant.id, acceptedRevision: previous.revision },
        });
        return;
      }
    }
    if (!body.title?.trim() || typeof body.amountMmk !== 'number' || body.amountMmk <= 0) {
      res.status(400).json({ error: 'Expense description and valid amount are required.' });
      return;
    }
    const amt = Math.round(body.amountMmk);
    const paidFromDrawer = Boolean(body.paidFromCashDrawer);

    const expense: ExpenseRecord = {
      id: syncEventId ? `exp_${syncEventId}` : `exp_${Date.now()}`,
      tenantId: tenant.id,
      category: body.category || 'other',
      title: body.title.trim(),
      amountMmk: amt,
      paidFromCashDrawer: paidFromDrawer,
      recordedBy: auth.name,
      createdAt: new Date().toISOString(),
    };
    db.expenses.unshift(expense);

    let affectedShift: ShiftSession | undefined;
    if (paidFromDrawer) {
      affectedShift = db.shifts.find((s) => s.tenantId === tenant.id && s.status === 'open' && (s.cashierId === auth.id || (!s.cashierId && s.cashierName === auth.name)));
      if (affectedShift) {
        affectedShift.expectedCashMmk = Math.max(0, affectedShift.expectedCashMmk - amt);
      }
    }

    let syncReceipt: { eventId: string; tenantId: string; acceptedRevision: number } | undefined;
    if (syncEventId && requestFingerprint) {
      const accepted = appendTenantSyncChange(db, {
        tenantId: tenant.id, eventId: syncEventId, aggregateType: 'expense',
        aggregateId: expense.id, operation: 'create', actorId: auth.id, actorRole: auth.role,
        occurredAt: expense.createdAt, payload: expense, payloadFingerprint: requestFingerprint,
      });
      if (affectedShift) appendTenantSyncChange(db, {
        tenantId: tenant.id, eventId: `${syncEventId}:shift:${affectedShift.id}`,
        aggregateType: 'shift', aggregateId: affectedShift.id, operation: 'update',
        actorId: auth.id, actorRole: auth.role, occurredAt: expense.createdAt, payload: affectedShift,
      });
      syncReceipt = { eventId: syncEventId, tenantId: tenant.id, acceptedRevision: accepted.revision };
    }
    saveDb(db);
    res.status(201).json({ expense, ...(syncReceipt ? { syncReceipt } : {}) });
  });

  app.delete('/api/expenses/:id', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (auth.role === 'cashier') {
      res.status(403).json({ error: 'Cashier role cannot delete expense records.' });
      return;
    }
    const idx = db.expenses.findIndex((e) => e.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Expense not found.' });
      return;
    }
    if (!assertTenantAccess(auth, db.expenses[idx].tenantId, res)) return;
    db.expenses.splice(idx, 1);
    saveDb(db);
    res.json({ ok: true });
  });

  app.post('/api/shifts/open', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (!hasPermission(auth, 'closeShift')) {
      res.status(403).json({ error: 'Shift permission required to open a shift.' });
      return;
    }
    const body = req.body as { tenantId?: string; cashierName?: string; openingCashMmk?: number };
    const tenant = db.tenants.find((t) => t.id === body.tenantId);
    if (!tenant) {
      res.status(404).json({ error: 'Tenant not found.' });
      return;
    }
    if (!assertTenantAccess(auth, tenant.id, res)) return;
    const existing = db.shifts.find((s) => s.tenantId === tenant.id && s.status === 'open' && (s.cashierId === auth.id || (!s.cashierId && s.cashierName === auth.name)));
    if (existing) {
      res.status(400).json({ error: 'You already have an open shift for this store. Another cashier may have their own active shift.' });
      return;
    }
    const hasOpeningCash = Object.prototype.hasOwnProperty.call(body, 'openingCashMmk');
    const openingInput = hasOpeningCash ? body.openingCashMmk : 0;
    if (typeof openingInput !== 'number' || !Number.isFinite(openingInput) || openingInput < 0) {
      res.status(400).json({ error: 'Opening cash must be a finite non-negative MMK amount.' });
      return;
    }
    const opening = Math.round(openingInput);
    const openedAt = new Date().toISOString();
    const newShift = {
      id: `shf_${crypto.randomUUID()}`,
      tenantId: tenant.id,
      cashierId: auth.id,
      cashierName: auth.name,
      status: 'open' as const,
      openedAt,
      openingCashMmk: opening,
      cashSalesMmk: 0,
      digitalSalesMmk: 0,
      expectedCashMmk: opening,
      orderCount: 0,
    };
    db.shifts.unshift(newShift);
    const syncChange = appendTenantSyncChange(db, {
      tenantId: tenant.id,
      eventId: `shift-open:${newShift.id}`,
      aggregateType: 'shift',
      aggregateId: newShift.id,
      operation: 'create',
      actorId: auth.id,
      actorRole: auth.role,
      occurredAt: openedAt,
      payload: newShift,
    });
    recordAudit(db, req, {
      tenantId: tenant.id,
      tenantName: tenant.name,
      action: 'Cash Shift Opened',
      detail: `Opened cash shift ${newShift.id} with opening float ${opening} MMK.`,
    });
    saveDb(db);
    res.status(201).json({
      shift: newShift,
      syncReceipt: { eventId: syncChange.eventId, tenantId: tenant.id, acceptedRevision: syncChange.revision },
    });
  });

  app.post('/api/shifts/:id/close', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (!assertCustomerStoreOperator(auth, res)) return;
    if (!hasPermission(auth, 'closeShift')) {
      res.status(403).json({ error: 'Your role does not have permission to close shifts.' });
      return;
    }
    const shift = db.shifts.find((s) => s.id === req.params.id);
    if (!shift) {
      res.status(404).json({ error: 'Shift not found.' });
      return;
    }
    if (!assertTenantAccess(auth, shift.tenantId, res)) return;
    const body = req.body as { actualCashMmk?: number };
    const hasActualCash = Object.prototype.hasOwnProperty.call(body, 'actualCashMmk');
    const actualInput = hasActualCash ? body.actualCashMmk : shift.expectedCashMmk;
    if (typeof actualInput !== 'number' || !Number.isFinite(actualInput) || actualInput < 0) {
      res.status(400).json({ error: 'Closing cash count must be a finite non-negative MMK amount.' });
      return;
    }
    if (typeof shift.expectedCashMmk !== 'number' || !Number.isFinite(shift.expectedCashMmk) || shift.expectedCashMmk < 0) {
      res.status(409).json({ error: 'Stored expected cash is invalid. Manual reconciliation is required; the shift was not closed.' });
      return;
    }
    const actual = Math.round(actualInput);
    if (shift.status === 'closed') {
      const previousClose = (db.tenantSyncChanges || [])
        .filter((change) => change.tenantId === shift.tenantId &&
          change.aggregateType === 'shift' && change.aggregateId === shift.id &&
          change.operation === 'update' && change.actorId === auth.id &&
          change.eventId.startsWith(`shift-close:${shift.id}:`))
        .sort((a, b) => b.revision - a.revision)[0];
      const acceptedClose = previousClose?.payload as { status?: string; actualCashMmk?: number } | undefined;
      if (previousClose && acceptedClose?.status === 'closed' && acceptedClose.actualCashMmk === actual) {
        res.json({
          shift,
          idempotentReplay: true,
          syncReceipt: {
            eventId: previousClose.eventId,
            tenantId: shift.tenantId,
            acceptedRevision: previousClose.revision,
          },
        });
        return;
      }
      res.status(409).json({ error: 'Shift is already closed. A different closing count or actor cannot replace the accepted reconciliation.' });
      return;
    }
    const closedAt = new Date().toISOString();
    shift.status = 'closed';
    shift.closedAt = closedAt;
    shift.actualCashMmk = actual;
    shift.varianceMmk = actual - shift.expectedCashMmk;
    const syncChange = appendTenantSyncChange(db, {
      tenantId: shift.tenantId,
      eventId: `shift-close:${shift.id}:${crypto.randomUUID()}`,
      aggregateType: 'shift',
      aggregateId: shift.id,
      operation: 'update',
      actorId: auth.id,
      actorRole: auth.role,
      occurredAt: closedAt,
      payload: shift,
    });
    recordAudit(db, req, {
      tenantId: shift.tenantId,
      tenantName: db.tenants.find((tenant) => tenant.id === shift.tenantId)?.name || 'Unknown Tenant',
      action: 'Cash Shift Closed',
      detail: `Closed cash shift ${shift.id}; expected ${shift.expectedCashMmk} MMK, counted ${actual} MMK, variance ${shift.varianceMmk} MMK.`,
    });

    saveDb(db);
    res.json({
      shift,
      syncReceipt: { eventId: syncChange.eventId, tenantId: shift.tenantId, acceptedRevision: syncChange.revision },
    });
  });

  // RBAC Staff & Password Management
  app.post('/api/staff', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'super_admin' && auth.role !== 'store_owner') {
      res.status(403).json({ error: 'Only Store Owner or Super Admin can add staff.' });
      return;
    }
    const body = req.body as {
      tenantId?: string;
      name?: string;
      email?: string;
      role?: Exclude<OperatorRole, 'super_admin'>;
      password?: string;
      reason?: string;
    };
    if (auth.role === 'super_admin' && (typeof body.reason !== 'string' || body.reason.trim().length < 10 || body.reason.trim().length > 500)) {
      res.status(400).json({ error: 'A reason of 10–500 characters is required for Platform Owner staff changes.' });
      return;
    }
    const tenant = db.tenants.find((t) => t.id === body.tenantId);
    if (!tenant) {
      res.status(404).json({ error: 'Store tenant not found.' });
      return;
    }
    if (!assertTenantAccess(auth, tenant.id, res)) return;
    const plan = getPlanCatalog(db)[tenant.planTier];
    const maxStaff = tenant.customMaxStaff || plan.maxStaff;
    const currentStaffCount = db.staff.filter((s) => s.tenantId === tenant.id && s.active).length;
    if (db.platformConfig?.enforcePlanLimits !== false && currentStaffCount >= maxStaff) {
      res.status(403).json({
        error: `${plan.name} plan allows up to ${maxStaff} staff accounts. Upgrade plan or adjust tenant quota.`,
      });
      return;
    }
    if (!body.name?.trim()) {
      res.status(400).json({ error: 'Staff name is required.' });
      return;
    }
    const pwError = body.password ? validatePasswordStrength(body.password) : null;
    if (pwError) {
      res.status(400).json({ error: pwError });
      return;
    }
    const staffEmail =
      body.email?.trim() || `${body.name.trim().toLowerCase().replace(/\s+/g, '.')}@store.mm`;
    if (
      db.staff.some(
        (s) => s.tenantId === tenant.id && s.email.toLowerCase() === staffEmail.toLowerCase()
      )
    ) {
      res.status(409).json({ error: 'A staff account with this email already exists in this store.' });
      return;
    }
    const staffRole: Exclude<OperatorRole, 'super_admin'> =
      body.role === 'store_owner' || body.role === 'manager' ? body.role : 'cashier';
    const newStaff: StaffMember = {
      id: `stf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      tenantId: tenant.id,
      name: body.name.trim(),
      email: staffEmail,
      role: staffRole,
      ...(body.password ? { passwordHash: hashPassword(body.password) } : {}),
      active: true,
      permissions: defaultPermissionsForRole(staffRole),
      createdAt: new Date().toISOString(),
    };
    const staffSignInId = allocateStaffSignInId(db.staffSignInIdentities || []);
    db.staff.push(newStaff);
    db.staffSignInIdentities = [...(db.staffSignInIdentities || []), {
      signInId: staffSignInId, tenantId: tenant.id, staffId: newStaff.id,
      status: 'active', formatVersion: 1, assignedAt: newStaff.createdAt,
    }];
    tenant.staffCount = db.staff.filter((s) => s.tenantId === tenant.id).length;

    recordAudit(db, req, {
      tenantId: tenant.id,
      tenantName: tenant.name,
      action: auth.role === 'super_admin' ? 'Platform Owner Staff Added' : 'Staff Added',
      detail: `${newStaff.name} added as ${newStaff.role} with ${newStaff.passwordHash ? 'password configured' : 'password pending tenant setup'}.${auth.role === 'super_admin' ? ' Reason: ' + body.reason!.trim() + '.' : ''}`,
    });

    saveDb(db);
    res.status(201).json({ staff: { ...sanitizeStaff(newStaff), signInId: staffSignInId } });
  });

  app.get('/api/platform/tenants/:id/staff-sign-in-ids/preview', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'super_admin') {
      res.status(403).json({ error: 'Platform Super Admin role required for legacy Sign-In ID migration.' });
      return;
    }
    const tenant = db.tenants.find((item) => item.id === req.params.id);
    if (!tenant) { res.status(404).json({ error: 'Tenant not found.' }); return; }
    const mappings = Array.isArray(db.staffSignInIdentities) ? db.staffSignInIdentities : [];
    const tenantStaff = db.staff.filter((member) => member.tenantId === tenant.id);
    const alreadyMappedIds = new Set(mappings.filter((mapping) => mapping.tenantId === tenant.id).map((mapping) => mapping.staffId));
    const eligible = tenantStaff.filter((member) => member.active && !alreadyMappedIds.has(member.id));
    res.json({
      tenantId: tenant.id,
      tenantName: tenant.name,
      totalStaff: tenantStaff.length,
      activeStaff: tenantStaff.filter((member) => member.active).length,
      alreadyAssigned: tenantStaff.filter((member) => alreadyMappedIds.has(member.id)).length,
      eligibleForAssignment: eligible.length,
      inactiveSkipped: tenantStaff.filter((member) => !member.active).length,
    });
  });

  app.post('/api/platform/tenants/:id/staff-sign-in-ids/migrate', async (req: AuthenticatedRequest, res) => {
    await runStaffSignInMigrationExclusive(async () => {
    // Read only after acquiring the lock; queued requests see the prior commit.
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'super_admin') {
      res.status(403).json({ error: 'Platform Super Admin role required for legacy Sign-In ID migration.' });
      return;
    }
    const tenant = db.tenants.find((item) => item.id === req.params.id);
    if (!tenant) { res.status(404).json({ error: 'Tenant not found.' }); return; }
    const body = req.body as { reason?: unknown; confirmationText?: unknown };
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 10 || reason.length > 500) {
      res.status(400).json({ error: 'A migration reason of 10–500 characters is required.' });
      return;
    }
    if (body.confirmationText !== `ASSIGN SIGN-IN IDS ${tenant.id}`) {
      res.status(400).json({ error: `Type ASSIGN SIGN-IN IDS ${tenant.id} to confirm this tenant migration.` });
      return;
    }

    const mappings = Array.isArray(db.staffSignInIdentities) ? [...db.staffSignInIdentities] : [];
    const existingForTenant = new Set(mappings.filter((mapping) => mapping.tenantId === tenant.id).map((mapping) => mapping.staffId));
    const eligible = db.staff.filter((member) => member.tenantId === tenant.id && member.active && !existingForTenant.has(member.id));
    const assignedAt = new Date().toISOString();
    const additions: Array<{ signInId: string; tenantId: string; staffId: string; status: 'active'; formatVersion: number; assignedAt: string }> = [];
    try {
      for (const member of eligible) {
        const signInId = allocateStaffSignInId([...mappings, ...additions]);
        additions.push({
          signInId, tenantId: tenant.id, staffId: member.id,
          status: 'active', formatVersion: 1, assignedAt,
        });
      }
    } catch (error) {
      res.status(409).json({ error: error instanceof Error ? error.message : 'Unable to allocate all legacy Sign-In IDs. No changes were saved.' });
      return;
    }

    if (additions.length === 0) {
      res.json({ tenantId: tenant.id, assignedCount: 0, assignments: [], message: 'No active unassigned staff accounts were found. No changes were made.' });
      return;
    }
    // Mutate an isolated candidate. ensureDb() returns a freshly parsed DB,
    // but cloning here guarantees the live request snapshot is never partially changed.
    const candidate = JSON.parse(JSON.stringify(db)) as PosDatabase;
    candidate.staffSignInIdentities = [...mappings, ...additions];
    const assignments = additions.map((mapping) => {
      const member = candidate.staff.find((item) => item.id === mapping.staffId && item.tenantId === tenant.id)!;
      return { staffId: member.id, staffName: member.name, signInId: mapping.signInId };
    });
    recordAudit(candidate, req, {
      tenantId: tenant.id,
      tenantName: tenant.name,
      action: 'Legacy Staff Sign-In IDs Migrated',
      detail: `Automatically assigned ${assignments.length} permanent Sign-In IDs to active legacy staff. Staff identities, password hashes, and transaction history were retained. Reason: ${reason}`,
    });
    try {
      await persistDatabaseCandidate(candidate);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Legacy Sign-In ID migration could not be persisted.';
      res.status(503).json({
        error: message,
        code: 'STAFF_SIGNIN_MIGRATION_PERSISTENCE_FAILED',
      });
      return;
    }
    res.status(200).json({ tenantId: tenant.id, assignedCount: assignments.length, assignments });
    });
  });

  app.post('/api/staff/:id/sign-in-id', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'super_admin' && auth.role !== 'store_owner') {
      res.status(403).json({ error: 'Only Store Owner or Super Admin can assign Staff Sign-In IDs.' });
      return;
    }

    const member = db.staff.find((staff) => staff.id === req.params.id);
    if (!member) {
      res.status(404).json({ error: 'Staff member not found.' });
      return;
    }
    if (!assertTenantAccess(auth, member.tenantId, res)) return;
    if (!member.active) {
      res.status(409).json({ error: 'Sign-In ID can only be assigned to an active staff account.' });
      return;
    }

    const body = req.body as { phoneticPrefix?: string; reason?: string };
    const phoneticPrefix = typeof body.phoneticPrefix === 'string'
      ? body.phoneticPrefix.trim().toUpperCase()
      : '';
    if (!/^[A-Z]{3}$/u.test(phoneticPrefix)) {
      res.status(400).json({ error: 'Enter exactly 3 A-Z letters for the staff name phonetic prefix.' });
      return;
    }
    if (auth.role === 'super_admin' &&
        (typeof body.reason !== 'string' || body.reason.trim().length < 10 || body.reason.trim().length > 500)) {
      res.status(400).json({ error: 'A reason of 10–500 characters is required for Platform Owner staff changes.' });
      return;
    }

    const mappings = Array.isArray(db.staffSignInIdentities) ? db.staffSignInIdentities : [];
    const existingForStaff = mappings.find((mapping) =>
      mapping.tenantId === member.tenantId && mapping.staffId === member.id
    );
    if (existingForStaff) {
      res.status(409).json({
        error: existingForStaff.status === 'active'
          ? 'This staff account already has a permanent Sign-In ID.'
          : 'This staff account has a revoked permanent Sign-In ID and cannot be reassigned.',
      });
      return;
    }

    const samePrefixCount = mappings.filter((mapping) => mapping.signInId.slice(0, 3) === phoneticPrefix).length;
    if (samePrefixCount >= 26) {
      res.status(409).json({ error: 'All 26 discriminator letters are used for this phonetic prefix.' });
      return;
    }
    const discriminator = String.fromCharCode(65 + samePrefixCount);
    const usedSerials = mappings
      .map((mapping) => Number(mapping.signInId.slice(4, 9)))
      .filter((serial) => Number.isSafeInteger(serial) && serial >= 1 && serial <= 99_999);
    const nextSerial = (usedSerials.length ? Math.max(...usedSerials) : 0) + 1;
    if (nextSerial > 99_999) {
      res.status(409).json({ error: 'The five-digit Sign-In ID serial range is exhausted.' });
      return;
    }

    let signInId: string;
    try {
      signInId = createStaffSignInId(phoneticPrefix, discriminator, nextSerial);
    } catch {
      res.status(500).json({ error: 'Unable to allocate a valid Staff Sign-In ID.' });
      return;
    }
    if (mappings.some((mapping) => mapping.signInId === signInId)) {
      res.status(409).json({ error: 'Sign-In ID collision detected. No changes were saved; retry safely.' });
      return;
    }

    const assignedAt = new Date().toISOString();
    const mapping = {
      signInId,
      tenantId: member.tenantId,
      staffId: member.id,
      status: 'active' as const,
      formatVersion: 1,
      assignedAt,
    };
    db.staffSignInIdentities = [...mappings, mapping];
    const tenant = db.tenants.find((item) => item.id === member.tenantId);
    recordAudit(db, req, {
      tenantId: member.tenantId,
      tenantName: tenant?.name || member.tenantId,
      action: auth.role === 'super_admin' ? 'Platform Owner Staff Sign-In ID Assigned' : 'Staff Sign-In ID Assigned',
      detail: `Assigned permanent Sign-In ID ${signInId} to ${member.name} (${member.id}).${auth.role === 'super_admin' ? ' Reason: ' + body.reason!.trim() + '.' : ''}`,
    });
    saveDb(db);
    res.status(201).json({ signInId, staffId: member.id, tenantId: member.tenantId, assignedAt });
  });

  app.patch('/api/staff/:id', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'super_admin' && auth.role !== 'store_owner') {
      res.status(403).json({ error: 'Only Store Owner or Super Admin can modify staff permissions.' });
      return;
    }
    const member = db.staff.find((s) => s.id === req.params.id);
    if (!member) {
      res.status(404).json({ error: 'Staff member not found.' });
      return;
    }
    if (!assertTenantAccess(auth, member.tenantId, res)) return;
    const body = req.body as {
      role?: Exclude<OperatorRole, 'super_admin'>;
      active?: boolean;
      password?: string;
      permissions?: Partial<StaffPermissions>;
      reason?: string;
    };
    if (auth.role === 'super_admin' && (typeof body.reason !== 'string' || body.reason.trim().length < 10 || body.reason.trim().length > 500)) {
      res.status(400).json({ error: 'A reason of 10–500 characters is required for Platform Owner staff changes.' });
      return;
    }
    if (body.role && ['store_owner', 'manager', 'cashier'].includes(body.role)) {
      member.role = body.role;
      if (!body.permissions) {
        member.permissions = defaultPermissionsForRole(body.role);
      }
    }
    if (typeof body.active === 'boolean') {
      if (!body.active && member.id === auth.id) {
        res.status(409).json({ error: 'You cannot deactivate your own account.' });
        return;
      }
      if (!body.active && member.active && member.role === 'store_owner') {
        const activeOwners = db.staff.filter((s) =>
          s.tenantId === member.tenantId && s.role === 'store_owner' && s.active
        ).length;
        if (activeOwners <= 1) {
          res.status(409).json({ error: 'The last active Store Owner cannot be deactivated.' });
          return;
        }
      }
      member.active = body.active;
      if (!body.active) {
        invalidateSubjectSessions(member.id);
      }
    }
    if (typeof body.password === 'string' && body.password.length > 0) {
      const pwError = validatePasswordStrength(body.password);
      if (pwError) {
        res.status(400).json({ error: pwError });
        return;
      }
      member.passwordHash = hashPassword(body.password);
      invalidateSubjectSessions(member.id);
    }
    if (body.permissions) {
      const nextPermissions = { ...member.permissions, ...body.permissions };
      if (nextPermissions.requestCatalogChanges && nextPermissions.approveCatalogChanges) {
        res.status(400).json({ error: 'Maker and Checker permissions must be assigned to separate staff accounts.' });
        return;
      }
      member.permissions = nextPermissions;
    }

    const tenant = db.tenants.find((t) => t.id === member.tenantId);
    if (tenant) {
      tenant.staffCount = db.staff.filter((s) => s.tenantId === tenant.id && s.active).length;
    }
    recordAudit(db, req, {
      tenantId: member.tenantId,
      tenantName: tenant?.name || member.tenantId,
      action: auth.role === 'super_admin' ? 'Platform Owner Staff Updated' : 'Staff Updated',
      detail: `Updated access control for ${member.name} (${member.role}, ${member.active ? 'active' : 'disabled'}).${auth.role === 'super_admin' ? ' Reason: ' + body.reason!.trim() + '.' : ''}`,
    });

    saveDb(db);
    res.json({ staff: sanitizeStaff(member) });
  });

  app.delete('/api/staff/:id', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'super_admin' && auth.role !== 'store_owner') {
      res.status(403).json({ error: 'Only Store Owner or Super Admin can remove staff.' });
      return;
    }
    const member = db.staff.find((s) => s.id === req.params.id);
    if (!member) {
      res.status(404).json({ error: 'Staff member not found.' });
      return;
    }
    if (!assertTenantAccess(auth, member.tenantId, res)) return;
    const body = req.body as { reason?: string };
    if (auth.role === 'super_admin' && (typeof body.reason !== 'string' || body.reason.trim().length < 10 || body.reason.trim().length > 500)) {
      res.status(400).json({ error: 'A reason of 10–500 characters is required for Platform Owner staff changes.' });
      return;
    }
    if (member.id === auth.id) {
      res.status(409).json({ error: 'You cannot deactivate your own account.' });
      return;
    }
    if (member.active && member.role === 'store_owner') {
      const activeOwners = db.staff.filter((s) =>
        s.tenantId === member.tenantId && s.role === 'store_owner' && s.active
      ).length;
      if (activeOwners <= 1) {
        res.status(409).json({ error: 'The last active Store Owner cannot be deactivated.' });
        return;
      }
    }
    if (member.active) {
      member.active = false;
      invalidateSubjectSessions(member.id);
      const tenant = db.tenants.find((t) => t.id === member.tenantId);
      if (tenant) {
        tenant.staffCount = db.staff.filter((s) => s.tenantId === tenant.id && s.active).length;
      }
      recordAudit(db, req, {
        tenantId: member.tenantId,
        tenantName: tenant?.name || member.tenantId,
        action: auth.role === 'super_admin' ? 'Platform Owner Staff Deactivated' : 'Staff Deactivated',
        detail: `Deactivated ${member.name} (${member.role}); staff history and linked records were retained.${auth.role === 'super_admin' ? ' Reason: ' + body.reason!.trim() + '.' : ''}`,
      });
      saveDb(db);
    }
    res.json({ ok: true, deactivated: true, staff: sanitizeStaff(member) });
  });

  app.patch('/api/platform', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'super_admin') {
      res.status(403).json({ error: 'Super Admin role required for platform controls.' });
      return;
    }
    const body = req.body as Partial<PlatformConfig> & { superAdminPassword?: string };
    if (typeof body.defaultTrialDays === 'number' && body.defaultTrialDays >= 1 && body.defaultTrialDays <= 90) {
      db.platformConfig.defaultTrialDays = Math.round(body.defaultTrialDays);
    }
    if (typeof body.enforcePlanLimits === 'boolean') {
      db.platformConfig.enforcePlanLimits = body.enforcePlanLimits;
    }
    if (typeof body.maintenanceReadOnly === 'boolean') {
      db.platformConfig.maintenanceReadOnly = body.maintenanceReadOnly;
    }
    if (typeof body.superAdminPassword === 'string' && body.superAdminPassword.length > 0) {
      if (getEnvSuperAdminPassword()) {
        res.status(400).json({
          error: 'Super Admin password is controlled by SUPER_ADMIN_PASSWORD in server environment.',
        });
        return;
      }
      const pwError = validatePasswordStrength(body.superAdminPassword);
      if (pwError) {
        res.status(400).json({ error: pwError });
        return;
      }
      db.platformConfig.superAdminPasswordHash = hashPassword(body.superAdminPassword);
      invalidateSubjectSessions('super_admin');
    }
    if (typeof body.broadcastNotice === 'string') {
      db.platformConfig.broadcastNotice = body.broadcastNotice.trim();
    }

    recordAudit(db, req, {
      tenantName: 'Platform Global',
      action: 'Platform Policy Updated',
      detail: `Trial ${db.platformConfig.defaultTrialDays}d · Limits ${db.platformConfig.enforcePlanLimits ? 'On' : 'Off'} · Maintenance ${db.platformConfig.maintenanceReadOnly ? 'Read-Only' : 'Live'}.`,
    });
    saveDb(db);
    res.json({
      platformConfig: {
        defaultTrialDays: db.platformConfig.defaultTrialDays,
        enforcePlanLimits: db.platformConfig.enforcePlanLimits,
        maintenanceReadOnly: db.platformConfig.maintenanceReadOnly,
        superAdminPasswordConfigured:
          Boolean(getEnvSuperAdminPassword()) || Boolean(db.platformConfig.superAdminPasswordHash),
        superAdminEnvControlled: Boolean(getEnvSuperAdminPassword()),
        broadcastNotice: db.platformConfig.broadcastNotice,
      },
    });
  });

  app.post('/api/rental-invoices', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'super_admin') {
      res.status(403).json({ error: 'Super Admin role required to record rental invoices.' });
      return;
    }
    const body = req.body as {
      tenantId?: string;
      billingCycle?: 'monthly' | 'yearly';
      amountMmk?: number;
      paymentChannel?: 'kbzpay' | 'wavepay' | 'bank_transfer' | 'cash';
      referenceNo?: string;
      periodLabel?: string;
      markPaidAndRenew?: boolean;
      reason?: string;
    };
    if (typeof body.reason !== 'string' || body.reason.trim().length < 10 || body.reason.trim().length > 500) {
      res.status(400).json({ error: 'A reason of 10–500 characters is required to record a rental invoice.' });
      return;
    }
    const tenant = db.tenants.find((t) => t.id === body.tenantId);
    if (!tenant) {
      res.status(404).json({ error: 'Tenant not found.' });
      return;
    }
    const cycle = body.billingCycle === 'yearly' ? 'yearly' : 'monthly';
    const defaultAmt = cycle === 'yearly' ? tenant.monthlyFeeMmk * 10 : tenant.monthlyFeeMmk;
    const amountMmk = Math.max(0, Math.round(body.amountMmk || defaultAmt));
    const num = 105 + db.rentalInvoices.length;
    const invoice: RentalInvoice = {
      id: `inv_${Date.now()}`,
      invoiceNumber: `INV-2026-0${num}`,
      tenantId: tenant.id,
      tenantName: tenant.name,
      planTier: tenant.planTier,
      billingCycle: cycle,
      amountMmk,
      paymentChannel: body.paymentChannel || 'kbzpay',
      referenceNo: body.referenceNo?.trim() || `REF-${Date.now().toString().slice(-6)}`,
      status: body.markPaidAndRenew !== false ? 'paid' : 'pending',
      periodLabel: body.periodLabel?.trim() || (cycle === 'yearly' ? '12 Months' : '30 Days'),
      paidAt: body.markPaidAndRenew !== false ? new Date().toISOString() : undefined,
      createdAt: new Date().toISOString(),
    };
    db.rentalInvoices.unshift(invoice);
    if (body.markPaidAndRenew === false) {
      recordAudit(db, req, { tenantId: tenant.id, tenantName: tenant.name, action: 'Rental Invoice Created', detail: `${invoice.invoiceNumber} created as pending. Reason: ${body.reason.trim()}.` });
    }

    if (body.markPaidAndRenew !== false) {
      const addDays = cycle === 'yearly' ? 365 : 30;
      const currentExpiry = new Date(tenant.expiresAt);
      const base = currentExpiry > new Date() ? currentExpiry : new Date();
      base.setDate(base.getDate() + addDays);
      tenant.expiresAt = base.toISOString();
      tenant.status = 'active';
      recordAudit(db, req, {
        tenantId: tenant.id,
        tenantName: tenant.name,
        action: 'Rental Payment Recorded',
        detail: `${invoice.invoiceNumber} (${amountMmk} Ks via ${invoice.paymentChannel}) · Extended +${addDays}d. Reason: ${body.reason.trim()}.`,
      });
    }

    saveDb(db);
    res.status(201).json({ invoice, tenant });
  });

  app.patch('/api/rental-invoices/:id/verify', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'super_admin') {
      res.status(403).json({ error: 'Super Admin role required to verify rental invoices.' });
      return;
    }
    const inv = db.rentalInvoices.find((i) => i.id === req.params.id);
    if (!inv) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }
    const verifyBody = req.body as { reason?: unknown };
    if (typeof verifyBody.reason !== 'string' || verifyBody.reason.trim().length < 10 || verifyBody.reason.trim().length > 500) {
      res.status(400).json({ error: 'A reason of 10–500 characters is required to verify a rental invoice.' });
      return;
    }
    if (inv.status === 'paid') {
      res.status(409).json({ error: 'This invoice has already been verified.' });
      return;
    }
    inv.status = 'paid';
    inv.paidAt = new Date().toISOString();
    const tenant = db.tenants.find((t) => t.id === inv.tenantId);
    if (tenant) {
      const addDays = inv.billingCycle === 'yearly' ? 365 : 30;
      const currentExpiry = new Date(tenant.expiresAt);
      const base = currentExpiry > new Date() ? currentExpiry : new Date();
      base.setDate(base.getDate() + addDays);
      tenant.expiresAt = base.toISOString();
      tenant.status = 'active';
      recordAudit(db, req, {
        tenantId: tenant.id,
        tenantName: tenant.name,
        action: 'Invoice Verified & Renewed',
        detail: `${inv.invoiceNumber} verified · Extended +${addDays}d. Reason: ${verifyBody.reason.trim()}.`,
      });
    }
    saveDb(db);
    res.json({ invoice: inv });
  });

  app.post('/api/platform/reset-demo', (req: AuthenticatedRequest, res) => {
    const db = ensureDb();
    const auth = requireAuth(req, res, db);
    if (!auth) return;
    if (auth.role !== 'super_admin') {
      res.status(403).json({ error: 'Super Admin role required to reset demo database.' });
      return;
    }
    const resetBody = req.body as { confirmationText?: unknown; reason?: unknown };
    if (resetBody.confirmationText !== 'RESET DEMO DATABASE') {
      res.status(400).json({ error: 'Type exactly "RESET DEMO DATABASE" to confirm this destructive action.' });
      return;
    }
    if (typeof resetBody.reason !== 'string' || resetBody.reason.trim().length < 10 || resetBody.reason.trim().length > 500) {
      res.status(400).json({ error: 'A reason of 10–500 characters is required to reset demo data.' });
      return;
    }
    recordAudit(db, req, { tenantName: 'Platform Global', action: 'Demo Database Reset Requested', detail: `Demo database reset. Reason: ${resetBody.reason.trim()}.` });
    const existingSuperHash = db.platformConfig?.superAdminPasswordHash;
    const fresh = createInitialDatabase();
    fresh.adminAuditLogs = [...db.adminAuditLogs];
    if (existingSuperHash) {
      fresh.platformConfig.superAdminPasswordHash = existingSuperHash;
    }
    saveDb(fresh);
    res.json({ ok: true });
  });

  // Source archives are for maintainers only and are intentionally unavailable in the customer app.
  app.all('/api/export-source', (_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  // Vite dev middleware or static dist serving
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Validate and hydrate the authoritative database before accepting requests.
  // Production uses Supabase when configured; test mode remains isolated on local files.
  await initializeSupabaseDatabase();
  ensureDb();
  const server = app.listen(PORT, TEST_MODE ? '127.0.0.1' : '0.0.0.0', () => {
    console.log(`Akt_MM server running on http://localhost:${PORT}`);
    if (AUTO_BACKUP_ENABLED) {
      try { runAutomaticBackup(); } catch (error) { console.error('Initial automatic backup failed:', error); }
      const backupTimer = setInterval(() => {
        try { runAutomaticBackup(); } catch (error) { console.error('Scheduled automatic backup failed:', error); }
      }, 60 * 60 * 1000);
      backupTimer.unref();
    } else {
      console.log('Automatic backup disabled in MC-10 test mode.');
    }
  });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void startServer().catch((error) => {
    console.error('Server startup failed:', error);
    process.exitCode = 1;
  });
}
