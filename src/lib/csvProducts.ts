import type { BusinessMode } from '../types/pos';

export interface ParsedCsvProductRow {
  rowNumber: number;
  title: string;
  category: string;
  variantTitle: string;
  sku: string;
  barcode: string;
  unit: string;
  supplier: string;
  batchNo: string;
  description: string;
  taxExempt: boolean;
  priceMmk: number;
  costMmk: number;
  inventoryQty: number;
  lowStockThreshold: number;
  expiryDate: string;
  error?: string;
}

export function parseCsvText(raw: string): string[][] {
  const text = raw.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentCell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentCell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentCell.trim());
      currentCell = '';
    } else if (ch === '\r' && next === '\n') {
      currentRow.push(currentCell.trim());
      if (currentRow.some((c) => c !== '')) rows.push(currentRow);
      currentRow = [];
      currentCell = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentCell.trim());
      if (currentRow.some((c) => c !== '')) rows.push(currentRow);
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  currentRow.push(currentCell.trim());
  if (currentRow.some((c) => c !== '')) rows.push(currentRow);

  return rows;
}

function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const HEADER_ALIASES: Record<string, keyof ParsedCsvProductRow> = {
  title: 'title',
  product: 'title',
  producttitle: 'title',
  productname: 'title',
  name: 'title',
  category: 'category',
  cat: 'category',
  variant: 'variantTitle',
  varianttitle: 'variantTitle',
  variantname: 'variantTitle',
  sku: 'sku',
  barcode: 'barcode',
  ean: 'barcode',
  unit: 'unit',
  uom: 'unit',
  supplier: 'supplier',
  brand: 'supplier',
  vendor: 'supplier',
  batch: 'batchNo',
  batchno: 'batchNo',
  lot: 'batchNo',
  lotno: 'batchNo',
  description: 'description',
  note: 'description',
  notes: 'description',
  taxexempt: 'taxExempt',
  exempt: 'taxExempt',
  price: 'priceMmk',
  pricemmk: 'priceMmk',
  retailprice: 'priceMmk',
  retailpricemmk: 'priceMmk',
  cost: 'costMmk',
  costmmk: 'costMmk',
  costprice: 'costMmk',
  costpricemmk: 'costMmk',
  stock: 'inventoryQty',
  qty: 'inventoryQty',
  inventory: 'inventoryQty',
  inventoryqty: 'inventoryQty',
  initialstock: 'inventoryQty',
  initialstockqty: 'inventoryQty',
  lowstock: 'lowStockThreshold',
  lowstockthreshold: 'lowStockThreshold',
  alertat: 'lowStockThreshold',
  lowstockalertat: 'lowStockThreshold',
  expiry: 'expiryDate',
  expirydate: 'expiryDate',
  exp: 'expiryDate',
  expdate: 'expiryDate',
};

function parseNum(val: string | undefined, fallback: number): number {
  if (!val) return fallback;
  const cleaned = val.replace(/[^0-9.-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
}

export function mapCsvToProductRows(csvText: string): ParsedCsvProductRow[] {
  const matrix = parseCsvText(csvText);
  if (matrix.length < 2) return [];

  const rawHeaders = matrix[0];
  const colIndexToField = new Map<number, keyof ParsedCsvProductRow>();
  rawHeaders.forEach((h, idx) => {
    const field = HEADER_ALIASES[normalizeHeader(h)];
    if (field) colIndexToField.set(idx, field);
  });

  if (!Array.from(colIndexToField.values()).includes('title')) {
    // Fallback positional order if header names unrecognized
    const positional: Array<keyof ParsedCsvProductRow> = [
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
    ];
    positional.forEach((f, idx) => colIndexToField.set(idx, f));
  }

  return matrix.slice(1).map((cols, idx) => {
    const record: Record<string, string> = {};
    colIndexToField.forEach((field, colIdx) => {
      record[field] = (cols[colIdx] || '').trim();
    });

    const title = record.title || '';
    const priceMmk = Math.round(parseNum(record.priceMmk, 0));
    const costMmk = Math.max(0, Math.round(parseNum(record.costMmk, Math.round(priceMmk * 0.6))));
    // Preserve the raw numeric quantity so restock-mode validation can reject fractions and negatives before any rounding.\n    const inventoryQty = parseNum(record.inventoryQty, 0);
    const lowStockThreshold = Math.max(1, Math.round(parseNum(record.lowStockThreshold, 5)));
    const taxStr = (record.taxExempt || '').toLowerCase();
    const taxExempt = taxStr === 'true' || taxStr === 'yes' || taxStr === '1';

    let error: string | undefined;
    if (!title) error = 'Missing product title';
    else if (priceMmk < 100) error = 'Price must be >= 100 MMK';

    return {
      rowNumber: idx + 2,
      title,
      category: record.category || 'General',
      variantTitle: record.variantTitle || 'Standard',
      sku: record.sku || '',
      barcode: record.barcode || '',
      unit: record.unit || 'pcs',
      supplier: record.supplier || '',
      batchNo: record.batchNo || '',
      description: record.description || '',
      taxExempt,
      priceMmk,
      costMmk,
      inventoryQty,
      lowStockThreshold,
      expiryDate: record.expiryDate || '',
      error,
    };
  });
}

export function generateSampleCsv(mode: BusinessMode): string {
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

  const rows =
    mode === 'restaurant'
      ? [
          ['Myanmar Milk Tea', 'Drinks', 'Hot Cup', 'SHW-MT-HOT', '8852101', 'cup', 'Shwe Kitchen', 'LOT-2612', '2500', '900', '80', '15', '2026-12-28', 'false', 'Brewed fresh with evaporated milk'],
          ['Myanmar Milk Tea', 'Drinks', 'Iced Tall', 'SHW-MT-ICE', '8852102', 'cup', 'Shwe Kitchen', 'LOT-2612', '3000', '1100', '80', '15', '2026-12-28', 'false', 'Served over crushed ice'],
          ['Bottled Fresh Orange Juice', 'Drinks', '300ml Bottle', 'SHW-OJ-300', '8852103', 'bottle', 'Shan Orchard', 'ORG-09', '4000', '2200', '24', '6', '2026-12-20', 'false', 'Keep refrigerated at 4C'],
        ]
      : mode === 'fashion'
      ? [
          ['Silk Mandalay Jacket', 'Outerwear', 'M / Charcoal', 'AUR-JKT-M', '7752101', 'pcs', 'Mandalay Looms', 'AW26-01', '68000', '39000', '6', '2', '', 'false', 'Dry clean only'],
          ['Silk Mandalay Jacket', 'Outerwear', 'L / Charcoal', 'AUR-JKT-L', '7752102', 'pcs', 'Mandalay Looms', 'AW26-01', '68000', '39000', '5', '2', '', 'false', 'Dry clean only'],
          ['Cotton Tote Bag', 'Accessories', 'Natural Cream', 'AUR-TOT-1', '7752103', 'pcs', 'Yangon Craft', 'BAG-11', '18000', '9500', '15', '4', '', 'false', 'Heavyweight 12oz canvas'],
        ]
      : [
          ['Organic Green Tea 500ml', 'Beverages', '500ml Bottle', 'MGL-GRT-500', '8853001', 'bottle', 'Shwe Leaf Co.', 'B26-12A', '2200', '1400', '48', '10', '2027-06-30', 'false', 'Store in cool dry place'],
          ['Premier Instant Coffee 3-in-1', 'Beverages', '20 Sticks Pack', 'MGL-COF-20', '8853002', 'pack', 'Premier Myanmar', 'CF-882', '6500', '4800', '30', '8', '2027-03-15', 'false', 'Best seller morning pack'],
          ['Fresh Pasteurized Milk 1L', 'Dairy', '1L Carton', 'MGL-MLK-1L', '8853003', 'bottle', 'Dairy Farm MM', 'DY-1208', '4500', '3100', '12', '5', '2026-12-19', 'true', 'Keep chilled 2-4C'],
        ];

  const escape = (cell: string) =>
    cell.includes(',') || cell.includes('"') ? `"${cell.replace(/"/g, '""')}"` : cell;

  return '\uFEFF' + [headers.join(','), ...rows.map((r) => r.map(escape).join(','))].join('\n');
}
