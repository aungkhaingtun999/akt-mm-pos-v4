import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Barcode,
  Camera,
  Bookmark,
  Check,
  CreditCard,
  MessageSquare,
  Minus,
  Package,
  Plus,
  Search,
  ShoppingBag,
  Trash2,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import type {
  CartItem,
  Customer,
  HeldTicket,
  Order,
  PaymentMethod,
  Product,
  ProductVariant,
  RestaurantTable,
  SelectedModifier,
  ShiftSession,
  Tenant,
  PricingRule,
} from '../types/pos';
import type { CopyDict } from '../lib/i18n';
import { formatMmk, formatTimeShort } from '../lib/format';
import { calculatePriceFromRules } from '../core/pricing-rules';
import { roundMmk } from '../core/pricing';
import BarcodeCameraScanner from './BarcodeCameraScanner';
import type { PendingOfflineCheckout } from '../lib/offline-checkout';

type PendingCheckoutResult = {
  kind: 'pending_offline_checkout';
  checkoutRequestId: string;
  createdAt: string;
};

interface PosTerminalProps {
  tenant: Tenant;
  products: Product[];
  tables: RestaurantTable[];
  customers: Customer[];
  pricingRules: PricingRule[];
  heldTickets: HeldTicket[];
  activeShift: ShiftSession | undefined;
  copy: CopyDict;
  canApplyDiscount: boolean;
  maintenanceReadOnly: boolean;
  pendingOfflineCheckouts: PendingOfflineCheckout[];
  onSyncPendingCheckouts: () => Promise<Order[]>;
  onCompleteOrder: (payload: {
    checkoutRequestId: string;
    tenantId: string;
    shiftId?: string | null;
    customerId?: string;
    customerName: string;
    customerPhone?: string;
    customerAddress?: string;
    tableId?: string;
    serviceType?: 'dine_in' | 'takeaway';
    paymentMethod: PaymentMethod;
    paymentReferenceNo?: string;
    cashTenderedMmk?: number;
    splitCashMmk?: number;
    splitDigitalMmk?: number;
    upfrontPaidMmk?: number;
    discountMmk: number;
    expectedTotalMmk?: number;
    items: Array<{
      productId: string;
      variantId: string;
      quantity: number;
      expectedUnitPriceMmk?: number;
      modifiers: SelectedModifier[];
      note?: string;
    }>;
  }) => Promise<Order | PendingCheckoutResult>;
  onHoldTicket: (payload: {
    tenantId: string;
    label: string;
    customerName: string;
    customerPhone?: string;
    tableId?: string;
    serviceType?: 'dine_in' | 'takeaway';
    discountMmk: number;
    items: CartItem[];
  }) => Promise<void>;
  onDeleteHeldTicket: (ticketId: string) => Promise<void>;
  onUpdateTableStatus: (tableId: string, status: 'available' | 'occupied' | 'billing') => Promise<void>;
  onGoToSuperAdmin: () => void;
  onShowReceipt: (order: Order) => void;
}

export const PosTerminal: React.FC<PosTerminalProps> = ({
  tenant,
  products,
  tables,
  customers,
  pricingRules,
  heldTickets,
  activeShift,
  copy,
  canApplyDiscount,
  maintenanceReadOnly,
  pendingOfflineCheckouts,
  onSyncPendingCheckouts,
  onCompleteOrder,
  onHoldTicket,
  onDeleteHeldTicket,
  onUpdateTableStatus,
  onGoToSuperAdmin,
  onShowReceipt,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [barcodeInput, setBarcodeInput] = useState('');
  const [showBarcodeCamera, setShowBarcodeCamera] = useState(false);
  const barcodeInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [discountInput, setDiscountInput] = useState<string>('0');
  const [cashTenderedInput, setCashTenderedInput] = useState<string>('');
  const [splitCashInput, setSplitCashInput] = useState<string>('');
  const [creditUpfrontInput, setCreditUpfrontInput] = useState<string>('');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [customerName, setCustomerName] = useState<string>('');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [customerAddress, setCustomerAddress] = useState<string>('');
  const [paymentReferenceNo, setPaymentReferenceNo] = useState<string>('');
  const [selectedTableId, setSelectedTableId] = useState<string>('');
  const [serviceType, setServiceType] = useState<'dine_in' | 'takeaway'>('dine_in');
  const [editingNoteKey, setEditingNoteKey] = useState<string | null>(null);
  const [showHeldModal, setShowHeldModal] = useState(false);

  // Mode-specific modals
  const [fashionModalProduct, setFashionModalProduct] = useState<Product | null>(null);
  const [selectedSize, setSelectedSize] = useState<string>('');
  const [selectedColor, setSelectedColor] = useState<string>('');
  const [restaurantModalProduct, setRestaurantModalProduct] = useState<Product | null>(null);
  const [selectedVariantId, setSelectedVariantId] = useState<string>('');
  const [selectedModifiers, setSelectedModifiers] = useState<Record<string, SelectedModifier[]>>({});

  const [checkoutRequestId, setCheckoutRequestId] = useState(() => crypto.randomUUID());
  const [submitting, setSubmitting] = useState(false);
  const [syncingPending, setSyncingPending] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success' | 'pending'; message: string } | null>(null);

  const isSuspended = tenant.status === 'suspended' || maintenanceReadOnly;

  const categories = useMemo(() => {
    const cats = Array.from(new Set(products.map((p) => p.category)));
    return ['ALL', ...cats];
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      const catMatch = selectedCategory === 'ALL' || p.category === selectedCategory;
      if (!catMatch) return false;
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.variants.some((v) => v.sku.toLowerCase().includes(q) || v.barcode.toLowerCase().includes(q))
      );
    });
  }, [products, selectedCategory, searchQuery]);

  const addVariantToCart = (product: Product, variant: ProductVariant, modifiers: SelectedModifier[] = []) => {
    if (isSuspended) {
      setFeedback({ type: 'error', message: copy.suspendedBannerTitle });
      return;
    }
    if (variant.inventoryQty <= 0) {
      setFeedback({ type: 'error', message: `${product.title} (${variant.title}) is out of stock.` });
      return;
    }

    const modKey = modifiers.map((m) => `${m.groupName}:${m.optionLabel}`).sort().join('|');
    const cartKey = `${variant.id}__${modKey}`;
    const modExtra = modifiers.reduce((sum, modifier) => sum + roundMmk(modifier.extraMmk), 0);
    const unitPriceMmk = roundMmk(variant.priceMmk + modExtra);

    setCart((prev) => {
      const existing = prev.find((item) => item.cartKey === cartKey);
      if (existing) {
        if (existing.quantity + 1 > variant.inventoryQty) {
          setFeedback({ type: 'error', message: `Only ${variant.inventoryQty} left in stock for ${variant.sku}.` });
          return prev;
        }
        return prev.map((item) =>
          item.cartKey === cartKey ? { ...item, quantity: item.quantity + 1 } : item
        );
      }
      return [
        ...prev,
        {
          cartKey,
          productId: product.id,
          variantId: variant.id,
          title: product.title,
          variantTitle: variant.title,
          sku: variant.sku,
          unitPriceMmk,
          quantity: 1,
          modifiers,
        },
      ];
    });
    setFeedback(null);
  };

  const handleProductCardClick = (product: Product) => {
    if (tenant.businessMode === 'fashion' && product.variants.length > 1) {
      const firstAvail = product.variants.find((v) => v.inventoryQty > 0) || product.variants[0];
      setSelectedSize(firstAvail.options.Size || '');
      setSelectedColor(firstAvail.options.Color || '');
      setFashionModalProduct(product);
      return;
    }

    if (tenant.businessMode === 'restaurant' && (product.modifiers?.length || product.variants.length > 1)) {
      setSelectedVariantId(product.variants[0].id);
      const initialMods: Record<string, SelectedModifier[]> = {};
      product.modifiers?.forEach((group) => {
        if (group.required && group.options.length > 0) {
          initialMods[group.id] = [
            {
              groupName: group.name,
              optionLabel: group.options[0].label,
              extraMmk: group.options[0].extraMmk,
            },
          ];
        }
      });
      setSelectedModifiers(initialMods);
      setRestaurantModalProduct(product);
      return;
    }

    const defaultVariant = product.variants[0];
    if (defaultVariant) {
      addVariantToCart(product, defaultVariant);
    }
  };

  const processBarcodeValue = (input: string) => {
    // Keep this as text: leading zeroes are significant in retail barcodes.
    const rawCode = input.replace(/[\\x00-\\x1F\\x7F]/g, '').trim();
    const code = rawCode.toLocaleLowerCase();
    if (!code) return;

    const matches = products.flatMap((product) =>
      product.variants
        .filter((variant) =>
          variant.barcode.trim().toLocaleLowerCase() === code ||
          variant.sku.trim().toLocaleLowerCase() === code
        )
        .map((variant) => ({ product, variant }))
    );

    if (matches.length > 1) {
      setFeedback({
        type: 'error',
        message: `Barcode/SKU "${rawCode}" is assigned to more than one product. Ask the Store Owner to correct duplicate codes before scanning.`,
      });
      barcodeInputRef.current?.focus();
      return;
    }

    if (matches.length === 1) {
      const { product, variant } = matches[0];
      addVariantToCart(product, variant);
      setBarcodeInput('');
      barcodeInputRef.current?.focus();
      return;
    }

    setFeedback({ type: 'error', message: `No SKU or barcode matched "${rawCode}". Check the product barcode and try again.` });
    barcodeInputRef.current?.focus();
  };

  const handleBarcodeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    processBarcodeValue(barcodeInput);
  };

  const updateCartQty = (cartKey: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((item) => {
          if (item.cartKey !== cartKey) return item;
          const prod = products.find((p) => p.id === item.productId);
          const variant = prod?.variants.find((v) => v.id === item.variantId);
          const nextQty = item.quantity + delta;
          if (nextQty <= 0) return null;
          if (variant && nextQty > variant.inventoryQty) {
            setFeedback({ type: 'error', message: `Max stock reached (${variant.inventoryQty}).` });
            return item;
          }
          return { ...item, quantity: nextQty };
        })
        .filter((item): item is CartItem => item !== null)
    );
  };

  const selectedCustomer = useMemo(
    () =>
      customers.find((c) =>
        selectedCustomerId
          ? c.id === selectedCustomerId
          : Boolean(customerPhone.trim() && c.phone === customerPhone.trim())
      ),
    [customers, selectedCustomerId, customerPhone]
  );

  const pricedCart = useMemo(() => cart.map((item) => {
    const product = products.find((p) => p.id === item.productId);
    const variant = product?.variants.find((v) => v.id === item.variantId);
    if (!product || !variant) return { ...item, previewError: 'Product is no longer available.' };
    try {
      const pricing = calculatePriceFromRules({
        rules: pricingRules, tenantId: tenant.id, productId: product.id, variantId: variant.id,
        customerId: selectedCustomer?.id, retailPriceMmk: variant.priceMmk, quantity: item.quantity,
        asOf: new Date().toISOString(),
      });
      const modifierExtra = item.modifiers.reduce((sum, modifier) => sum + roundMmk(modifier.extraMmk), 0);
      const unitPriceMmk = roundMmk(pricing.unitPriceMmk + modifierExtra);
      if (unitPriceMmk < (pricing.minimumSellingPriceMmk ?? 0)) {
        throw new Error('Selected price including modifiers is below the minimum selling price.');
      }
      return {
        ...item, unitPriceMmk, minimumSellingPriceMmk: pricing.minimumSellingPriceMmk,
        pricingSource: pricing.source, previewError: undefined as string | undefined,
      };
    } catch (error) {
      return { ...item, previewError: error instanceof Error ? error.message : 'Unable to calculate price.' };
    }
  }), [cart, products, pricingRules, tenant.id, selectedCustomer?.id]);
  const subtotalMmk = useMemo(() => pricedCart.reduce((sum, item) => sum + item.unitPriceMmk * item.quantity, 0), [pricedCart]);
  const exemptSubtotalMmk = useMemo(() => pricedCart.reduce((sum, item) => {
    const prod = products.find((p) => p.id === item.productId);
    return prod?.taxExempt ? sum + item.unitPriceMmk * item.quantity : sum;
  }, 0), [pricedCart, products]);
  const discountMmk = Math.min(subtotalMmk, roundMmk(Math.max(0, Number(discountInput) || 0)));
  const maximumDiscountMinorUnits = useMemo(() => pricedCart.reduce((sum, item) => {
    const minimumPrice = 'minimumSellingPriceMmk' in item ? item.minimumSellingPriceMmk ?? 0 : 0;
    return sum + Math.max(0, Math.round((item.unitPriceMmk - minimumPrice) * 100)) * item.quantity;
  }, 0), [pricedCart]);
  const discountFloorError = Math.round(discountMmk * 100) > maximumDiscountMinorUnits
    ? 'Order discount would reduce the total below the combined minimum selling price floors.'
    : undefined;
  const pricingError = pricedCart.find((item) => item.previewError)?.previewError || discountFloorError;
  const netAfterDiscount = Math.max(0, subtotalMmk - discountMmk);
  const taxable = Math.max(0, netAfterDiscount - exemptSubtotalMmk);
  const taxMmk = Math.round((taxable * tenant.taxRatePercent) / 100);
  const totalMmk = netAfterDiscount + taxMmk;

  const cashTenderedMmk = Number(cashTenderedInput) > 0 ? Number(cashTenderedInput) : totalMmk;
  const changeDueMmk = Math.max(0, cashTenderedMmk - totalMmk);


  const upfrontPaidMmk =
    paymentMethod === 'credit'
      ? Math.min(totalMmk, Math.max(0, Math.round(Number(creditUpfrontInput) || 0)))
      : 0;
  const creditAddedMmk = paymentMethod === 'credit' ? Math.max(0, totalMmk - upfrontPaidMmk) : 0;
  const creditCustomerValid =
    paymentMethod !== 'credit' ||
    Boolean(selectedCustomer) ||
    (Boolean(customerName.trim()) && Boolean(customerPhone.trim()));
  const creditLimitExceeded =
    paymentMethod === 'credit' &&
    Boolean(selectedCustomer?.creditLimitMmk) &&
    (selectedCustomer?.creditLimitMmk || 0) > 0 &&
    (selectedCustomer?.creditBalanceMmk || 0) + creditAddedMmk > (selectedCustomer?.creditLimitMmk || 0);

  const handleCheckout = async () => {
    if (cart.length === 0 || isSuspended) return;
    if (pricingError) { setFeedback({ type: 'error', message: pricingError }); return; }
    if (paymentMethod === 'credit' && !creditCustomerValid) {
      setFeedback({
        type: 'error',
        message: 'Credit checkout requires selecting a customer or entering both Name & Phone.',
      });
      return;
    }
    if (creditLimitExceeded && selectedCustomer) {
      setFeedback({
        type: 'error',
        message: `Credit limit (${formatMmk(selectedCustomer.creditLimitMmk || 0)}) exceeded for ${selectedCustomer.name}.`,
      });
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      const order = await onCompleteOrder({
        checkoutRequestId,
        tenantId: tenant.id,
        shiftId: activeShift?.id ?? null,
        customerId: selectedCustomer?.id || undefined,
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim() || undefined,
        customerAddress: customerAddress.trim() || selectedCustomer?.address || undefined,
        tableId: tenant.businessMode === 'restaurant' && serviceType === 'dine_in' ? selectedTableId || undefined : undefined,
        serviceType: tenant.businessMode === 'restaurant' ? serviceType : undefined,
        paymentMethod,
        paymentReferenceNo: ['kbzpay', 'wavepay', 'card', 'split'].includes(paymentMethod)
          ? paymentReferenceNo.trim() || undefined
          : undefined,
        cashTenderedMmk: paymentMethod === 'cash' ? cashTenderedMmk : undefined,
        splitCashMmk: paymentMethod === 'split' ? Number(splitCashInput) || Math.round(totalMmk / 2) : undefined,
        splitDigitalMmk:
          paymentMethod === 'split'
            ? Math.max(0, totalMmk - (Number(splitCashInput) || Math.round(totalMmk / 2)))
            : undefined,
        upfrontPaidMmk: paymentMethod === 'credit' ? upfrontPaidMmk : undefined,
        discountMmk,
        expectedTotalMmk: totalMmk,
        items: pricedCart.map((item) => ({
          productId: item.productId,
          variantId: item.variantId,
          quantity: item.quantity,
          expectedUnitPriceMmk: item.unitPriceMmk,
          modifiers: item.modifiers,
          note: item.note,
        })),
      });

      setCart([]);
      setCheckoutRequestId(crypto.randomUUID());
      setDiscountInput('0');
      setCashTenderedInput('');
      setSplitCashInput('');
      setCreditUpfrontInput('');
      setSelectedCustomerId('');
      setCustomerName('');
      setCustomerPhone('');
      setCustomerAddress('');
      setPaymentReferenceNo('');
      const pendingResult = order as PendingCheckoutResult;
      if (pendingResult.kind === 'pending_offline_checkout') {
        setFeedback({
          type: 'pending',
          message: `PENDING SYNC — Checkout ${pendingResult.checkoutRequestId} was saved to this device. It is NOT a completed order and payment is NOT server-confirmed. Keep this device data intact and reconnect to sync.`,
        });
      } else {
        const completedOrder = order as Order;
        setFeedback({ type: 'success', message: `Order ${completedOrder.displayId} completed.` });
        onShowReceipt(completedOrder);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to complete order.';
      if (message.includes('already used with different order details')) {
        setCheckoutRequestId(crypto.randomUUID());
      }
      setFeedback({ type: 'error', message });
    } finally {
      setSubmitting(false);
    }
  };

  const handleParkTicket = async () => {
    if (cart.length === 0 || isSuspended) return;
    setSubmitting(true);
    try {
      const tblLabel = tables.find((t) => t.id === selectedTableId)?.label;
      const label = tblLabel || customerName.trim() || `${cart.length} items (${formatMmk(totalMmk)})`;
      await onHoldTicket({
        tenantId: tenant.id,
        label,
        customerName: customerName.trim() || 'Walk-in Customer',
        customerPhone: customerPhone.trim() || undefined,
        tableId: selectedTableId || undefined,
        serviceType: tenant.businessMode === 'restaurant' ? serviceType : undefined,
        discountMmk,
        items: cart,
      });
      setCart([]);
      setDiscountInput('0');
      setSelectedCustomerId('');
      setCustomerName('');
      setCustomerPhone('');
      setFeedback({ type: 'success', message: `Parked "${label}" to Held Bills.` });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to park ticket.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  // Fashion Variant Matrix helpers
  const fashionSizes = useMemo(() => {
    if (!fashionModalProduct) return [];
    return Array.from(new Set(fashionModalProduct.variants.map((v) => v.options.Size).filter(Boolean)));
  }, [fashionModalProduct]);

  const fashionColors = useMemo(() => {
    if (!fashionModalProduct) return [];
    return Array.from(new Set(fashionModalProduct.variants.map((v) => v.options.Color).filter(Boolean)));
  }, [fashionModalProduct]);

  const matchedFashionVariant = useMemo(() => {
    if (!fashionModalProduct) return undefined;
    return fashionModalProduct.variants.find(
      (v) =>
        (!selectedSize || v.options.Size === selectedSize) &&
        (!selectedColor || v.options.Color === selectedColor)
    );
  }, [fashionModalProduct, selectedSize, selectedColor]);

  return (
    <div className="space-y-4">
      {isSuspended && (
        <div className="flex flex-col gap-3 rounded-xl border border-red-200 bg-red-50 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
            <div>
              <h3 className="text-sm font-semibold text-red-900">{copy.suspendedBannerTitle}</h3>
              <p className="mt-0.5 text-xs text-red-700">{copy.suspendedBannerBody}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onGoToSuperAdmin}
            className="rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-700 whitespace-nowrap shrink-0"
          >
            {copy.goToSuperAdmin}
          </button>
        </div>
      )}

      {!activeShift && !isSuspended && (
        <div className="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
          <span>No cash drawer shift is currently open for {tenant.name}. Sales still record, or open a shift from the top bar to track drawer variance.</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
        {/* Left Catalog Workspace */}
        <div className="space-y-4 lg:col-span-8">
          {/* Mode-Specific Top Strip */}
          {tenant.businessMode === 'retail' && (
            <form
              onSubmit={handleBarcodeSubmit}
              className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-3 sm:flex-row sm:items-center"
            >
              <div className="relative flex-1">
                <Barcode className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  ref={barcodeInputRef}
                  autoFocus
                  type="text"
                  inputMode="text"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  aria-label="Barcode or SKU scanner input"
                  value={barcodeInput}
                  onChange={(e) => setBarcodeInput(e.target.value)}
                  placeholder="Scan or type barcode / SKU, then press Enter"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => setShowBarcodeCamera(true)}
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <Camera className="h-4 w-4" />
                Scan with Camera
              </button>
              <div className="flex items-center gap-1.5 overflow-x-auto">
                <span className="text-[11px] text-slate-500 whitespace-nowrap">Quick scan:</span>
                {products.slice(0, 3).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => p.variants[0] && addVariantToCart(p, p.variants[0])}
                    className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
                  >
                    {p.variants[0]?.barcode}
                  </button>
                ))}
              </div>
            </form>
          )}

          {tenant.businessMode === 'restaurant' && (
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                  <UtensilsCrossed className="h-4 w-4 text-slate-600" />
                  <span>Floor &amp; Table Selector</span>
                </div>
                <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => setServiceType('dine_in')}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                      serviceType === 'dine_in' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    Dine-In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setServiceType('takeaway');
                      setSelectedTableId('');
                    }}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                      serviceType === 'takeaway' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    {copy.takeaway}
                  </button>
                </div>
              </div>

              {serviceType === 'dine_in' && (
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                  {tables.map((tbl) => {
                    const isSelected = selectedTableId === tbl.id;
                    const statusText =
                      tbl.status === 'available'
                        ? 'Free'
                        : tbl.status === 'occupied'
                        ? 'Occupied'
                        : 'Billing';
                    return (
                      <button
                        key={tbl.id}
                        type="button"
                        onClick={() => setSelectedTableId(isSelected ? '' : tbl.id)}
                        onDoubleClick={() =>
                          onUpdateTableStatus(
                            tbl.id,
                            tbl.status === 'available' ? 'occupied' : 'available'
                          )
                        }
                        className={`rounded-lg border p-2 text-left transition-colors ${
                          isSelected
                            ? 'border-blue-600 bg-blue-50 text-blue-950'
                            : 'border-slate-200 bg-slate-50 hover:bg-white'
                        }`}
                      >
                        <div className="text-xs font-semibold text-slate-900 whitespace-nowrap">{tbl.label}</div>
                        <div className="mt-0.5 flex items-center justify-between text-[11px]">
                          <span className="text-slate-500">{tbl.seats}p</span>
                          <span
                            className={
                              tbl.status === 'available'
                                ? 'text-emerald-700'
                                : tbl.status === 'occupied'
                                ? 'text-amber-700'
                                : 'text-blue-700'
                            }
                          >
                            {statusText}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Search & Category Filter */}
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={copy.searchProducts}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    selectedCategory === cat
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {cat === 'ALL' ? copy.allCategories : cat}
                </button>
              ))}
            </div>
          </div>

          {/* Product Grid */}
          {filteredProducts.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
              <Package className="mx-auto h-8 w-8 text-slate-300" />
              <p className="mt-2 text-sm font-medium text-slate-700">No matching products found</p>
              <p className="mt-1 text-xs text-slate-500">Clear your search filter or add items in Catalog &amp; Stock.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
              {filteredProducts.map((product) => {
                const totalStock = product.variants.reduce((sum, v) => sum + v.inventoryQty, 0);
                const lowestPrice = Math.min(...product.variants.map((v) => v.priceMmk));
                const isLowStock = product.variants.some(
                  (v) => v.inventoryQty > 0 && v.inventoryQty <= v.lowStockThreshold
                );
                const isOut = totalStock <= 0;

                return (
                  <button
                    key={product.id}
                    type="button"
                    disabled={isSuspended || isOut}
                    onClick={() => handleProductCardClick(product)}
                    className={`group flex flex-col overflow-hidden rounded-xl border bg-white text-left transition-colors ${
                      isSuspended || isOut
                        ? 'cursor-not-allowed border-slate-200 opacity-60'
                        : 'border-slate-200 hover:border-blue-600'
                    }`}
                  >
                    <div className="relative aspect-[4/3] w-full overflow-hidden bg-slate-100">
                      {product.thumbnailUrl ? (
                        <img
                          src={product.thumbnailUrl}
                          alt={product.title}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                        />
                      ) : (
                        <div className="flex h-full w-full flex-col justify-between bg-slate-100 p-4">
                          <span className="font-mono text-[11px] text-slate-500">
                            {product.variants[0]?.sku}
                          </span>
                          <div className="text-sm font-semibold text-slate-700">{product.category}</div>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-1 flex-col justify-between p-3.5">
                      <div>
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                          <span>{product.category}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{product.variants.length} var</span>
                          {product.expiryDate && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>Exp {product.expiryDate.slice(0, 7)}</span>
                            </>
                          )}
                        </div>
                        <h3 className="mt-1 line-clamp-2 text-sm font-semibold text-slate-900">
                          {product.title}
                        </h3>
                      </div>

                      <div className="mt-3 flex items-baseline justify-between border-t border-slate-100 pt-2.5">
                        <span className="font-mono text-sm font-semibold tabular-nums text-slate-900">
                          {formatMmk(lowestPrice)}
                        </span>
                        <span
                          className={`font-mono text-[11px] tabular-nums ${
                            isOut
                              ? 'font-medium text-red-600'
                              : isLowStock
                              ? 'font-medium text-amber-700'
                              : 'text-slate-500'
                          }`}
                        >
                          {isOut ? 'Out of stock' : `${totalStock} in stock`}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Checkout Cart Panel */}
        <div className="rounded-xl border border-slate-200 bg-white lg:sticky lg:top-6 lg:col-span-4">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">{copy.cartTitle}</h2>
              <p className="text-[11px] text-slate-500">
                {tenant.name} · {copy.modeLabels[tenant.businessMode]}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              {heldTickets.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowHeldModal(true)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                >
                  <Bookmark className="h-3 w-3" />
                  <span>
                    {copy.heldBills} ({heldTickets.length})
                  </span>
                </button>
              )}
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCart([])}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 hover:text-red-600"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Clear</span>
                </button>
              )}
            </div>
          </div>

          <div className="p-4 space-y-4">
            {/* Customer Loyalty Quick-Pick & Manual Entry */}
            <div className="space-y-2">
              {customers.length > 0 && (
                <select
                  value={selectedCustomerId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setSelectedCustomerId(id);
                    const found = customers.find((c) => c.id === id);
                    if (found) {
                      setCustomerName(found.name);
                      setCustomerPhone(found.phone);
                      setCustomerAddress(found.address || '');
                    } else {
                      setCustomerName('');
                      setCustomerPhone('');
                      setCustomerAddress('');
                    }
                  }}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-700 focus:border-blue-600 focus:bg-white focus:outline-none"
                >
                  <option value="">{copy.selectCustomer}</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} · {c.phone} ({c.loyaltyPoints} pts)
                    </option>
                  ))}
                </select>
              )}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder={copy.customerName}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none"
                />
                <input
                  type="text"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder={copy.customerPhone}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none"
                />
              </div>
              {paymentMethod === 'credit' && (
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600">Customer Address</label>
                  <textarea rows={2} value={customerAddress} onChange={(e) => setCustomerAddress(e.target.value)} placeholder="Enter credit customer address" className="w-full resize-y rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none" />
                </div>
              )}
            </div>

            {tenant.businessMode === 'restaurant' && serviceType === 'dine_in' && (
              <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs">
                <span className="text-slate-600">Assigned Table</span>
                <span className="font-semibold text-slate-900">
                  {tables.find((t) => t.id === selectedTableId)?.label || 'Not selected (Select above)'}
                </span>
              </div>
            )}

            {/* Cart Items */}
            {cart.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/70 px-4 py-8 text-center">
                <ShoppingBag className="mx-auto h-6 w-6 text-slate-300" />
                <p className="mt-2 text-xs text-slate-500">{copy.emptyCart}</p>
              </div>
            ) : (
              <div className="max-h-[260px] divide-y divide-slate-100 overflow-y-auto pr-1">
                {pricedCart.map((item) => (
                  <div key={item.cartKey} className="py-2.5 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold text-slate-900">{item.title}</div>
                        <div className="text-[11px] text-slate-500">
                          {item.variantTitle} · <span className="font-mono">{formatMmk(item.unitPriceMmk)}</span>
                        </div>
                        {item.modifiers.length > 0 && (
                          <div className="mt-0.5 text-[10px] text-slate-500">
                            {item.modifiers.map((m) => m.optionLabel).join(' · ')}
                          </div>
                        )}
                        {item.note && (
                          <div className="mt-0.5 text-[10px] text-blue-700">Note: {item.note}</div>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setEditingNoteKey((prev) => (prev === item.cartKey ? null : item.cartKey))
                          }
                          className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-500 hover:bg-slate-100"
                          title={copy.addItemNote}
                          aria-label="Add item note"
                        >
                          <MessageSquare className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => updateCartQty(item.cartKey, -1)}
                          className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100"
                          aria-label="Decrease quantity"
                        >
                          <Minus className="h-3 w-3" />
                        </button>
                        <span className="w-6 text-center font-mono text-xs font-semibold tabular-nums">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateCartQty(item.cartKey, 1)}
                          className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100"
                          aria-label="Increase quantity"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    {editingNoteKey === item.cartKey && (
                      <input
                        type="text"
                        value={item.note || ''}
                        onChange={(e) =>
                          setCart((prev) =>
                            prev.map((c) =>
                              c.cartKey === item.cartKey ? { ...c, note: e.target.value } : c
                            )
                          )
                        }
                        placeholder="Kitchen / gift note (e.g. No ice, extra bag)..."
                        className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                      />
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Totals Breakdown */}
            <div className="space-y-2 border-t border-slate-200 pt-3 text-xs">
              <div className="flex justify-between text-slate-600">
                <span>{copy.subtotal}</span>
                <span className="font-mono tabular-nums">{formatMmk(subtotalMmk)}</span>
              </div>
              <div className="flex items-center justify-between text-slate-600">
                <span>{copy.discount} (Ks)</span>
                <input
                  type="number"
                  min={0}
                  disabled={!canApplyDiscount}
                  title={canApplyDiscount ? undefined : 'Discount permission disabled for your role'}
                  value={canApplyDiscount ? discountInput : '0'}
                  onChange={(e) => setDiscountInput(e.target.value)}
                  className="w-24 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-right font-mono text-xs tabular-nums text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                />
              </div>
              {pricingError && (
                <p role="alert" className="rounded-md bg-red-50 px-2 py-1.5 text-[11px] text-red-700">{pricingError}</p>
              )}
              <div className="flex justify-between text-slate-600">
                <span>
                  {copy.tax} ({tenant.taxRatePercent}%)
                </span>
                <span className="font-mono tabular-nums">{formatMmk(taxMmk)}</span>
              </div>
              <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-bold text-slate-900">
                <span>{copy.total}</span>
                <span className="font-mono tabular-nums">{formatMmk(totalMmk)}</span>
              </div>
            </div>

            {/* Payment Method */}
            <div className="space-y-2.5 border-t border-slate-200 pt-3">
              <div className="grid grid-cols-6 gap-1 rounded-lg bg-slate-100 p-1">
                {(['cash', 'kbzpay', 'wavepay', 'card', 'split', 'credit'] as PaymentMethod[]).map((method) => (
                  <button
                    key={method}
                    type="button"
                    onClick={() => setPaymentMethod(method)}
                    className={`rounded-md py-1.5 text-[11px] font-medium uppercase transition-colors ${
                      paymentMethod === method
                        ? method === 'credit'
                          ? 'bg-amber-600 text-white shadow-sm'
                          : 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {method === 'kbzpay' ? 'KBZ' : method === 'wavepay' ? 'Wave' : method}
                  </button>
                ))}
              </div>

              {paymentMethod === 'cash' && totalMmk > 0 && (
                <div className="space-y-2 rounded-lg bg-slate-50 p-3">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-slate-600">{copy.cashTendered}</span>
                    <input
                      type="number"
                      min={0}
                      value={cashTenderedInput}
                      onChange={(e) => setCashTenderedInput(e.target.value)}
                      placeholder={String(totalMmk)}
                      className="w-28 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-right font-mono text-xs tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {[totalMmk, 5000, 10000, 20000, 50000].map((amt, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setCashTenderedInput(String(amt))}
                        className="rounded border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] tabular-nums text-slate-700 hover:bg-slate-100"
                      >
                        {idx === 0 ? 'Exact' : formatMmk(amt)}
                      </button>
                    ))}
                  </div>
                  <div className="flex justify-between text-xs font-semibold text-slate-900">
                    <span>{copy.changeDue}</span>
                    <span className="font-mono tabular-nums text-emerald-700">
                      {formatMmk(changeDueMmk)}
                    </span>
                  </div>
                </div>
              )}

              {(['kbzpay', 'wavepay', 'card', 'split'] as PaymentMethod[]).includes(paymentMethod) && totalMmk > 0 && (
                <div className="space-y-1 rounded-lg border border-blue-100 bg-blue-50/60 p-3">
                  <label className="block text-xs font-medium text-slate-700">Transaction ID / Reference No. (Optional)</label>
                  <input type="text" value={paymentReferenceNo} onChange={(e) => setPaymentReferenceNo(e.target.value)} placeholder={paymentMethod === 'card' ? 'Enter card transaction / approval reference' : paymentMethod === 'kbzpay' ? 'Enter KBZPay transaction ID' : paymentMethod === 'wavepay' ? 'Enter WavePay transaction ID' : 'Enter digital payment reference'} className="w-full rounded-md border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none" />
                </div>
              )}

              {paymentMethod === 'split' && totalMmk > 0 && (
                <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-600">Cash Portion</span>
                    <input
                      type="number"
                      min={0}
                      max={totalMmk}
                      value={splitCashInput}
                      onChange={(e) => setSplitCashInput(e.target.value)}
                      placeholder={String(Math.round(totalMmk / 2))}
                      className="w-28 rounded-md border border-slate-200 bg-white px-2 py-1 text-right font-mono tabular-nums"
                    />
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>Digital (KBZ/Wave)</span>
                    <span className="font-mono tabular-nums">
                      {formatMmk(
                        Math.max(0, totalMmk - (Number(splitCashInput) || Math.round(totalMmk / 2)))
                      )}
                    </span>
                  </div>
                </div>
              )}

              {paymentMethod === 'credit' && (
                <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs">
                  <div className="flex items-center justify-between font-semibold text-amber-900">
                    <span>{copy.creditPaymentLabel}</span>
                    <span className="font-mono tabular-nums">+{formatMmk(creditAddedMmk)}</span>
                  </div>
                  {!creditCustomerValid && (
                    <div className="text-[11px] text-red-700">
                      Select a saved customer above or enter Name + Phone to record credit.
                    </div>
                  )}
                  {selectedCustomer && (
                    <div className="flex justify-between text-[11px] text-slate-700">
                      <span>Current Debt ({selectedCustomer.name})</span>
                      <span className="font-mono tabular-nums font-semibold">
                        {formatMmk(selectedCustomer.creditBalanceMmk)}
                        {selectedCustomer.creditLimitMmk ? ` / ${formatMmk(selectedCustomer.creditLimitMmk)}` : ''}
                      </span>
                    </div>
                  )}
                  {creditLimitExceeded && (
                    <div className="text-[11px] font-semibold text-red-700">
                      Credit limit exceeded! Collect a larger upfront deposit or raise customer credit limit.
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-slate-700">Upfront Cash Paid (Ks)</span>
                    <input
                      type="number"
                      min={0}
                      max={totalMmk}
                      value={creditUpfrontInput}
                      onChange={(e) => setCreditUpfrontInput(e.target.value)}
                      placeholder="0"
                      className="w-28 rounded-md border border-slate-200 bg-white px-2 py-1 text-right font-mono tabular-nums text-slate-900"
                    />
                  </div>
                </div>
              )}
            </div>

            {pendingOfflineCheckouts.length > 0 && (
              <section aria-label="Pending offline checkouts" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-3 text-xs text-amber-950">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold">Pending Sync ({pendingOfflineCheckouts.length})</div>
                  <div className="flex items-center gap-2">
                    <span className="rounded-full bg-amber-200 px-2 py-0.5 text-[10px] font-semibold">NOT SERVER ORDERS</span>
                    <button
                      type="button"
                      disabled={syncingPending}
                      onClick={async () => {
                        setSyncingPending(true);
                        try {
                          const syncedOrders = await onSyncPendingCheckouts();
                          setFeedback({ type: 'success', message: syncedOrders.length > 0
                            ? `Server validated and accepted ${syncedOrders.length} pending checkout(s). Orders are now server-confirmed.`
                            : 'There are no pending checkouts to sync.' });
                          if (syncedOrders.length === 1) onShowReceipt(syncedOrders[0]!);
                        } catch (error) {
                          setFeedback({ type: 'error', message: error instanceof Error ? error.message : 'Unable to sync pending checkouts.' });
                        } finally {
                          setSyncingPending(false);
                        }
                      }}
                      className="rounded-md bg-amber-900 px-3 py-1.5 text-[10px] font-semibold text-white hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {syncingPending ? 'Validating…' : 'Validate & Sync Pending'}
                    </button>
                  </div>
                </div>
                <p className="mt-1 text-[11px]">These checkout intents are saved on this device. The server must revalidate current stock, pricing, discounts and permissions before creating or replaying an Order.</p>
                <ul className="mt-2 space-y-2">
                  {pendingOfflineCheckouts.slice(0, 5).map((pending) => (
                    <li key={pending.checkoutRequestId} className="border-t border-amber-200 pt-2">
                      <div className="font-medium">{pending.request.customerName || 'Walk-in Customer'} · {pending.request.items.length} line(s)</div>
                      <div className="mt-0.5 break-all font-mono text-[10px]">{pending.checkoutRequestId}</div>
                      <div className="mt-0.5 text-[10px] text-amber-800">Saved {formatTimeShort(pending.createdAt)} · awaiting server validation</div>
                      {pending.lastSyncError && (
                        <div className="mt-1 rounded border border-red-200 bg-red-50 px-2 py-1 text-[10px] text-red-800">
                          <span className="font-semibold">Needs review{pending.lastSyncError.status === null ? ' · connection' : ` · HTTP ${pending.lastSyncError.status}`}:</span> {pending.lastSyncError.message}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                {pendingOfflineCheckouts.length > 5 && <p className="mt-2 text-[10px]">Showing 5 of {pendingOfflineCheckouts.length} pending checkouts.</p>}
                <p className="mt-2 font-medium">Do not clear this browser's site data or remove this device profile before synchronization is implemented.</p>
              </section>
            )}

            {feedback && (
              <div
                className={`rounded-lg px-3 py-2 text-xs ${
                  feedback.type === 'error'
                    ? 'border border-red-200 bg-red-50 text-red-800'
                    : feedback.type === 'pending'
                    ? 'border border-amber-300 bg-amber-50 text-amber-950'
                    : 'border border-emerald-200 bg-emerald-50 text-emerald-800'
                }`}
              >
                {feedback.message}
              </div>
            )}

            <div className="flex gap-2">
              <button
                type="button"
                disabled={cart.length === 0 || isSuspended || submitting}
                onClick={handleParkTicket}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
              >
                <Bookmark className="h-3.5 w-3.5" />
                <span>{copy.holdBill}</span>
              </button>

              <button
                type="button"
                disabled={cart.length === 0 || isSuspended || submitting || Boolean(pricingError) || !creditCustomerValid || creditLimitExceeded}
                onClick={handleCheckout}
                className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-300 whitespace-nowrap"
              >
                <CreditCard className="h-4 w-4" />
                <span>
                  {submitting
                    ? 'Processing...'
                    : tenant.businessMode === 'restaurant'
                    ? copy.sendToKitchenBtn
                    : copy.checkoutBtn}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Fashion Variant Matrix Modal */}
      {fashionModalProduct && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">{fashionModalProduct.title}</h3>
                <p className="mt-0.5 text-xs text-slate-500">Select Size &amp; Color variant</p>
              </div>
              <button
                type="button"
                onClick={() => setFashionModalProduct(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              {fashionSizes.length > 0 && (
                <div>
                  <div className="mb-1.5 text-xs font-medium text-slate-700">Size</div>
                  <div className="flex flex-wrap gap-2">
                    {fashionSizes.map((size) => (
                      <button
                        key={size}
                        type="button"
                        onClick={() => setSelectedSize(size)}
                        className={`rounded-lg border px-3.5 py-2 text-xs font-semibold ${
                          selectedSize === size
                            ? 'border-blue-700 bg-blue-50 text-blue-900'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {size}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {fashionColors.length > 0 && (
                <div>
                  <div className="mb-1.5 text-xs font-medium text-slate-700">Color</div>
                  <div className="flex flex-wrap gap-2">
                    {fashionColors.map((color) => (
                      <button
                        key={color}
                        type="button"
                        onClick={() => setSelectedColor(color)}
                        className={`rounded-lg border px-3.5 py-2 text-xs font-semibold ${
                          selectedColor === color
                            ? 'border-blue-700 bg-blue-50 text-blue-900'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {color}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                {matchedFashionVariant ? (
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="font-mono text-slate-700">{matchedFashionVariant.sku}</div>
                      <div
                        className={
                          matchedFashionVariant.inventoryQty > 0 ? 'text-emerald-700' : 'text-red-600'
                        }
                      >
                        {matchedFashionVariant.inventoryQty > 0
                          ? `${matchedFashionVariant.inventoryQty} available`
                          : 'Out of stock'}
                      </div>
                    </div>
                    <div className="font-mono text-sm font-bold text-slate-900">
                      {formatMmk(matchedFashionVariant.priceMmk)}
                    </div>
                  </div>
                ) : (
                  <span className="text-slate-500">This Size/Color combination is not stocked.</span>
                )}
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFashionModalProduct(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!matchedFashionVariant || matchedFashionVariant.inventoryQty <= 0}
                onClick={() => {
                  if (matchedFashionVariant) {
                    addVariantToCart(fashionModalProduct, matchedFashionVariant);
                    setFashionModalProduct(null);
                  }
                }}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:bg-slate-300"
              >
                Add to Ticket
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Restaurant Modifier Modal */}
      {restaurantModalProduct && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">{restaurantModalProduct.title}</h3>
                <p className="mt-0.5 text-xs text-slate-500">Choose serving &amp; kitchen modifiers</p>
              </div>
              <button
                type="button"
                onClick={() => setRestaurantModalProduct(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              {restaurantModalProduct.variants.length > 1 && (
                <div>
                  <div className="mb-1.5 text-xs font-medium text-slate-700">Portion / Serving</div>
                  <div className="grid grid-cols-2 gap-2">
                    {restaurantModalProduct.variants.map((v) => (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => setSelectedVariantId(v.id)}
                        className={`rounded-lg border p-2.5 text-left text-xs ${
                          selectedVariantId === v.id
                            ? 'border-blue-700 bg-blue-50 text-blue-950'
                            : 'border-slate-200 bg-white text-slate-700'
                        }`}
                      >
                        <div className="font-semibold">{v.title}</div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-600">
                          {formatMmk(v.priceMmk)}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {restaurantModalProduct.modifiers?.map((group) => (
                <div key={group.id}>
                  <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-slate-700">
                    <span>{group.name}</span>
                    <span className="text-[11px] text-slate-400">
                      {group.required ? 'Required' : 'Optional'}
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {group.options.map((opt) => {
                      const current = selectedModifiers[group.id] || [];
                      const isPicked = current.some((m) => m.optionLabel === opt.label);
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setSelectedModifiers((prev) => {
                              if (group.required) {
                                return {
                                  ...prev,
                                  [group.id]: [
                                    { groupName: group.name, optionLabel: opt.label, extraMmk: opt.extraMmk },
                                  ],
                                };
                              }
                              const list = prev[group.id] || [];
                              const exists = list.some((m) => m.optionLabel === opt.label);
                              return {
                                ...prev,
                                [group.id]: exists
                                  ? list.filter((m) => m.optionLabel !== opt.label)
                                  : [
                                      ...list,
                                      { groupName: group.name, optionLabel: opt.label, extraMmk: opt.extraMmk },
                                    ],
                              };
                            });
                          }}
                          className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-xs ${
                            isPicked
                              ? 'border-blue-700 bg-blue-50 text-blue-950'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <span className="flex items-center gap-2">
                            <Check className={`h-3.5 w-3.5 ${isPicked ? 'opacity-100' : 'opacity-0'}`} />
                            <span>{opt.label}</span>
                          </span>
                          <span className="font-mono text-[11px] tabular-nums text-slate-600">
                            {opt.extraMmk > 0 ? `+${formatMmk(opt.extraMmk)}` : 'Included'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRestaurantModalProduct(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const chosenVariant =
                    restaurantModalProduct.variants.find((v) => v.id === selectedVariantId) ||
                    restaurantModalProduct.variants[0];
                  if (chosenVariant) {
                    const flatMods = Object.values(selectedModifiers).flat();
                    addVariantToCart(restaurantModalProduct, chosenVariant, flatMods);
                  }
                  setRestaurantModalProduct(null);
                }}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
              >
                Add to Order
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Held / Parked Tickets Recall Modal */}
      {showHeldModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">
                {copy.heldBills} ({heldTickets.length})
              </h3>
              <button
                type="button"
                onClick={() => setShowHeldModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 max-h-[360px] divide-y divide-slate-100 overflow-y-auto text-xs">
              {heldTickets.length === 0 ? (
                <div className="py-8 text-center text-slate-500">No held tickets remaining.</div>
              ) : (
                heldTickets.map((ticket) => {
                  const sum = ticket.items.reduce(
                    (acc, i) => acc + i.unitPriceMmk * i.quantity,
                    0
                  );
                  return (
                    <div key={ticket.id} className="flex items-center justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 truncate">{ticket.label}</div>
                        <div className="text-[11px] text-slate-500">
                          {ticket.items.length} items · {formatMmk(sum)} · {formatTimeShort(ticket.createdAt)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            setCart(ticket.items);
                            setCustomerName(ticket.customerName);
                            setCustomerPhone(ticket.customerPhone || '');
                            setDiscountInput(String(ticket.discountMmk || 0));
                            if (ticket.tableId) setSelectedTableId(ticket.tableId);
                            if (ticket.serviceType) setServiceType(ticket.serviceType);
                            await onDeleteHeldTicket(ticket.id);
                            setShowHeldModal(false);
                          }}
                          className="rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-800"
                        >
                          {copy.recallBill}
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteHeldTicket(ticket.id)}
                          className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:text-red-600"
                          aria-label="Discard held ticket"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
      {showBarcodeCamera && (
        <BarcodeCameraScanner
          onDetected={(value) => {
            setShowBarcodeCamera(false);
            setBarcodeInput(value);
            processBarcodeValue(value);
          }}
          onClose={() => setShowBarcodeCamera(false)}
        />
      )}
    </div>
  );
};
