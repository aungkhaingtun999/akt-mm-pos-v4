export type BusinessMode = 'retail' | 'restaurant' | 'fashion';

export type PlanTier = string;

export type TenantStatus = 'active' | 'trial' | 'suspended';

export type PaymentMethod = 'cash' | 'kbzpay' | 'wavepay' | 'card' | 'split' | 'credit';

export type KitchenStatus = 'pending' | 'preparing' | 'ready' | 'served';

export type OrderStatus = 'completed' | 'partial_refund' | 'exchanged' | 'refunded';

export type RefundSettlementMethod = 'cash' | 'digital' | 'credit_offset';

export type LanguageCode = 'en' | 'mm';

export interface PlanDefinition {
  tier: PlanTier;
  name: string;
  targetAudience: string;
  monthlyFeeMmk: number;
  maxProducts: number;
  maxStaff: number;
  maxLocations: number;
  offlineSync: boolean;
  /** Missing means active for backward compatibility with existing plans. */
  isActive?: boolean;
}

export interface TenantFeatureFlags {
  retailMode: boolean;
  restaurantMode: boolean;
  fashionMode: boolean;
  receiptPrinting: boolean;
  staffRbac: boolean;
}

export interface Tenant {
  id: string;
  name: string;
  city: string;
  ownerName: string;
  ownerEmail: string;
  businessMode: BusinessMode;
  planTier: PlanTier;
  /** Sanitized bootstrap-only definition for this tenant's assigned plan. */
  assignedPlan?: PlanDefinition;
  status: TenantStatus;
  expiresAt: string;
  monthlyFeeMmk: number;
  taxRatePercent: number;
  receiptFooter: string;
  salesChannelId: string;
  stockLocationId: string;
  staffCount: number;
  customMaxProducts?: number;
  customMaxStaff?: number;
  featureFlags?: TenantFeatureFlags;
  createdAt: string;
}

export interface ProductVariant {
  id: string;
  title: string;
  sku: string;
  barcode: string;
  priceMmk: number;
  costMmk: number;
  inventoryQty: number;
  lowStockThreshold: number;
  options: Record<string, string>;
}

export interface ProductModifierGroup {
  id: string;
  name: string;
  required: boolean;
  options: Array<{
    id: string;
    label: string;
    extraMmk: number;
  }>;
}

export interface Product {
  id: string;
  tenantId: string;
  title: string;
  handle: string;
  category: string;
  unit?: string;
  supplier?: string;
  batchNo?: string;
  description?: string;
  taxExempt?: boolean;
  thumbnailUrl?: string;
  expiryDate?: string;
  modifiers?: ProductModifierGroup[];
  variants: ProductVariant[];
  createdAt: string;
}

export interface SelectedModifier {
  groupName: string;
  optionLabel: string;
  extraMmk: number;
}

export interface CartItem {
  cartKey: string;
  productId: string;
  variantId: string;
  title: string;
  variantTitle: string;
  sku: string;
  unitPriceMmk: number;
  quantity: number;
  modifiers: SelectedModifier[];
  note?: string;
}

export interface OrderLineItem {
  id: string;
  productId: string;
  variantId: string;
  title: string;
  variantTitle: string;
  sku: string;
  quantity: number;
  unitPriceMmk: number;
  /** Applied approved pricing rule snapshot; absent on legacy orders. */
  appliedPricingRuleId?: string;
  appliedPricingRuleVersion?: number;
  pricingSource?: 'customer_special' | 'promotion' | 'wholesale' | 'retail';
  /** Sale-time unit cost snapshot; absent on legacy orders. */
  unitCostMmk?: number;
  /** Exact source-lot provenance for FIFO COGS and returns. */
  batchAllocations?: Array<{ batchId: string; quantity: number; unitCostMmk: number }>;
  totalMmk: number;
  modifiers: SelectedModifier[];
  note?: string;
}

export interface RefundedItemRecord {
  /** Original sale line identity; absent on legacy refund records. */
  orderLineId?: string;
  productId: string;
  variantId: string;
  title: string;
  variantTitle: string;
  quantity: number;
  amountMmk: number;
  restocked: boolean;
}

export interface Order {
  id: string;
  checkoutRequestId?: string;
  checkoutRequestFingerprint?: string;
  displayId: string;
  tenantId: string;
  salesChannelId: string;
  cashierId?: string;
  cashierName?: string;
  shiftId?: string;
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  customerAddress?: string;
  businessMode: BusinessMode;
  tableId?: string;
  tableLabel?: string;
  serviceType?: 'dine_in' | 'takeaway';
  kitchenStatus?: KitchenStatus;
  status: OrderStatus;
  paymentMethod: PaymentMethod;
  paymentReferenceNo?: string;
  cashTenderedMmk?: number;
  changeMmk?: number;
  splitCashMmk?: number;
  splitDigitalMmk?: number;
  upfrontPaidMmk?: number;
  creditDueMmk?: number;
  subtotalMmk: number;
  discountMmk: number;
  taxMmk: number;
  totalMmk: number;
  refundedAmountMmk?: number;
  refundedAt?: string;
  refundReason?: string;
  refundSettlement?: RefundSettlementMethod;
  refundedBy?: string;
  refundedItems?: RefundedItemRecord[];
  items: OrderLineItem[];
  createdAt: string;
}

export interface Customer {
  id: string;
  tenantId: string;
  name: string;
  phone: string;
  address?: string;
  email?: string;
  loyaltyPoints: number;
  totalSpentMmk: number;
  visitCount: number;
  creditBalanceMmk: number;
  creditLimitMmk?: number;
  notes?: string;
  createdAt: string;
}

export type CreditTransactionType =
  | 'credit_sale'
  | 'repayment'
  | 'refund_offset'
  | 'manual_adjustment';

export interface CreditTransaction {
  id: string;
  tenantId: string;
  customerId: string;
  customerName: string;
  type: CreditTransactionType;
  amountMmk: number;
  balanceAfterMmk: number;
  paymentChannel?: 'cash' | 'kbzpay' | 'wavepay' | 'bank_transfer';
  orderId?: string;
  orderDisplayId?: string;
  note: string;
  recordedBy: string;
  createdAt: string;
}

export type ItemLedgerEntryType =
  | 'opening_stock'
  | 'purchase_in'
  | 'sale'
  | 'return_restock'
  | 'damage_out'
  | 'adjustment'
  | 'csv_import';

export interface InventoryBatch {
  id: string;
  tenantId: string;
  productId: string;
  variantId: string;
  batchNo?: string;
  supplier?: string;
  expiryDate?: string;
  receivedAt: string;
  receivedQty: number;
  remainingQty: number;
  unitCostMmk: number;
  referenceId: string;
  source: 'legacy_opening' | 'purchase_in' | 'return_restock' | 'adjustment';
  locationId?: string;
}

export interface InventoryBatchAllocation {
  id: string;
  batchId: string;
  tenantId: string;
  productId: string;
  variantId: string;
  referenceId: string;
  orderLineId: string;
  quantity: number;
  restoredQty?: number;
  unitCostMmk: number;
  createdAt: string;
}

export interface ItemLedgerEntry {
  id: string;
  tenantId: string;
  productId: string;
  productTitle: string;
  variantId: string;
  variantTitle: string;
  sku: string;
  type: ItemLedgerEntryType;
  qtyDelta: number;
  balanceAfter: number;
  unitCostMmk?: number;
  unitPriceMmk?: number;
  referenceId?: string;
  /** Purchase-specific metadata captured per stock intake, not overwritten onto product master. */
  supplier?: string;
  batchNo?: string;
  expiryDate?: string;
  note: string;
  actorName: string;
  createdAt: string;
}

export type ExpenseCategory = 'inventory' | 'utilities' | 'rent' | 'staff' | 'other';

export interface ExpenseRecord {
  id: string;
  tenantId: string;
  category: ExpenseCategory;
  title: string;
  amountMmk: number;
  paidFromCashDrawer: boolean;
  recordedBy: string;
  createdAt: string;
}

export interface HeldTicket {
  id: string;
  tenantId: string;
  label: string;
  customerName: string;
  customerPhone?: string;
  tableId?: string;
  serviceType?: 'dine_in' | 'takeaway';
  discountMmk: number;
  items: CartItem[];
  createdAt: string;
}

export interface RestaurantTable {
  id: string;
  tenantId: string;
  label: string;
  seats: number;
  status: 'available' | 'occupied' | 'billing';
  activeOrderId?: string;
}

export interface ShiftSession {
  id: string;
  tenantId: string;
  cashierId?: string;
  cashierName: string;
  status: 'open' | 'closed';
  openedAt: string;
  closedAt?: string;
  openingCashMmk: number;
  cashSalesMmk: number;
  digitalSalesMmk: number;
  creditSalesMmk?: number;
  refundCashMmk?: number;
  creditCollectedCashMmk?: number;
  expectedCashMmk: number;
  actualCashMmk?: number;
  varianceMmk?: number;
  orderCount: number;
}

export type OperatorRole = 'super_admin' | 'store_owner' | 'manager' | 'cashier';

export interface StaffPermissions {
  viewCostPrice: boolean;
  applyDiscount: boolean;
  processRefund: boolean;
  manageCatalog: boolean;
  /** Can submit manual catalog, pricing, and inventory changes for approval. */
  requestCatalogChanges?: boolean;
  /** Can approve/reject another staff member's catalog and inventory requests. */
  approveCatalogChanges?: boolean;
  closeShift: boolean;
  editSettings: boolean;
}

export interface StaffMember {
  id: string;
  tenantId: string;
  name: string;
  email: string;
  role: Exclude<OperatorRole, 'super_admin'>;
  passwordHash?: string;
  hasPassword?: boolean;
  active: boolean;
  permissions: StaffPermissions;
  createdAt: string;
  /** Active tenant-scoped Sign-In ID; populated only in authorized staff administration bootstrap. */
  signInId?: string;
}

export interface AuthUser {
  id: string;
  role: OperatorRole;
  tenantId?: string;
  name: string;
  email?: string;
  permissions: StaffPermissions;
}

export interface AuthStatus {
  superAdminConfigured: boolean;
  superAdminEnvControlled: boolean;
  superAdminTwoFactorEnabled?: boolean;
  superAdminNameConfigured?: boolean;
  appName?: string;
  storePreview?: {
    id: string;
    name: string;
    city: string;
    businessMode: BusinessMode;
  };
}

export interface AdminAuditLog {
  id: string;
  actorName: string;
  actorRole: OperatorRole;
  tenantId?: string;
  tenantName: string;
  action: string;
  detail: string;
  createdAt: string;
}

export interface RentalInvoice {
  id: string;
  invoiceNumber: string;
  tenantId: string;
  tenantName: string;
  planTier: PlanTier;
  billingCycle: 'monthly' | 'yearly';
  amountMmk: number;
  paymentChannel: 'kbzpay' | 'wavepay' | 'bank_transfer' | 'cash';
  referenceNo: string;
  status: 'paid' | 'pending' | 'overdue';
  periodLabel: string;
  paidAt?: string;
  createdAt: string;
}

export interface PlatformConfig {
  defaultTrialDays: number;
  enforcePlanLimits: boolean;
  maintenanceReadOnly: boolean;
  superAdminPasswordHash?: string;
  superAdminPasswordConfigured?: boolean;
  superAdminEnvControlled?: boolean;
  superAdminName?: string;
  superAdminTotpEnabled?: boolean;
  superAdminTotpSecretEncrypted?: string;
  superAdminTotpSecretIv?: string;
  superAdminTotpSecretAuthTag?: string;
  superAdminTotpLastCounter?: number;
  superAdminRecoveryCodeHashes?: string[];
  /** SHA-256 hash of the last consumed one-time environment recovery token. */
  superAdminRecoveryTokenHash?: string;
  broadcastNotice?: string;
}

/**
 * Persisted, tenant-scoped pricing rule. Rules are versioned and only approved
 * records may be consumed by the pricing engine. Timestamps are ISO-8601.
 */
export type PricingRuleKind = 'customer_special' | 'promotion' | 'wholesale' | 'minimum';

export interface PricingRule {
  id: string;
  tenantId: string;
  productId: string;
  variantId: string;
  kind: PricingRuleKind;
  version: number;
  unitPriceMmk?: number;
  minimumSellingPriceMmk?: number;
  customerId?: string;
  minQuantity?: number;
  status: InventoryApprovalStatus;
  effectiveFrom?: string;
  effectiveTo?: string;
  createdAt: string;
  updatedAt: string;
}

export type InventoryApprovalAction =
  | 'product_create'
  | 'product_update'
  | 'product_delete'
  | 'bulk_import'
  | 'stock_adjustment'
  | 'ledger_entry'
  | 'pricing_rule_upsert'
  | 'bulk_price_update';

export type InventoryApprovalStatus = 'pending' | 'approved' | 'rejected';

export interface InventoryApprovalRequest {
  id: string;
  tenantId: string;
  action: InventoryApprovalAction;
  status: InventoryApprovalStatus;
  makerId: string;
  makerName: string;
  makerRole: OperatorRole;
  summary: string;
  payload: Record<string, unknown>;
  beforeSnapshot?: Record<string, unknown>;
  createdAt: string;
  checkerId?: string;
  checkerName?: string;
  reviewedAt?: string;
  reviewNote?: string;
  appliedAt?: string;
  /** Per-variant decisions for bulk price requests; unresolved variants remain pending. */
  itemReviews?: Record<string, {
    status: 'approved' | 'rejected';
    checkerId: string;
    checkerName: string;
    reviewedAt: string;
    reviewNote?: string;
    appliedAt?: string;
  }>;
}

export interface BranchLocation {
  id: string;
  tenantId: string;
  name: string;
  code: string;
  address?: string;
  phone?: string;
  isActive: boolean;
  createdAt: string;
}

export interface RefundIdempotencyRecord {
  tenantId: string;
  orderId: string;
  requestId: string;
  requestFingerprint: string;
  responseOrder: Order;
  refundAmountMmk: number;
  createdAt: string;
}

export interface StaffSignInIdentityMapping {
  signInId: string;
  tenantId: string;
  staffId: string;
  status: 'active' | 'revoked';
  formatVersion: number;
  assignedAt: string;
  revokedAt?: string;
}

export interface TenantSyncChange {
  tenantId: string;
  revision: number;
  eventId: string;
  aggregateType: 'order' | 'stock_movement' | 'product' | 'customer' | 'shift' | 'expense' | 'staff' | 'table' | 'approval_request' | 'customer_credit' | 'held_ticket';
  aggregateId: string;
  operation: 'create' | 'update' | 'delete';
  actorId: string;
  actorRole: OperatorRole;
  occurredAt: string;
  payload: unknown;
  payloadFingerprint?: string;
}

export interface PosDatabase {
  tenants: Tenant[];
  locations?: BranchLocation[];
  planDefinitions?: PlanDefinition[];
  products: Product[];
  orders: Order[];
  tables: RestaurantTable[];
  shifts: ShiftSession[];
  staff: StaffMember[];
  /** Tenant-scoped Sign-In ID mappings; never changes StaffMember.id. */
  staffSignInIdentities?: StaffSignInIdentityMapping[];
  customers: Customer[];
  creditTransactions: CreditTransaction[];
  itemLedger: ItemLedgerEntry[];
  /** Explicit lot-level balances; legacy balances are migrated as one legacy opening batch. */
  inventoryBatches?: InventoryBatch[];
  /** Immutable batch-to-sale allocation records used for COGS and exact return provenance. */
  inventoryBatchAllocations?: InventoryBatchAllocation[];
  inventoryApprovalRequests: InventoryApprovalRequest[];
  /** Optional for legacy JSON databases; initialized to [] during load. */
  pricingRules?: PricingRule[];
  /** Private server-side replay receipts; never included in user bootstrap payloads. */
  refundIdempotencyRecords?: RefundIdempotencyRecord[];
  expenses: ExpenseRecord[];
  heldTickets: HeldTicket[];
  adminAuditLogs: AdminAuditLog[];
  rentalInvoices: RentalInvoice[];
  platformConfig: PlatformConfig;
  /** Private, tenant-scoped accepted change feed for offline device downsync. */
  tenantSyncRevisions?: Record<string, number>;
  tenantSyncChanges?: TenantSyncChange[];
}

export const PLAN_CATALOG: Record<PlanTier, PlanDefinition> = {
  starter: {
    tier: 'starter',
    name: 'Starter',
    targetAudience: 'Single-counter shops & early-stage stalls',
    monthlyFeeMmk: 35000,
    maxProducts: 50,
    maxStaff: 2,
    maxLocations: 1,
    offlineSync: false,
  },
  pro: {
    tier: 'pro',
    name: 'Pro',
    targetAudience: 'Growing retail stores, cafes & boutiques',
    monthlyFeeMmk: 75000,
    maxProducts: 500,
    maxStaff: 10,
    maxLocations: 3,
    offlineSync: true,
  },
  enterprise: {
    tier: 'enterprise',
    name: 'Enterprise',
    targetAudience: 'Multi-branch restaurants & regional chains',
    monthlyFeeMmk: 150000,
    maxProducts: 10000,
    maxStaff: 100,
    maxLocations: 25,
    offlineSync: true,
  },
};
