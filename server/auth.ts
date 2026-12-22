import crypto from 'crypto';
import { PLAN_CATALOG } from '../src/types/pos.ts';
import type { OperatorRole, PosDatabase, StaffMember } from '../src/types/pos.ts';

const SESSION_SECRET =
  process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 5 * 60 * 1000; // 5 minutes

export interface SessionPayload {
  jti: string;
  sub: string;
  role: OperatorRole;
  tenantId?: string;
  name: string;
  email?: string;
  iat: number;
  exp: number;
  twoFactorVerified?: boolean;
}

const revokedJtis = new Set<string>();
const subjectInvalidatedBefore = new Map<string, number>();
const failedAttemptMap = new Map<string, { count: number; lockedUntil: number }>();

const WEAK_PASSWORDS = new Set([
  'password',
  'password1',
  '12345678',
  '123456789',
  '1234567890',
  '00000000',
  'qwertyui',
  'admin123',
  'letmein1',
]);

export function validatePasswordStrength(password: string): string | null {
  if (typeof password !== 'string') return 'Password is required.';
  if (password.length < 8) return 'Password must be at least 8 characters long.';
  if (password.length > 128) return 'Password must be 128 characters or fewer.';
  if (WEAK_PASSWORDS.has(password.toLowerCase())) {
    return 'This password is too common. Choose a stronger password.';
  }
  const hasLetter = /[a-zA-Z]/.test(password);
  const hasNumOrSym = /[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?~`]/.test(password);
  if (password.length < 12 && (!hasLetter || !hasNumOrSym)) {
    return 'Password must include at least one letter and one number/symbol (or use 12+ characters).';
  }
  return null;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash?: string): boolean {
  if (!password || !storedHash) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  try {
    const expectedBuf = Buffer.from(hexHash, 'hex');
    const derivedBuf = crypto.scryptSync(password, salt, 64);
    if (expectedBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, derivedBuf);
  } catch {
    return false;
  }
}

export function verifySecretConstantTime(input: string, expected: string): boolean {
  if (!input || !expected) return false;
  const digestA = crypto.createHash('sha256').update(input).digest();
  const digestB = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

export function signSessionToken(user: {
  id: string;
  role: OperatorRole;
  tenantId?: string;
  name: string;
  email?: string;
}, twoFactorVerified = false): string {
  const now = Date.now();
  const payload: SessionPayload = {
    jti: crypto.randomUUID(),
    sub: user.id,
    role: user.role,
    tenantId: user.tenantId,
    name: user.name,
    email: user.email,
    iat: now,
    exp: now + TOKEN_TTL_MS,
    twoFactorVerified: user.role === 'super_admin' && twoFactorVerified,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): SessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  try {
    const expectedSig = crypto
      .createHmac('sha256', SESSION_SECRET)
      .update(encoded)
      .digest('base64url');
    const bufA = Buffer.from(sig);
    const bufB = Buffer.from(expectedSig);
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as SessionPayload;
    if (!parsed.jti || !parsed.sub || !parsed.role || !parsed.exp) return null;
    if (Date.now() > parsed.exp) return null;
    if (revokedJtis.has(parsed.jti)) return null;
    const minIat = subjectInvalidatedBefore.get(parsed.sub);
    if (minIat && parsed.iat < minIat) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function revokeSessionToken(token: string): void {
  const verified = verifySessionToken(token);
  if (verified) {
    revokedJtis.add(verified.jti);
  }
}

export function invalidateSubjectSessions(subjectId: string): void {
  subjectInvalidatedBefore.set(subjectId, Date.now() + 1);
}

export function checkLoginLockout(rateKey: string): { locked: boolean; retryAfterSec: number } {
  const entry = failedAttemptMap.get(rateKey);
  if (!entry) return { locked: false, retryAfterSec: 0 };
  if (entry.lockedUntil > Date.now()) {
    return {
      locked: true,
      retryAfterSec: Math.ceil((entry.lockedUntil - Date.now()) / 1000),
    };
  }
  if (entry.lockedUntil > 0 && entry.lockedUntil <= Date.now()) {
    failedAttemptMap.delete(rateKey);
  }
  return { locked: false, retryAfterSec: 0 };
}

export function recordFailedLogin(rateKey: string): { locked: boolean; remainingAttempts: number; retryAfterSec: number } {
  const current = failedAttemptMap.get(rateKey) || { count: 0, lockedUntil: 0 };
  const nextCount = current.count + 1;
  if (nextCount >= MAX_FAILED_ATTEMPTS) {
    const lockedUntil = Date.now() + LOCKOUT_MS;
    failedAttemptMap.set(rateKey, { count: nextCount, lockedUntil });
    return {
      locked: true,
      remainingAttempts: 0,
      retryAfterSec: Math.ceil(LOCKOUT_MS / 1000),
    };
  }
  failedAttemptMap.set(rateKey, { count: nextCount, lockedUntil: 0 });
  return {
    locked: false,
    remainingAttempts: MAX_FAILED_ATTEMPTS - nextCount,
    retryAfterSec: 0,
  };
}

export function clearFailedLogins(rateKey: string): void {
  failedAttemptMap.delete(rateKey);
}

export function sanitizeStaff(member: StaffMember): StaffMember {
  const clean: StaffMember = {
    id: member.id,
    tenantId: member.tenantId,
    name: member.name,
    email: member.email,
    role: member.role,
    hasPassword: Boolean(member.passwordHash),
    active: member.active,
    permissions: member.permissions,
    createdAt: member.createdAt,
  };
  return clean;
}

export function sanitizeDatabaseForUser(
  db: PosDatabase,
  auth: { id: string; role: OperatorRole; tenantId?: string },
  envPasswordSet: boolean
): PosDatabase {
  const cleanPlatform = {
    defaultTrialDays: db.platformConfig.defaultTrialDays,
    enforcePlanLimits: db.platformConfig.enforcePlanLimits,
    maintenanceReadOnly: db.platformConfig.maintenanceReadOnly,
    superAdminPasswordConfigured:
      envPasswordSet || Boolean(db.platformConfig.superAdminPasswordHash),
    superAdminEnvControlled: envPasswordSet,
    superAdminTwoFactorEnabled: db.platformConfig.superAdminTotpEnabled === true,
    superAdminNameConfigured: Boolean(db.platformConfig.superAdminName),
    broadcastNotice: db.platformConfig.broadcastNotice,
  };

  const planForTenant = (tenant: PosDatabase['tenants'][number]) =>
    db.planDefinitions?.find((plan) => plan.tier === tenant.planTier) || PLAN_CATALOG[tenant.planTier];

  if (auth.role === 'super_admin') {
    return {
      ...db,
      refundIdempotencyRecords: undefined,
      tenantSyncRevisions: undefined,
      tenantSyncChanges: undefined,
      tenants: db.tenants.map((tenant) => ({ ...tenant, assignedPlan: planForTenant(tenant) })),
      locations: (db.locations || []),
      staff: db.staff.map(sanitizeStaff),
      platformConfig: cleanPlatform,
    };
  }

  const tid = auth.tenantId || '';
  return {
    tenants: db.tenants.filter((t) => t.id === tid).map((tenant) => ({ ...tenant, assignedPlan: planForTenant(tenant) })),
    locations: (db.locations || []).filter((location) => location.tenantId === tid),
    products: db.products.filter((p) => p.tenantId === tid),
    // Cashier bootstrap data is server-scoped by authenticated staff ID. UI filters alone are not an access-control boundary.
    orders: db.orders.filter((o) => o.tenantId === tid && (auth.role !== 'cashier' || o.cashierId === auth.id)),
    tables: db.tables.filter((t) => t.tenantId === tid),
    shifts: db.shifts.filter((s) => s.tenantId === tid && (auth.role !== 'cashier' || s.cashierId === auth.id)),
    staff: db.staff.filter((s) => s.tenantId === tid).map(sanitizeStaff),
    customers: db.customers.filter((c) => c.tenantId === tid),
    creditTransactions: (db.creditTransactions || []).filter((ct) => ct.tenantId === tid),
    itemLedger: (db.itemLedger || []).filter((le) => le.tenantId === tid),
    inventoryBatches: auth.role === 'cashier' ? [] : (db.inventoryBatches || []).filter((batch) => batch.tenantId === tid),
    inventoryBatchAllocations: auth.role === 'cashier' ? [] : (db.inventoryBatchAllocations || []).filter((allocation) => allocation.tenantId === tid),
    inventoryApprovalRequests: (db.inventoryApprovalRequests || []).filter((r) => r.tenantId === tid),
    pricingRules: (db.pricingRules || []).filter((rule) => rule.tenantId === tid),
    expenses: db.expenses.filter((e) => e.tenantId === tid),
    heldTickets: db.heldTickets.filter((h) => h.tenantId === tid),
    adminAuditLogs: db.adminAuditLogs.filter((l) => l.tenantId === tid),
    rentalInvoices: [],
    platformConfig: cleanPlatform,
  };
}
