import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  Edit3,
  FileSpreadsheet,
  Minus,
  Plus,
  Printer,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { BranchLocation, Customer, InventoryBatch, ItemLedgerEntry, PricingRule, Product, ProductVariant, Tenant } from '../types/pos';
import { PricingRulesPanel } from './PricingRulesPanel';
import { BulkPricingPanel } from './BulkPricingPanel';
import { InventoryInModal } from './InventoryInModal';
import { PLAN_CATALOG } from '../types/pos';
import type { CopyDict } from '../lib/i18n';
import { daysUntil, formatMmk, formatShortDate, formatTimeShort } from '../lib/format';
import {
  generateSampleCsv,
  mapCsvToProductRows,
  type ParsedCsvProductRow,
} from '../lib/csvProducts';

export interface BulkImportResult {
  createdProducts: number;
  createdVariants: number;
  updatedVariants: number;
  skippedRows: number;
  errors: string[];
  approvalRequestId?: string;
}

interface CatalogInventoryViewProps {
  tenant: Tenant;
  products: Product[];
  itemLedger: ItemLedgerEntry[];
  inventoryBatches: InventoryBatch[];
  locations: BranchLocation[];
  customers: Customer[];
  pricingRules: PricingRule[];
  onSubmitPricingRule: (payload: Record<string, unknown>, summary: string, productId: string) => Promise<void>;
  onSubmitBulkPricing: (payload: Record<string, unknown>, summary: string) => Promise<void>;
  copy: CopyDict;
  canViewCost: boolean;
  canManageCatalog: boolean;
  onCreateProduct: (payload: {
    tenantId: string;
    title: string;
    category: string;
    unit?: string;
    supplier?: string;
    batchNo?: string;
    description?: string;
    taxExempt?: boolean;
    sku: string;
    barcode: string;
    variantTitle: string;
    priceMmk: number;
    costMmk: number;
    inventoryQty: number;
    lowStockThreshold?: number;
    expiryDate?: string;
    options?: Record<string, string>;
    variants?: Array<Partial<ProductVariant>>;
  }) => Promise<void>;
  onBulkImportProducts: (payload: {
    tenantId: string;
    upsertBySku: boolean;
    importMode: 'create_new' | 'restock_existing' | 'restock_or_create';
    importReference?: string;
    rows: Array<{
      title: string;
      category: string;
      variantTitle: string;
      sku?: string;
      barcode?: string;
      unit?: string;
      supplier?: string;
      batchNo?: string;
      description?: string;
      taxExempt?: boolean;
      priceMmk: number;
      costMmk: number;
      inventoryQty: number;
      lowStockThreshold: number;
      expiryDate?: string;
    }>;
  }) => Promise<BulkImportResult>;
  onUpdateProduct: (
    productId: string,
    payload: {
      title?: string;
      category?: string;
      unit?: string | null;
      supplier?: string | null;
      batchNo?: string | null;
      description?: string | null;
      taxExempt?: boolean;
      expiryDate?: string | null;
      variants?: ProductVariant[];
    }
  ) => Promise<void>;
  onDeleteProduct: (productId: string) => Promise<void>;
  onAdjustStock: (productId: string, variantId: string, delta: number) => Promise<void>;
  onCreateItemLedger: (
    productId: string,
    payload: {
      variantId: string;
      type: 'opening_stock' | 'purchase_in' | 'damage_out' | 'adjustment';
      qtyDelta: number;
      unitCostMmk?: number;
      referenceId?: string;
      note: string;
    }
  ) => Promise<void>;
}

const UNIT_OPTIONS = ['pcs', 'bottle', 'pack', 'box', 'kg', 'g', 'cup', 'plate', 'bowl', 'set'];

export const CatalogInventoryView: React.FC<CatalogInventoryViewProps> = ({
  tenant,
  products,
  itemLedger,
  inventoryBatches,
  locations,
  customers,
  pricingRules,
  onSubmitPricingRule,
  onSubmitBulkPricing,
  copy,
  canViewCost,
  canManageCatalog,
  onCreateProduct,
  onBulkImportProducts,
  onUpdateProduct,
  onDeleteProduct,
  onAdjustStock,
  onCreateItemLedger,
}) => {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'out' | 'expiring'>('all');

  // Add Product Modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState(
    tenant.businessMode === 'restaurant' ? 'Drinks' : tenant.businessMode === 'fashion' ? 'Shirts' : 'Beverages'
  );
  const [unit, setUnit] = useState(tenant.businessMode === 'restaurant' ? 'plate' : 'pcs');
  const [supplier, setSupplier] = useState('');
  const [batchNo, setBatchNo] = useState('');
  const [description, setDescription] = useState('');
  const [taxExempt, setTaxExempt] = useState(false);
  const [variantTitle, setVariantTitle] = useState(
    tenant.businessMode === 'fashion' ? 'M / Sage' : 'Standard'
  );
  const [fashionSizesCsv, setFashionSizesCsv] = useState('S, M, L');
  const [fashionColorsCsv, setFashionColorsCsv] = useState('Black, Ivory');
  const [useMatrixBuilder, setUseMatrixBuilder] = useState(false);

  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [priceMmk, setPriceMmk] = useState('4500');
  const [costMmk, setCostMmk] = useState('2800');
  const [inventoryQty, setInventoryQty] = useState('25');
  const [lowThreshold, setLowThreshold] = useState('5');
  const [expiryDate, setExpiryDate] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [approvalNotice, setApprovalNotice] = useState<string | null>(null);

  // Edit Product Modal
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [editUnit, setEditUnit] = useState('pcs');
  const [editSupplier, setEditSupplier] = useState('');
  const [editBatchNo, setEditBatchNo] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editTaxExempt, setEditTaxExempt] = useState(false);
  const [editExpiry, setEditExpiry] = useState('');
  const [editVariants, setEditVariants] = useState<ProductVariant[]>([]);
  const [editError, setEditError] = useState<string | null>(null);

  // CSV Import Modal
  const [showCsvModal, setShowCsvModal] = useState(false);
  const [showInventoryInModal, setShowInventoryInModal] = useState(false);
  const [csvRawText, setCsvRawText] = useState('');
  const [csvFileName, setCsvFileName] = useState('');
  const [importMode, setImportMode] = useState<'create_new' | 'restock_existing' | 'restock_or_create'>('create_new');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<BulkImportResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Per-Item Stock Ledger Modal
  const [ledgerProductId, setLedgerProductId] = useState<string | null>(null);
  const [ledgerVariantId, setLedgerVariantId] = useState<string>('');
  const [ledgerType, setLedgerType] = useState<
    'purchase_in' | 'damage_out' | 'adjustment' | 'opening_stock'
  >('purchase_in');
  const [ledgerQty, setLedgerQty] = useState('10');
  const [ledgerCost, setLedgerCost] = useState('');
  const [ledgerRef, setLedgerRef] = useState('');
  const [ledgerNote, setLedgerNote] = useState('');
  const [ledgerBusy, setLedgerBusy] = useState(false);
  const [ledgerErr, setLedgerErr] = useState<string | null>(null);

  const ledgerProduct = useMemo(
    () => (ledgerProductId ? products.find((p) => p.id === ledgerProductId) || null : null),
    [products, ledgerProductId]
  );

  const ledgerActiveVariant = useMemo(() => {
    if (!ledgerProduct) return null;
    return (
      ledgerProduct.variants.find((v) => v.id === ledgerVariantId) ||
      ledgerProduct.variants[0] ||
      null
    );
  }, [ledgerProduct, ledgerVariantId]);

  const variantLedgerRows = useMemo(() => {
    if (!ledgerProduct || !ledgerActiveVariant) return [];
    return itemLedger.filter(
      (e) => e.productId === ledgerProduct.id && e.variantId === ledgerActiveVariant.id
    );
  }, [itemLedger, ledgerProduct, ledgerActiveVariant]);

  const ledgerStats = useMemo(() => {
    let totalIn = 0;
    let totalSold = 0;
    let totalReturned = 0;
    let totalDamageAdj = 0;
    for (const row of variantLedgerRows) {
      if (row.type === 'sale') {
        totalSold += Math.abs(row.qtyDelta);
      } else if (row.type === 'return_restock') {
        totalReturned += Math.max(0, row.qtyDelta);
      } else if (row.type === 'opening_stock' || row.type === 'purchase_in' || row.type === 'csv_import') {
        if (row.qtyDelta >= 0) totalIn += row.qtyDelta;
        else totalDamageAdj += row.qtyDelta;
      } else {
        totalDamageAdj += row.qtyDelta;
      }
    }
    return { totalIn, totalSold, totalReturned, totalDamageAdj };
  }, [variantLedgerRows]);

  const plan = tenant.assignedPlan || PLAN_CATALOG[tenant.planTier];
  const maxProducts = tenant.customMaxProducts || plan.maxProducts;
  const usagePct = Math.min(100, Math.round((products.length / maxProducts) * 100));

  const categories = useMemo(
    () => ['ALL', ...Array.from(new Set(products.map((p) => p.category)))],
    [products]
  );

  const expiringCount = useMemo(
    () =>
      products.filter((p) => {
        if (!p.expiryDate) return false;
        return daysUntil(p.expiryDate) <= 30;
      }).length,
    [products]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (categoryFilter !== 'ALL' && p.category !== categoryFilter) return false;
      if (stockFilter === 'out' && !p.variants.some((v) => v.inventoryQty <= 0)) return false;
      if (
        stockFilter === 'low' &&
        !p.variants.some((v) => v.inventoryQty > 0 && v.inventoryQty <= v.lowStockThreshold)
      ) {
        return false;
      }
      if (stockFilter === 'expiring' && (!p.expiryDate || daysUntil(p.expiryDate) > 30)) {
        return false;
      }
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        (p.supplier && p.supplier.toLowerCase().includes(q)) ||
        (p.batchNo && p.batchNo.toLowerCase().includes(q)) ||
        p.variants.some((v) => v.sku.toLowerCase().includes(q) || v.barcode.toLowerCase().includes(q))
      );
    });
  }, [products, search, categoryFilter, stockFilter]);

  const parsedCsvRows: ParsedCsvProductRow[] = useMemo(
    () => (csvRawText.trim() ? mapCsvToProductRows(csvRawText) : []),
    [csvRawText]
  );
  const validCsvRows = useMemo(() => parsedCsvRows.filter((r) => !r.error), [parsedCsvRows]);

  const handleExportCsv = () => {
    const headers = [
      'title',
      'category',
      'variantTitle',
      'sku',
      'barcode',
      'unit',
      'supplier',
      'batchNo',
      'priceMmk',
      'costMmk',
      'inventoryQty',
      'lowStockThreshold',
      'expiryDate',
      'taxExempt',
      'description',
    ];
    const esc = (val: string | number | boolean | undefined) => {
      const s = String(val ?? '');
      return s.includes(',') || s.includes('"') || s.includes('\n')
        ? `"${s.replace(/"/g, '""')}"`
        : s;
    };
    const rows = filtered.flatMap((p) =>
      p.variants.map((v) =>
        [
          p.title,
          p.category,
          v.title,
          v.sku,
          v.barcode,
          p.unit || 'pcs',
          p.supplier || '',
          p.batchNo || '',
          v.priceMmk,
          canViewCost ? v.costMmk : '',
          v.inventoryQty,
          v.lowStockThreshold,
          p.expiryDate || '',
          Boolean(p.taxExempt),
          p.description || '',
        ].map(esc)
      )
    );
    const csv = '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${tenant.name.toLowerCase().replace(/\s+/g, '-')}-catalog.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadSampleCsv = () => {
    const sample = generateSampleCsv(tenant.businessMode);
    const blob = new Blob([sample], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Akt_MM-sample-${tenant.businessMode}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCsvFileName(file.name);
    setImportResult(null);
    setImportError(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCsvRawText(reader.result);
      }
    };
    reader.readAsText(file);
  };

  const handleRunCsvImport = async () => {
    if (validCsvRows.length === 0) {
      setImportError('No valid product rows found to import.');
      return;
    }
    setImporting(true);
    setImportError(null);
    setImportResult(null);
    try {
      const res = await onBulkImportProducts({
        tenantId: tenant.id,
        upsertBySku: false,
        importMode,
        rows: validCsvRows.map((r) => ({
          title: r.title,
          category: r.category,
          variantTitle: r.variantTitle,
          sku: r.sku || undefined,
          barcode: r.barcode || undefined,
          unit: r.unit || 'pcs',
          supplier: r.supplier || undefined,
          batchNo: r.batchNo || undefined,
          description: r.description || undefined,
          taxExempt: r.taxExempt,
          priceMmk: r.priceMmk,
          costMmk: r.costMmk,
          inventoryQty: r.inventoryQty,
          lowStockThreshold: r.lowStockThreshold,
          expiryDate: r.expiryDate || undefined,
        })),
      });
      setImportResult(res);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to import CSV rows.');
    } finally {
      setImporting(false);
    }
  };

  const openEditModal = (product: Product) => {
    setEditingProduct(product);
    setEditTitle(product.title);
    setEditCategory(product.category);
    setEditUnit(product.unit || 'pcs');
    setEditSupplier(product.supplier || '');
    setEditBatchNo(product.batchNo || '');
    setEditDescription(product.description || '');
    setEditTaxExempt(Boolean(product.taxExempt));
    setEditExpiry(product.expiryDate || '');
    setEditVariants(product.variants.map((v) => ({ ...v, options: { ...v.options } })));
    setEditError(null);
  };

  const openLedgerModal = (product: Product, variant: ProductVariant) => {
    setLedgerProductId(product.id);
    setLedgerVariantId(variant.id);
    setLedgerType('purchase_in');
    setLedgerQty('10');
    setLedgerCost(String(variant.costMmk));
    setLedgerRef('');
    setLedgerNote('');
    setLedgerErr(null);
  };

  const handleQuickStockAdjustment = async (productId: string, variantId: string, delta: number) => {
    setApprovalNotice(null);
    await onAdjustStock(productId, variantId, delta);
    setApprovalNotice(`Stock adjustment request submitted (${delta > 0 ? '+' : ''}${delta}). Stock has not changed yet.`);
  };

  const handlePostLedgerEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ledgerProduct || !ledgerActiveVariant) return;
    const rawQty = Math.round(Number(ledgerQty) || 0);
    if (rawQty === 0) {
      setLedgerErr('Enter a non-zero quantity.');
      return;
    }
    const qtyDelta =
      ledgerType === 'purchase_in' || ledgerType === 'opening_stock'
        ? Math.abs(rawQty)
        : ledgerType === 'damage_out'
        ? -Math.abs(rawQty)
        : rawQty;

    setLedgerBusy(true);
    setLedgerErr(null);
    try {
      setApprovalNotice(null);
      await onCreateItemLedger(ledgerProduct.id, {
        variantId: ledgerActiveVariant.id,
        type: ledgerType,
        qtyDelta,
        unitCostMmk:
          (ledgerType === 'purchase_in' || ledgerType === 'opening_stock') &&
          ledgerCost !== ''
            ? Math.max(0, Math.round(Number(ledgerCost) || 0))
            : undefined,
        referenceId: ledgerRef.trim() || undefined,
        note: ledgerNote.trim() || `Manual ${ledgerType.replace('_', ' ')}`,
      });
      setApprovalNotice('Stock ledger entry submitted for Checker approval. Stock has not changed yet.');
      setLedgerQty('1');
      setLedgerRef('');
      setLedgerNote('');
    } catch (err) {
      setLedgerErr(err instanceof Error ? err.message : 'Unable to post ledger entry.');
    } finally {
      setLedgerBusy(false);
    }
  };

  const handleExportItemLedgerCsv = () => {
    if (!ledgerProduct || !ledgerActiveVariant) return;
    const esc = (v: string | number | undefined) => {
      const s = String(v ?? '');
      return s.includes(',') || s.includes('"') || s.includes('\n')
        ? `"${s.replace(/"/g, '""')}"`
        : s;
    };
    const headers = [
      'Date',
      'Product',
      'Variant',
      'SKU',
      'Type',
      'In Qty',
      'Out Qty',
      'Balance After',
      'Reference',
      'Staff',
      'Note',
    ];
    const rows = variantLedgerRows.map((r) => [
      r.createdAt,
      r.productTitle,
      r.variantTitle,
      r.sku,
      r.type,
      r.qtyDelta > 0 ? r.qtyDelta : 0,
      r.qtyDelta < 0 ? Math.abs(r.qtyDelta) : 0,
      r.balanceAfter,
      r.referenceId || '',
      r.actorName,
      r.note,
    ]);
    const csv = '\uFEFF' + [headers.join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${ledgerActiveVariant.sku.toLowerCase()}-stock-ledger.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSaving(true);
    try {
      let matrixVariants: Array<Partial<ProductVariant>> | undefined;
      if (tenant.businessMode === 'fashion' && useMatrixBuilder) {
        const sizes = fashionSizesCsv
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const colors = fashionColorsCsv
          .split(',')
          .map((c) => c.trim())
          .filter(Boolean);
        const combos: Array<Partial<ProductVariant>> = [];
        const baseP = Number(priceMmk) || 25000;
        const baseC = Number(costMmk) || 14000;
        const baseQ = Number(inventoryQty) || 5;
        const baseLow = Number(lowThreshold) || 3;
        for (const s of sizes.length ? sizes : ['Free']) {
          for (const c of colors.length ? colors : ['Default']) {
            combos.push({
              title: `${s} / ${c}`,
              priceMmk: baseP,
              costMmk: baseC,
              inventoryQty: baseQ,
              lowStockThreshold: baseLow,
              options: { Size: s, Color: c },
            });
          }
        }
        matrixVariants = combos;
      }

      setApprovalNotice(null);
      await onCreateProduct({
        tenantId: tenant.id,
        title,
        category,
        unit,
        supplier: supplier.trim() || undefined,
        batchNo: batchNo.trim() || undefined,
        description: description.trim() || undefined,
        taxExempt,
        sku,
        barcode,
        variantTitle,
        priceMmk: Number(priceMmk),
        costMmk: Number(costMmk),
        inventoryQty: Number(inventoryQty),
        lowStockThreshold: Number(lowThreshold) || 5,
        expiryDate: expiryDate || undefined,
        variants: matrixVariants,
      });
      setTitle('');
      setSku('');
      setBarcode('');
      setSupplier('');
      setBatchNo('');
      setDescription('');
      setExpiryDate('');
      setTaxExempt(false);
      setApprovalNotice('Product creation submitted for Checker approval. Product data has not changed yet.');
      setShowAddModal(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to create product.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProduct) return;
    if (!window.confirm(`Submit changes to ${editingProduct.title} for Checker approval? Product data will not change until the Checker approves.`)) return;
    setEditError(null);
    setSaving(true);
    try {
      setApprovalNotice(null);
      await onUpdateProduct(editingProduct.id, {
        title: editTitle,
        category: editCategory,
        unit: editUnit || 'pcs',
        supplier: editSupplier.trim() || null,
        batchNo: editBatchNo.trim() || null,
        description: editDescription.trim() || null,
        taxExempt: editTaxExempt,
        expiryDate: editExpiry || null,
        variants: editVariants,
      });
      setApprovalNotice('Product changes submitted for Checker approval. Product data has not changed yet.');
      setEditingProduct(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Failed to update product.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <BulkPricingPanel
        tenantId={tenant.id}
        products={products}
        canSubmit={canManageCatalog}
        canViewCost={canViewCost}
        onSubmit={onSubmitBulkPricing}
      />
      <PricingRulesPanel
        tenantId={tenant.id}
        products={products}
        customers={customers}
        rules={pricingRules}
        canSubmit={canManageCatalog}
        onSubmit={onSubmitPricingRule}
      />
      {approvalNotice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          {approvalNotice}
        </div>
      )}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">{copy.catalogTitle}</h2>
          <p className="text-xs text-slate-500">
            Stock Location <span className="font-medium text-slate-700">{locations.find((location) => location.id === tenant.stockLocationId)?.name || 'Location unavailable'}</span> · Plan Quota{' '}
            <span className="font-mono tabular-nums">
              {products.length}/{maxProducts}
            </span>{' '}
            products ({usagePct}%)
            {expiringCount > 0 && (
              <span className="text-amber-700 font-medium">
                {' '}
                · {expiringCount} expiring/expired
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canManageCatalog && (
            <button type="button" disabled={tenant.status === 'suspended'} onClick={() => setShowInventoryInModal(true)} className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 whitespace-nowrap">
              <Plus className="h-3.5 w-3.5" />
              <span>Existing Product · New Batch</span>
            </button>
          )}
          {canManageCatalog && (
            <button
              type="button"
              disabled={tenant.status === 'suspended'}
              onClick={() => {
                setImportResult(null);
                setImportError(null);
                setShowCsvModal(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{copy.importCsv}</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            <span>{copy.exportCsv}</span>
          </button>

          {canManageCatalog && (
            <button
              type="button"
              disabled={tenant.status === 'suspended'}
              onClick={() => setShowAddModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:bg-slate-300 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{copy.addProduct}</span>
            </button>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-col gap-3 border-b border-slate-200 p-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search title, SKU, barcode, supplier..."
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
              />
            </div>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 focus:border-blue-600 focus:outline-none"
            >
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat === 'ALL' ? 'All Categories' : cat}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
            {(
              [
                { id: 'all', label: 'All Stock' },
                { id: 'low', label: 'Low Stock' },
                { id: 'out', label: 'Out of Stock' },
                {
                  id: 'expiring',
                  label: expiringCount > 0 ? `${copy.expiringSoon} (${expiringCount})` : copy.expiringSoon,
                },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setStockFilter(f.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                  stockFilter === f.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
              <tr>
                <th className="px-4 py-3">Product &amp; Variant</th>
                <th className="px-4 py-3">SKU / Barcode</th>
                <th className="px-4 py-3">Category &amp; Expiry</th>
                {canViewCost && <th className="px-4 py-3 text-right">Cost</th>}
                <th className="px-4 py-3 text-right">Retail Price</th>
                <th className="px-4 py-3">Stock State</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                    No products match the active search or stock filters.
                  </td>
                </tr>
              ) : (
                filtered.flatMap((product) =>
                  product.variants.map((variant, vIdx) => {
                    const isOut = variant.inventoryQty <= 0;
                    const isLow =
                      variant.inventoryQty > 0 && variant.inventoryQty <= variant.lowStockThreshold;
                    const expDays = product.expiryDate ? daysUntil(product.expiryDate) : null;

                    return (
                      <tr key={variant.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">{product.title}</div>
                          <div className="text-[11px] text-slate-500">
                            {variant.title}
                            {product.unit ? ` · ${product.unit}` : ''}
                            {product.supplier ? ` · ${product.supplier}` : ''}
                            {product.batchNo ? ` · Lot ${product.batchNo}` : ''}
                            {product.taxExempt ? ' · Tax Exempt' : ''}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-slate-600">
                          <div>{variant.sku}</div>
                          <div className="text-slate-400">{variant.barcode}</div>
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          <div>{product.category}</div>
                          {product.expiryDate && expDays !== null && (
                            <div
                              className={`text-[11px] font-medium tabular-nums ${
                                expDays < 0
                                  ? 'text-red-600'
                                  : expDays <= 30
                                  ? 'text-amber-700'
                                  : 'text-slate-400'
                              }`}
                            >
                              {expDays < 0
                                ? `Expired (${product.expiryDate})`
                                : expDays <= 30
                                ? `Exp in ${expDays}d (${product.expiryDate})`
                                : `Exp ${product.expiryDate}`}
                            </div>
                          )}
                        </td>
                        {canViewCost && (
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-500">
                            {formatMmk(variant.costMmk)}
                          </td>
                        )}
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                          {formatMmk(variant.priceMmk)}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`font-medium tabular-nums ${
                              isOut
                                ? 'text-red-600'
                                : isLow
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                            }`}
                          >
                            {variant.inventoryQty} {product.unit || 'pcs'} ·{' '}
                            {isOut ? 'Out' : isLow ? 'Low' : 'Healthy'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openLedgerModal(product, variant)}
                              className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100 whitespace-nowrap"
                            >
                              <BookOpen className="h-3 w-3" />
                              <span>{copy.itemLedgerBtn}</span>
                            </button>
                            {canManageCatalog && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleQuickStockAdjustment(product.id, variant.id, -1)}
                                  className="flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-600 hover:bg-slate-100"
                                  aria-label="Decrease stock"
                                >
                                  <Minus className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleQuickStockAdjustment(product.id, variant.id, 5)}
                                  className="rounded border border-slate-200 px-2 py-1 font-mono text-[11px] text-slate-700 hover:bg-slate-100"
                                >
                                  +5
                                </button>
                                {vIdx === 0 && (
                                  <button
                                    type="button"
                                    onClick={() => openEditModal(product)}
                                    className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                                  >
                                    <Edit3 className="h-3 w-3" />
                                    <span>{copy.editProduct}</span>
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add Product Modal */}
      {showAddModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-2xl rounded-xl border border-slate-200 bg-white p-5 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Add Product to {tenant.name}</h3>
                <p className="text-[11px] text-slate-500">
                  Single item entry · or{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setShowAddModal(false);
                      setShowCsvModal(true);
                    }}
                    className="font-semibold text-blue-700 hover:underline"
                  >
                    Import multiple items via CSV
                  </button>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="mb-1 block font-medium text-slate-700">Product Title</label>
                  <input
                    required
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. Organic Green Tea 500ml"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Category</label>
                  <input
                    required
                    type="text"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Unit (UOM)</label>
                  <select
                    value={unit}
                    onChange={(e) => setUnit(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  >
                    {UNIT_OPTIONS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>

                {tenant.businessMode === 'fashion' ? (
                  <div className="sm:col-span-2 flex items-center pt-1">
                    <label className="flex items-center gap-2 font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={useMatrixBuilder}
                        onChange={(e) => setUseMatrixBuilder(e.target.checked)}
                        className="h-4 w-4 rounded border-slate-300 text-blue-700"
                      />
                      <span>Generate Size × Color Matrix</span>
                    </label>
                  </div>
                ) : (
                  <div className="sm:col-span-2">
                    <label className="mb-1 block font-medium text-slate-700">Variant Title</label>
                    <input
                      type="text"
                      value={variantTitle}
                      onChange={(e) => setVariantTitle(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                )}

                {tenant.businessMode === 'fashion' && useMatrixBuilder ? (
                  <>
                    <div>
                      <label className="mb-1 block font-medium text-slate-700">Sizes (comma separated)</label>
                      <input
                        type="text"
                        value={fashionSizesCsv}
                        onChange={(e) => setFashionSizesCsv(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-medium text-slate-700">Colors (comma separated)</label>
                      <input
                        type="text"
                        value={fashionColorsCsv}
                        onChange={(e) => setFashionColorsCsv(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900"
                      />
                    </div>
                  </>
                ) : (
                  <>
                    {tenant.businessMode === 'fashion' && (
                      <div className="sm:col-span-2">
                        <label className="mb-1 block font-medium text-slate-700">Variant Title (e.g. M / Sage)</label>
                        <input
                          type="text"
                          value={variantTitle}
                          onChange={(e) => setVariantTitle(e.target.value)}
                          className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900"
                        />
                      </div>
                    )}
                    <div>
                      <label className="mb-1 block font-medium text-slate-700">SKU (Optional)</label>
                      <input
                        type="text"
                        value={sku}
                        onChange={(e) => setSku(e.target.value)}
                        placeholder="Auto-generated if empty"
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-medium text-slate-700">Barcode (Optional)</label>
                      <input
                        type="text"
                        value={barcode}
                        onChange={(e) => setBarcode(e.target.value)}
                        placeholder="Auto-generated if empty"
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                  </>
                )}

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Retail Price (MMK)</label>
                  <input
                    required
                    type="number"
                    min={100}
                    value={priceMmk}
                    onChange={(e) => setPriceMmk(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Cost Price (MMK)</label>
                  <input
                    type="number"
                    min={0}
                    value={costMmk}
                    onChange={(e) => setCostMmk(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Initial Stock Qty</label>
                  <input
                    required
                    type="number"
                    min={0}
                    value={inventoryQty}
                    onChange={(e) => setInventoryQty(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Low Stock Alert At</label>
                  <input
                    type="number"
                    min={1}
                    value={lowThreshold}
                    onChange={(e) => setLowThreshold(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono tabular-nums text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Expiry Date (Optional)</label>
                  <input
                    type="date"
                    value={expiryDate}
                    onChange={(e) => setExpiryDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Batch / Lot No. (Optional)</label>
                  <input
                    type="text"
                    value={batchNo}
                    onChange={(e) => setBatchNo(e.target.value)}
                    placeholder="e.g. LOT-2612"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Supplier / Brand (Optional)</label>
                  <input
                    type="text"
                    value={supplier}
                    onChange={(e) => setSupplier(e.target.value)}
                    placeholder="e.g. Shan Orchard / City Wholesale"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div className="flex items-end pb-2">
                  <label className="flex items-center gap-2 font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={taxExempt}
                      onChange={(e) => setTaxExempt(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    <span>Tax Exempt Item (0% Tax at POS)</span>
                  </label>
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1 block font-medium text-slate-700">
                    Description / Storage / Prep Note (Optional)
                  </label>
                  <input
                    type="text"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="e.g. Keep refrigerated 2-4C, contains dairy"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              </div>

              {errorMsg && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                  {errorMsg}
                </div>
              )}

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white hover:bg-blue-800 disabled:bg-slate-300"
                >
                  {saving ? 'Saving...' : 'Create Product'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showInventoryInModal && (
        <InventoryInModal tenant={tenant} products={products} inventoryBatches={inventoryBatches} onClose={() => setShowInventoryInModal(false)} onSubmit={onBulkImportProducts} onSubmitted={setApprovalNotice} />
      )}

      {/* Bulk CSV Import Modal */}
      {showCsvModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-4xl rounded-xl border border-slate-200 bg-white p-5 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="h-4 w-4 text-blue-700" />
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Bulk Import Products via CSV · {tenant.name}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Import products, variants, expiry dates, suppliers, batch numbers, and stock quantities from Excel/CSV
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCsvModal(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4 text-xs">
              <div className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <div className="font-semibold text-slate-900">1. Upload .CSV file or download sample template</div>
                  <div className="text-[11px] text-slate-500">
                    Supported columns: title, category, variantTitle, sku, barcode, unit, supplier, batchNo, priceMmk, costMmk, inventoryQty, lowStockThreshold, expiryDate, taxExempt, description
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleDownloadSampleCsv}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>{copy.downloadSampleCsv}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>{csvFileName ? csvFileName : 'Choose CSV File'}</span>
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                </div>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="font-medium text-slate-700">2. Or paste CSV rows directly</label>
                  <button
                    type="button"
                    onClick={() => {
                      setCsvRawText(generateSampleCsv(tenant.businessMode));
                      setCsvFileName(`sample-${tenant.businessMode}.csv`);
                      setImportResult(null);
                      setImportError(null);
                    }}
                    className="text-[11px] font-medium text-blue-700 hover:underline"
                  >
                    Load sample rows into editor
                  </button>
                </div>
                <textarea
                  rows={5}
                  value={csvRawText}
                  onChange={(e) => {
                    setCsvRawText(e.target.value);
                    setImportResult(null);
                  }}
                  placeholder="title,category,variantTitle,sku,barcode,unit,supplier,batchNo,priceMmk,costMmk,inventoryQty,lowStockThreshold,expiryDate&#10;Organic Green Tea,Beverages,500ml,MGL-01,8851234,bottle,Shwe Leaf,B01,2500,1500,40,10,2027-06-30"
                  className="w-full rounded-lg border border-slate-200 bg-white p-3 font-mono text-[11px] text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-3 text-[11px] text-blue-950 space-y-2">
                <div className="font-semibold">Import behavior</div>
                <label className="flex items-start gap-2">
                  <input type="radio" name="csv-import-mode" checked={importMode === 'create_new'} onChange={() => setImportMode('create_new')} className="mt-0.5" />
                  <span><strong>New products only</strong> — duplicate SKU/barcode is blocked. Existing stock is never changed.</span>
                </label>
                <label className="flex items-start gap-2">
                  <input type="radio" name="csv-import-mode" checked={importMode === 'restock_existing'} onChange={() => setImportMode('restock_existing')} className="mt-0.5" />
                  <span><strong>Restock existing only</strong> — match by SKU or barcode and add the CSV quantity to current stock. Unknown items are rejected.</span>
                </label>
                <label className="flex items-start gap-2">
                  <input type="radio" name="csv-import-mode" checked={importMode === 'restock_or_create'} onChange={() => setImportMode('restock_or_create')} className="mt-0.5" />
                  <span><strong>Restock matches + create new unmatched</strong> — matched items receive additive stock; unmatched rows create new products after identity checks.</span>
                </label>
                <p className="text-[10px] text-blue-800">If SKU and barcode point to different items, or product/variant/unit details differ, the row is blocked for manual review. Restock never overwrites the existing selling price or stock balance.</p>
              </div>

              {parsedCsvRows.length > 0 && (
                <div className="rounded-lg border border-slate-200">
                  <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-2 text-[11px]">
                    <span className="font-semibold text-slate-900">
                      Preview ({validCsvRows.length} valid / {parsedCsvRows.length} total rows)
                    </span>
                    {parsedCsvRows.length > 50 && (
                      <span className="text-slate-500">Showing first 50 rows</span>
                    )}
                  </div>
                  <div className="max-h-56 overflow-auto">
                    <table className="w-full text-left text-[11px]">
                      <thead className="border-b border-slate-200 bg-white text-slate-500 sticky top-0">
                        <tr>
                          <th className="px-3 py-2">Row</th>
                          <th className="px-3 py-2">Title &amp; Variant</th>
                          <th className="px-3 py-2">Category</th>
                          <th className="px-3 py-2">SKU</th>
                          <th className="px-3 py-2 text-right">Price</th>
                          <th className="px-3 py-2 text-right">Stock</th>
                          <th className="px-3 py-2">Expiry</th>
                          <th className="px-3 py-2">Check</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {parsedCsvRows.slice(0, 50).map((row) => (
                          <tr key={row.rowNumber} className={row.error ? 'bg-red-50/60' : ''}>
                            <td className="px-3 py-1.5 font-mono text-slate-400">#{row.rowNumber}</td>
                            <td className="px-3 py-1.5">
                              <span className="font-medium text-slate-900">{row.title || '—'}</span>
                              <span className="text-slate-500">
                                {' '}
                                · {row.variantTitle} ({row.unit})
                              </span>
                            </td>
                            <td className="px-3 py-1.5 text-slate-600">{row.category}</td>
                            <td className="px-3 py-1.5 font-mono text-slate-600">{row.sku || 'Auto'}</td>
                            <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                              {formatMmk(row.priceMmk)}
                            </td>
                            <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                              {row.inventoryQty}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-slate-600">
                              {row.expiryDate || '—'}
                            </td>
                            <td className="px-3 py-1.5">
                              {row.error ? (
                                <span className="inline-flex items-center gap-1 text-red-600 font-medium">
                                  <AlertTriangle className="h-3 w-3" />
                                  {row.error}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                                  <CheckCircle2 className="h-3 w-3" />
                                  Ready
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {importError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                  {importError}
                </div>
              )}

              {importResult && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-emerald-900 space-y-1">
                  <div className="font-semibold">
                    {importResult.approvalRequestId
                      ? `Approval request submitted: ${importResult.approvalRequestId}. No products or stock have changed yet.`
                      : `Import Complete: ${importResult.createdProducts} products created (${importResult.createdVariants} variants)${importResult.skippedRows > 0 ? `, ${importResult.skippedRows} skipped` : ''}.`}
                  </div>
                  {importResult.errors.length > 0 && (
                    <div className="text-[11px] text-amber-800">
                      {importResult.errors.slice(0, 3).join(' · ')}
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setShowCsvModal(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={importing || validCsvRows.length === 0}
                  onClick={handleRunCsvImport}
                  className="rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white hover:bg-blue-800 disabled:bg-slate-300"
                >
                  {importing ? 'Importing...' : `Import ${validCsvRows.length} Valid Rows`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Edit Product & Variants Modal */}
      {editingProduct && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-2xl rounded-xl border border-slate-200 bg-white p-5 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">
                Edit Product · {editingProduct.title}
              </h3>
              <button
                type="button"
                onClick={() => setEditingProduct(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="mt-4 space-y-4 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="mb-1 block font-medium text-slate-700">Product Title</label>
                  <input
                    required
                    type="text"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Category</label>
                  <input
                    required
                    type="text"
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Unit</label>
                  <select
                    value={editUnit}
                    onChange={(e) => setEditUnit(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-900"
                  >
                    {UNIT_OPTIONS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Expiry Date</label>
                  <input
                    type="date"
                    value={editExpiry}
                    onChange={(e) => setEditExpiry(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Batch / Lot No.</label>
                  <input
                    type="text"
                    value={editBatchNo}
                    onChange={(e) => setEditBatchNo(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-slate-900"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-medium text-slate-700">Supplier / Brand</label>
                  <input
                    type="text"
                    value={editSupplier}
                    onChange={(e) => setEditSupplier(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1 block font-medium text-slate-700">Description / Note</label>
                  <input
                    type="text"
                    value={editDescription}
                    onChange={(e) => setEditDescription(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900"
                  />
                </div>

                <div className="sm:col-span-3">
                  <label className="flex items-center gap-2 font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editTaxExempt}
                      onChange={(e) => setEditTaxExempt(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    <span>Tax Exempt Item (0% Tax at POS)</span>
                  </label>
                </div>
              </div>

              <div className="space-y-2 border-t border-slate-200 pt-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900">Variants ({editVariants.length})</span>
                  <button
                    type="button"
                    onClick={() =>
                      setEditVariants((prev) => [
                        ...prev,
                        {
                          id: `var_${Date.now()}`,
                          title: 'New Variant',
                          sku: `SKU-${Date.now().toString().slice(-4)}`,
                          barcode: `${Math.floor(8850000 + Math.random() * 999999)}`,
                          priceMmk: prev[0]?.priceMmk || 5000,
                          costMmk: prev[0]?.costMmk || 3000,
                          inventoryQty: 10,
                          lowStockThreshold: 5,
                          options: { Variant: 'New' },
                        },
                      ])
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Plus className="h-3 w-3" />
                    <span>Add Variant</span>
                  </button>
                </div>

                <div className="space-y-2.5">
                  {editVariants.map((v, idx) => (
                    <div
                      key={v.id}
                      className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-6"
                    >
                      <div className="col-span-2">
                        <label className="mb-0.5 block text-[11px] text-slate-500">Variant Name</label>
                        <input
                          required
                          type="text"
                          value={v.title}
                          onChange={(e) =>
                            setEditVariants((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, title: e.target.value } : item))
                            )
                          }
                          className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-0.5 block text-[11px] text-slate-500">Price (MMK)</label>
                        <input
                          required
                          type="number"
                          min={100}
                          value={v.priceMmk}
                          onChange={(e) =>
                            setEditVariants((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, priceMmk: Number(e.target.value) } : item
                              )
                            )
                          }
                          className="w-full rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-0.5 block text-[11px] text-slate-500">Cost (MMK)</label>
                        <input
                          type="number"
                          min={0}
                          value={v.costMmk}
                          onChange={(e) =>
                            setEditVariants((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, costMmk: Number(e.target.value) } : item
                              )
                            )
                          }
                          className="w-full rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-0.5 block text-[11px] text-slate-500">Stock Qty</label>
                        <input
                          type="number"
                          min={0}
                          value={v.inventoryQty}
                          onChange={(e) =>
                            setEditVariants((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, inventoryQty: Number(e.target.value) } : item
                              )
                            )
                          }
                          className="w-full rounded border border-slate-200 bg-white px-2 py-1 font-mono text-xs"
                        />
                      </div>
                      <div className="flex items-end justify-end">
                        {editVariants.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              setEditVariants((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="rounded border border-slate-200 bg-white p-1.5 text-slate-500 hover:text-red-600"
                            aria-label="Remove variant"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {editError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                  {editError}
                </div>
              )}

              <div className="flex items-center justify-between border-t border-slate-200 pt-3">
                <button
                  type="button"
                  disabled={saving}
                  onClick={async () => {
                    if (!window.confirm(`Submit ${editingProduct.title} for deletion? A Checker must approve this request before product data changes.`)) return;
                    setSaving(true);
                    try {
                      setApprovalNotice(null);
                      await onDeleteProduct(editingProduct.id);
                      setApprovalNotice('Product deletion submitted for Checker approval. Product data has not changed yet.');
                      setEditingProduct(null);
                    } finally {
                      setSaving(false);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-3 py-2 font-medium text-red-700 hover:bg-red-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete Product</span>
                </button>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingProduct(null)}
                    className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white hover:bg-slate-800"
                  >
                    {saving ? 'Saving...' : 'Save Changes'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Per-Item Stock Card & Ledger Modal */}
      {ledgerProduct && ledgerActiveVariant && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-5xl rounded-xl border border-slate-200 bg-white p-5 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex flex-col gap-3 border-b border-slate-200 pb-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Item Stock Card &amp; Ledger · {ledgerProduct.title}
                </h3>
                <p className="text-[11px] text-slate-500">
                  SKU <span className="font-mono">{ledgerActiveVariant.sku}</span> · Category{' '}
                  {ledgerProduct.category} · Unit {ledgerProduct.unit || 'pcs'}
                  {ledgerProduct.supplier ? ` · Supplier ${ledgerProduct.supplier}` : ''}
                  {ledgerProduct.expiryDate ? ` · Exp ${ledgerProduct.expiryDate}` : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportItemLedgerCsv}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Export CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Printer className="h-3.5 w-3.5" />
                  <span>Print Stock Card</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLedgerProductId(null)}
                  className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {ledgerProduct.variants.length > 1 && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                {ledgerProduct.variants.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => {
                      setLedgerVariantId(v.id);
                      setLedgerCost(String(v.costMmk));
                    }}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                      v.id === ledgerActiveVariant.id
                        ? 'border-blue-600 bg-blue-50 text-blue-800'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {v.title} ({v.inventoryQty})
                  </button>
                ))}
              </div>
            )}

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5 text-xs">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] text-slate-500">Opening &amp; Stock-In</div>
                <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-emerald-700">
                  +{ledgerStats.totalIn}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] text-slate-500">Sold via POS</div>
                <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-slate-900">
                  -{ledgerStats.totalSold}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] text-slate-500">Refund Restocked</div>
                <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-blue-700">
                  +{ledgerStats.totalReturned}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] text-slate-500">Damage / Adj</div>
                <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-amber-700">
                  {ledgerStats.totalDamageAdj >= 0 ? '+' : ''}
                  {ledgerStats.totalDamageAdj}
                </div>
              </div>
              <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-3">
                <div className="text-[11px] text-blue-700 font-medium">Current On-Hand</div>
                <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-blue-950">
                  {ledgerActiveVariant.inventoryQty} {ledgerProduct.unit || 'pcs'}
                </div>
                {canViewCost && (
                  <div className="text-[10px] text-blue-700 font-mono">
                    Val {formatMmk(ledgerActiveVariant.inventoryQty * ledgerActiveVariant.costMmk)}
                  </div>
                )}
              </div>
            </div>

            {canManageCatalog && tenant.status !== 'suspended' && (
              <form
                onSubmit={handlePostLedgerEntry}
                className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs space-y-2.5"
              >
                <div className="font-semibold text-slate-900">Post Stock Ledger Entry</div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                  <div className="sm:col-span-3">
                    <label className="mb-1 block text-[11px] text-slate-600">Movement Type</label>
                    <select
                      value={ledgerType}
                      onChange={(e) =>
                        setLedgerType(
                          e.target.value as
                            | 'purchase_in'
                            | 'damage_out'
                            | 'adjustment'
                            | 'opening_stock'
                        )
                      }
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <option value="purchase_in">Purchase / Stock-In (+)</option>
                      <option value="damage_out">Damage / Expired Out (-)</option>
                      <option value="adjustment">Count Adjustment (+/-)</option>
                      <option value="opening_stock">Opening Stock (+)</option>
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-[11px] text-slate-600">
                      {ledgerType === 'adjustment' ? 'Qty (+/-)' : 'Quantity'}
                    </label>
                    <input
                      required
                      type="number"
                      min={ledgerType === 'adjustment' ? undefined : 1}
                      value={ledgerQty}
                      onChange={(e) => setLedgerQty(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums"
                    />
                  </div>
                  {(ledgerType === 'purchase_in' || ledgerType === 'opening_stock') && canViewCost && (
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-[11px] text-slate-600">Unit Cost (MMK)</label>
                      <input
                        type="number"
                        min={0}
                        value={ledgerCost}
                        onChange={(e) => setLedgerCost(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums"
                      />
                    </div>
                  )}
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-[11px] text-slate-600">Invoice / Ref</label>
                    <input
                      type="text"
                      value={ledgerRef}
                      onChange={(e) => setLedgerRef(e.target.value)}
                      placeholder="PO-001"
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs"
                    />
                  </div>
                  <div
                    className={
                      (ledgerType === 'purchase_in' || ledgerType === 'opening_stock') &&
                      canViewCost
                        ? 'sm:col-span-3'
                        : 'sm:col-span-5'
                    }
                  >
                    <label className="mb-1 block text-[11px] text-slate-600">Note / Reason</label>
                    <div className="flex gap-1.5">
                      <input
                        required
                        type="text"
                        value={ledgerNote}
                        onChange={(e) => setLedgerNote(e.target.value)}
                        placeholder="Supplier restock, broken bottle..."
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                      />
                      <button
                        type="submit"
                        disabled={ledgerBusy}
                        className="shrink-0 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:bg-slate-300 whitespace-nowrap"
                      >
                        {ledgerBusy ? 'Saving...' : 'Post'}
                      </button>
                    </div>
                  </div>
                </div>
                {ledgerErr && <div className="text-[11px] text-red-600">{ledgerErr}</div>}
              </form>
            )}

            <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <tr>
                    <th className="px-3 py-2.5">Date &amp; Time</th>
                    <th className="px-3 py-2.5">Type</th>
                    <th className="px-3 py-2.5">Reference</th>
                    <th className="px-3 py-2.5 text-right">In (+)</th>
                    <th className="px-3 py-2.5 text-right">Out (-)</th>
                    <th className="px-3 py-2.5 text-right">Balance After</th>
                    <th className="px-3 py-2.5">Staff &amp; Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {variantLedgerRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-8 text-center text-slate-500">
                        No stock movements logged for this SKU yet.
                      </td>
                    </tr>
                  ) : (
                    variantLedgerRows.map((entry) => {
                      const typeLabelMap: Record<string, { label: string; cls: string }> = {
                        opening_stock: { label: 'Opening Stock', cls: 'text-slate-700' },
                        purchase_in: { label: 'Purchase In', cls: 'text-emerald-700' },
                        sale: { label: 'POS Sale', cls: 'text-slate-900' },
                        return_restock: { label: 'Return Restock', cls: 'text-blue-700' },
                        damage_out: { label: 'Damage / Loss', cls: 'text-red-600' },
                        adjustment: { label: 'Adjustment', cls: 'text-amber-700' },
                        csv_import: { label: 'CSV Import', cls: 'text-indigo-700' },
                      };
                      const meta = typeLabelMap[entry.type] || {
                        label: entry.type,
                        cls: 'text-slate-700',
                      };
                      return (
                        <tr key={entry.id} className="hover:bg-slate-50/70">
                          <td className="px-3 py-2.5 text-slate-600 whitespace-nowrap">
                            {formatShortDate(entry.createdAt)} · {formatTimeShort(entry.createdAt)}
                          </td>
                          <td className={`px-3 py-2.5 font-semibold ${meta.cls}`}>{meta.label}</td>
                          <td className="px-3 py-2.5 font-mono text-[11px] text-slate-600">
                            {entry.referenceId ? <><span className="font-sans text-[10px] text-slate-400">Reference No. </span>{entry.referenceId}</> : '—'}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-emerald-700">
                            {entry.qtyDelta > 0 ? `+${entry.qtyDelta}` : '—'}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-red-600">
                            {entry.qtyDelta < 0 ? Math.abs(entry.qtyDelta) : '—'}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums text-slate-900">
                            {entry.balanceAfter}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="text-slate-800">{entry.note}</div>
                            <div className="text-[11px] text-slate-400">By {entry.actorName}</div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
