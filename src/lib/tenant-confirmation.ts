import type { BusinessMode, PlanDefinition, PlanTier, Tenant, TenantFeatureFlags, TenantStatus } from '../types/pos.ts';
import { PLAN_CATALOG } from '../types/pos.ts';

export interface TenantAdminUpdatePayload {
  name?: string;
  city?: string;
  ownerName?: string;
  ownerEmail?: string;
  businessMode?: BusinessMode;
  planTier?: PlanTier;
  status?: TenantStatus;
  renewDays?: number;
  monthlyFeeMmk?: number;
  expiresAt?: string;
  customMaxProducts?: number | null;
  customMaxStaff?: number | null;
  featureFlags?: Partial<TenantFeatureFlags>;
  taxRatePercent?: number;
  receiptFooter?: string;
}

export type TenantConfirmationAction = 'SAVE' | 'DELETE';

export function getTenantConfirmationPhrase(
  action: TenantConfirmationAction,
  tenantName: string,
): string {
  return `${action} ${tenantName.trim()}`;
}

export function isTenantConfirmationValid(expected: string, entered: string): boolean {
  return entered.trim() === expected;
}

const PLAN_LABELS: Record<PlanTier, string> = {
  starter: 'Starter',
  pro: 'Pro',
  enterprise: 'Enterprise',
};

const MODE_LABELS: Record<BusinessMode, string> = {
  retail: 'Retail',
  restaurant: 'Restaurant',
  fashion: 'Fashion',
};

const STATUS_LABELS: Record<TenantStatus, string> = {
  active: 'Active',
  trial: 'Trial',
  suspended: 'Suspended',
};

const FLAG_LABELS: Record<keyof TenantFeatureFlags, string> = {
  retailMode: 'Retail / Barcode Mode',
  restaurantMode: 'Restaurant / Kitchen Mode',
  fashionMode: 'Fashion / Size-Color Mode',
  receiptPrinting: 'Receipt Printing',
  staffRbac: 'Staff RBAC',
};

export function describeTenantChanges(
  tenant: Tenant,
  payload: TenantAdminUpdatePayload,
  plans: PlanDefinition[] = [],
): string[] {
  const changes: string[] = [];
  const add = (label: string, before: string, after: string) => {
    if (before !== after) changes.push(`${label}: ${before} → ${after}`);
  };

  if (payload.name !== undefined) add('Shop Name', tenant.name, payload.name);
  if (payload.ownerName !== undefined) add('Owner', tenant.ownerName, payload.ownerName);
  if (payload.ownerEmail !== undefined) add('Owner Email', tenant.ownerEmail, payload.ownerEmail);
  if (payload.city !== undefined) add('City', tenant.city, payload.city);
  if (payload.businessMode !== undefined) add('Industry Mode', MODE_LABELS[tenant.businessMode], MODE_LABELS[payload.businessMode]);
  if (payload.planTier !== undefined) {
    const currentPlanName = tenant.assignedPlan?.name || PLAN_LABELS[tenant.planTier] || tenant.planTier;
    const nextPlan = plans.find((plan) => plan.tier === payload.planTier) || PLAN_CATALOG[payload.planTier];
    const nextPlanName = nextPlan?.name || payload.planTier;
    add('Subscription Plan', currentPlanName, nextPlanName);
    if (payload.monthlyFeeMmk === undefined && nextPlan) {
      add('Monthly Fee', `${tenant.monthlyFeeMmk.toLocaleString()} Ks`, `${nextPlan.monthlyFeeMmk.toLocaleString()} Ks`);
    }
  }
  if (payload.status !== undefined) add('Status', STATUS_LABELS[tenant.status], STATUS_LABELS[payload.status]);
  if (payload.renewDays !== undefined) {
    changes.push(`Renewal: extend by +${payload.renewDays} days`);
    if (tenant.status !== 'active') changes.push(`Status: ${STATUS_LABELS[tenant.status]} → Active (renewal automatically reactivates the shop)`);
  }
  if (payload.monthlyFeeMmk !== undefined) add('Monthly Fee', `${tenant.monthlyFeeMmk.toLocaleString()} Ks`, `${payload.monthlyFeeMmk.toLocaleString()} Ks`);
  if (payload.taxRatePercent !== undefined) add('Commercial Tax', `${tenant.taxRatePercent}%`, `${payload.taxRatePercent}%`);
  if (payload.receiptFooter !== undefined) add('Receipt Footer', tenant.receiptFooter || '(empty)', payload.receiptFooter || '(empty)');
  if (payload.expiresAt !== undefined) add('Expiry Date', tenant.expiresAt.slice(0, 10), payload.expiresAt.slice(0, 10));
  if (payload.customMaxProducts !== undefined) {
    const before = tenant.customMaxProducts ? String(tenant.customMaxProducts) : 'Plan default';
    const after = payload.customMaxProducts ? String(payload.customMaxProducts) : 'Plan default';
    add('Product Limit', before, after);
  }
  if (payload.customMaxStaff !== undefined) {
    const before = tenant.customMaxStaff ? String(tenant.customMaxStaff) : 'Plan default';
    const after = payload.customMaxStaff ? String(payload.customMaxStaff) : 'Plan default';
    add('Staff Limit', before, after);
  }
  if (payload.featureFlags) {
    const current = tenant.featureFlags || {
      retailMode: true,
      restaurantMode: true,
      fashionMode: true,
      receiptPrinting: true,
      staffRbac: true,
    };
    for (const [key, value] of Object.entries(payload.featureFlags) as Array<[keyof TenantFeatureFlags, boolean | undefined]>) {
      if (value !== undefined && current[key] !== value) {
        add(FLAG_LABELS[key], current[key] ? 'Enabled' : 'Disabled', value ? 'Enabled' : 'Disabled');
      }
    }
  }

  return changes;
}
