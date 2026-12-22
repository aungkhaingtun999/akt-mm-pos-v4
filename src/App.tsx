import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Boxes,
  Building2,
  ClipboardList,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogOut,
  Menu,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Sliders,
  Users,
  X,
} from 'lucide-react';
import type {
  AuthStatus,
  BranchLocation,
  AuthUser,
  BusinessMode,
  CartItem,
  Customer,
  ExpenseCategory,
  KitchenStatus,
  LanguageCode,
  OperatorRole,
  Order,
  PaymentMethod,
  PlanTier,
  PlatformConfig,
  PosDatabase,
  ProductVariant,
  RefundSettlementMethod,
  SelectedModifier,
  StaffPermissions,
  TenantFeatureFlags,
  TenantStatus,
  InventoryApprovalAction,
  InventoryApprovalRequest,
} from './types/pos';
import { PLAN_CATALOG } from './types/pos';
import { COPY } from './lib/i18n';
import { PosTerminal } from './components/PosTerminal';
import { OrdersKitchenView } from './components/OrdersKitchenView';
import { CatalogInventoryView, type BulkImportResult } from './components/CatalogInventoryView';
import { CustomersView } from './components/CustomersView';
import { ShiftsReportsView } from './components/ShiftsReportsView';
import { StoreSettingsView } from './components/StoreSettingsView';
import { SuperAdminView } from './components/SuperAdminView';
import type { TenantAdminUpdatePayload } from './lib/tenant-confirmation';
import { AdminControlView } from './components/AdminControlView';
import { RentalAdminApp } from './components/RentalAdminApp';
import { RoleSwitcherModal } from './components/RoleSwitcherModal';
import { LoginScreen } from './components/LoginScreen';
import { ReceiptModal } from './components/ReceiptModal';
import { IndexedDbDeviceIdentityStore } from './lib/indexeddb-device-identity-store';
import { createTenantDatabaseIdentity, getOrCreateDeviceId } from './lib/tenant-device-identity';
import { OpfsSqliteWorkerClient } from './lib/opfs-sqlite-worker-client';
import { getTenantSyncCursor, initializeLocalPosSchema } from './lib/local-pos-database';
import { getLocalBootstrapSnapshot, initializeLocalBootstrapSnapshotSchema, saveLocalBootstrapSnapshot, saveLocalBootstrapSnapshotWithSyncCursor } from './lib/local-bootstrap-snapshot';
import { acknowledgePendingOfflineCheckout, listPendingOfflineCheckouts, queuePendingOfflineCheckout, recordPendingOfflineCheckoutSyncError, type PendingOfflineCheckout } from './lib/offline-checkout';
import { acknowledgePendingOfflineInventoryApproval, listPendingOfflineInventoryApprovals, queuePendingOfflineInventoryApproval, type PendingOfflineInventoryApproval } from './lib/offline-inventory-approvals';
import { acknowledgePendingOfflineCustomerCommand, listPendingOfflineCustomerCommands, queuePendingOfflineCustomerCommand, type OfflineCustomerCommand, type PendingOfflineCustomerCommand } from './lib/offline-customer-commands';
import { acknowledgePendingOfflineExpense, listPendingOfflineExpenses, queuePendingOfflineExpense, type PendingOfflineExpense } from './lib/offline-expenses';
import { acknowledgePendingOfflineFloorCommand, listPendingOfflineFloorCommands, queuePendingOfflineFloorCommand, type PendingOfflineFloorCommand } from './lib/offline-floor-commands';

type NavSection =
  | 'pos'
  | 'orders'
  | 'catalog'
  | 'customers'
  | 'shifts'
  | 'settings'
  | 'admin'
  | 'superadmin';
type PortalMode = 'pos' | 'rental_admin';

interface BootstrapPayload extends PosDatabase {
  currentUser?: AuthUser;
}

const FULL_PERMISSIONS: StaffPermissions = {
  viewCostPrice: true,
  applyDiscount: true,
  processRefund: true,
  manageCatalog: true,
  requestCatalogChanges: true,
  approveCatalogChanges: true,
  closeShift: true,
  editSettings: true,
};

export default function App() {
  // Auth state lives strictly in React memory (never persisted in localStorage/sessionStorage)
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [localDatabaseStatus, setLocalDatabaseStatus] = useState<'idle' | 'opening' | 'ready' | 'unavailable'>('idle');
  const [localDatabaseError, setLocalDatabaseError] = useState<string | null>(null);
  const [localSnapshotStatus, setLocalSnapshotStatus] = useState<'idle' | 'saving' | 'saved' | 'unavailable'>('idle');
  const [pendingOfflineCheckouts, setPendingOfflineCheckouts] = useState<PendingOfflineCheckout[]>([]);
  const [pendingOfflineInventoryApprovals, setPendingOfflineInventoryApprovals] = useState<PendingOfflineInventoryApproval[]>([]);
  const [pendingOfflineCustomerCommands, setPendingOfflineCustomerCommands] = useState<PendingOfflineCustomerCommand[]>([]);
  const [pendingOfflineExpenses, setPendingOfflineExpenses] = useState<PendingOfflineExpense[]>([]);
  const [pendingOfflineFloorCommands, setPendingOfflineFloorCommands] = useState<PendingOfflineFloorCommand[]>([]);
  const floorSyncInFlightRef = useRef(false);
  const expenseSyncInFlightRef = useRef(false);
  const customerCommandSyncInFlightRef = useRef(false);
  const inventoryApprovalSyncInFlightRef = useRef(false);
  const offlineWorkSyncInFlightRef = useRef(false);
  const localDatabaseRef = useRef<{ client: OpfsSqliteWorkerClient; identity: Awaited<ReturnType<typeof createTenantDatabaseIdentity>> } | null>(null);
  const localSnapshotWriteQueue = useRef<Promise<void>>(Promise.resolve());
  const pendingSyncInFlightRef = useRef(false);
  const automaticSyncStateRef = useRef<{ attempts: number; timer: number | null }>({ attempts: 0, timer: null });

  const [urlStoreId] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('store')?.trim() || '';
  });

  const [data, setData] = useState<BootstrapPayload | null>(null);
  const [approvalRequests, setApprovalRequests] = useState<InventoryApprovalRequest[]>([]);
  const [approvalsLoading, setApprovalsLoading] = useState(false);
  const [approvalsError, setApprovalsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [bootstrapOfflineEligible, setBootstrapOfflineEligible] = useState(false);
  const [bootstrapSource, setBootstrapSource] = useState<'none' | 'server' | 'cache'>('none');
  const bootstrapSourceRef = useRef<'none' | 'server' | 'cache'>('none');

  const [activeTenantId, setActiveTenantId] = useState<string>(urlStoreId || 'ten_mingalar_mart');
  const [activeSection, setActiveSection] = useState<NavSection>('pos');
  const [lang, setLang] = useState<LanguageCode>('en');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [receiptOrder, setReceiptOrder] = useState<Order | null>(null);

  const [roleModalOpen, setRoleModalOpen] = useState(false);
  const [changePassOpen, setChangePassOpen] = useState(false);
  const [cpCurrent, setCpCurrent] = useState('');
  const [cpNew, setCpNew] = useState('');
  const [cpConfirm, setCpConfirm] = useState('');
  const [cpShow, setCpShow] = useState(false);
  const [cpError, setCpError] = useState<string | null>(null);
  const [cpBusy, setCpBusy] = useState(false);
  const [cpDone, setCpDone] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileName, setProfileName] = useState('');
  const [profilePassword, setProfilePassword] = useState('');
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileBusy, setProfileBusy] = useState(false);

  const [portalMode, setPortalMode] = useState<PortalMode>(() =>
    typeof window !== 'undefined' && window.location.hash === '#admin-control'
      ? 'rental_admin'
      : 'pos'
  );

  const operatorRole: OperatorRole = authUser?.role || 'cashier';
  const operatorId: string = authUser?.id || '';
  const operatorName: string = authUser?.name || '';

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (portalMode === 'rental_admin' && operatorRole === 'super_admin') {
      if (window.location.hash !== '#admin-control') {
        window.history.replaceState(null, '', '#admin-control');
      }
    } else if (window.location.hash === '#admin-control') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }, [portalMode, operatorRole]);

  const copy = COPY[lang];

  const fetchAuthStatus = useCallback(async () => {
    try {
      const qs = urlStoreId ? `?store=${encodeURIComponent(urlStoreId)}` : '';
      const res = await fetch(`/api/auth/status${qs}`);
      if (!res.ok) throw new Error('Unable to verify server authentication status.');
      const json = (await res.json()) as AuthStatus;
      setAuthStatus(json);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to reach server.');
    } finally {
      setAuthChecked(true);
    }
  }, [urlStoreId]);

  useEffect(() => {
    fetchAuthStatus();
  }, [fetchAuthStatus]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title = authStatus?.appName?.trim() || 'Akt_MM_+959267772367';
  }, [authStatus?.appName]);

  const handleSignOut = useCallback(async () => {
    const tok = authToken;
    bootstrapSourceRef.current = 'none';
    setBootstrapSource('none');
    setBootstrapOfflineEligible(false);
    setAuthToken(null);
    setAuthUser(null);
    setData(null);
    setActiveSection('pos');
    setPortalMode('pos');
    if (tok) {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tok}` },
      }).catch(() => undefined);
    }
    await fetchAuthStatus();
  }, [authToken, fetchAuthStatus]);

  const fetchBootstrap = useCallback(async (syncCursorToCommit?: number, quiet = false): Promise<boolean> => {
    if (!authToken) return false;
    let allowCachedFallback = true;
    try {
      setLoadError(null);
      setBootstrapOfflineEligible(false);
      if (!quiet) setLoading(true);
      const res = await fetch('/api/bootstrap', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        allowCachedFallback = false;
        bootstrapSourceRef.current = 'none';
        setBootstrapSource('none');
        setBootstrapOfflineEligible(false);
        setAuthToken(null);
        setAuthUser(null);
        setData(null);
        await fetchAuthStatus();
        return false;
      }
      if (!res.ok) {
        if (res.status < 500) allowCachedFallback = false;
        throw new Error(res.status >= 500 ? 'Server is temporarily unavailable.' : 'Failed to load workspace data.');
      }
      const json = (await res.json()) as BootstrapPayload;
      const activeLocal = localDatabaseRef.current;
      const currentUser = json.currentUser;
      if (syncCursorToCommit !== undefined && !activeLocal) {
        throw new Error('Cannot commit a tenant sync cursor without the active local SQLite database.');
      }
      if (activeLocal && currentUser &&
          currentUser.tenantId === activeLocal.identity.tenantId &&
          currentUser.id === activeLocal.identity.actorId &&
          ['store_owner', 'manager', 'cashier'].includes(currentUser.role)) {
        const snapshot = {
          tenantId: activeLocal.identity.tenantId,
          actorId: activeLocal.identity.actorId,
          role: currentUser.role as 'store_owner' | 'manager' | 'cashier',
          fetchedAt: new Date().toISOString(),
          payload: json as unknown as Record<string, unknown>,
        };
        const snapshotWrite = localSnapshotWriteQueue.current
          .catch(() => undefined)
          .then(() => syncCursorToCommit === undefined
            ? saveLocalBootstrapSnapshot(activeLocal.client, activeLocal.identity, snapshot)
            : saveLocalBootstrapSnapshotWithSyncCursor(activeLocal.client, activeLocal.identity, snapshot, syncCursorToCommit));
        localSnapshotWriteQueue.current = snapshotWrite;
        await snapshotWrite;
        if (localDatabaseRef.current?.client === activeLocal.client) setLocalSnapshotStatus('saved');
      } else if (syncCursorToCommit !== undefined) {
        throw new Error('Server bootstrap identity does not match the active local tenant/staff account.');
      }
      bootstrapSourceRef.current = 'server';
      setBootstrapSource('server');
      setBootstrapOfflineEligible(false);
      setData(json);
      if (json.currentUser) {
        setAuthUser(json.currentUser);
      }
      setActiveTenantId((prev) =>
        json.tenants.some((t) => t.id === prev) ? prev : json.tenants[0]?.id || ''
      );
      return true;
    } catch (err) {
      setBootstrapOfflineEligible(allowCachedFallback);
      if (bootstrapSourceRef.current !== 'cache') {
        setLoadError(err instanceof Error ? err.message : 'Unable to connect to server.');
      }
      return false;
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [authToken, fetchAuthStatus]);

  const pullTenantSyncChanges = useCallback(async (): Promise<boolean> => {
    const active = localDatabaseRef.current;
    if (!authToken || !authUser || authUser.role === 'super_admin' ||
        localDatabaseStatus !== 'ready' || !active ||
        active.identity.tenantId !== authUser.tenantId ||
        active.identity.actorId !== authUser.id) return false;

    let cursor = await getTenantSyncCursor(active.client, active.identity);
    let nextCursor = cursor;
    let latestRevision = cursor;
    let hasMore = true;
    let pages = 0;
    let hasVisibleChanges = false;

    while (hasMore && pages < 20) {
      const response = await fetch(`/api/sync/changes?cursor=${nextCursor}&limit=200`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (response.status === 401) {
        await fetchBootstrap(undefined, true);
        return false;
      }
      if (!response.ok) throw new Error(`Tenant sync downlink failed (HTTP ${response.status}).`);
      const page = await response.json() as {
        tenantId?: string;
        changes?: unknown[];
        nextCursor?: number;
        latestRevision?: number;
        hasMore?: boolean;
      };
      if (page.tenantId !== active.identity.tenantId ||
          !Number.isSafeInteger(page.nextCursor) || (page.nextCursor as number) < nextCursor ||
          !Number.isSafeInteger(page.latestRevision) || (page.latestRevision as number) < 0 ||
          !Array.isArray(page.changes)) {
        throw new Error('Tenant sync downlink returned an invalid tenant scope, cursor, or change page.');
      }
      if (page.hasMore && page.nextCursor === nextCursor) {
        throw new Error('Tenant sync downlink cursor did not advance while more changes remain.');
      }
      nextCursor = page.nextCursor as number;
      latestRevision = page.latestRevision as number;
      hasVisibleChanges ||= page.changes.length > 0;
      hasMore = page.hasMore === true;
      pages += 1;
    }

    // A restored server database can legitimately have an older revision than
    // this device. Refresh the authenticated snapshot before resetting cursor.
    if (latestRevision < cursor) {
      if (!await fetchBootstrap(latestRevision, true)) return false;
      nextCursor = latestRevision;
    } else if (hasVisibleChanges || latestRevision > cursor) {
      // The current application reads shared state from its authenticated
      // bootstrap snapshot. Refresh that snapshot before committing the cursor.
      if (!await fetchBootstrap(nextCursor, true)) return false;
    }

    return true;
  }, [authToken, authUser, localDatabaseStatus, fetchBootstrap]);

  useEffect(() => {
    if (!authToken || !authUser || authUser.role === 'super_admin' || localDatabaseStatus !== 'ready') return;
    let cancelled = false;
    let running = false;
    const pull = async () => {
      if (cancelled || running || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
      running = true;
      try {
        await pullTenantSyncChanges();
      } catch (error) {
        if (!cancelled) setLocalDatabaseError(error instanceof Error ? error.message : 'Tenant sync downlink failed.');
      } finally {
        running = false;
      }
    };
    void pull();
    const interval = window.setInterval(() => { void pull(); }, 20000);
    window.addEventListener('online', pull);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener('online', pull);
    };
  }, [authToken, authUser?.id, authUser?.tenantId, authUser?.role, localDatabaseStatus, pullTenantSyncChanges]);

  useEffect(() => {
    if (authToken) {
      fetchBootstrap();
    }
  }, [authToken, fetchBootstrap]);

  useEffect(() => {
    if (!authToken || !authUser || authUser.role === 'super_admin') {
      localDatabaseRef.current = null;
      setLocalDatabaseStatus('idle');
      setLocalDatabaseError(null);
      setLocalSnapshotStatus('idle');
      return;
    }

    let cancelled = false;
    let opening = false;
    let closeRequested = false;
    let closePromise: Promise<void> | null = null;
    const client = new OpfsSqliteWorkerClient();
    const closeClient = () => {
      closeRequested = true;
      if (opening) return Promise.resolve();
      if (!closePromise) {
        closePromise = client.close().catch(() => undefined);
      }
      return closePromise;
    };

    setLocalDatabaseStatus('opening');
    setLocalDatabaseError(null);

    void (async () => {
      try {
        const identityStore = new IndexedDbDeviceIdentityStore();
        const deviceId = await getOrCreateDeviceId(identityStore);
        const identity = await createTenantDatabaseIdentity(authUser, deviceId);
        opening = true;
        try {
          await client.open(identity);
        } finally {
          opening = false;
        }
        if (cancelled || closeRequested) {
          await closeClient();
          return;
        }
        await initializeLocalPosSchema(client);
        await initializeLocalBootstrapSnapshotSchema(client);
        localDatabaseRef.current = { client, identity };
        await client.exec(
          'CREATE TABLE IF NOT EXISTS _akt_mm_local_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
        );
        await client.exec(
          'INSERT OR REPLACE INTO _akt_mm_local_metadata (key, value) VALUES (?, ?)',
          ['tenant_id', identity.tenantId],
        );
        await client.exec(
          'INSERT OR REPLACE INTO _akt_mm_local_metadata (key, value) VALUES (?, ?)',
          ['device_id', identity.deviceId],
        );

        if (cancelled) {
          if (localDatabaseRef.current?.client === client) localDatabaseRef.current = null;
          await closeClient();
          return;
        }
        setLocalDatabaseStatus('ready');
      } catch (error) {
        if (localDatabaseRef.current?.client === client) localDatabaseRef.current = null;
        if (!cancelled) {
          setLocalDatabaseStatus('unavailable');
          setLocalDatabaseError(error instanceof Error ? error.message : 'Unable to open local SQLite storage.');
        }
        await closeClient();
      }
    })();

    return () => {
      cancelled = true;
      if (localDatabaseRef.current?.client === client) localDatabaseRef.current = null;
      void closeClient();
    };
  }, [authToken, authUser?.id, authUser?.tenantId, authUser?.role]);

  useEffect(() => {
    if (localDatabaseStatus !== 'ready' || !authUser || authUser.role === 'super_admin') { setPendingOfflineCheckouts([]); return; }
    const active = localDatabaseRef.current;
    if (!active || active.identity.tenantId !== authUser.tenantId || active.identity.actorId !== authUser.id) { setPendingOfflineCheckouts([]); return; }
    let cancelled = false;
    void listPendingOfflineCheckouts(active.client, active.identity).then((pending) => {
      if (!cancelled && localDatabaseRef.current?.client === active.client) setPendingOfflineCheckouts(pending);
    }).catch((error: unknown) => {
      if (!cancelled) setLocalDatabaseError(error instanceof Error ? error.message : 'Unable to read pending offline checkouts.');
    });
    return () => { cancelled = true; };
  }, [localDatabaseStatus, authUser?.id, authUser?.tenantId, authUser?.role]);

  useEffect(() => {
    if (localDatabaseStatus !== 'ready' || !authUser || authUser.role === 'super_admin') {
      setPendingOfflineInventoryApprovals([]);
      return;
    }
    const active = localDatabaseRef.current;
    if (!active || active.identity.tenantId !== authUser.tenantId || active.identity.actorId !== authUser.id) {
      setPendingOfflineInventoryApprovals([]);
      return;
    }
    let cancelled = false;
    void listPendingOfflineInventoryApprovals(active.client, active.identity).then((pending) => {
      if (!cancelled && localDatabaseRef.current?.client === active.client) setPendingOfflineInventoryApprovals(pending);
    }).catch((error: unknown) => {
      if (!cancelled) setLocalDatabaseError(error instanceof Error ? error.message : 'Unable to read pending offline inventory approvals.');
    });
    return () => { cancelled = true; };
  }, [localDatabaseStatus, authUser?.id, authUser?.tenantId, authUser?.role]);

  useEffect(() => {
    if (localDatabaseStatus !== 'ready' || !authUser || authUser.role === 'super_admin') {
      setPendingOfflineCustomerCommands([]);
      return;
    }
    const active = localDatabaseRef.current;
    if (!active || active.identity.tenantId !== authUser.tenantId || active.identity.actorId !== authUser.id) {
      setPendingOfflineCustomerCommands([]);
      return;
    }
    let cancelled = false;
    void listPendingOfflineCustomerCommands(active.client, active.identity).then((pending) => {
      if (cancelled || localDatabaseRef.current?.client !== active.client) return;
      setPendingOfflineCustomerCommands(pending);
      setData((previous) => {
        if (!previous) return previous;
        let next = previous;
        for (const item of pending) {
          const command = item.command;
          if (command.commandType === 'customer_create') {
            const customer: Customer = {
              id: item.aggregateId, ...command.customer,
              loyaltyPoints: 0, totalSpentMmk: 0, visitCount: 0,
              creditBalanceMmk: command.customer.creditBalanceMmk || 0,
              createdAt: item.occurredAt,
            };
            next = { ...next, customers: [customer, ...next.customers.filter((entry) => entry.id !== customer.id)] };
          } else if (command.commandType === 'customer_update') {
            next = {
              ...next,
              customers: next.customers.map((entry) =>
                entry.id === command.customerId ? { ...entry, ...command.patch } : entry
              ),
            };
          }
          // Credit intents are deliberately not replayed onto a possibly newer
          // cached balance: the server revalidates them before accepting.
        }
        return next;
      });
    }).catch((error: unknown) => {
      if (!cancelled) setLocalDatabaseError(error instanceof Error ? error.message : 'Unable to read pending offline customer commands.');
    });
    return () => { cancelled = true; };
  }, [localDatabaseStatus, authUser?.id, authUser?.tenantId, authUser?.role]);

  useEffect(() => {
    if (localDatabaseStatus !== 'ready' || !authUser || authUser.role === 'super_admin') {
      setPendingOfflineExpenses([]);
      return;
    }
    const active = localDatabaseRef.current;
    if (!active || active.identity.tenantId !== authUser.tenantId || active.identity.actorId !== authUser.id) {
      setPendingOfflineExpenses([]);
      return;
    }
    let cancelled = false;
    void listPendingOfflineExpenses(active.client, active.identity).then((pending) => {
      if (cancelled || localDatabaseRef.current?.client !== active.client) return;
      setPendingOfflineExpenses(pending);
      setData((previous) => {
        if (!previous) return previous;
        const expenses = pending.map((item) => ({
          id: item.aggregateId, tenantId: item.tenantId, ...item.expense,
          recordedBy: authUser.name, createdAt: item.occurredAt,
        }));
        const pendingIds = new Set(expenses.map((item) => item.id));
        return { ...previous, expenses: [...expenses, ...previous.expenses.filter((item) => !pendingIds.has(item.id))] };
      });
    }).catch((error: unknown) => {
      if (!cancelled) setLocalDatabaseError(error instanceof Error ? error.message : 'Unable to read pending offline expenses.');
    });
    return () => { cancelled = true; };
  }, [localDatabaseStatus, authUser?.id, authUser?.tenantId, authUser?.role]);

  useEffect(() => {
    if (localDatabaseStatus !== 'ready' || !authUser || authUser.role === 'super_admin') {
      setPendingOfflineFloorCommands([]);
      return;
    }
    const active = localDatabaseRef.current;
    if (!active || active.identity.tenantId !== authUser.tenantId || active.identity.actorId !== authUser.id) {
      setPendingOfflineFloorCommands([]);
      return;
    }
    let cancelled = false;
    void listPendingOfflineFloorCommands(active.client, active.identity).then((pending) => {
      if (cancelled || localDatabaseRef.current?.client !== active.client) return;
      setPendingOfflineFloorCommands(pending);
      setData((previous) => {
        if (!previous) return previous;
        let next = previous;
        for (const item of pending) {
          const command = item.command;
          if (command.commandType === 'held_ticket_create') {
            const ticket: PosDatabase['heldTickets'][number] = {
              id: item.aggregateId, ...command.ticket, createdAt: item.occurredAt,
            };
            next = { ...next, heldTickets: [ticket, ...next.heldTickets.filter((entry) => entry.id !== ticket.id)] };
          } else if (command.commandType === 'table_status') {
            next = {
              ...next,
              tables: next.tables.map((table) => table.id === command.tableId ? {
                ...table, status: command.status,
                ...(command.status === 'available' ? { activeOrderId: undefined } : {}),
              } : table),
            };
          } else if (command.commandType === 'order_kitchen_status') {
            const order = next.orders.find((entry) => entry.id === command.orderId);
            next = {
              ...next,
              orders: next.orders.map((entry) => entry.id === command.orderId
                ? { ...entry, kitchenStatus: command.status } : entry),
              tables: command.status === 'served' && order?.tableId
                ? next.tables.map((table) => table.id === order.tableId
                  ? { ...table, status: 'available', activeOrderId: undefined } : table)
                : next.tables,
            };
          }
        }
        return next;
      });
    }).catch((error: unknown) => {
      if (!cancelled) setLocalDatabaseError(error instanceof Error ? error.message : 'Unable to read pending offline floor commands.');
    });
    return () => { cancelled = true; };
  }, [localDatabaseStatus, authUser?.id, authUser?.tenantId, authUser?.role]);

  useEffect(() => {
    if (!bootstrapOfflineEligible || !authToken || !authUser || authUser.role === 'super_admin' || localDatabaseStatus !== 'ready') return;
    const active = localDatabaseRef.current;
    if (!active || active.identity.tenantId !== authUser.tenantId || active.identity.actorId !== authUser.id) return;

    let cancelled = false;
    void getLocalBootstrapSnapshot(active.client, active.identity).then((snapshot) => {
      if (cancelled) return;
      const cachedUser = snapshot?.payload.currentUser as { id?: unknown; tenantId?: unknown; role?: unknown } | undefined;
      if (!snapshot || snapshot.role !== authUser.role || cachedUser?.id !== authUser.id ||
          cachedUser.tenantId !== authUser.tenantId || cachedUser.role !== authUser.role) {
        throw new Error('No valid cached workspace snapshot exists for this authenticated staff account.');
      }
      const cachedData = snapshot.payload as unknown as BootstrapPayload;
      if (!Array.isArray(cachedData.tenants) || cachedData.tenants.length !== 1 || cachedData.tenants[0]?.id !== authUser.tenantId) {
        throw new Error('Cached workspace tenant scope is invalid.');
      }
      bootstrapSourceRef.current = 'cache';
      setBootstrapSource('cache');
      setData(cachedData);
      setActiveTenantId(authUser.tenantId || '');
      setLoadError(null);
      setBootstrapOfflineEligible(false);
    }).catch((error: unknown) => {
      if (!cancelled) {
        setBootstrapOfflineEligible(false);
        setLoadError(error instanceof Error ? 'Server unavailable; offline cache unavailable: ' + error.message : 'Server unavailable; offline cache unavailable.');
      }
    });
    return () => { cancelled = true; };
  }, [bootstrapOfflineEligible, data, authToken, authUser?.id, authUser?.tenantId, authUser?.role, localDatabaseStatus]);

  useEffect(() => {
    const active = localDatabaseRef.current;
    const currentUser = data?.currentUser;
    if (bootstrapSource !== 'server' || localDatabaseStatus !== 'ready' || !active || !data || !currentUser ||
        currentUser.role === 'super_admin' ||
        currentUser.tenantId !== active.identity.tenantId ||
        currentUser.id !== active.identity.actorId ||
        !['store_owner', 'manager', 'cashier'].includes(currentUser.role)) {
      return;
    }

    let cancelled = false;
    setLocalSnapshotStatus('saving');
    const snapshot = {
      tenantId: active.identity.tenantId,
      actorId: active.identity.actorId,
      role: currentUser.role as 'store_owner' | 'manager' | 'cashier',
      fetchedAt: new Date().toISOString(),
      payload: data as unknown as Record<string, unknown>,
    };
    const write = localSnapshotWriteQueue.current
      .catch(() => undefined)
      .then(() => saveLocalBootstrapSnapshot(active.client, active.identity, snapshot));
    localSnapshotWriteQueue.current = write;
    void write.then(() => {
      if (!cancelled && localDatabaseRef.current?.client === active.client) {
        setLocalSnapshotStatus('saved');
      }
    }).catch((error: unknown) => {
      if (!cancelled && localDatabaseRef.current?.client === active.client) {
        setLocalSnapshotStatus('unavailable');
        setLocalDatabaseError(error instanceof Error ? error.message : 'Unable to save the local bootstrap snapshot.');
      }
    });
    return () => { cancelled = true; };
  }, [data, localDatabaseStatus, bootstrapSource]);

  const activeTenant = useMemo(() => {
    if (!data) return undefined;
    return data.tenants.find((t) => t.id === activeTenantId) || data.tenants[0];
  }, [data, activeTenantId]);

  const tenantLocations = useMemo<BranchLocation[]>(() => {
    if (!data || !activeTenant) return [];
    return (data.locations || []).filter((location) => location.tenantId === activeTenant.id);
  }, [data, activeTenant]);

  const tenantProducts = useMemo(() => {
    if (!data || !activeTenant) return [];
    return data.products.filter((p) => p.tenantId === activeTenant.id);
  }, [data, activeTenant]);

  const tenantOrders = useMemo(() => {
    if (!data || !activeTenant) return [];
    return data.orders.filter((o) => o.tenantId === activeTenant.id);
  }, [data, activeTenant]);

  const tenantTables = useMemo(() => {
    if (!data || !activeTenant) return [];
    return data.tables.filter((t) => t.tenantId === activeTenant.id);
  }, [data, activeTenant]);

  const tenantShifts = useMemo(() => {
    if (!data || !activeTenant) return [];
    return data.shifts.filter((s) => s.tenantId === activeTenant.id);
  }, [data, activeTenant]);

  const tenantStaff = useMemo(() => {
    if (!data || !activeTenant) return [];
    return data.staff.filter((s) => s.tenantId === activeTenant.id);
  }, [data, activeTenant]);

  const tenantCustomers = useMemo(() => {
    if (!data || !activeTenant) return [];
    return (data.customers || []).filter((c) => c.tenantId === activeTenant.id);
  }, [data, activeTenant]);

  const tenantExpenses = useMemo(() => {
    if (!data || !activeTenant) return [];
    return (data.expenses || []).filter((e) => e.tenantId === activeTenant.id);
  }, [data, activeTenant]);

  const tenantHeldTickets = useMemo(() => {
    if (!data || !activeTenant) return [];
    return (data.heldTickets || []).filter((h) => h.tenantId === activeTenant.id);
  }, [data, activeTenant]);

  const tenantCreditTransactions = useMemo(() => {
    if (!data || !activeTenant) return [];
    return (data.creditTransactions || []).filter((c) => c.tenantId === activeTenant.id);
  }, [data, activeTenant]);

  const tenantItemLedger = useMemo(() => {
    if (!data || !activeTenant) return [];
    return (data.itemLedger || []).filter((l) => l.tenantId === activeTenant.id);
  }, [data, activeTenant]);

  const activeShift = useMemo(
    () => tenantShifts.find((s) => s.status === 'open' && (s.cashierId ? s.cashierId === operatorId : s.cashierName === operatorName)),
    [tenantShifts, operatorId, operatorName]
  );

  const activePermissions: StaffPermissions = useMemo(() => {
    if (operatorRole === 'super_admin') return FULL_PERMISSIONS;
    if (authUser?.permissions) return authUser.permissions;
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
  }, [operatorRole, authUser]);

  const authHeaders = useCallback((): Record<string, string> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
    return headers;
  }, [authToken]);

  const fetchInventoryApprovals = useCallback(async () => {
    if (!authToken || !activeTenantId) return;
    setApprovalsLoading(true);
    setApprovalsError(null);
    try {
      const res = await fetch(`/api/inventory-approvals?tenantId=${encodeURIComponent(activeTenantId)}`, { headers: authHeaders() });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Unable to load approval requests.');
      setApprovalRequests(Array.isArray(json.requests) ? json.requests : []);
    } catch (err) {
      setApprovalsError(err instanceof Error ? err.message : 'Unable to load approval requests.');
    } finally {
      setApprovalsLoading(false);
    }
  }, [authToken, activeTenantId, authHeaders]);

  useEffect(() => {
    if (activePermissions.requestCatalogChanges === true || activePermissions.approveCatalogChanges === true) {
      fetchInventoryApprovals();
    } else {
      setApprovalRequests([]);
      setApprovalsError(null);
    }
  }, [fetchInventoryApprovals, activePermissions.requestCatalogChanges, activePermissions.approveCatalogChanges]);

  const submitInventoryApproval = async (
    action: InventoryApprovalAction,
    tenantId: string,
    payload: Record<string, unknown>,
    summary: string,
    productId?: string,
  ): Promise<InventoryApprovalRequest> => {
    const syncEventId = crypto.randomUUID();
    const requestBody = { action, tenantId, productId, summary, payload, syncEventId };
    try {
      const res = await fetch('/api/inventory-approvals', {
        method: 'POST', headers: authHeaders(),
        body: JSON.stringify(requestBody),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status < 500) throw new Error(json.error || 'Unable to submit approval request.');
        throw Object.assign(new Error(json.error || 'Server is temporarily unavailable.'), { retryable: true });
      }
      await fetchInventoryApprovals();
      return json.request as InventoryApprovalRequest;
    } catch (error) {
      const retryable = error instanceof TypeError ||
        Boolean(error && typeof error === 'object' && 'retryable' in error &&
          (error as { retryable?: unknown }).retryable === true);
      const active = localDatabaseRef.current;
      if (!retryable || !active || localDatabaseStatus !== 'ready' || !authUser ||
          !['store_owner', 'manager', 'cashier'].includes(authUser.role) ||
          active.identity.tenantId !== tenantId || active.identity.tenantId !== authUser.tenantId ||
          active.identity.actorId !== authUser.id) {
        throw error;
      }
      const createdAt = new Date().toISOString();
      const pendingRequest: PendingOfflineInventoryApproval = {
        requestId: syncEventId, tenantId, action, productId, summary,
        payload: structuredClone(payload), createdAt,
      };
      await queuePendingOfflineInventoryApproval(active.client, active.identity, pendingRequest);
      setPendingOfflineInventoryApprovals(await listPendingOfflineInventoryApprovals(active.client, active.identity));
      const localRequest = {
        id: syncEventId, tenantId, action, status: 'pending',
        makerId: authUser.id, makerName: authUser.name, makerRole: authUser.role,
        summary: `[PENDING SYNC] ${summary}`, payload: structuredClone(payload), createdAt,
      } as InventoryApprovalRequest;
      setApprovalRequests((previous) => [localRequest, ...previous.filter((item) => item.id !== localRequest.id)]);
      return localRequest;
    }
  };

  const handleReviewInventoryApproval = async (
    requestId: string, decision: 'approve' | 'reject', note: string, itemKey?: string,
  ) => {
    const res = await fetch(`/api/inventory-approvals/${encodeURIComponent(requestId)}/review`, {
      method: 'POST', headers: authHeaders(), body: JSON.stringify({ decision, note, ...(itemKey ? { itemKey } : {}) }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Unable to review approval request.');
    await fetchBootstrap();
    await fetchInventoryApprovals();
  };

  // Mutations
  const handleCompleteOrder = async (payload: {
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
  }): Promise<Order | { kind: 'pending_offline_checkout'; checkoutRequestId: string; createdAt: string }> => {
    const queueLocally = async (cause: Error) => {
      const active = localDatabaseRef.current;
      if (!active || localDatabaseStatus !== 'ready' || !authUser ||
          !['store_owner', 'manager', 'cashier'].includes(authUser.role) ||
          active.identity.tenantId !== payload.tenantId ||
          active.identity.actorId !== authUser.id ||
          active.identity.tenantId !== authUser.tenantId) {
        throw new Error(`${cause.message} Local offline checkout storage is not ready for this authenticated tenant and staff account; the cart has not been saved.`);
      }
      const createdAt = new Date().toISOString();
      await queuePendingOfflineCheckout(active.client, active.identity, payload, createdAt);
      setPendingOfflineCheckouts(await listPendingOfflineCheckouts(active.client, active.identity));
      return { kind: 'pending_offline_checkout' as const, checkoutRequestId: payload.checkoutRequestId, createdAt };
    };

    try {
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const error = new Error(json.error || 'Checkout failed.');
        if (res.status >= 500) return await queueLocally(error);
        throw error;
      }
      await fetchBootstrap();
      return json.order as Order;
    } catch (error) {
      if (error instanceof TypeError) {
        return await queueLocally(new Error('Server connection was lost during checkout.'));
      }
      throw error;
    }
  };

  const handleSyncPendingCheckouts = async (): Promise<Order[]> => {
    if (pendingSyncInFlightRef.current) {
      throw new Error('A pending checkout synchronization is already running on this device.');
    }
    pendingSyncInFlightRef.current = true;
    try {
    const active = localDatabaseRef.current;
    if (!authToken || !authUser || !active || localDatabaseStatus !== 'ready' ||
        active.identity.tenantId !== authUser.tenantId ||
        active.identity.actorId !== authUser.id) {
      throw new Error('Pending checkout sync requires the same authenticated tenant/staff account and ready local SQLite storage.');
    }

    const pending = await listPendingOfflineCheckouts(active.client, active.identity);
    const syncedOrders: Order[] = [];
    for (const checkout of pending) {
      if (checkout.request.shiftId === undefined) {
        const reason = 'This saved checkout predates checkout-time shift identity. It cannot be assigned safely to the current shift; review the original cash shift and reconcile manually before retrying.';
        await recordPendingOfflineCheckoutSyncError(active.client, active.identity, checkout.checkoutRequestId, {
          status: 428,
          message: reason,
        });
        setPendingOfflineCheckouts(await listPendingOfflineCheckouts(active.client, active.identity));
        throw new Error(reason);
      }
      const hasApprovedPriceSnapshot =
        typeof checkout.request.expectedTotalMmk === 'number' &&
        Number.isFinite(checkout.request.expectedTotalMmk) &&
        checkout.request.items.every((item) =>
          typeof item.expectedUnitPriceMmk === 'number' && Number.isFinite(item.expectedUnitPriceMmk)
        );
      if (!hasApprovedPriceSnapshot) {
        const reason = 'This saved checkout predates price snapshots. Review the cart and current total before creating a new checkout; it will not be replayed automatically.';
        await recordPendingOfflineCheckoutSyncError(active.client, active.identity, checkout.checkoutRequestId, {
          status: 428,
          message: reason,
        });
        setPendingOfflineCheckouts(await listPendingOfflineCheckouts(active.client, active.identity));
        throw new Error(reason);
      }
      let response: Response;
      try {
        response = await fetch('/api/orders', {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify(checkout.request),
        });
      } catch {
        await recordPendingOfflineCheckoutSyncError(active.client, active.identity, checkout.checkoutRequestId, {
          status: null,
          message: 'Connection failed. Reconnect and retry; the original checkout intent is unchanged.',
        });
        setPendingOfflineCheckouts(await listPendingOfflineCheckouts(active.client, active.identity));
        throw Object.assign(
          new Error(`Connection failed while syncing checkout ${checkout.checkoutRequestId}. It remains safely stored as Pending Sync.`),
          { retryable: true },
        );
      }
      const json = await response.json().catch(() => ({})) as {
        error?: string;
        order?: { id?: string; displayId?: string; tenantId?: string; checkoutRequestId?: string; totalMmk?: number };
        syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
      };
      if (response.status === 401) {
        await fetchBootstrap();
        throw new Error('Your session expired while syncing. Sign in again; the pending checkout remains safely stored on this device.');
      }
      if (!response.ok) {
        const reason = json.error || `Server returned HTTP ${response.status}.`;
        await recordPendingOfflineCheckoutSyncError(active.client, active.identity, checkout.checkoutRequestId, {
          status: response.status,
          message: reason,
        });
        setPendingOfflineCheckouts(await listPendingOfflineCheckouts(active.client, active.identity));
        throw Object.assign(
          new Error(`Checkout ${checkout.checkoutRequestId} needs review (HTTP ${response.status}): ${reason}. Original intent remains unchanged; no local order or payment was finalized.`),
          { retryable: response.status >= 500 },
        );
      }
      if (!json.order || !json.syncReceipt ||
          json.syncReceipt.eventId !== checkout.checkoutRequestId ||
          json.syncReceipt.tenantId !== active.identity.tenantId ||
          typeof json.syncReceipt.acceptedRevision !== 'number' || !Number.isSafeInteger(json.syncReceipt.acceptedRevision) || json.syncReceipt.acceptedRevision <= 0 ||
          json.order.checkoutRequestId !== checkout.checkoutRequestId ||
          json.order.tenantId !== active.identity.tenantId ||
          typeof json.order.id !== 'string' ||
          typeof json.order.displayId !== 'string' ||
          typeof json.order.totalMmk !== 'number') {
        throw new Error(`Server response for checkout ${checkout.checkoutRequestId} did not include a matching order and sync receipt. The local item remains pending for a safe retry.`);
      }

      await acknowledgePendingOfflineCheckout(
        active.client,
        active.identity,
        checkout.checkoutRequestId,
        {
          eventId: json.syncReceipt.eventId,
          tenantId: json.syncReceipt.tenantId,
          acceptedRevision: json.syncReceipt.acceptedRevision,
        },
        {
          id: json.order.id,
          displayId: json.order.displayId,
          tenantId: json.order.tenantId,
          checkoutRequestId: json.order.checkoutRequestId,
          totalMmk: json.order.totalMmk,
        },
      );
      syncedOrders.push(json.order as Order);
      setPendingOfflineCheckouts(await listPendingOfflineCheckouts(active.client, active.identity));
    }

    if (syncedOrders.length > 0) await fetchBootstrap();
    return syncedOrders;
    } finally {
      pendingSyncInFlightRef.current = false;
    }
  };

  const handleSyncPendingInventoryApprovals = async (): Promise<void> => {
    if (inventoryApprovalSyncInFlightRef.current) {
      throw new Error('Inventory approval synchronization is already running on this device.');
    }
    const active = localDatabaseRef.current;
    if (!authToken || !authUser || !active || localDatabaseStatus !== 'ready' ||
        active.identity.tenantId !== authUser.tenantId ||
        active.identity.actorId !== authUser.id) {
      throw new Error('Inventory approval sync requires the same authenticated tenant/staff account and ready local SQLite storage.');
    }
    inventoryApprovalSyncInFlightRef.current = true;
    try {
      const pending = await listPendingOfflineInventoryApprovals(active.client, active.identity);
      for (const request of pending) {
        let response: Response;
        try {
          response = await fetch('/api/inventory-approvals', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({
              action: request.action, tenantId: request.tenantId, productId: request.productId,
              summary: request.summary, payload: request.payload, syncEventId: request.requestId,
            }),
          });
        } catch {
          throw Object.assign(
            new Error(`Connection failed while syncing inventory approval ${request.requestId}. It remains safely stored as Pending Sync.`),
            { retryable: true },
          );
        }
        const json = await response.json().catch(() => ({})) as {
          error?: string;
          request?: { id?: string; tenantId?: string };
          syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
        };
        if (response.status === 401) {
          await fetchBootstrap(undefined, true);
          throw new Error('Your session expired while syncing an inventory approval. Sign in again; the request remains safely stored.');
        }
        if (!response.ok) {
          const reason = json.error || `Server returned HTTP ${response.status}.`;
          throw Object.assign(
            new Error(`Inventory approval ${request.requestId} needs review (HTTP ${response.status}): ${reason}. Original request remains unchanged.`),
            { retryable: response.status >= 500 },
          );
        }
        if (!json.request || json.request.tenantId !== active.identity.tenantId ||
            !json.syncReceipt || json.syncReceipt.eventId !== request.requestId ||
            json.syncReceipt.tenantId !== active.identity.tenantId ||
            typeof json.syncReceipt.acceptedRevision !== 'number' ||
            !Number.isSafeInteger(json.syncReceipt.acceptedRevision) || json.syncReceipt.acceptedRevision <= 0) {
          throw new Error(`Server response for inventory approval ${request.requestId} did not include a matching request and sync receipt. The local item remains pending for a safe retry.`);
        }
        await acknowledgePendingOfflineInventoryApproval(active.client, active.identity, request.requestId, {
          eventId: json.syncReceipt.eventId,
          tenantId: json.syncReceipt.tenantId,
          acceptedRevision: json.syncReceipt.acceptedRevision,
        });
        setPendingOfflineInventoryApprovals(await listPendingOfflineInventoryApprovals(active.client, active.identity));
      }
      if (pending.length > 0) {
        await fetchInventoryApprovals();
        await fetchBootstrap(undefined, true);
      }
    } finally {
      inventoryApprovalSyncInFlightRef.current = false;
    }
  };

  const handleSyncPendingCustomerCommands = async (): Promise<void> => {
    if (customerCommandSyncInFlightRef.current) {
      throw new Error('Customer synchronization is already running on this device.');
    }
    const active = localDatabaseRef.current;
    if (!authToken || !authUser || !active || localDatabaseStatus !== 'ready' ||
        active.identity.tenantId !== authUser.tenantId || active.identity.actorId !== authUser.id) {
      throw new Error('Customer sync requires the same authenticated tenant/staff account and ready local SQLite storage.');
    }
    customerCommandSyncInFlightRef.current = true;
    try {
      const pendingCommands = await listPendingOfflineCustomerCommands(active.client, active.identity);
      for (const pending of pendingCommands) {
        let endpoint = '';
        let method: 'POST' | 'PATCH' = 'POST';
        let body: Record<string, unknown> = {};
        if (pending.command.commandType === 'customer_create') {
          endpoint = '/api/customers';
          body = pending.command.customer as unknown as Record<string, unknown>;
        } else if (pending.command.commandType === 'customer_update') {
          endpoint = `/api/customers/${encodeURIComponent(pending.command.customerId)}`;
          method = 'PATCH';
          body = pending.command.patch as Record<string, unknown>;
        } else {
          endpoint = `/api/customers/${encodeURIComponent(pending.command.customerId)}/credit`;
          body = pending.command.transaction as unknown as Record<string, unknown>;
        }
        let response: Response;
        try {
          response = await fetch(endpoint, {
            method, headers: authHeaders(),
            body: JSON.stringify({ ...body, syncEventId: pending.eventId }),
          });
        } catch {
          throw Object.assign(
            new Error(`Connection failed while syncing customer command ${pending.eventId}; it remains safely pending.`),
            { retryable: true },
          );
        }
        const json = await response.json().catch(() => ({})) as {
          error?: string;
          syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
        };
        if (response.status === 401) {
          await fetchBootstrap(undefined, true);
          throw new Error('Session expired while syncing a customer command. The original local command remains pending.');
        }
        if (!response.ok) {
          const message = json.error || `Server returned HTTP ${response.status}.`;
          if (response.status >= 500) {
            throw Object.assign(new Error(`Customer command ${pending.eventId} remains safely pending: ${message}`), { retryable: true });
          }
          // A 4xx may represent a real business-rule conflict (e.g. credit balance
          // changed while offline). Keep the private intent for explicit review.
          throw new Error(`Customer command ${pending.eventId} needs review and was not discarded: ${message}`);
        }
        if (!json.syncReceipt || json.syncReceipt.eventId !== pending.eventId ||
            json.syncReceipt.tenantId !== active.identity.tenantId ||
            typeof json.syncReceipt.acceptedRevision !== 'number' ||
            !Number.isSafeInteger(json.syncReceipt.acceptedRevision) || json.syncReceipt.acceptedRevision <= 0) {
          throw new Error(`Customer command ${pending.eventId} received no matching server receipt; it remains pending for a safe retry.`);
        }
        await acknowledgePendingOfflineCustomerCommand(active.client, active.identity, pending.eventId, {
          eventId: json.syncReceipt.eventId,
          tenantId: json.syncReceipt.tenantId,
          acceptedRevision: json.syncReceipt.acceptedRevision,
        });
        setPendingOfflineCustomerCommands(await listPendingOfflineCustomerCommands(active.client, active.identity));
      }
      if (pendingCommands.length > 0) await fetchBootstrap(undefined, true);
    } finally {
      customerCommandSyncInFlightRef.current = false;
    }
  };

  const handleSyncPendingExpenses = async (): Promise<void> => {
    if (expenseSyncInFlightRef.current) throw new Error('Expense synchronization is already running on this device.');
    const active = localDatabaseRef.current;
    if (!authToken || !authUser || !active || localDatabaseStatus !== 'ready' ||
        active.identity.tenantId !== authUser.tenantId || active.identity.actorId !== authUser.id) {
      throw new Error('Expense sync requires the same authenticated tenant/staff account and ready local SQLite storage.');
    }
    const pendingExpenses = await listPendingOfflineExpenses(active.client, active.identity);
    // Cashiers have no permission to create expenses. An empty actor-scoped queue
    // is a no-op and must not block their independent checkout synchronization.
    if (pendingExpenses.length === 0) return;
    if (!['store_owner', 'manager'].includes(authUser.role)) {
      throw new Error('Pending expense commands require an authorized Manager/Owner session.');
    }
    expenseSyncInFlightRef.current = true;
    try {
      for (const pending of pendingExpenses) {
        let response: Response;
        try {
          response = await fetch('/api/expenses', {
            method: 'POST', headers: authHeaders(),
            body: JSON.stringify({
              tenantId: pending.tenantId, category: pending.expense.category,
              title: pending.expense.title, amountMmk: pending.expense.amountMmk,
              paidFromCashDrawer: false, syncEventId: pending.eventId,
            }),
          });
        } catch {
          throw Object.assign(
            new Error(`Connection failed while syncing expense ${pending.eventId}; it remains safely pending.`),
            { retryable: true },
          );
        }
        const json = await response.json().catch(() => ({})) as {
          error?: string;
          syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
        };
        if (response.status === 401) {
          await fetchBootstrap(undefined, true);
          throw new Error('Session expired while syncing an expense. The original local expense remains pending.');
        }
        if (!response.ok) {
          const message = json.error || `Server returned HTTP ${response.status}.`;
          if (response.status >= 500) {
            throw Object.assign(new Error(`Expense ${pending.eventId} remains safely pending: ${message}`), { retryable: true });
          }
          throw new Error(`Expense ${pending.eventId} needs review and was not discarded: ${message}`);
        }
        if (!json.syncReceipt || json.syncReceipt.eventId !== pending.eventId ||
            json.syncReceipt.tenantId !== active.identity.tenantId ||
            typeof json.syncReceipt.acceptedRevision !== 'number' ||
            !Number.isSafeInteger(json.syncReceipt.acceptedRevision) || json.syncReceipt.acceptedRevision <= 0) {
          throw new Error(`Expense ${pending.eventId} received no matching server receipt; it remains pending.`);
        }
        await acknowledgePendingOfflineExpense(active.client, active.identity, pending.eventId, {
          eventId: json.syncReceipt.eventId, tenantId: json.syncReceipt.tenantId,
          acceptedRevision: json.syncReceipt.acceptedRevision,
        });
        setPendingOfflineExpenses(await listPendingOfflineExpenses(active.client, active.identity));
      }
      if (pendingExpenses.length > 0) await fetchBootstrap(undefined, true);
    } finally {
      expenseSyncInFlightRef.current = false;
    }
  };

  const handleSyncPendingFloorCommands = async (): Promise<void> => {
    if (floorSyncInFlightRef.current) throw new Error('Floor synchronization is already running on this device.');
    const active = localDatabaseRef.current;
    if (!authToken || !authUser || !active || localDatabaseStatus !== 'ready' ||
        active.identity.tenantId !== authUser.tenantId || active.identity.actorId !== authUser.id) {
      throw new Error('Floor sync requires the same authenticated tenant/staff account and ready local SQLite storage.');
    }
    const pendingCommands = await listPendingOfflineFloorCommands(active.client, active.identity);
    if (pendingCommands.length === 0) return;
    floorSyncInFlightRef.current = true;
    try {
      for (const pending of pendingCommands) {
        let response: Response;
        try {
          if (pending.command.commandType === 'held_ticket_create') {
            response = await fetch('/api/held-tickets', {
              method: 'POST', headers: authHeaders(),
              body: JSON.stringify({ ...pending.command.ticket, syncEventId: pending.eventId }),
            });
          } else if ('tableId' in pending.command) {
            response = await fetch(`/api/tables/${encodeURIComponent(pending.command.tableId)}`, {
              method: 'PATCH', headers: authHeaders(),
              body: JSON.stringify({
                status: pending.command.status, baseStatus: pending.command.baseStatus,
                syncEventId: pending.eventId,
              }),
            });
          } else {
            response = await fetch(`/api/orders/${encodeURIComponent(pending.command.orderId)}/status`, {
              method: 'PATCH', headers: authHeaders(),
              body: JSON.stringify({
                kitchenStatus: pending.command.status,
                baseKitchenStatus: pending.command.baseStatus,
                syncEventId: pending.eventId,
              }),
            });
          }
        } catch {
          throw Object.assign(new Error(`Connection failed while syncing floor command ${pending.eventId}; it remains safely pending.`), { retryable: true });
        }
        const json = await response.json().catch(() => ({})) as {
          error?: string; syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
        };
        if (response.status === 401) {
          await fetchBootstrap(undefined, true);
          throw new Error('Session expired while syncing a floor command. The original local command remains pending.');
        }
        if (!response.ok) {
          const message = json.error || `Server returned HTTP ${response.status}.`;
          if (response.status >= 500) {
            throw Object.assign(new Error(`Floor command ${pending.eventId} remains safely pending: ${message}`), { retryable: true });
          }
          throw new Error(`Floor command ${pending.eventId} needs review and was not discarded: ${message}`);
        }
        if (!json.syncReceipt || json.syncReceipt.eventId !== pending.eventId ||
            json.syncReceipt.tenantId !== active.identity.tenantId ||
            typeof json.syncReceipt.acceptedRevision !== 'number' ||
            !Number.isSafeInteger(json.syncReceipt.acceptedRevision) || json.syncReceipt.acceptedRevision <= 0) {
          throw new Error(`Floor command ${pending.eventId} received no matching server receipt; it remains pending.`);
        }
        await acknowledgePendingOfflineFloorCommand(active.client, active.identity, pending.eventId, {
          eventId: json.syncReceipt.eventId, tenantId: json.syncReceipt.tenantId,
          acceptedRevision: json.syncReceipt.acceptedRevision,
        });
        setPendingOfflineFloorCommands(await listPendingOfflineFloorCommands(active.client, active.identity));
      }
      await fetchBootstrap(undefined, true);
    } finally {
      floorSyncInFlightRef.current = false;
    }
  };

  const handleSyncPendingOfflineWork = async (): Promise<Order[]> => {
    if (offlineWorkSyncInFlightRef.current) {
      throw new Error('Offline synchronization is already running on this device.');
    }
    offlineWorkSyncInFlightRef.current = true;
    try {
      // Customer creation must be accepted before an offline checkout that
      // references that customer can pass the server's existing validation.
      await handleSyncPendingCustomerCommands();
      await handleSyncPendingExpenses();
      await handleSyncPendingFloorCommands();
      const orders = await handleSyncPendingCheckouts();
      await handleSyncPendingInventoryApprovals();
      return orders;
    } finally {
      offlineWorkSyncInFlightRef.current = false;
    }
  };

  const automaticSyncHandlerRef = useRef(handleSyncPendingOfflineWork);
  automaticSyncHandlerRef.current = handleSyncPendingOfflineWork;

  useEffect(() => {
    if (!authToken || !authUser || authUser.role === 'super_admin' ||
        localDatabaseStatus !== 'ready' || (pendingOfflineCheckouts.length === 0 && pendingOfflineInventoryApprovals.length === 0 && pendingOfflineCustomerCommands.length === 0 && pendingOfflineExpenses.length === 0 && pendingOfflineFloorCommands.length === 0)) return;
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return;

    let cancelled = false;
    const state = automaticSyncStateRef.current;
    const clearRetry = () => {
      if (state.timer !== null) {
        window.clearTimeout(state.timer);
        state.timer = null;
      }
    };
    const attemptSync = async () => {
      if (cancelled || !navigator.onLine || offlineWorkSyncInFlightRef.current) return;
      try {
        await automaticSyncHandlerRef.current();
        state.attempts = 0;
        clearRetry();
      } catch (error) {
        const retryable = Boolean(error && typeof error === 'object' && 'retryable' in error &&
          (error as { retryable?: unknown }).retryable === true);
        if (!retryable || cancelled) {
          if (!cancelled && error instanceof Error) setLocalDatabaseError(error.message);
          return;
        }
        state.attempts = Math.min(state.attempts + 1, 8);
        const delayMs = Math.min(1000 * (2 ** (state.attempts - 1)), 120000);
        clearRetry();
        state.timer = window.setTimeout(() => {
          state.timer = null;
          void attemptSync();
        }, delayMs);
      }
    };
    const handleOnline = () => {
      state.attempts = 0;
      clearRetry();
      state.timer = window.setTimeout(() => {
        state.timer = null;
        void attemptSync();
      }, 0);
    };

    window.addEventListener('online', handleOnline);
    if (navigator.onLine) handleOnline();
    return () => {
      cancelled = true;
      window.removeEventListener('online', handleOnline);
      clearRetry();
    };
  }, [authToken, authUser?.id, authUser?.tenantId, authUser?.role, localDatabaseStatus, pendingOfflineCheckouts.length, pendingOfflineInventoryApprovals.length, pendingOfflineCustomerCommands.length, pendingOfflineExpenses.length, pendingOfflineFloorCommands.length]);

  const handleHoldTicket = async (payload: {
    tenantId: string; label: string; customerName: string; customerPhone?: string;
    tableId?: string; serviceType?: 'dine_in' | 'takeaway'; discountMmk: number; items: CartItem[];
  }) => {
    const eventId = crypto.randomUUID();
    const pending: PendingOfflineFloorCommand = {
      eventId, tenantId: payload.tenantId, aggregateId: `hold_${eventId}`,
      operation: 'create', occurredAt: new Date().toISOString(),
      command: { commandType: 'held_ticket_create', ticket: payload },
    };
    const active = localDatabaseRef.current;
    try {
      const response = await fetch('/api/held-tickets', {
        method: 'POST', headers: authHeaders(),
        body: JSON.stringify({ ...payload, syncEventId: eventId }),
      });
      const json = await response.json().catch(() => ({})) as {
        error?: string; syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
      };
      if (!response.ok) {
        if (response.status < 500) throw new Error(json.error || 'Unable to hold bill.');
        throw Object.assign(new Error(json.error || 'Held ticket service is unavailable.'), { retryable: true });
      }
      if (!json.syncReceipt || json.syncReceipt.eventId !== eventId ||
          json.syncReceipt.tenantId !== payload.tenantId ||
          typeof json.syncReceipt.acceptedRevision !== 'number' ||
          !Number.isSafeInteger(json.syncReceipt.acceptedRevision) || json.syncReceipt.acceptedRevision <= 0) {
        throw new Error('Held ticket response did not include a matching sync receipt.');
      }
      if (active && active.identity.tenantId === payload.tenantId && active.identity.actorId === authUser?.id) {
        const queued = await listPendingOfflineFloorCommands(active.client, active.identity);
        if (queued.some((item) => item.eventId === eventId)) {
          await acknowledgePendingOfflineFloorCommand(active.client, active.identity, eventId, {
            eventId, tenantId: payload.tenantId, acceptedRevision: json.syncReceipt.acceptedRevision,
          });
          setPendingOfflineFloorCommands(await listPendingOfflineFloorCommands(active.client, active.identity));
        }
      }
      await fetchBootstrap(undefined, true);
    } catch (error) {
      const retryable = error instanceof TypeError ||
        Boolean(error && typeof error === 'object' && 'retryable' in error &&
          (error as { retryable?: unknown }).retryable === true);
      if (!retryable || !active || localDatabaseStatus !== 'ready' || !authUser ||
          active.identity.tenantId !== payload.tenantId || active.identity.tenantId !== authUser.tenantId ||
          active.identity.actorId !== authUser.id) throw error;
      await queuePendingOfflineFloorCommand(active.client, active.identity, pending);
      setPendingOfflineFloorCommands(await listPendingOfflineFloorCommands(active.client, active.identity));
      const localTicket: PosDatabase['heldTickets'][number] = {
        id: pending.aggregateId, ...payload, createdAt: pending.occurredAt,
      };
      setData((previous) => previous ? {
        ...previous,
        heldTickets: [localTicket, ...previous.heldTickets.filter((item) => item.id !== localTicket.id)],
      } : previous);
      setLocalDatabaseError('Held bill saved privately on this device and will sync when online.');
    }
  };

  const handleDeleteHeldTicket = async (ticketId: string) => {
    const res = await fetch(`/api/held-tickets/${ticketId}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      throw new Error(json.error || 'Unable to remove held bill.');
    }
    await fetchBootstrap();
  };

  const handleUpdateTableStatus = async (
    tableId: string,
    status: 'available' | 'occupied' | 'billing'
  ) => {
    const table = data?.tables.find((item) => item.id === tableId && item.tenantId === authUser?.tenantId);
    if (!table) throw new Error('Table is not available in the authenticated tenant snapshot.');
    const eventId = crypto.randomUUID();
    const pending: PendingOfflineFloorCommand = {
      eventId, tenantId: table.tenantId, aggregateId: table.id,
      operation: 'update', occurredAt: new Date().toISOString(),
      command: { commandType: 'table_status', tableId, baseStatus: table.status, status },
    };
    const active = localDatabaseRef.current;
    try {
      const response = await fetch(`/api/tables/${encodeURIComponent(tableId)}`, {
        method: 'PATCH', headers: authHeaders(),
        body: JSON.stringify({ status, baseStatus: table.status, syncEventId: eventId }),
      });
      const json = await response.json().catch(() => ({})) as {
        error?: string; syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
      };
      if (!response.ok) {
        if (response.status < 500) throw new Error(json.error || `Table status update rejected (HTTP ${response.status}).`);
        throw Object.assign(new Error(json.error || 'Table service is temporarily unavailable.'), { retryable: true });
      }
      if (!json.syncReceipt || json.syncReceipt.eventId !== eventId ||
          json.syncReceipt.tenantId !== table.tenantId ||
          typeof json.syncReceipt.acceptedRevision !== 'number' ||
          !Number.isSafeInteger(json.syncReceipt.acceptedRevision) || json.syncReceipt.acceptedRevision <= 0) {
        throw new Error('Table response did not include a matching sync receipt.');
      }
      if (active && active.identity.tenantId === table.tenantId && active.identity.actorId === authUser?.id) {
        const queued = await listPendingOfflineFloorCommands(active.client, active.identity);
        if (queued.some((item) => item.eventId === eventId)) {
          await acknowledgePendingOfflineFloorCommand(active.client, active.identity, eventId, {
            eventId, tenantId: table.tenantId, acceptedRevision: json.syncReceipt.acceptedRevision,
          });
          setPendingOfflineFloorCommands(await listPendingOfflineFloorCommands(active.client, active.identity));
        }
      }
      await fetchBootstrap(undefined, true);
    } catch (error) {
      const retryable = error instanceof TypeError ||
        Boolean(error && typeof error === 'object' && 'retryable' in error &&
          (error as { retryable?: unknown }).retryable === true);
      if (!retryable || !active || localDatabaseStatus !== 'ready' || !authUser ||
          active.identity.tenantId !== table.tenantId || active.identity.actorId !== authUser.id) throw error;
      await queuePendingOfflineFloorCommand(active.client, active.identity, pending);
      setPendingOfflineFloorCommands(await listPendingOfflineFloorCommands(active.client, active.identity));
      setData((previous) => previous ? {
        ...previous,
        tables: previous.tables.map((item) => item.id === tableId ? {
          ...item, status, ...(status === 'available' ? { activeOrderId: undefined } : {}),
        } : item),
      } : previous);
      setLocalDatabaseError('Table status saved privately on this device. Server will validate it against the latest table state when online.');
    }
  };

  const handleAddTable = async (payload: { tenantId: string; label: string; seats: number }) => {
    const res = await fetch('/api/tables', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || 'Unable to add table.');
    await fetchBootstrap();
  };

  const handleDeleteTable = async (tableId: string) => {
    const res = await fetch(`/api/tables/${tableId}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      throw new Error(json.error || 'Unable to delete table.');
    }
    await fetchBootstrap();
  };

  const handleAdvanceKitchen = async (orderId: string, kitchenStatus: KitchenStatus) => {
    const order = data?.orders.find((item) => item.id === orderId && item.tenantId === authUser?.tenantId);
    if (!order) throw new Error('Order is not available in the authenticated tenant snapshot.');
    const baseKitchenStatus = order.kitchenStatus || 'pending';
    const eventId = crypto.randomUUID();
    const pending: PendingOfflineFloorCommand = {
      eventId, tenantId: order.tenantId, aggregateId: order.id,
      operation: 'update', occurredAt: new Date().toISOString(),
      command: { commandType: 'order_kitchen_status', orderId, baseStatus: baseKitchenStatus, status: kitchenStatus },
    };
    const active = localDatabaseRef.current;
    try {
      const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/status`, {
        method: 'PATCH', headers: authHeaders(),
        body: JSON.stringify({ kitchenStatus, baseKitchenStatus, syncEventId: eventId }),
      });
      const json = await response.json().catch(() => ({})) as {
        error?: string; syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
      };
      if (!response.ok) {
        if (response.status < 500) throw new Error(json.error || `Kitchen status update rejected (HTTP ${response.status}).`);
        throw Object.assign(new Error(json.error || 'Kitchen status service is unavailable.'), { retryable: true });
      }
      if (!json.syncReceipt || json.syncReceipt.eventId !== eventId ||
          json.syncReceipt.tenantId !== order.tenantId ||
          typeof json.syncReceipt.acceptedRevision !== 'number' ||
          !Number.isSafeInteger(json.syncReceipt.acceptedRevision) || json.syncReceipt.acceptedRevision <= 0) {
        throw new Error('Kitchen status response did not include a matching sync receipt.');
      }
      if (active && active.identity.tenantId === order.tenantId && active.identity.actorId === authUser?.id) {
        const queued = await listPendingOfflineFloorCommands(active.client, active.identity);
        if (queued.some((item) => item.eventId === eventId)) {
          await acknowledgePendingOfflineFloorCommand(active.client, active.identity, eventId, {
            eventId, tenantId: order.tenantId, acceptedRevision: json.syncReceipt.acceptedRevision,
          });
          setPendingOfflineFloorCommands(await listPendingOfflineFloorCommands(active.client, active.identity));
        }
      }
      await fetchBootstrap(undefined, true);
    } catch (error) {
      const retryable = error instanceof TypeError ||
        Boolean(error && typeof error === 'object' && 'retryable' in error &&
          (error as { retryable?: unknown }).retryable === true);
      if (!retryable || !active || localDatabaseStatus !== 'ready' || !authUser ||
          active.identity.tenantId !== order.tenantId || active.identity.actorId !== authUser.id) throw error;
      await queuePendingOfflineFloorCommand(active.client, active.identity, pending);
      setPendingOfflineFloorCommands(await listPendingOfflineFloorCommands(active.client, active.identity));
      setData((previous) => previous ? {
        ...previous,
        orders: previous.orders.map((item) => item.id === orderId ? { ...item, kitchenStatus } : item),
        tables: kitchenStatus === 'served' && order.tableId
          ? previous.tables.map((item) => item.id === order.tableId ? { ...item, status: 'available', activeOrderId: undefined } : item)
          : previous.tables,
      } : previous);
      setLocalDatabaseError('Kitchen status saved privately on this device. Server will validate it against the latest order state when online.');
    }
  };

  const handleRefundOrder = async (
    orderId: string,
    payload: {
      action: 'refund' | 'exchange';
      reason: string;
      settlement: RefundSettlementMethod;
      restockItems: boolean;
      idempotencyKey: string;
      items: Array<{ orderLineId?: string; productId: string; variantId: string; quantity: number }>;
    }
  ) => {
    const res = await fetch(`/api/orders/${orderId}/refund`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(payload),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(json.error || 'Refund processing failed.'), { status: res.status });
    await fetchBootstrap();
  };

  const handleCreateProduct = async (payload: {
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
  }) => {
    await submitInventoryApproval('product_create', payload.tenantId, payload as unknown as Record<string, unknown>, `Create product: ${payload.title}`);
  };

  const handleBulkImportProducts = async (payload: {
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
  }): Promise<BulkImportResult> => {
    const summary = payload.importMode === 'restock_existing' ? `Inventory In request (${payload.rows.length} existing item(s))` : `CSV import request (${payload.rows.length} rows)`;
    const request = await submitInventoryApproval('bulk_import', payload.tenantId, payload as unknown as Record<string, unknown>, summary);
    return { createdProducts: 0, createdVariants: 0, updatedVariants: 0, skippedRows: 0, errors: [], approvalRequestId: request.id };
  };

  const handleSubmitPricingRule = async (
    payload: Record<string, unknown>, summary: string, productId: string,
  ) => {
    await submitInventoryApproval('pricing_rule_upsert', activeTenantId, payload, summary, productId);
  };

  const handleSubmitBulkPricing = async (payload: Record<string, unknown>, summary: string) => {
    await submitInventoryApproval('bulk_price_update', activeTenantId, payload, summary);
  };

  const handleUpdateProduct = async (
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
  ) => {
    await submitInventoryApproval('product_update', activeTenantId, { productId, changes: payload }, `Update product: ${payload.title || productId}`, productId);
  };

  const handleDeleteProduct = async (productId: string) => {
    await submitInventoryApproval('product_delete', activeTenantId, { productId }, `Delete product: ${productId}`, productId);
  };

  const handleAdjustStock = async (productId: string, variantId: string, delta: number) => {
    await submitInventoryApproval('stock_adjustment', activeTenantId, { productId, variantId, delta }, `Stock adjustment: ${productId} (${delta > 0 ? '+' : ''}${delta})`, productId);
  };

  const handleCreateItemLedger = async (
    productId: string,
    payload: {
      variantId: string;
      type: 'opening_stock' | 'purchase_in' | 'damage_out' | 'adjustment';
      qtyDelta: number;
      unitCostMmk?: number;
      referenceId?: string;
      note: string;
    }
  ) => {
    await submitInventoryApproval('ledger_entry', activeTenantId, { productId, ...payload }, `Manual ledger entry: ${productId}`, productId);
  };

  const queueOrSendCustomerCommand = async (
    pending: PendingOfflineCustomerCommand,
    endpoint: string,
    method: 'POST' | 'PATCH',
    body: Record<string, unknown>,
  ): Promise<void> => {
    const active = localDatabaseRef.current;
    const postBody = { ...body, syncEventId: pending.eventId };
    try {
      const response = await fetch(endpoint, {
        method, headers: authHeaders(), body: JSON.stringify(postBody),
      });
      const json = await response.json().catch(() => ({})) as {
        error?: string;
        syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
      };
      if (!response.ok) {
        if (response.status < 500) throw new Error(json.error || `Customer command rejected (HTTP ${response.status}).`);
        throw Object.assign(new Error(json.error || `Customer service unavailable (HTTP ${response.status}).`), { retryable: true });
      }
      if (!json.syncReceipt || json.syncReceipt.eventId !== pending.eventId ||
          json.syncReceipt.tenantId !== pending.tenantId ||
          typeof json.syncReceipt.acceptedRevision !== 'number' ||
          !Number.isSafeInteger(json.syncReceipt.acceptedRevision) || json.syncReceipt.acceptedRevision <= 0) {
        throw new Error('Server did not return a matching customer sync receipt; local command remains pending for a safe retry.');
      }
      if (active && active.identity.tenantId === pending.tenantId && active.identity.actorId === authUser?.id) {
        const existingPending = await listPendingOfflineCustomerCommands(active.client, active.identity);
        if (existingPending.some((item) => item.eventId === pending.eventId)) {
          await acknowledgePendingOfflineCustomerCommand(active.client, active.identity, pending.eventId, {
            eventId: json.syncReceipt.eventId,
            tenantId: json.syncReceipt.tenantId,
            acceptedRevision: json.syncReceipt.acceptedRevision,
          });
          setPendingOfflineCustomerCommands(await listPendingOfflineCustomerCommands(active.client, active.identity));
        }
      }
      await fetchBootstrap(undefined, true);
    } catch (error) {
      const retryable = error instanceof TypeError ||
        Boolean(error && typeof error === 'object' && 'retryable' in error &&
          (error as { retryable?: unknown }).retryable === true);
      if (!retryable || !active || localDatabaseStatus !== 'ready' || !authUser ||
          active.identity.tenantId !== pending.tenantId ||
          active.identity.tenantId !== authUser.tenantId ||
          active.identity.actorId !== authUser.id) throw error;
      if (pending.command.commandType === 'customer_credit' &&
          pending.command.transaction.type === 'repayment' &&
          (pending.command.transaction.paymentChannel || 'cash') === 'cash') {
        throw new Error('Cash credit repayments cannot be queued offline because they must be attributed to the original cash shift. Use a verified non-cash channel or reconnect first.');
      }
      if (pending.command.commandType === 'customer_credit' &&
          pending.command.transaction.type !== 'repayment' && authUser.role === 'cashier') {
        throw new Error('Cashier accounts cannot create offline credit sales or manual adjustments; Manager/Owner approval is required.');
      }
      await queuePendingOfflineCustomerCommand(active.client, active.identity, pending);
      setPendingOfflineCustomerCommands(await listPendingOfflineCustomerCommands(active.client, active.identity));
      const queuedCommand = pending.command;
      if (queuedCommand.commandType === 'customer_create') {
        const customer: Customer = {
          id: pending.aggregateId,
          ...queuedCommand.customer,
          loyaltyPoints: 0, totalSpentMmk: 0, visitCount: 0,
          creditBalanceMmk: queuedCommand.customer.creditBalanceMmk || 0,
          createdAt: pending.occurredAt,
        };
        setData((previous) => previous ? {
          ...previous,
          customers: [customer, ...previous.customers.filter((item) => item.id !== customer.id)],
        } : previous);
      } else if (queuedCommand.commandType === 'customer_update') {
        setData((previous) => previous ? {
          ...previous,
          customers: previous.customers.map((item) =>
            item.id === queuedCommand.customerId ? { ...item, ...queuedCommand.patch } : item
          ),
        } : previous);
      } else {
        setData((previous) => {
          if (!previous) return previous;
          const customer = previous.customers.find((item) => item.id === queuedCommand.customerId);
          if (!customer) return previous;
          const tx = queuedCommand.commandType === 'customer_credit' ? queuedCommand.transaction : null;
          if (!tx) return previous;
          const delta = tx.type === 'repayment' ? -tx.amountMmk :
            tx.type === 'credit_sale' ? tx.amountMmk : (tx.deltaSign === -1 ? -tx.amountMmk : tx.amountMmk);
          const balance = Math.max(0, customer.creditBalanceMmk + delta);
          const transaction = {
            id: pending.eventId, tenantId: customer.tenantId, customerId: customer.id,
            customerName: customer.name, type: tx.type, amountMmk: tx.amountMmk,
            balanceAfterMmk: balance, paymentChannel: tx.paymentChannel, note: tx.note || 'Pending offline credit transaction',
            recordedBy: authUser?.name || '', createdAt: pending.occurredAt,
          } as PosDatabase['creditTransactions'][number];
          return {
            ...previous,
            customers: previous.customers.map((item) => item.id === customer.id ? { ...item, creditBalanceMmk: balance } : item),
            creditTransactions: [transaction, ...previous.creditTransactions.filter((item) => item.id !== transaction.id)],
          };
        });
      }
      setLocalDatabaseError('Customer change saved privately on this device and will sync when the connection returns.');
    }
  };

  const handleCreateCustomer = async (payload: {
    tenantId: string; name: string; phone: string; email?: string; notes?: string;
    creditBalanceMmk?: number; creditLimitMmk?: number; address?: string;
  }) => {
    const eventId = crypto.randomUUID();
    const customerPayload = {
      tenantId: payload.tenantId, name: payload.name, phone: payload.phone,
      email: payload.email, notes: payload.notes, address: payload.address,
      creditBalanceMmk: payload.creditBalanceMmk ?? 0, creditLimitMmk: payload.creditLimitMmk,
    };
    const pending: PendingOfflineCustomerCommand = {
      eventId, tenantId: payload.tenantId, aggregateId: `cust_${eventId}`,
      operation: 'create', occurredAt: new Date().toISOString(),
      command: { commandType: 'customer_create', customer: customerPayload },
    };
    await queueOrSendCustomerCommand(pending, '/api/customers', 'POST', customerPayload);
  };

  const handleUpdateCustomer = async (customerId: string, payload: Partial<Customer>) => {
    const patch = {
      name: payload.name, phone: payload.phone, address: payload.address,
      email: payload.email, notes: payload.notes, creditLimitMmk: payload.creditLimitMmk,
    };
    const tenantId = authUser?.tenantId || activeTenantId;
    const eventId = crypto.randomUUID();
    const pending: PendingOfflineCustomerCommand = {
      eventId, tenantId, aggregateId: customerId, operation: 'update',
      occurredAt: new Date().toISOString(),
      command: { commandType: 'customer_update', customerId, patch },
    };
    await queueOrSendCustomerCommand(pending, `/api/customers/${encodeURIComponent(customerId)}`, 'PATCH', patch);
  };

  const handleRecordCreditTransaction = async (
    customerId: string,
    payload: {
      type: 'repayment' | 'credit_sale' | 'manual_adjustment';
      amountMmk: number;
      deltaSign?: 1 | -1;
      paymentChannel?: 'cash' | 'kbzpay' | 'wavepay' | 'bank_transfer';
      note?: string;
    }
  ) => {
    const tenantId = authUser?.tenantId || activeTenantId;
    const eventId = crypto.randomUUID();
    const pending: PendingOfflineCustomerCommand = {
      eventId, tenantId, aggregateId: customerId, operation: 'update',
      occurredAt: new Date().toISOString(),
      command: { commandType: 'customer_credit', customerId, transaction: payload },
    };
    await queueOrSendCustomerCommand(pending, `/api/customers/${encodeURIComponent(customerId)}/credit`, 'POST', payload);
  };

  const handleDeleteCustomer = async (customerId: string) => {
    const res = await fetch(`/api/customers/${customerId}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      throw new Error(json.error || 'Unable to delete customer.');
    }
    await fetchBootstrap();
  };

  const handleCreateExpense = async (payload: {
    tenantId: string;
    category: ExpenseCategory;
    title: string;
    amountMmk: number;
    paidFromCashDrawer: boolean;
  }) => {
    const eventId = crypto.randomUUID();
    const pending: PendingOfflineExpense = {
      eventId, tenantId: payload.tenantId, aggregateId: `exp_${eventId}`,
      occurredAt: new Date().toISOString(),
      expense: {
        category: payload.category, title: payload.title.trim(),
        amountMmk: Math.round(payload.amountMmk), paidFromCashDrawer: false,
      },
    };
    const body = { ...payload, syncEventId: eventId };
    const active = localDatabaseRef.current;
    try {
      const response = await fetch('/api/expenses', {
        method: 'POST', headers: authHeaders(), body: JSON.stringify(body),
      });
      const json = await response.json().catch(() => ({})) as {
        error?: string;
        syncReceipt?: { eventId?: string; tenantId?: string; acceptedRevision?: number };
      };
      if (!response.ok) {
        if (response.status < 500) throw new Error(json.error || 'Unable to record expense.');
        throw Object.assign(new Error(json.error || 'Expense service is temporarily unavailable.'), { retryable: true });
      }
      if (!json.syncReceipt || json.syncReceipt.eventId !== eventId ||
          json.syncReceipt.tenantId !== payload.tenantId ||
          typeof json.syncReceipt.acceptedRevision !== 'number' ||
          !Number.isSafeInteger(json.syncReceipt.acceptedRevision) || json.syncReceipt.acceptedRevision <= 0) {
        throw new Error('Expense response did not include a matching sync receipt.');
      }
      if (active && active.identity.tenantId === payload.tenantId && active.identity.actorId === authUser?.id) {
        const queued = await listPendingOfflineExpenses(active.client, active.identity);
        if (queued.some((item) => item.eventId === eventId)) {
          await acknowledgePendingOfflineExpense(active.client, active.identity, eventId, {
            eventId, tenantId: payload.tenantId, acceptedRevision: json.syncReceipt.acceptedRevision,
          });
          setPendingOfflineExpenses(await listPendingOfflineExpenses(active.client, active.identity));
        }
      }
      await fetchBootstrap(undefined, true);
    } catch (error) {
      const retryable = error instanceof TypeError ||
        Boolean(error && typeof error === 'object' && 'retryable' in error &&
          (error as { retryable?: unknown }).retryable === true);
      if (!retryable || !active || localDatabaseStatus !== 'ready' || !authUser ||
          !['store_owner', 'manager'].includes(authUser.role) || active.identity.tenantId !== payload.tenantId ||
          active.identity.tenantId !== authUser.tenantId || active.identity.actorId !== authUser.id) throw error;
      if (payload.paidFromCashDrawer) {
        throw new Error('Cash-drawer expenses cannot be queued offline because they must be attributed to the original open shift. Reconnect before recording this expense.');
      }
      await queuePendingOfflineExpense(active.client, active.identity, pending);
      setPendingOfflineExpenses(await listPendingOfflineExpenses(active.client, active.identity));
      const localExpense: PosDatabase['expenses'][number] = {
        id: pending.aggregateId, tenantId: payload.tenantId, category: payload.category,
        title: payload.title.trim(), amountMmk: Math.round(payload.amountMmk),
        paidFromCashDrawer: false, recordedBy: authUser.name, createdAt: pending.occurredAt,
      };
      setData((previous) => previous ? {
        ...previous,
        expenses: [localExpense, ...previous.expenses.filter((item) => item.id !== localExpense.id)],
      } : previous);
      setLocalDatabaseError('Expense saved privately on this device. It will sync when online.');
    }
  };

  const handleDeleteExpense = async (expenseId: string) => {
    const res = await fetch(`/api/expenses/${expenseId}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      throw new Error(json.error || 'Unable to delete expense.');
    }
    await fetchBootstrap();
  };

  const handleOpenShift = async (cashierName: string, openingCashMmk: number) => {
    if (!activeTenant) return;
    const response = await fetch('/api/shifts/open', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ tenantId: activeTenant.id, cashierName, openingCashMmk }),
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || 'Unable to open cash shift. Reconnect and retry.');
    }
    await fetchBootstrap();
  };

  const handleCloseShift = async (shiftId: string, actualCashMmk: number) => {
    const response = await fetch(`/api/shifts/${shiftId}/close`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ actualCashMmk }),
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || 'Unable to close cash shift. Reconnect and retry.');
    }
    await fetchBootstrap();
  };

  const handleSaveAppName = async (appName: string) => {
    const res = await fetch('/api/app-settings', {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify({ appName }),
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(result.error || 'Unable to save application name.');
    setAuthStatus((prev) => prev ? { ...prev, appName: result.appName } : prev);
  };

  const handleSaveSettings = async (
    tenantId: string,
    payload: {
      name: string;
      businessMode: BusinessMode;
      taxRatePercent: number;
      receiptFooter: string;
    },
    confirmationText?: string,
  ) => {
    let reason: string | undefined;
    if (authUser?.role === 'super_admin') {
      window.alert('WARNING: You are changing a tenant that is not your own. This action will be recorded in the platform audit log.');
      const entered = window.prompt('Mandatory reason for this cross-tenant change (at least 10 characters):');
      if (!entered || entered.trim().length < 10) throw new Error('Change cancelled. A reason of at least 10 characters is required.');
      reason = entered.trim();
    }
    const res = await fetch(`/api/tenants/${tenantId}`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ ...payload, ...(confirmationText ? { confirmationText } : {}), ...(reason ? { reason } : {}) }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Unable to save store settings.');
    await fetchBootstrap();
  };


  const handleCreatePlan = async (payload: import('./types/pos').PlanDefinition, reason: string, confirmationText: string) => {
    const res = await fetch('/api/plans', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ ...payload, reason, confirmationText }) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Unable to create subscription plan.');
    await fetchBootstrap();
  };

  const handleUpdatePlan = async (tier: string, payload: Partial<import('./types/pos').PlanDefinition>, reason: string, confirmationText: string) => {
    const res = await fetch(`/api/plans/${encodeURIComponent(tier)}`, { method: 'PATCH', headers: authHeaders(), body: JSON.stringify({ ...payload, reason, confirmationText }) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Unable to update subscription plan.');
    await fetchBootstrap();
  };

  const handleDeactivatePlan = async (tier: string, reason: string, confirmationText: string) => {
    const res = await fetch(`/api/plans/${encodeURIComponent(tier)}/deactivate`, { method: 'POST', headers: authHeaders(), body: JSON.stringify({ reason, confirmationText }) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Unable to deactivate subscription plan.');
    await fetchBootstrap();
  };

  const handleCreateTenant = async (payload: {
    name: string;
    city: string;
    ownerName: string;
    ownerEmail: string;
    ownerPassword?: string;
    businessMode: BusinessMode;
    planTier: PlanTier;
  }) => {
    const res = await fetch('/api/tenants', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || 'Failed to create tenant.');
    await fetchBootstrap();
    if (json.ownerSignInId) window.alert(`Tenant created. Owner Sign-In ID: ${json.ownerSignInId}\\nPlease give this ID securely to the Store Owner.`);
    if (json.tenant?.id) {
      setActiveTenantId(json.tenant.id);
      setActiveSection('pos');
    }
  };

  const handleUpdateTenantPlan = async (
    tenantId: string,
    payload: TenantAdminUpdatePayload,
    confirmationText: string,
    reason: string,
  ) => {
    const res = await fetch(`/api/tenants/${tenantId}`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ ...payload, confirmationText, reason }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || 'Failed to update tenant plan.');
    await fetchBootstrap();
  };

  const handleUpdateTenantAdmin = async (
    tenantId: string,
    payload: TenantAdminUpdatePayload,
    confirmationText: string,
  ) => {
    window.alert('WARNING: You are changing a tenant account. This action will be recorded in the platform audit log.');
    const entered = window.prompt('Mandatory reason for this cross-tenant change (at least 10 characters):');
    if (!entered || entered.trim().length < 10) throw new Error('Change cancelled. A reason of at least 10 characters is required.');
    const res = await fetch(`/api/tenants/${tenantId}`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ ...payload, confirmationText, reason: entered.trim() }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || 'Failed to update tenant settings.');
    await fetchBootstrap();
  };

  const handlePreviewLegacySignInIds = async (tenantId: string) => {
    const res = await fetch(`/api/platform/tenants/${encodeURIComponent(tenantId)}/staff-sign-in-ids/preview`, { headers: authHeaders() });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Unable to preview legacy Sign-In ID assignment.');
    return json as { tenantId: string; tenantName: string; totalStaff: number; activeStaff: number; alreadyAssigned: number; eligibleForAssignment: number; inactiveSkipped: number };
  };

  const handleMigrateLegacySignInIds = async (tenantId: string, reason: string, confirmationText: string) => {
    const res = await fetch(`/api/platform/tenants/${encodeURIComponent(tenantId)}/staff-sign-in-ids/migrate`, {
      method: 'POST', headers: authHeaders(), body: JSON.stringify({ reason, confirmationText }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Legacy Sign-In ID migration failed.');
    await fetchBootstrap();
    return json as { tenantId: string; assignedCount: number; assignments: Array<{ staffId: string; staffName: string; signInId: string }>; message?: string };
  };

  const handleDeleteTenant = async (tenantId: string, confirmationText: string, suppliedReason?: string) => {
    const reason = suppliedReason?.trim() || window.prompt('Mandatory reason for deleting this tenant (at least 10 characters):')?.trim() || '';
    if (reason.length < 10) throw new Error('Deletion cancelled. A reason of at least 10 characters is required.');
    const res = await fetch(`/api/tenants/${tenantId}`, {
      method: 'DELETE',
      headers: authHeaders(),
      body: JSON.stringify({ confirmationText, reason }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Failed to delete tenant.');
    await fetchBootstrap();
  };

  const handleRecordInvoice = async (payload: {
    tenantId: string;
    billingCycle: 'monthly' | 'yearly';
    amountMmk: number;
    paymentChannel: 'kbzpay' | 'wavepay' | 'bank_transfer' | 'cash';
    referenceNo: string;
    periodLabel: string;
    markPaidAndRenew: boolean;
  }) => {
    const reason = window.prompt('Reason for recording this rental invoice (at least 10 characters):')?.trim() || '';
    if (reason.length < 10) throw new Error('Invoice recording cancelled. A reason of at least 10 characters is required.');
    const res = await fetch('/api/rental-invoices', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ ...payload, reason }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || 'Failed to record rental invoice.');
    await fetchBootstrap();
  };

  const handleVerifyInvoice = async (invoiceId: string) => {
    const reason = window.prompt('Reason for verifying this rental invoice (at least 10 characters):')?.trim() || '';
    if (reason.length < 10) throw new Error('Invoice verification cancelled. A reason of at least 10 characters is required.');
    const res = await fetch(`/api/rental-invoices/${invoiceId}/verify`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ reason }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || 'Failed to verify invoice.');
    await fetchBootstrap();
  };

  const handleAddStaff = async (payload: {
    tenantId: string;
    name: string;
    email: string;
    role: Exclude<OperatorRole, 'super_admin'>;
    password?: string;
  }) => {
    const reason = authUser?.role === 'super_admin' ? window.prompt('Reason for this cross-tenant staff change (10–500 characters):')?.trim() || '' : '';
    if (authUser?.role === 'super_admin' && (reason.length < 10 || reason.length > 500)) throw new Error('Staff change cancelled. A reason of 10–500 characters is required.');
    const res = await fetch('/api/staff', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ ...payload, ...(authUser?.role === 'super_admin' ? { reason } : {}) }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || 'Failed to add staff.');
    if (json.staff?.signInId) window.alert(`Staff account created. Sign-In ID: ${json.staff.signInId}\\nPlease give this ID securely to the staff member. The Tenant Owner must set a password before the staff member can sign in.`);
    await fetchBootstrap();
  };

  const handleAssignStaffSignInId = async (staffId: string, phoneticPrefix: string) => {
    const reason = authUser?.role === 'super_admin'
      ? window.prompt('Reason for assigning this cross-tenant Sign-In ID (10–500 characters):')?.trim() || ''
      : '';
    if (authUser?.role === 'super_admin' && (reason.length < 10 || reason.length > 500)) {
      throw new Error('Sign-In ID assignment cancelled. A reason of 10–500 characters is required.');
    }
    const res = await fetch(`/api/staff/${staffId}/sign-in-id`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ phoneticPrefix, ...(authUser?.role === 'super_admin' ? { reason } : {}) }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Failed to assign Staff Sign-In ID.');
    await fetchBootstrap();
    return String(json.signInId || '');
  };

  const handleUpdateStaff = async (
    staffId: string,
    payload: {
      role?: Exclude<OperatorRole, 'super_admin'>;
      active?: boolean;
      password?: string;
      permissions?: Partial<StaffPermissions>;
    }
  ) => {
    const reason = authUser?.role === 'super_admin' ? window.prompt('Reason for this cross-tenant staff change (10–500 characters):')?.trim() || '' : '';
    if (authUser?.role === 'super_admin' && (reason.length < 10 || reason.length > 500)) throw new Error('Staff change cancelled. A reason of 10–500 characters is required.');
    const res = await fetch(`/api/staff/${staffId}`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ ...payload, ...(authUser?.role === 'super_admin' ? { reason } : {}) }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Failed to update staff member.');
    await fetchBootstrap();
  };

  const handleDeleteStaff = async (staffId: string) => {
    const reason = authUser?.role === 'super_admin' ? window.prompt('Reason for deactivating this cross-tenant staff account (10–500 characters):')?.trim() || '' : '';
    if (authUser?.role === 'super_admin' && (reason.length < 10 || reason.length > 500)) throw new Error('Staff deactivation cancelled. A reason of 10–500 characters is required.');
    const res = await fetch(`/api/staff/${staffId}`, {
      method: 'DELETE',
      headers: { ...authHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify(authUser?.role === 'super_admin' ? { reason } : {}),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Failed to remove staff member.');
    await fetchBootstrap();
  };

  const handleUpdatePlatform = async (
    payload: Partial<PlatformConfig> & { superAdminPassword?: string }
  ) => {
    const res = await fetch('/api/platform', {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify(payload),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Failed to update platform controls.');
    await fetchBootstrap();
  };

  const handleResetDemo = async () => {
    const confirmationText = window.prompt('This permanently resets demo data. Type exactly: RESET DEMO DATABASE') || '';
    if (confirmationText !== 'RESET DEMO DATABASE') throw new Error('Demo reset cancelled. Confirmation phrase did not match.');
    const reason = window.prompt('Reason for resetting demo data (at least 10 characters):')?.trim() || '';
    if (reason.length < 10) throw new Error('Demo reset cancelled. A reason of at least 10 characters is required.');
    const res = await fetch('/api/platform/reset-demo', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ confirmationText, reason }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Failed to reset demo database.');
    await fetchBootstrap();
  };

  if (!authChecked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-slate-300 border-t-slate-900" />
      </div>
    );
  }

  if (!authToken || !authUser) {
    if (!authStatus) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
          <div className="max-w-md rounded-xl border border-slate-200 bg-white p-6 text-center">
            <h1 className="text-base font-semibold text-slate-900">Unable to reach POS</h1>
            <p className="mt-1 text-xs text-slate-500">{loadError || 'Server connection unavailable.'}</p>
            <button
              type="button"
              onClick={fetchAuthStatus}
              className="mt-4 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              Retry Connection
            </button>
          </div>
        </div>
      );
    }

    return (
      <LoginScreen
        authStatus={authStatus}
        urlStoreId={urlStoreId || undefined}
        onAuthenticated={(token, user) => {
          setAuthToken(token);
          setAuthUser(user);
          if (user.tenantId) {
            setActiveTenantId(user.tenantId);
          } else if (urlStoreId) {
            setActiveTenantId(urlStoreId);
          }
        }}
      />
    );
  }

  if (loading && !data) {
    return (
      <div className="flex min-h-screen bg-slate-50">
        <div className="hidden w-64 border-r border-slate-200 bg-white p-5 lg:block">
          <div className="h-6 w-28 animate-pulse rounded bg-slate-200" />
          <div className="mt-6 space-y-2.5">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <div key={n} className="h-9 w-full animate-pulse rounded-lg bg-slate-100" />
            ))}
          </div>
        </div>
        <div className="flex-1 p-6">
          <div className="h-10 w-64 animate-pulse rounded-lg bg-slate-200" />
          <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-3">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-44 animate-pulse rounded-xl border border-slate-200 bg-white" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (loadError || !data || !activeTenant) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md rounded-xl border border-slate-200 bg-white p-6 text-center">
          <h1 className="text-base font-semibold text-slate-900">Unable to load {authStatus?.appName || 'POS'}</h1>
          <p className="mt-1 text-xs text-slate-500">{loadError || 'Database bootstrap unavailable.'}</p>
          <div className="mt-4 flex justify-center gap-2">
            <button
              type="button"
              onClick={handleSignOut}
              className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Sign Out
            </button>
            <button
              type="button"
              onClick={() => { void fetchBootstrap(); }}
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              Retry Connection
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (operatorRole === 'super_admin' && portalMode === 'rental_admin') {
    return (
      <RentalAdminApp
        tenants={data.tenants}
        plans={data.planDefinitions?.length ? data.planDefinitions : Object.values(PLAN_CATALOG)}
        products={data.products}
        orders={data.orders}
        staff={data.staff}
        invoices={data.rentalInvoices || []}
        auditLogs={data.adminAuditLogs || []}
        platformConfig={data.platformConfig}
        onExitToStorePos={(tenantId) => {
          if (tenantId) setActiveTenantId(tenantId);
          setPortalMode('pos');
          setActiveSection('pos');
        }}
        onCreateTenant={async (payload) => {
          const res = await fetch('/api/tenants', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify(payload),
          });
          const json = await res.json();
          if (!res.ok) throw new Error(json.error || 'Failed to create tenant.');
          if (json.ownerSignInId) window.alert(`Tenant created. Owner Sign-In ID: ${json.ownerSignInId}\\nPlease give this ID securely to the Store Owner.`);
          await fetchBootstrap();
        }}
        onUpdateTenant={handleUpdateTenantAdmin}
        onDeleteTenant={handleDeleteTenant}
        onRecordInvoice={handleRecordInvoice}
        onVerifyInvoice={handleVerifyInvoice}
        onUpdatePlatform={handleUpdatePlatform}
        onResetDemo={handleResetDemo}
      />
    );
  }

  const allNavItems: Array<{
    id: NavSection;
    label: string;
    icon: typeof ShoppingCart;
    visible: boolean;
  }> = [
    { id: 'pos', label: copy.navPos, icon: ShoppingCart, visible: true },
    { id: 'orders', label: copy.navOrders, icon: ClipboardList, visible: true },
    { id: 'catalog', label: copy.navCatalog, icon: Boxes, visible: true },
    { id: 'customers', label: copy.navCustomers, icon: Users, visible: true },
    {
      id: 'shifts',
      label: copy.navShifts,
      icon: BarChart3,
      visible: operatorRole === 'super_admin' || activePermissions.closeShift,
    },
    {
      id: 'settings',
      label: copy.navSettings,
      icon: Settings,
      visible: operatorRole === 'super_admin' || activePermissions.editSettings,
    },
    {
      id: 'admin',
      label: copy.navAdmin,
      icon: ShieldCheck,
      visible:
        operatorRole === 'super_admin' ||
        ((operatorRole !== 'cashier' && activeTenant.featureFlags?.staffRbac !== false) || activePermissions.requestCatalogChanges === true || activePermissions.approveCatalogChanges === true),
    },
    {
      id: 'superadmin',
      label: copy.navSuperAdmin,
      icon: Building2,
      visible: operatorRole === 'super_admin',
    },
  ];

  const navItems = allNavItems.filter((item) => item.visible);

  const currentSectionLabel =
    navItems.find((n) => n.id === activeSection)?.label || copy.navPos;

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between">
      <div className="space-y-6">
        <div className="flex items-center justify-between px-1">
          <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
            {authStatus?.appName || 'Akt_MM_+959267772367'}
          </span>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 lg:hidden"
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Store Tenant Switcher */}
        <div className="space-y-1.5">
          <label
            htmlFor="tenant-switcher"
            className="block px-1 text-[11px] font-medium text-slate-500"
          >
            {copy.allStores}
          </label>
          <select
            id="tenant-switcher"
            disabled={operatorRole !== 'super_admin'}
            value={activeTenant.id}
            onChange={(e) => {
              setActiveTenantId(e.target.value);
              setMobileMenuOpen(false);
            }}
            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none disabled:opacity-75"
          >
            {data.tenants.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.businessMode})
              </option>
            ))}
          </select>
          <div className="px-1 text-[11px] text-slate-500">
            <span>{copy.modeLabels[activeTenant.businessMode]}</span>
            <span aria-hidden="true"> · </span>
            <span
              className={
                activeTenant.status === 'active'
                  ? 'text-emerald-700 font-medium'
                  : activeTenant.status === 'trial'
                  ? 'text-amber-700 font-medium'
                  : 'text-red-600 font-medium'
              }
            >
              {activeTenant.status}
            </span>
          </div>
        </div>

        {/* Navigation Links */}
        <nav className="space-y-1" aria-label="Workspace Navigation">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveSection(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Sidebar Footer: Active Operator & Role */}
      <div className="border-t border-slate-200 pt-4 space-y-2 text-[11px] text-slate-500">
        <div>
          <div className="font-semibold text-slate-900 truncate">{operatorName}</div>
          <div className="capitalize text-slate-500">
            {operatorRole.replace('_', ' ')}
          </div>
        </div>
        <div className={authUser.role === 'super_admin' ? 'grid grid-cols-3 gap-1.5' : 'grid grid-cols-2 gap-1.5'}>
          {authUser.role === 'super_admin' && (
            <button
              type="button"
              onClick={() => {
                setProfileName(authUser.name);
                setProfilePassword('');
                setProfileError(null);
                setProfileOpen(true);
              }}
              className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
            >
              <Users className="h-3 w-3" />
              <span>Owner Name</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setRoleModalOpen(true)}
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
          >
            <Lock className="h-3 w-3" />
            <span>{copy.switchRole}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setCpCurrent('');
              setCpNew('');
              setCpConfirm('');
              setCpError(null);
              setCpDone(false);
              setChangePassOpen(true);
            }}
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
          >
            <KeyRound className="h-3 w-3" />
            <span>Password</span>
          </button>
        </div>
        <button
          type="button"
          onClick={handleSignOut}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-red-200 bg-red-50/70 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100 whitespace-nowrap"
        >
          <LogOut className="h-3 w-3" />
          <span>{copy.signOut}</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white p-4 lg:block">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-72 bg-white p-4 shadow-xl">{sidebarContent}</aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar Contract: Breadcrumb on left, concise controls on right */}
        <header className="flex items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex min-w-0 items-center gap-2 text-xs text-slate-500">
              <span className="hidden font-medium text-slate-900 sm:inline whitespace-nowrap">
                {activeTenant.name}
              </span>
              <span className="hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="truncate font-semibold text-slate-900">{currentSectionLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="flex items-center rounded-lg bg-slate-100 p-0.5">
              <button
                type="button"
                onClick={() => setLang('en')}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${
                  lang === 'en' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => setLang('mm')}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${
                  lang === 'mm' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                မြန်မာ
              </button>
            </div>

            {operatorRole === 'super_admin' && (
              <button
                type="button"
                onClick={() => setPortalMode('rental_admin')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <Sliders className="h-3.5 w-3.5" />
                <span>{copy.rentalControlBtn}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setRoleModalOpen(true)}
              className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Lock className="h-3 w-3 text-slate-500" />
              <span className="capitalize">{operatorRole.replace('_', ' ')}</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSection('shifts')}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              {activeShift ? copy.shiftOpenLabel : copy.shiftClosedLabel}
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6">
          <div className="mx-auto max-w-[1280px] space-y-4">
            {operatorRole !== 'super_admin' && localDatabaseStatus === 'opening' && (
              <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs text-blue-900" role="status">
                Opening this device's local SQLite database…
              </div>
            )}
            {operatorRole !== 'super_admin' && localDatabaseStatus === 'ready' && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900" role="status">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>Local SQLite database is open for this tenant and device. {bootstrapSource === 'cache' ? 'Showing the last authenticated local snapshot; server connection is unavailable. POS changes still require server connectivity.' : localSnapshotStatus === 'saving' ? 'Saving the latest bootstrap snapshot…' : localSnapshotStatus === 'saved' ? 'Latest authenticated bootstrap snapshot saved.' : localSnapshotStatus === 'unavailable' ? 'Bootstrap snapshot could not be saved.' : 'Waiting for authenticated bootstrap data.'} POS data is not yet running offline.</span>
                  <button type="button" onClick={() => void fetchBootstrap()} disabled={loading} className="rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50">
                    {loading ? 'Refreshing…' : 'Refresh workspace'}
                  </button>
                </div>
              </div>
            )}
            {operatorRole !== 'super_admin' && localDatabaseStatus === 'unavailable' && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-950" role="alert">
                Local SQLite is unavailable. Online POS remains available; offline storage is not ready. {localDatabaseError}
              </div>
            )}
            {data.platformConfig?.broadcastNotice && (
              <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs text-blue-950">
                <span className="font-semibold">Platform Notice: </span>
                <span>{data.platformConfig.broadcastNotice}</span>
              </div>
            )}

            {data.platformConfig?.maintenanceReadOnly && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
                Global maintenance read-only mode is active. POS checkout and catalog writes are paused by Super Admin.
              </div>
            )}

            {activeSection === 'pos' && (
              <PosTerminal
                tenant={activeTenant}
                products={tenantProducts}
                tables={tenantTables}
                customers={tenantCustomers}
                pricingRules={(data.pricingRules || []).filter((rule) => rule.tenantId === activeTenant.id && rule.status === 'approved')}
                heldTickets={tenantHeldTickets}
                activeShift={activeShift}
                copy={copy}
                canApplyDiscount={activePermissions.applyDiscount}
                maintenanceReadOnly={Boolean(data.platformConfig?.maintenanceReadOnly)}
                pendingOfflineCheckouts={pendingOfflineCheckouts}
                onSyncPendingCheckouts={handleSyncPendingOfflineWork}
                onCompleteOrder={handleCompleteOrder}
                onHoldTicket={handleHoldTicket}
                onDeleteHeldTicket={handleDeleteHeldTicket}
                onUpdateTableStatus={handleUpdateTableStatus}
                onGoToSuperAdmin={() => {
                  if (operatorRole === 'super_admin') {
                    setActiveSection('superadmin');
                  } else {
                    setRoleModalOpen(true);
                  }
                }}
                onShowReceipt={(ord) => {
                  if (activeTenant.featureFlags?.receiptPrinting !== false) {
                    setReceiptOrder(ord);
                  }
                }}
              />
            )}

            {activeSection === 'orders' && (
              <OrdersKitchenView
                tenant={activeTenant}
                orders={tenantOrders}
                copy={copy}
                canProcessRefund={activePermissions.processRefund}
                onAdvanceKitchen={handleAdvanceKitchen}
                onRefundOrder={handleRefundOrder}
                onPrintOrder={(ord) => setReceiptOrder(ord)}
              />
            )}

            {activeSection === 'catalog' && (
              <CatalogInventoryView
                tenant={activeTenant}
                products={tenantProducts}
                itemLedger={tenantItemLedger}
                inventoryBatches={(data.inventoryBatches || []).filter((batch) => batch.tenantId === activeTenant.id)}
                locations={tenantLocations}
                customers={tenantCustomers}
                pricingRules={(data.pricingRules || []).filter((rule) => rule.tenantId === activeTenant.id && rule.status === 'approved')}
                onSubmitPricingRule={handleSubmitPricingRule}
                onSubmitBulkPricing={handleSubmitBulkPricing}
                copy={copy}
                canViewCost={activePermissions.viewCostPrice}
                canManageCatalog={activePermissions.requestCatalogChanges === true}
                onCreateProduct={handleCreateProduct}
                onBulkImportProducts={handleBulkImportProducts}
                onUpdateProduct={handleUpdateProduct}
                onDeleteProduct={handleDeleteProduct}
                onAdjustStock={handleAdjustStock}
                onCreateItemLedger={handleCreateItemLedger}
              />
            )}

            {activeSection === 'customers' && (
              <CustomersView
                tenant={activeTenant}
                customers={tenantCustomers}
                creditTransactions={tenantCreditTransactions}
                copy={copy}
                canManageManualCredit={operatorRole !== 'cashier'}
                onCreateCustomer={handleCreateCustomer}
                onUpdateCustomer={handleUpdateCustomer}
                onDeleteCustomer={handleDeleteCustomer}
                onRecordCredit={handleRecordCreditTransaction}
              />
            )}

            {activeSection === 'shifts' && (
              <ShiftsReportsView
                tenant={activeTenant}
                currentCashierId={operatorId}
                currentCashierName={operatorName}
                currentCashierRole={operatorRole}
                orders={tenantOrders}
                products={tenantProducts}
                customers={tenantCustomers}
                creditTransactions={tenantCreditTransactions}
                itemLedger={tenantItemLedger}
                shifts={tenantShifts}
                expenses={tenantExpenses}
                copy={copy}
                canManageExpenses={operatorRole === 'super_admin' || operatorRole !== 'cashier'}
                canViewCost={activePermissions.viewCostPrice}
                onOpenShift={handleOpenShift}
                onCloseShift={handleCloseShift}
                onCreateExpense={handleCreateExpense}
                onDeleteExpense={handleDeleteExpense}
              />
            )}

            {activeSection === 'settings' && (
              <StoreSettingsView
                key={activeTenant.id}
                tenant={activeTenant}
                appName={authStatus?.appName || 'Akt_MM_+959267772367'}
                isApplicationOwner={authUser?.role === 'super_admin'}
                isTenantOwner={authUser?.role === 'store_owner'}
                authToken={authToken || ''}
                onSaveAppName={handleSaveAppName}
                tables={tenantTables}
                copy={copy}
                onSaveSettings={handleSaveSettings}
                onAddTable={handleAddTable}
                onDeleteTable={handleDeleteTable}
              />
            )}

            {activeSection === 'admin' && (
              <AdminControlView
                operatorRole={operatorRole}
                activeTenant={activeTenant}
                staff={tenantStaff}
                auditLogs={data.adminAuditLogs}
                platformConfig={data.platformConfig}
                approvalRequests={approvalRequests}
                products={tenantProducts}
                customers={tenantCustomers}
                currentUserId={operatorId}
                canViewApprovals={activePermissions.requestCatalogChanges === true || activePermissions.approveCatalogChanges === true}
                canReviewApprovals={activePermissions.approveCatalogChanges === true}
                approvalsLoading={approvalsLoading}
                approvalsError={approvalsError}
                onRefreshApprovals={fetchInventoryApprovals}
                onReviewApproval={handleReviewInventoryApproval}
                onAddStaff={handleAddStaff}
                onAssignStaffSignInId={handleAssignStaffSignInId}
                onUpdateStaff={handleUpdateStaff}
                onDeleteStaff={handleDeleteStaff}
                onUpdatePlatform={handleUpdatePlatform}
                onResetDemo={handleResetDemo}
              />
            )}

            {activeSection === 'superadmin' && operatorRole === 'super_admin' && (
              <SuperAdminView
                tenants={data.tenants}
                plans={data.planDefinitions?.length ? data.planDefinitions : Object.values(PLAN_CATALOG)}
                onCreatePlan={handleCreatePlan}
                onUpdatePlan={handleUpdatePlan}
                onDeactivatePlan={handleDeactivatePlan}
                activeTenantId={activeTenant.id}
                onSelectTenant={(id) => {
                  setActiveTenantId(id);
                  setActiveSection('pos');
                }}
                onCreateTenant={handleCreateTenant}
                onUpdateTenantPlan={handleUpdateTenantPlan}
                onDeleteTenant={handleDeleteTenant}
                onPreviewLegacySignInIds={handlePreviewLegacySignInIds}
                onMigrateLegacySignInIds={handleMigrateLegacySignInIds}
              />
            )}
          </div>
        </main>
      </div>

      <RoleSwitcherModal
        open={roleModalOpen}
        tenant={activeTenant}
        currentUser={authUser}
        onSwitched={(nextToken, nextUser) => {
          setAuthToken(nextToken);
          setAuthUser(nextUser);
          if (nextUser.tenantId) {
            setActiveTenantId(nextUser.tenantId);
          }
          if (nextUser.role !== 'super_admin' && activeSection === 'superadmin') {
            setActiveSection('pos');
          }
          if (nextUser.role === 'cashier' && (activeSection === 'settings' || (activeSection === 'admin' && !nextUser.permissions?.requestCatalogChanges && !nextUser.permissions?.approveCatalogChanges))) {
            setActiveSection('pos');
          }
        }}
        onSignOut={handleSignOut}
        onClose={() => setRoleModalOpen(false)}
      />

      {profileOpen && authUser.role === 'super_admin' && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
          <form
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl"
            onSubmit={async (event) => {
              event.preventDefault();
              setProfileError(null);
              setProfileBusy(true);
              try {
                const res = await fetch('/api/auth/update-super-admin-profile', {
                  method: 'POST',
                  headers: authHeaders(),
                  body: JSON.stringify({ name: profileName.trim(), currentPassword: profilePassword }),
                });
                const json = await res.json();
                if (!res.ok) {
                  setProfileError(json.error || 'Unable to update Owner name.');
                  return;
                }
                setAuthToken(json.token);
                setAuthUser(json.user);
                setProfileOpen(false);
                setProfilePassword('');
              } catch {
                setProfileError('Unable to reach server.');
              } finally {
                setProfileBusy(false);
              }
            }}
          >
            <h3 className="text-sm font-semibold text-slate-900">Change App Owner Name</h3>
            <p className="mt-1 text-xs text-slate-500">This name will appear in the sidebar and Super Admin login. Your password and 2FA settings will remain unchanged.</p>
            <label className="mt-4 mb-1 block text-xs font-medium text-slate-700">New Owner Name</label>
            <input required minLength={3} maxLength={48} value={profileName} onChange={(e) => setProfileName(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none" />
            <label className="mt-3 mb-1 block text-xs font-medium text-slate-700">Current Password (identity verification)</label>
            <input required type="password" autoComplete="current-password" value={profilePassword} onChange={(e) => setProfilePassword(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none" />
            {profileError && <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{profileError}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" disabled={profileBusy} onClick={() => setProfileOpen(false)} className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700">Cancel</button>
              <button type="submit" disabled={profileBusy} className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white disabled:bg-slate-300">{profileBusy ? 'Saving...' : 'Save Owner Name'}</button>
            </div>
          </form>
        </div>
      )}

      {changePassOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">{copy.changePassword}</h3>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  {authUser.name} ({authUser.role.replace('_', ' ')})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setChangePassOpen(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {authUser.role === 'super_admin' && data.platformConfig?.superAdminEnvControlled ? (
              <div className="mt-4 space-y-3 text-xs">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-slate-700">
                  The Super Admin password is managed by <span className="font-mono font-semibold">SUPER_ADMIN_PASSWORD</span> on the server environment. Update that variable and restart the server to rotate it.
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setChangePassOpen(false)}
                    className="rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white"
                  >
                    Close
                  </button>
                </div>
              </div>
            ) : (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setCpError(null);
                  setCpDone(false);
                  if (cpNew !== cpConfirm) {
                    setCpError('New passwords do not match.');
                    return;
                  }
                  setCpBusy(true);
                  try {
                    const res = await fetch('/api/auth/change-password', {
                      method: 'POST',
                      headers: authHeaders(),
                      body: JSON.stringify({
                        currentPassword: cpCurrent,
                        newPassword: cpNew,
                      }),
                    });
                    const json = await res.json();
                    if (!res.ok) {
                      setCpError(json.error || 'Unable to change password.');
                      return;
                    }
                    if (json.token) {
                      setAuthToken(json.token as string);
                    }
                    setCpDone(true);
                    setCpCurrent('');
                    setCpNew('');
                    setCpConfirm('');
                  } catch {
                    setCpError('Unable to reach server.');
                  } finally {
                    setCpBusy(false);
                  }
                }}
                className="mt-4 space-y-3 text-xs"
              >
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Current Password</label>
                  <div className="relative">
                    <input
                      required
                      type={cpShow ? 'text' : 'password'}
                      value={cpCurrent}
                      onChange={(e) => setCpCurrent(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 py-2 pl-3 pr-9 text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setCpShow((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500"
                    >
                      {cpShow ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">
                    New Strong Password (8+ chars)
                  </label>
                  <input
                    required
                    minLength={8}
                    type={cpShow ? 'text' : 'password'}
                    value={cpNew}
                    onChange={(e) => setCpNew(e.target.value)}
                    placeholder="Letters + numbers or symbol"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-slate-700">
                    Confirm New Password
                  </label>
                  <input
                    required
                    minLength={8}
                    type={cpShow ? 'text' : 'password'}
                    value={cpConfirm}
                    onChange={(e) => setCpConfirm(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                {cpError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                    {cpError}
                  </div>
                )}
                {cpDone && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-800">
                    Password updated and older sessions revoked.
                  </div>
                )}

                <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                  <button
                    type="button"
                    onClick={() => setChangePassOpen(false)}
                    className="rounded-lg border border-slate-200 px-4 py-2 font-medium text-slate-700"
                  >
                    Close
                  </button>
                  <button
                    type="submit"
                    disabled={cpBusy}
                    className="rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white hover:bg-slate-800 disabled:bg-slate-300"
                  >
                    {cpBusy ? 'Saving...' : 'Update Password'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      <ReceiptModal
        order={receiptOrder}
        tenant={activeTenant}
        printLabel={copy.printReceipt}
        closeLabel={copy.close}
        onClose={() => setReceiptOrder(null)}
      />
    </div>
  );
}
