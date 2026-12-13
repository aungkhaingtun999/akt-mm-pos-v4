import type { BusinessMode, LanguageCode } from '../types/pos';

export interface CopyDict {
  navPos: string;
  navOrders: string;
  navCatalog: string;
  navCustomers: string;
  navShifts: string;
  navSettings: string;
  navSuperAdmin: string;
  navAdmin: string;
  rentalControlBtn: string;
  switchRole: string;
  signOut: string;
  changePassword: string;
  activeStore: string;
  allStores: string;
  openShift: string;
  closeShift: string;
  shiftOpenLabel: string;
  shiftClosedLabel: string;
  searchProducts: string;
  barcodePlaceholder: string;
  allCategories: string;
  cartTitle: string;
  emptyCart: string;
  holdBill: string;
  heldBills: string;
  recallBill: string;
  addItemNote: string;
  subtotal: string;
  discount: string;
  tax: string;
  total: string;
  checkoutBtn: string;
  sendToKitchenBtn: string;
  cashTendered: string;
  changeDue: string;
  customerName: string;
  customerPhone: string;
  selectCustomer: string;
  takeaway: string;
  dineIn: string;
  suspendedBannerTitle: string;
  suspendedBannerBody: string;
  goToSuperAdmin: string;
  printReceipt: string;
  close: string;
  // Section titles & common labels
  ordersTitle: string;
  ordersKitchenTitle: string;
  catalogTitle: string;
  customersTitle: string;
  shiftsTitle: string;
  settingsTitle: string;
  addProduct: string;
  editProduct: string;
  importCsv: string;
  downloadSampleCsv: string;
  expiringSoon: string;
  exportCsv: string;
  logExpense: string;
  grossRevenue: string;
  netProfit: string;
  totalExpenses: string;
  cogsLabel: string;
  creditPaymentLabel: string;
  itemLedgerBtn: string;
  collectCreditBtn: string;
  creditLedgerTitle: string;
  refundActionLabel: string;
  reportsTabOverview: string;
  reportsTabProducts: string;
  reportsTabRefunds: string;
  reportsTabCredit: string;
  reportsTabInventory: string;
  modeLabels: Record<BusinessMode, string>;
}

export const COPY: Record<LanguageCode, CopyDict> = {
  en: {
    navPos: 'POS Terminal',
    navOrders: 'Orders & Kitchen',
    navCatalog: 'Catalog & Stock',
    navCustomers: 'Customers & Credit',
    navShifts: 'Reports, Shifts & Expenses',
    navSettings: 'Store Settings',
    navSuperAdmin: 'SaaS Tenants',
    navAdmin: 'Admin Control',
    rentalControlBtn: 'Rental Control App',
    switchRole: 'Switch User',
    signOut: 'Sign Out',
    changePassword: 'Change Password',
    activeStore: 'Active Store',
    allStores: 'Switch Tenant Store',
    openShift: 'Open Shift',
    closeShift: 'Close Shift',
    shiftOpenLabel: 'Shift Open',
    shiftClosedLabel: 'No Open Shift',
    searchProducts: 'Search item name or SKU...',
    barcodePlaceholder: 'Scan barcode or enter SKU (e.g. 8851001) & press Enter',
    allCategories: 'All',
    cartTitle: 'Current Ticket',
    emptyCart: 'Select items from the catalog or scan a barcode to start a sale.',
    holdBill: 'Hold Bill',
    heldBills: 'Held Bills',
    recallBill: 'Recall',
    addItemNote: 'Note',
    subtotal: 'Subtotal',
    discount: 'Discount',
    tax: 'Tax',
    total: 'Total Due',
    checkoutBtn: 'Complete Sale',
    sendToKitchenBtn: 'Complete & Send KOT',
    cashTendered: 'Cash Received',
    changeDue: 'Change Due',
    customerName: 'Customer Name',
    customerPhone: 'Phone (Optional)',
    selectCustomer: 'Saved Customer...',
    takeaway: 'Takeaway',
    dineIn: 'Dine-In',
    suspendedBannerTitle: 'Subscription Suspended — Read-Only Mode',
    suspendedBannerBody:
      'This store subscription has expired. Sales checkout and catalog creation are locked until renewed in Rental Control.',
    goToSuperAdmin: 'Renew in Rental Control',
    printReceipt: 'Print 80mm Receipt',
    close: 'Close',
    ordersTitle: 'Order History, Refunds & Returns',
    ordersKitchenTitle: 'Orders, Kitchen & Refunds',
    catalogTitle: 'Catalog, Stock & Item Ledger',
    customersTitle: 'Customer Directory, Loyalty & Credit Ledger',
    shiftsTitle: 'Business Reports, Shifts & Expenses',
    settingsTitle: 'Store Configuration & Industry Mode',
    addProduct: 'Add Product',
    editProduct: 'Edit',
    importCsv: 'Import CSV',
    downloadSampleCsv: 'Sample CSV',
    expiringSoon: 'Expiring / Expired',
    exportCsv: 'Export CSV',
    logExpense: 'Record Expense',
    grossRevenue: 'Net Sales (After Refunds)',
    netProfit: 'Net Profit',
    totalExpenses: 'Operating Expenses',
    cogsLabel: 'Cost of Goods (COGS)',
    creditPaymentLabel: 'Credit Tab',
    itemLedgerBtn: 'Stock Ledger',
    collectCreditBtn: 'Collect Payment',
    creditLedgerTitle: 'Credit Ledger',
    refundActionLabel: 'Refund / Return',
    reportsTabOverview: 'P&L & Shifts',
    reportsTabProducts: 'Product & Category',
    reportsTabRefunds: 'Refunds & Returns',
    reportsTabCredit: 'Credit & Receivables',
    reportsTabInventory: 'Inventory & Ledger',
    modeLabels: {
      retail: 'Retail / Mini-Mart',
      restaurant: 'Restaurant / Cafe',
      fashion: 'Fashion / Boutique',
    },
  },
  mm: {
    navPos: 'အရောင်းကောင်တာ',
    navOrders: 'အော်ဒါ၊ မီးဖိုချောင်နှင့် Refund',
    navCatalog: 'ကုန်ပစ္စည်းနှင့် Stock Ledger',
    navCustomers: 'ဖောက်သည်နှင့် အကြွေးစာရင်း',
    navShifts: 'အစီရင်ခံစာ၊ အဆိုင်းနှင့် စရိတ်',
    navSettings: 'ဆိုင်ဆက်တင်',
    navSuperAdmin: 'ဆိုင်အငှားစီမံခန့်ခွဲမှု',
    navAdmin: 'Admin ထိန်းချုပ်မှု',
    rentalControlBtn: 'အငှား Admin App',
    switchRole: 'အကောင့်ပြောင်းရန်',
    signOut: 'ထွက်မည်',
    changePassword: 'စကားဝှက်ပြောင်းရန်',
    activeStore: 'လက်ရှိဆိုင်',
    allStores: 'ဆိုင်ပြောင်းရန်',
    openShift: 'အဆိုင်းဖွင့်ရန်',
    closeShift: 'အဆိုင်းပိတ်ရန်',
    shiftOpenLabel: 'အဆိုင်းဖွင့်ထားသည်',
    shiftClosedLabel: 'အဆိုင်းမဖွင့်ရသေးပါ',
    searchProducts: 'ပစ္စည်းအမည် သို့မဟုတ် SKU ရှာရန်...',
    barcodePlaceholder: 'Barcode ဖတ်ပါ သို့မဟုတ် SKU (ဥပမာ 8851001) ရိုက်ပြီး Enter နှိပ်ပါ',
    allCategories: 'အားလုံး',
    cartTitle: 'လက်ရှိ ဘောက်ချာ',
    emptyCart: 'အရောင်းစတင်ရန် ကုန်ပစ္စည်းရွေးချယ်ပါ သို့မဟုတ် Barcode ဖတ်ပါ။',
    holdBill: 'ခဏဆိုင်းထားမည်',
    heldBills: 'ဆိုင်းထားသော ဘောက်ချာများ',
    recallBill: 'ပြန်ဖွင့်မည်',
    addItemNote: 'မှတ်ချက်',
    subtotal: 'စုစုပေါင်း',
    discount: 'လျှော့ဈေး',
    tax: 'အခွန်',
    total: 'ကျသင့်ငွေ',
    checkoutBtn: 'ငွေရှင်းပြီးစီးမည်',
    sendToKitchenBtn: 'ငွေရှင်းပြီး မီးဖိုချောင်ပို့မည်',
    cashTendered: 'လက်ခံငွေ',
    changeDue: 'ပြန်အမ်းငွေ',
    customerName: 'ဝယ်သူအမည်',
    customerPhone: 'ဖုန်းနံပါတ် (ရှိလျှင်)',
    selectCustomer: 'ဖောက်သည်ရွေးရန်...',
    takeaway: 'ပါဆယ်',
    dineIn: 'ဆိုင်ထိုင်',
    suspendedBannerTitle: 'အငှားသက်တမ်းကုန်ဆုံးနေပါသည် — ကြည့်ရှုရုံသာ ရပါမည်',
    suspendedBannerBody:
      'ဤဆိုင်၏ လစဉ်အငှားသက်တမ်း ကုန်ဆုံးနေပါသဖြင့် သက်တမ်းပြန်မတိုးမချင်း အရောင်းနှင့် ပစ္စည်းအသစ်ထည့်ခြင်းကို ပိတ်ထားပါသည်။',
    goToSuperAdmin: 'သက်တမ်းတိုးရန်',
    printReceipt: 'ဘောက်ချာ Print ထုတ်မည်',
    close: 'ပိတ်မည်',
    ordersTitle: 'အော်ဒါမှတ်တမ်းနှင့် ပြန်အမ်းငွေ (Refund)',
    ordersKitchenTitle: 'အော်ဒါ၊ မီးဖိုချောင်နှင့် Refund',
    catalogTitle: 'ကုန်ပစ္စည်းစာရင်းနှင့် Item Ledger',
    customersTitle: 'ဖောက်သည်စာရင်းနှင့် အကြွေး (Credit) စီမံမှု',
    shiftsTitle: 'အစီရင်ခံစာမျိုးစုံ၊ အဆိုင်းနှင့် နေ့စဉ်စရိတ်',
    settingsTitle: 'ဆိုင်ဆက်တင်နှင့် လုပ်ငန်းပုံစံ',
    addProduct: 'ပစ္စည်းအသစ်ထည့်',
    editProduct: 'ပြင်ဆင်မည်',
    importCsv: 'CSV ဖြင့်ထည့်မည်',
    downloadSampleCsv: 'နမူနာ CSV',
    expiringSoon: 'သက်တမ်းကုန်ခါနီး / ကုန်ပြီး',
    exportCsv: 'CSV ထုတ်မည်',
    logExpense: 'အသုံးစရိတ်သွင်းမည်',
    grossRevenue: 'အသားတင် ရောင်းရငွေ (Refund နုတ်ပြီး)',
    netProfit: 'အသားတင် အမြတ်ငွေ',
    totalExpenses: 'ဆိုင်အသုံးစရိတ်',
    cogsLabel: 'ကုန်ပစ္စည်းအရင်း (COGS)',
    creditPaymentLabel: 'အကြွေး (Credit)',
    itemLedgerBtn: 'Stock Ledger',
    collectCreditBtn: 'အကြွေးဆပ်ငွေလက်ခံ',
    creditLedgerTitle: 'အကြွေးစာရင်း Ledger',
    refundActionLabel: 'Refund / ပြန်လဲ',
    reportsTabOverview: 'အရှုံး/အမြတ်နှင့် အဆိုင်း',
    reportsTabProducts: 'ပစ္စည်းနှင့် အမျိုးအစားအလိုက်',
    reportsTabRefunds: 'Refund နှင့် ပြန်အမ်းစာရင်း',
    reportsTabCredit: 'အကြွေးရရန်ရှိစာရင်း',
    reportsTabInventory: 'စတော့တန်ဖိုးနှင့် Ledger',
    modeLabels: {
      retail: 'လက်လီ / Mini-Mart',
      restaurant: 'စားသောက်ဆိုင် / Cafe',
      fashion: 'ဖက်ရှင် / အထည်ဆိုင်',
    },
  },
};
