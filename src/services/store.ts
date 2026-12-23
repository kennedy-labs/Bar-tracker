import {
  Product,
  MpesaAccount,
  MpesaAccountType,
  User,
  Role,
  InventoryItem,
  PendingKegTank,
  Shift,
  ShiftStockItem,
  Expense,
  ExpenseCategory,
  Discrepancy,
  OperationalEvent,
  StockMovement,
  MpesaTransaction,
  BusinessProfile,
  BusinessPartner,
  InterBusinessTransfer,
  StockAdditionRecord,
  HandoverDraft,
  Loan,
  GeneralProduct,
  ProductCategory,
  ProductUnit,
} from '../types';
import {
  isUnitPlusCashProduct,
  getMakaliUnitPrice,
  normalizeMakali,
  kesToMakali,
  decimalToMakali,
  resolveAvailableMakali,
  resolveClosingMakali,
  calculateMakaliSold,
  formatMakali,
  formatMakaliDelta,
  makaliToCompatNumber,
} from '../utils/makali';
import {
  isKegProduct,
  getKegConfig,
  clampKegGrossKg,
  getKegNetKg,
  getKegStatus,
  kegToCompatCount,
  resolveInventoryKeg,
  resolveOpeningKeg,
  resolveCurrentKeg,
  calculateKegShiftSales,
  normalizePendingTank,
  getPendingTankList,
  KegStatus,
} from '../utils/keg';
import { authService } from './auth';
import { db, handleFirestoreError, OperationType, firestoreReachablePromise } from './firebase';
import {
  collection,
  doc,
  setDoc,
  deleteDoc,
  getDocs,
  getDoc,
  onSnapshot,
  query,
  where,
  limit,
  writeBatch,
  Unsubscribe,
} from 'firebase/firestore';

const FIRESTORE_COLLECTIONS = {
  BUSINESSES: 'businesses',
  USERS: 'users',
  PRODUCTS: 'products',
  GENERAL_PRODUCTS: 'generalProducts',
  INVENTORY: 'inventory',
  SHIFTS: 'shifts',
  SHIFT_STOCK_ITEMS: 'shiftStockItems',
  STOCK_ADDITIONS: 'stockAdditions',
  EXPENSES: 'expenses',
  DISCREPANCIES: 'discrepancies',
  EVENTS: 'events',
  MPESA_ACCOUNTS: 'mpesaAccounts',
  INTER_TRANSFERS: 'interTransfers',
  STOCK_MOVEMENTS: 'stockMovements',
  LOANS: 'loans',
};

const STORAGE_KEYS = {
  CURRENT_BIZ_ID: 'bar_track_current_biz_id',
  BUSINESSES: 'bar_track_businesses',
  PARTNERS: 'bar_track_partners',
  INTER_TRANSFERS: 'bar_track_inter_transfers',
  PRODUCTS: 'bar_track_products',
  GENERAL_PRODUCTS: 'bar_track_general_products',
  MPESA_ACCOUNTS: 'bar_track_mpesa_accounts',
  MPESA_ACCOUNTS_MAP: 'bar_track_mpesa_accounts_map',
  USERS: 'bar_track_users',
  INVENTORY_MAP: 'bar_track_inventory_map',
  SHIFTS_MAP: 'bar_track_shifts_map',
  SHIFT_STOCK_ITEMS: 'bar_track_shift_stock_items',
  EXPENSES: 'bar_track_expenses',
  STOCK_MOVEMENTS: 'bar_track_stock_movements',
  STOCK_ADDITIONS: 'bar_track_stock_additions',
  DELETED_STOCK_ADDITIONS: 'bar_track_deleted_stock_additions',
  DELETED_PRODUCT_IDS: 'bar_track_deleted_product_ids',
  HANDOVER_DRAFTS: 'bar_track_handover_drafts',
  DISCREPANCIES: 'bar_track_discrepancies',
  EVENTS_MAP: 'bar_track_events_map',
  MPESA_TXNS: 'bar_track_mpesa_txns',
  LOANS: 'bar_track_loans',
  OFFLINE_QUEUE: 'bar_track_offline_queue',
  IS_ONLINE: 'bar_track_is_online',
};

class StoreService {
  private memoryStore = new Map<string, unknown>();
  private subscribers: (() => void)[] = [];
  private liveChannel: BroadcastChannel | null = null;

  private onlineStatus: boolean = typeof navigator !== 'undefined' ? navigator.onLine : true;
  private lastSyncTimestamp: string | null = null;
  private isCurrentlySyncing: boolean = false;

  private isRemoteMutating: boolean = false;
  private firestoreListenersInitialized: boolean = false;
  private activeTenantUnsubscribers: (() => void)[] = [];
  private currentListeningBizId: string | null = null;
  private isHydratingFromCloud: boolean = false;
  private lastRelayFetchAt: number = 0;
  private cloudSource: 'none' | 'firestore_live' | 'firestore_relay' = 'none';
  private hydratePromise: Promise<boolean> | null = null;

  // Step 2: Timestamp Invariant & Modification Tracker (short echo shield only)
  private localModifications = new Map<string, number>();
  private syncedDocHashes = new Map<string, string>();
  private pendingStorageKeys = new Set<string>();
  private storageFlushPending = false;
  private notifyPending = false;
  private liveNotifyPending = false;

  public recordLocalModification(id: string): void {
    if (!id) return;
    this.localModifications.set(id, Date.now());
  }

  public getLocalModificationTimestamp(id: string): number | undefined {
    return this.localModifications.get(id);
  }

  public isLocallyModified(id: string, windowMs = 4000): boolean {
    if (!id) return false;
    const modTime = this.localModifications.get(id);
    return !!(modTime && Date.now() - modTime < windowMs);
  }

  // Last-write-wins timestamp conflict resolution without mutating incoming server docs
  public shouldAcceptCloudChange(localDoc: any, incomingDoc: any): boolean {
    if (!localDoc) return true;
    if (!incomingDoc) return false;

    const incomingTs =
      incomingDoc.updatedAt || incomingDoc.closedAt || incomingDoc.openedAt || incomingDoc.createdAt;
    const localTs =
      localDoc.updatedAt || localDoc.closedAt || localDoc.openedAt || localDoc.createdAt;

    if (incomingTs && localTs) {
      const incomingTime = new Date(incomingTs).getTime();
      const localTime = new Date(localTs).getTime();
      if (!isNaN(incomingTime) && !isNaN(localTime)) {
        if (incomingTime > localTime) return true;
        if (incomingTime < localTime) return false;
      }
    }

    const docId = incomingDoc.id || localDoc.id;
    if (docId && this.isLocallyModified(docId, 4000)) {
      return false;
    }

    return true;
  }

  constructor() {
    if (typeof window !== 'undefined') {
      try {
        if (typeof BroadcastChannel !== 'undefined') {
          this.liveChannel = new BroadcastChannel('bartrack_realtime_sync');
          this.liveChannel.onmessage = (event) => {
            if (event.data?.type === 'LOCAL_STORE_MUTATED') {
              this.notifySubscribersOnly();
            }
          };
        }
      } catch (e) {
        // BroadcastChannel unavailable
      }

      window.addEventListener('online', () => {
        this.onlineStatus = true;
        this.set(STORAGE_KEYS.IS_ONLINE, true, false);
        this.syncWithCloud();
        this.notify();
      });

      window.addEventListener('offline', () => {
        this.onlineStatus = false;
        this.set(STORAGE_KEYS.IS_ONLINE, false, false);
        this.notify();
      });

      const flushOnExit = () => this.flushPendingStorageWrites();
      window.addEventListener('beforeunload', flushOnExit);
      window.addEventListener('pagehide', flushOnExit);
    }

    this.loadFromStorage();
    this.initFirestoreSync();
  }

  public subscribe(callback: () => void) {
    this.subscribers.push(callback);
    return () => {
      this.subscribers = this.subscribers.filter((s) => s !== callback);
    };
  }

  private notifySubscribersOnly() {
    if (this.notifyPending) return;
    this.notifyPending = true;
    queueMicrotask(() => {
      this.notifyPending = false;
      const subs = [...this.subscribers];
      subs.forEach((cb) => {
        try {
          cb();
        } catch (e) {
          console.error('Subscriber callback error:', e);
        }
      });
    });
  }

  private notify() {
    this.notifySubscribersOnly();
    if (!this.liveNotifyPending) {
      this.liveNotifyPending = true;
      queueMicrotask(() => {
        this.liveNotifyPending = false;
        try {
          this.liveChannel?.postMessage({ type: 'LOCAL_STORE_MUTATED', timestamp: Date.now() });
        } catch (e) {
          // ignore
        }
      });
    }
  }

  private get<T>(key: string, defaultValue: T): T {
    if (this.memoryStore.has(key)) {
      return (this.memoryStore.get(key) as T) ?? defaultValue;
    }
    if (typeof window !== 'undefined') {
      try {
        const item = localStorage.getItem(key);
        if (item !== null) {
          const parsed = JSON.parse(item) as T;
          this.memoryStore.set(key, parsed);
          return parsed ?? defaultValue;
        }
      } catch (parseErr) {
        console.warn(`Corrupted localStorage key "${key}" detected. Clearing invalid entry.`, parseErr);
        try {
          localStorage.removeItem(key);
        } catch (_) {}
      }
    }
    return defaultValue;
  }

  private safeSetLocalStorage(key: string, value: unknown): void {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      console.warn(`localStorage quota exceeded for key "${key}". Initiating safe progressive prune...`, err);
      try {
        // Tier 1: Evict non-essential logs and movements
        localStorage.removeItem(STORAGE_KEYS.EVENTS_MAP);
        localStorage.removeItem(STORAGE_KEYS.STOCK_MOVEMENTS);

        // Tier 2: Prune historical shifts map: keep active shift + last 5 closed shifts only
        const shiftsRaw = localStorage.getItem(STORAGE_KEYS.SHIFTS_MAP);
        const keptShiftIds = new Set<string>();
        if (shiftsRaw) {
          try {
            const shiftsMap = JSON.parse(shiftsRaw) as Record<string, Shift[]>;
            Object.keys(shiftsMap).forEach((biz) => {
              const list = shiftsMap[biz] || [];
              const active = list.filter((s) => s.status === 'ACTIVE' || s.status === 'OPENING_VERIFICATION');
              const closed = list.filter((s) => s.status !== 'ACTIVE' && s.status !== 'OPENING_VERIFICATION' && s.status !== 'DISCARDED')
                                 .sort((a, b) => new Date(b.openedAt).getTime() - new Date(a.openedAt).getTime())
                                 .slice(0, 5);
              shiftsMap[biz] = [...active, ...closed];
              shiftsMap[biz].forEach((s) => keptShiftIds.add(s.id));
            });
            localStorage.setItem(STORAGE_KEYS.SHIFTS_MAP, JSON.stringify(shiftsMap));
          } catch (_) {}
        }

        // Tier 3: Prune shiftStockItems: keep only items belonging to kept shifts
        const itemsRaw = localStorage.getItem(STORAGE_KEYS.SHIFT_STOCK_ITEMS);
        if (itemsRaw && keptShiftIds.size > 0) {
          try {
            const allItems = JSON.parse(itemsRaw) as ShiftStockItem[];
            const trimmed = allItems.filter((i) => keptShiftIds.has(i.shiftId));
            localStorage.setItem(STORAGE_KEYS.SHIFT_STOCK_ITEMS, JSON.stringify(trimmed));
          } catch (_) {}
        }

        // Tier 4: Prune stockAdditions: keep only additions for kept shifts
        const additionsRaw = localStorage.getItem(STORAGE_KEYS.STOCK_ADDITIONS);
        if (additionsRaw && keptShiftIds.size > 0) {
          try {
            const allAdditions = JSON.parse(additionsRaw) as StockAdditionRecord[];
            const trimmedAdditions = allAdditions.filter((a) => keptShiftIds.has(a.shiftId));
            localStorage.setItem(STORAGE_KEYS.STOCK_ADDITIONS, JSON.stringify(trimmedAdditions));
          } catch (_) {}
        }

        // Tier 5: Prune expenses: keep only expenses for kept shifts
        const expensesRaw = localStorage.getItem(STORAGE_KEYS.EXPENSES);
        if (expensesRaw && keptShiftIds.size > 0) {
          try {
            const allExpenses = JSON.parse(expensesRaw) as Expense[];
            const trimmedExpenses = allExpenses.filter((e) => keptShiftIds.has(e.shiftId));
            localStorage.setItem(STORAGE_KEYS.EXPENSES, JSON.stringify(trimmedExpenses));
          } catch (_) {}
        }

        // Retry saving target key
        localStorage.setItem(key, JSON.stringify(value));
      } catch (pruneErr) {
        console.warn('Storage quota still full after first prune. Invoking emergency cache reduction...', pruneErr);
        try {
          // Emergency step: retain ONLY active shift in local cache; all others remain in Firestore
          const shiftsRaw = localStorage.getItem(STORAGE_KEYS.SHIFTS_MAP);
          const activeIds = new Set<string>();
          if (shiftsRaw) {
            try {
              const shiftsMap = JSON.parse(shiftsRaw) as Record<string, Shift[]>;
              Object.keys(shiftsMap).forEach((biz) => {
                shiftsMap[biz] = (shiftsMap[biz] || []).filter((s) => s.status === 'ACTIVE' || s.status === 'OPENING_VERIFICATION');
                shiftsMap[biz].forEach((s) => activeIds.add(s.id));
              });
              localStorage.setItem(STORAGE_KEYS.SHIFTS_MAP, JSON.stringify(shiftsMap));
            } catch (_) {}
          }
          const itemsRaw = localStorage.getItem(STORAGE_KEYS.SHIFT_STOCK_ITEMS);
          if (itemsRaw) {
            try {
              const allItems = JSON.parse(itemsRaw) as ShiftStockItem[];
              localStorage.setItem(STORAGE_KEYS.SHIFT_STOCK_ITEMS, JSON.stringify(allItems.filter((i) => activeIds.has(i.shiftId))));
            } catch (_) {}
          }
          localStorage.setItem(key, JSON.stringify(value));
        } catch (emergencyErr) {
          // Graceful fallback: value remains safely accessible in memoryStore without halting execution
          console.error('Safe storage fallback: writing to localStorage bypassed. Data active in memoryStore.', emergencyErr);
        }
      }
    }
  }

  private scheduleLocalStorageWrite(key: string): void {
    if (typeof window === 'undefined') return;
    this.pendingStorageKeys.add(key);
    if (this.storageFlushPending) return;
    this.storageFlushPending = true;
    queueMicrotask(() => {
      this.flushPendingStorageWrites();
    });
  }

  private flushPendingStorageWrites(): void {
    this.storageFlushPending = false;
    if (typeof window === 'undefined' || this.pendingStorageKeys.size === 0) return;
    const keys = Array.from(this.pendingStorageKeys);
    this.pendingStorageKeys.clear();
    keys.forEach((k) => {
      if (this.memoryStore.has(k)) {
        this.safeSetLocalStorage(k, this.memoryStore.get(k));
      }
    });
  }

  private computeDocSignature(val: unknown): string {
    if (val === null || val === undefined) return '';
    if (typeof val !== 'object') return JSON.stringify(val);
    if (Array.isArray(val)) {
      return `[${val.map((item) => this.computeDocSignature(item)).join(',')}]`;
    }
    const obj = val as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    const parts: string[] = [];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = obj[k];
      if (v !== undefined) {
        parts.push(`${JSON.stringify(k)}:${this.computeDocSignature(v)}`);
      }
    }
    return `{${parts.join(',')}}`;
  }

  private seedSyncedHashesForKey(key: string, value: unknown): void {
    const record = (coll: string, docId: string, payload: unknown) => {
      if (!docId || !payload) return;
      const cleanId = String(docId).replace(/[^a-zA-Z0-9_-]/g, '_');
      this.syncedDocHashes.set(`${coll}/${cleanId}`, this.computeDocSignature(payload));
    };

    if (key === STORAGE_KEYS.BUSINESSES && Array.isArray(value)) {
      (value as BusinessProfile[]).forEach((b) => b?.id && record(FIRESTORE_COLLECTIONS.BUSINESSES, b.id, b));
    } else if (key === STORAGE_KEYS.USERS && Array.isArray(value)) {
      (value as User[]).forEach((u) => u?.id && record(FIRESTORE_COLLECTIONS.USERS, u.id, u));
    } else if (key === STORAGE_KEYS.PRODUCTS && Array.isArray(value)) {
      (value as Product[]).forEach((p) => p?.id && record(FIRESTORE_COLLECTIONS.PRODUCTS, p.id, p));
    } else if (key === STORAGE_KEYS.INVENTORY_MAP && value && typeof value === 'object') {
      Object.entries(value as Record<string, InventoryItem[]>).forEach(([bizId, items]) => {
        if (Array.isArray(items)) {
          items.forEach((item) => {
            if (!item) return;
            const id = item.id || `inv-${bizId}-${item.productId}`;
            record(FIRESTORE_COLLECTIONS.INVENTORY, id, { ...item, id, businessId: bizId });
          });
        }
      });
    } else if (key === STORAGE_KEYS.SHIFTS_MAP && value && typeof value === 'object') {
      Object.entries(value as Record<string, Shift[]>).forEach(([bizId, shifts]) => {
        if (Array.isArray(shifts)) {
          shifts.forEach((s) => s?.id && record(FIRESTORE_COLLECTIONS.SHIFTS, s.id, { ...s, businessId: bizId }));
        }
      });
    } else if (key === STORAGE_KEYS.SHIFT_STOCK_ITEMS && Array.isArray(value)) {
      (value as ShiftStockItem[]).forEach((item) => item?.id && record(FIRESTORE_COLLECTIONS.SHIFT_STOCK_ITEMS, item.id, item));
    } else if (key === STORAGE_KEYS.STOCK_ADDITIONS && Array.isArray(value)) {
      (value as StockAdditionRecord[]).forEach((a) => a?.id && record(FIRESTORE_COLLECTIONS.STOCK_ADDITIONS, a.id, a));
    } else if (key === STORAGE_KEYS.EXPENSES && Array.isArray(value)) {
      (value as Expense[]).forEach((e) => e?.id && record(FIRESTORE_COLLECTIONS.EXPENSES, e.id, e));
    } else if (key === STORAGE_KEYS.DISCREPANCIES && Array.isArray(value)) {
      (value as Discrepancy[]).forEach((d) => d?.id && record(FIRESTORE_COLLECTIONS.DISCREPANCIES, d.id, d));
    } else if (key === STORAGE_KEYS.EVENTS_MAP && value && typeof value === 'object') {
      Object.entries(value as Record<string, OperationalEvent[]>).forEach(([bizId, events]) => {
        if (Array.isArray(events)) {
          events.forEach((ev) => ev?.id && record(FIRESTORE_COLLECTIONS.EVENTS, ev.id, { ...ev, businessId: bizId }));
        }
      });
    } else if (key === STORAGE_KEYS.MPESA_ACCOUNTS_MAP && value && typeof value === 'object') {
      Object.entries(value as Record<string, MpesaAccount[]>).forEach(([bizId, accs]) => {
        if (Array.isArray(accs)) {
          accs.forEach((acc) => acc?.id && record(FIRESTORE_COLLECTIONS.MPESA_ACCOUNTS, acc.id, { ...acc, businessId: bizId }));
        }
      });
    } else if (key === STORAGE_KEYS.INTER_TRANSFERS && Array.isArray(value)) {
      (value as InterBusinessTransfer[]).forEach((t) => t?.id && record(FIRESTORE_COLLECTIONS.INTER_TRANSFERS, t.id, t));
    } else if (key === STORAGE_KEYS.LOANS && Array.isArray(value)) {
      (value as Loan[]).forEach((l) => l?.id && record(FIRESTORE_COLLECTIONS.LOANS, l.id, l));
    }
  }

  private set(key: string, value: unknown, syncToCloud: boolean = true) {
    this.memoryStore.set(key, value);
    this.scheduleLocalStorageWrite(key);
    if (syncToCloud && !this.isRemoteMutating) {
      this.dispatchFirestoreSync(key, value);
    }
  }

  private loadFromStorage() {
    this.memoryStore.clear();
    this.pendingStorageKeys.clear();
    this.syncedDocHashes.clear();

    // Step 1: Clean Slate Protocol & Non-Destructive Cache Versioning
    // Purges stale cache keys while rigorously preserving active un-synced shift data, offline queues, and credentials
    if (typeof window !== 'undefined') {
      const SCHEMA_VERSION_KEY = 'bar_track_schema_version';
      const CURRENT_SCHEMA_VERSION = 'v5_resilient_rolling_cache';
      try {
        if (localStorage.getItem(SCHEMA_VERSION_KEY) !== CURRENT_SCHEMA_VERSION) {
          const pendingQueue = localStorage.getItem(STORAGE_KEYS.OFFLINE_QUEUE);
          const activeSession = localStorage.getItem('bartracker_active_session');
          const sessionUser = localStorage.getItem('bartracker_session_user');
          const activeBizId = localStorage.getItem(STORAGE_KEYS.CURRENT_BIZ_ID);
          const rawShiftsMap = localStorage.getItem(STORAGE_KEYS.SHIFTS_MAP);
          const rawShiftStockItems = localStorage.getItem(STORAGE_KEYS.SHIFT_STOCK_ITEMS);
          const rawStockAdditions = localStorage.getItem(STORAGE_KEYS.STOCK_ADDITIONS);
          const rawExpenses = localStorage.getItem(STORAGE_KEYS.EXPENSES);

          localStorage.clear();
          sessionStorage.clear();

          // Resilient restoration: active operations and staff credentials are never lost
          if (pendingQueue) localStorage.setItem(STORAGE_KEYS.OFFLINE_QUEUE, pendingQueue);
          if (activeSession) localStorage.setItem('bartracker_active_session', activeSession);
          if (sessionUser) localStorage.setItem('bartracker_session_user', sessionUser);
          if (activeBizId) localStorage.setItem(STORAGE_KEYS.CURRENT_BIZ_ID, activeBizId);
          if (rawShiftsMap) localStorage.setItem(STORAGE_KEYS.SHIFTS_MAP, rawShiftsMap);
          if (rawShiftStockItems) localStorage.setItem(STORAGE_KEYS.SHIFT_STOCK_ITEMS, rawShiftStockItems);
          if (rawStockAdditions) localStorage.setItem(STORAGE_KEYS.STOCK_ADDITIONS, rawStockAdditions);
          if (rawExpenses) localStorage.setItem(STORAGE_KEYS.EXPENSES, rawExpenses);

          localStorage.setItem(SCHEMA_VERSION_KEY, CURRENT_SCHEMA_VERSION);
        }
      } catch {
        // storage fallback
      }
    }

    // Preload all critical storage keys from persistent localStorage
    Object.values(STORAGE_KEYS).forEach((k) => {
      if (typeof window !== 'undefined') {
        try {
          const val = localStorage.getItem(k);
          if (val !== null) {
            const parsed = JSON.parse(val);
            this.memoryStore.set(k, parsed);
            this.seedSyncedHashesForKey(k, parsed);
          }
        } catch (err) {
          console.warn(`Purging unparseable key "${k}" during loadFromStorage`, err);
          try {
            localStorage.removeItem(k);
          } catch (_) {}
        }
      }
    });

    // Ensure defaults exist for arrays and maps without overwriting cloud
    if (!this.memoryStore.has(STORAGE_KEYS.BUSINESSES)) this.set(STORAGE_KEYS.BUSINESSES, [], false);
    if (!this.memoryStore.has(STORAGE_KEYS.USERS)) this.set(STORAGE_KEYS.USERS, [], false);
    if (!this.memoryStore.has(STORAGE_KEYS.PRODUCTS)) this.set(STORAGE_KEYS.PRODUCTS, [], false);
    if (!this.memoryStore.has(STORAGE_KEYS.INVENTORY_MAP)) this.set(STORAGE_KEYS.INVENTORY_MAP, {}, false);
    if (!this.memoryStore.has(STORAGE_KEYS.SHIFTS_MAP)) this.set(STORAGE_KEYS.SHIFTS_MAP, {}, false);
    if (!this.memoryStore.has(STORAGE_KEYS.EXPENSES)) this.set(STORAGE_KEYS.EXPENSES, [], false);
    if (!this.memoryStore.has(STORAGE_KEYS.PARTNERS)) this.set(STORAGE_KEYS.PARTNERS, [], false);
    if (!this.memoryStore.has(STORAGE_KEYS.INTER_TRANSFERS)) this.set(STORAGE_KEYS.INTER_TRANSFERS, [], false);
    if (!this.memoryStore.has(STORAGE_KEYS.MPESA_ACCOUNTS_MAP)) this.set(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, {}, false);
    if (!this.memoryStore.has(STORAGE_KEYS.EVENTS_MAP)) this.set(STORAGE_KEYS.EVENTS_MAP, {}, false);
    if (!this.memoryStore.has(STORAGE_KEYS.DISCREPANCIES)) this.set(STORAGE_KEYS.DISCREPANCIES, [], false);
    if (!this.memoryStore.has(STORAGE_KEYS.STOCK_ADDITIONS)) this.set(STORAGE_KEYS.STOCK_ADDITIONS, [], false);
    if (!this.memoryStore.has(STORAGE_KEYS.CURRENT_BIZ_ID)) this.set(STORAGE_KEYS.CURRENT_BIZ_ID, '', false);
    if (!this.memoryStore.has(STORAGE_KEYS.SHIFT_STOCK_ITEMS)) this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, [], false);
    if (!this.memoryStore.has(STORAGE_KEYS.STOCK_MOVEMENTS)) this.set(STORAGE_KEYS.STOCK_MOVEMENTS, [], false);
    if (!this.memoryStore.has(STORAGE_KEYS.HANDOVER_DRAFTS)) this.set(STORAGE_KEYS.HANDOVER_DRAFTS, [], false);
    if (!this.memoryStore.has(STORAGE_KEYS.OFFLINE_QUEUE)) this.set(STORAGE_KEYS.OFFLINE_QUEUE, [], false);

    // Auto-normalize any legacy additions from PENDING_OWNER_CONFIRMATION to SAVED_LOCKED (removing lock requirement)
    const additions = this.get<StockAdditionRecord[]>(STORAGE_KEYS.STOCK_ADDITIONS, []);
    const deletedAdditionIds = new Set(this.get<string[]>(STORAGE_KEYS.DELETED_STOCK_ADDITIONS, []));
    let modifiedAdditions = false;
    const cleanAdditions: StockAdditionRecord[] = [];
    additions.forEach((a) => {
      if (!a || !a.id || deletedAdditionIds.has(a.id)) {
        modifiedAdditions = true;
        return;
      }
      if (a.status === 'PENDING_OWNER_CONFIRMATION') {
        a.status = 'SAVED_LOCKED';
        a.isImmutable = true;
        modifiedAdditions = true;
      }
      cleanAdditions.push(a);
    });
    if (modifiedAdditions) {
      this.set(STORAGE_KEYS.STOCK_ADDITIONS, cleanAdditions, false);
    }
  }

  public purgeAllData(): void {
    if (typeof window !== 'undefined') {
      try {
        localStorage.clear();
        sessionStorage.clear();
      } catch (e) {
        // ignore
      }
    }
    this.loadFromStorage();
    authService.destroySession();
    this.notify();
  }

  public isOnline(): boolean {
    const forced = this.get<boolean | null>(STORAGE_KEYS.IS_ONLINE, null);
    if (forced !== null && forced !== undefined) return forced;
    return typeof navigator !== 'undefined' ? navigator.onLine : this.onlineStatus;
  }

  public toggleOnlineStatus(): boolean {
    const next = !this.isOnline();
    this.set(STORAGE_KEYS.IS_ONLINE, next);
    if (next) {
      this.syncWithCloud();
    }
    this.notify();
    return next;
  }

  public getPendingSyncCount(): number {
    const queue = this.get<unknown[]>(STORAGE_KEYS.OFFLINE_QUEUE, []);
    return queue.length;
  }

  public getOfflineQueueCount(): number {
    return this.getPendingSyncCount();
  }

  public getLastAutoSyncTime(): string | null {
    return this.lastSyncTimestamp;
  }

  public hasPendingCloudSync(): boolean {
    return this.getPendingSyncCount() > 0;
  }

  public isCloudSyncing(): boolean {
    return this.isCurrentlySyncing;
  }

  public queueOfflineOperation(operationName: string, payload: unknown) {
    const queue = this.get<unknown[]>(STORAGE_KEYS.OFFLINE_QUEUE, []);
    queue.push({
      id: `queue-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      operationName,
      payload,
      queuedAt: new Date().toISOString(),
    });
    this.set(STORAGE_KEYS.OFFLINE_QUEUE, queue);
  }

  public enqueueOfflineAction(actionType: string, payload: unknown): void {
    this.queueOfflineOperation(actionType, payload);
  }

  public isCloudHydrating(): boolean {
    return this.isHydratingFromCloud;
  }

  public getCloudSource(): 'none' | 'firestore_live' | 'firestore_relay' {
    return this.cloudSource;
  }

  private getActiveActorUserId(): string | null {
    const session = authService.getActiveSession();
    return session?.userId || null;
  }

  private async relayWriteToServer(
    collectionName: string,
    docId: string,
    data: unknown,
    explicitBizId?: string
  ): Promise<boolean> {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return false;
    const actorUserId = this.getActiveActorUserId();
    const bizId = explicitBizId || (data as any)?.businessId || this.getCurrentBusinessId();
    if (!actorUserId || !bizId) return false;
    if (collectionName === FIRESTORE_COLLECTIONS.GENERAL_PRODUCTS) return false;
    try {
      const resp = await this.raceTimeout(
        fetch(`/api/tenant/${encodeURIComponent(bizId)}/write`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-actor-user-id': actorUserId,
          },
          body: JSON.stringify({
            collection: collectionName,
            docId,
            data,
            actorUserId,
          }),
        }),
        7000
      );
      return Boolean(resp && resp.ok);
    } catch (e) {
      console.debug(`Server relay write failed for ${collectionName}/${docId}:`, e);
      return false;
    }
  }

  private async relayDeleteFromServer(
    collectionName: string,
    docId: string,
    explicitBizId?: string
  ): Promise<boolean> {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return false;
    const actorUserId = this.getActiveActorUserId();
    const bizId = explicitBizId || this.getCurrentBusinessId();
    if (!actorUserId || !bizId) return false;
    try {
      const resp = await this.raceTimeout(
        fetch(`/api/tenant/${encodeURIComponent(bizId)}/delete`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-actor-user-id': actorUserId,
          },
          body: JSON.stringify({
            collection: collectionName,
            docId,
            actorUserId,
          }),
        }),
        7000
      );
      return Boolean(resp && resp.ok);
    } catch (e) {
      console.debug(`Server relay delete failed for ${collectionName}/${docId}:`, e);
      return false;
    }
  }

  public async saveToFirestore(collectionName: string, docId: string, data: unknown): Promise<void> {
    if (!docId || !db) return;
    const cleanId = String(docId).replace(/[^a-zA-Z0-9_-]/g, '_');
    this.recordLocalModification(cleanId);
    const cleanData = JSON.parse(JSON.stringify(data));
    if (cleanData && typeof cleanData === 'object') {
      if (!cleanData.updatedAt) {
        cleanData.updatedAt = new Date().toISOString();
      }
      const currentBizId = this.getCurrentBusinessId();
      if (
        !cleanData.businessId &&
        currentBizId &&
        collectionName !== FIRESTORE_COLLECTIONS.BUSINESSES &&
        collectionName !== FIRESTORE_COLLECTIONS.GENERAL_PRODUCTS
      ) {
        cleanData.businessId = currentBizId;
      }
    }
    if (!this.isOnline()) {
      this.queueOfflineOperation(`SAVE_${collectionName}`, { docId: cleanId, data: cleanData });
      return;
    }
    const reachable = await firestoreReachablePromise;
    if (reachable) {
      try {
        await setDoc(doc(db, collectionName, cleanId), cleanData, { merge: true });
        return;
      } catch (error) {
        console.warn(`Firestore direct save error for ${collectionName}/${cleanId}, falling back to server relay:`, error);
      }
    }
    // Single Source of Truth: persist via server relay when browser Firestore WebChannel is blocked
    const relayed = await this.relayWriteToServer(collectionName, cleanId, cleanData, cleanData?.businessId);
    if (relayed) {
      this.lastSyncTimestamp = new Date().toISOString();
      return;
    }
    this.queueOfflineOperation(`SAVE_${collectionName}`, { docId: cleanId, data: cleanData });
  }

  public async deleteFromFirestore(collectionName: string, docId: string): Promise<void> {
    if (!docId || !db) return;
    const cleanId = String(docId).replace(/[^a-zA-Z0-9_-]/g, '_');
    this.syncedDocHashes.delete(`${collectionName}/${cleanId}`);
    if (!this.isOnline()) {
      this.queueOfflineOperation(`DELETE_${collectionName}`, { docId: cleanId });
      return;
    }
    const reachable = await firestoreReachablePromise;
    if (reachable) {
      try {
        await deleteDoc(doc(db, collectionName, cleanId));
        return;
      } catch (error) {
        console.warn(`Firestore direct delete error for ${collectionName}/${cleanId}, falling back to server relay:`, error);
      }
    }
    const relayed = await this.relayDeleteFromServer(collectionName, cleanId);
    if (relayed) {
      this.lastSyncTimestamp = new Date().toISOString();
      return;
    }
    this.queueOfflineOperation(`DELETE_${collectionName}`, { docId: cleanId });
  }

  private syncItemIfChanged(collectionName: string, docId: string, payload: unknown): void {
    if (!docId || !payload) return;
    const cleanId = String(docId).replace(/[^a-zA-Z0-9_-]/g, '_');
    const sigKey = `${collectionName}/${cleanId}`;
    const sig = this.computeDocSignature(payload);
    if (this.syncedDocHashes.get(sigKey) === sig) return;
    this.syncedDocHashes.set(sigKey, sig);
    this.saveToFirestore(collectionName, docId, payload);
  }

  private dispatchFirestoreSync(key: string, value: unknown) {
    if (this.isRemoteMutating || !db) return;

    try {
      if (key === STORAGE_KEYS.BUSINESSES && Array.isArray(value)) {
        (value as BusinessProfile[]).forEach((b) => {
          if (b && b.id) this.syncItemIfChanged(FIRESTORE_COLLECTIONS.BUSINESSES, b.id, b);
        });
      } else if (key === STORAGE_KEYS.USERS && Array.isArray(value)) {
        (value as User[]).forEach((u) => {
          if (u && u.id) this.syncItemIfChanged(FIRESTORE_COLLECTIONS.USERS, u.id, u);
        });
      } else if (key === STORAGE_KEYS.PRODUCTS && Array.isArray(value)) {
        (value as Product[]).forEach((p) => {
          if (p && p.id) this.syncItemIfChanged(FIRESTORE_COLLECTIONS.PRODUCTS, p.id, p);
        });
      } else if (key === STORAGE_KEYS.INVENTORY_MAP && value && typeof value === 'object') {
        const invMap = value as Record<string, InventoryItem[]>;
        Object.entries(invMap).forEach(([bizId, items]) => {
          if (Array.isArray(items)) {
            items.forEach((item) => {
              const id = item.id || `inv-${bizId}-${item.productId}`;
              this.syncItemIfChanged(FIRESTORE_COLLECTIONS.INVENTORY, id, { ...item, id, businessId: bizId });
            });
          }
        });
      } else if (key === STORAGE_KEYS.SHIFTS_MAP && value && typeof value === 'object') {
        const sMap = value as Record<string, Shift[]>;
        Object.entries(sMap).forEach(([bizId, shifts]) => {
          if (Array.isArray(shifts)) {
            shifts.forEach((s) => {
              if (s && s.id) this.syncItemIfChanged(FIRESTORE_COLLECTIONS.SHIFTS, s.id, { ...s, businessId: bizId });
            });
          }
        });
      } else if (key === STORAGE_KEYS.SHIFT_STOCK_ITEMS && Array.isArray(value)) {
        (value as ShiftStockItem[]).forEach((item) => {
          if (item && item.id) this.syncItemIfChanged(FIRESTORE_COLLECTIONS.SHIFT_STOCK_ITEMS, item.id, item);
        });
      } else if (key === STORAGE_KEYS.STOCK_ADDITIONS && Array.isArray(value)) {
        (value as StockAdditionRecord[]).forEach((a) => {
          if (a && a.id) this.syncItemIfChanged(FIRESTORE_COLLECTIONS.STOCK_ADDITIONS, a.id, a);
        });
      } else if (key === STORAGE_KEYS.EXPENSES && Array.isArray(value)) {
        (value as Expense[]).forEach((e) => {
          if (e && e.id) this.syncItemIfChanged(FIRESTORE_COLLECTIONS.EXPENSES, e.id, e);
        });
      } else if (key === STORAGE_KEYS.DISCREPANCIES && Array.isArray(value)) {
        (value as Discrepancy[]).forEach((d) => {
          if (d && d.id) this.syncItemIfChanged(FIRESTORE_COLLECTIONS.DISCREPANCIES, d.id, d);
        });
      } else if (key === STORAGE_KEYS.EVENTS_MAP && value && typeof value === 'object') {
        const eMap = value as Record<string, OperationalEvent[]>;
        Object.entries(eMap).forEach(([bizId, events]) => {
          if (Array.isArray(events)) {
            events.forEach((ev) => {
              if (ev && ev.id) this.syncItemIfChanged(FIRESTORE_COLLECTIONS.EVENTS, ev.id, { ...ev, businessId: bizId });
            });
          }
        });
      } else if (key === STORAGE_KEYS.MPESA_ACCOUNTS_MAP && value && typeof value === 'object') {
        const mMap = value as Record<string, MpesaAccount[]>;
        Object.entries(mMap).forEach(([bizId, accs]) => {
          if (Array.isArray(accs)) {
            accs.forEach((acc) => {
              if (acc && acc.id) this.syncItemIfChanged(FIRESTORE_COLLECTIONS.MPESA_ACCOUNTS, acc.id, { ...acc, businessId: bizId });
            });
          }
        });
      } else if (key === STORAGE_KEYS.INTER_TRANSFERS && Array.isArray(value)) {
        (value as InterBusinessTransfer[]).forEach((t) => {
          if (t && t.id) this.syncItemIfChanged(FIRESTORE_COLLECTIONS.INTER_TRANSFERS, t.id, t);
        });
      } else if (key === STORAGE_KEYS.LOANS && Array.isArray(value)) {
        (value as Loan[]).forEach((l) => {
          if (l && l.id) this.syncItemIfChanged(FIRESTORE_COLLECTIONS.LOANS, l.id, l);
        });
      }
    } catch (e) {
      console.warn('Error dispatching Firestore sync for', key, e);
    }
  }

  public async fetchCoreFirestoreEntities(): Promise<void> {
    if (typeof window === 'undefined' || !db || !(await firestoreReachablePromise)) return;
    try {
      const currentBizId = this.getCurrentBusinessId();
      if (currentBizId) {
        // Fetch only current business document
        const bDoc = await getDoc(doc(db, FIRESTORE_COLLECTIONS.BUSINESSES, currentBizId));
        if (bDoc.exists()) {
          const bData = bDoc.data() as BusinessProfile;
          const currentBizs = this.get<BusinessProfile[]>(STORAGE_KEYS.BUSINESSES, []);
          const idx = currentBizs.findIndex((b) => b.id === bData.id);
          if (idx >= 0) currentBizs[idx] = bData;
          else currentBizs.push(bData);
          this.isRemoteMutating = true;
          this.set(STORAGE_KEYS.BUSINESSES, currentBizs, false);
          this.isRemoteMutating = false;
        }

        // Fetch only users belonging to this business
        const uQ = query(collection(db, FIRESTORE_COLLECTIONS.USERS), where('businessId', '==', currentBizId));
        const userSnap = await getDocs(uQ);
        const users = userSnap.docs.map((d) => d.data() as User);
        this.isRemoteMutating = true;
        this.set(STORAGE_KEYS.USERS, users, false);
        this.isRemoteMutating = false;
        this.notifySubscribersOnly();
      }
    } catch (err) {
      console.debug('Core Firestore fetch note:', err);
    }
  }

  public async hydrateTenantFromServerRelay(bizId: string, force = false): Promise<boolean> {
    if (typeof window === 'undefined' || typeof fetch !== 'function' || !bizId) return false;
    const actorUserId = this.getActiveActorUserId();
    if (!actorUserId) return false;

    if (!force && this.hydratePromise && this.currentListeningBizId === bizId) {
      return this.hydratePromise;
    }
    if (!force && this.lastRelayFetchAt > 0 && Date.now() - this.lastRelayFetchAt < 8000 && this.currentListeningBizId === bizId) {
      return true;
    }

    const run = (async () => {
      this.isHydratingFromCloud = true;
      try {
        const resp = await this.raceTimeout(
          fetch(`/api/tenant/${encodeURIComponent(bizId)}/snapshot?actorUserId=${encodeURIComponent(actorUserId)}`, {
            headers: { 'x-actor-user-id': actorUserId },
          }),
          10000
        );
        if (!resp || !resp.ok) return false;
        const data = await resp.json();
        if (!data?.success) return false;

        // Strictly replace tenant state with the single authoritative Firestore snapshot
        // so stale localStorage copies never override or diverge between Owner and Attendant.
        this.isRemoteMutating = true;
        if (data.business && data.business.id) {
          this.set(STORAGE_KEYS.BUSINESSES, [data.business], false);
          this.seedSyncedHashesForKey(STORAGE_KEYS.BUSINESSES, [data.business]);
        }
        if (Array.isArray(data.users)) {
          this.set(STORAGE_KEYS.USERS, data.users, false);
          this.seedSyncedHashesForKey(STORAGE_KEYS.USERS, data.users);
        }
        if (Array.isArray(data.products)) {
          this.set(STORAGE_KEYS.PRODUCTS, data.products, false);
          this.seedSyncedHashesForKey(STORAGE_KEYS.PRODUCTS, data.products);
        }
        if (Array.isArray(data.inventory)) {
          const invMap: Record<string, InventoryItem[]> = { [bizId]: data.inventory };
          this.set(STORAGE_KEYS.INVENTORY_MAP, invMap, false);
          this.seedSyncedHashesForKey(STORAGE_KEYS.INVENTORY_MAP, invMap);
        }
        if (Array.isArray(data.shifts)) {
          const shiftsMap: Record<string, Shift[]> = { [bizId]: data.shifts };
          this.set(STORAGE_KEYS.SHIFTS_MAP, shiftsMap, false);
          this.seedSyncedHashesForKey(STORAGE_KEYS.SHIFTS_MAP, shiftsMap);
        }
        if (Array.isArray(data.shiftStockItems)) {
          this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, data.shiftStockItems, false);
          this.seedSyncedHashesForKey(STORAGE_KEYS.SHIFT_STOCK_ITEMS, data.shiftStockItems);
        }
        if (Array.isArray(data.stockAdditions)) {
          this.set(STORAGE_KEYS.STOCK_ADDITIONS, data.stockAdditions, false);
          this.seedSyncedHashesForKey(STORAGE_KEYS.STOCK_ADDITIONS, data.stockAdditions);
        }
        if (Array.isArray(data.expenses)) {
          this.set(STORAGE_KEYS.EXPENSES, data.expenses, false);
          this.seedSyncedHashesForKey(STORAGE_KEYS.EXPENSES, data.expenses);
        }
        if (Array.isArray(data.discrepancies)) {
          this.set(STORAGE_KEYS.DISCREPANCIES, data.discrepancies, false);
          this.seedSyncedHashesForKey(STORAGE_KEYS.DISCREPANCIES, data.discrepancies);
        }
        if (Array.isArray(data.events)) {
          const eventsMap: Record<string, OperationalEvent[]> = { [bizId]: data.events };
          this.set(STORAGE_KEYS.EVENTS_MAP, eventsMap, false);
          this.seedSyncedHashesForKey(STORAGE_KEYS.EVENTS_MAP, eventsMap);
        }
        if (Array.isArray(data.mpesaAccounts)) {
          const mpesaMap: Record<string, MpesaAccount[]> = { [bizId]: data.mpesaAccounts };
          this.set(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, mpesaMap, false);
          this.seedSyncedHashesForKey(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, mpesaMap);
        }
        if (Array.isArray(data.interTransfers)) {
          this.set(STORAGE_KEYS.INTER_TRANSFERS, data.interTransfers, false);
          this.seedSyncedHashesForKey(STORAGE_KEYS.INTER_TRANSFERS, data.interTransfers);
        }
        if (Array.isArray(data.loans)) {
          this.set(STORAGE_KEYS.LOANS, data.loans, false);
          this.seedSyncedHashesForKey(STORAGE_KEYS.LOANS, data.loans);
        }
        if (Array.isArray(data.partners)) {
          this.set(STORAGE_KEYS.PARTNERS, data.partners, false);
        }
        this.isRemoteMutating = false;

        this.lastRelayFetchAt = Date.now();
        this.lastSyncTimestamp = data.fetchedAt || new Date().toISOString();
        if (this.cloudSource !== 'firestore_live') {
          this.cloudSource = 'firestore_relay';
        }
        this.notifySubscribersOnly();
        return true;
      } catch (err) {
        this.isRemoteMutating = false;
        console.debug('Server tenant hydration note:', err);
        return false;
      } finally {
        this.isHydratingFromCloud = false;
        this.hydratePromise = null;
      }
    })();

    this.hydratePromise = run;
    return run;
  }

  public async refreshFromCloud(force = false): Promise<boolean> {
    const bizId = this.getCurrentBusinessId();
    if (!bizId) return false;
    return this.hydrateTenantFromServerRelay(bizId, force);
  }

  public rebindTenantListeners(bizId: string, skipInitialRelayHydrate = false): void {
    if (typeof window === 'undefined' || !db || !bizId) return;
    if (this.currentListeningBizId === bizId && this.activeTenantUnsubscribers.length > 0) {
      return;
    }
    this.currentListeningBizId = bizId;

    // 1. Unsubscribe prior listeners cleanly
    this.activeTenantUnsubscribers.forEach((unsub) => {
      try {
        unsub();
      } catch (e) {
        // ignore
      }
    });
    this.activeTenantUnsubscribers = [];

    // 2. Always hydrate immediately from the authoritative Firestore server relay
    //    (works even when browser WebChannel is blocked or slow).
    if (!skipInitialRelayHydrate) {
      void this.hydrateTenantFromServerRelay(bizId, true);
    }

    // 3. Also attach live direct Firestore onSnapshot listeners when reachable.
    firestoreReachablePromise
      .then((reachable) => {
        if (!reachable || this.currentListeningBizId !== bizId) return;
        this.cloudSource = 'firestore_live';
        this.attachTenantSnapshotListeners(bizId);
      })
      .catch(() => {});
  }

  private attachTenantSnapshotListeners(bizId: string): void {
    if (typeof window === 'undefined' || !db || !bizId) return;

    // 2. Attach tenant-scoped query listeners (Strict zero-cross-tenant penetration)
    const tenantCollections = [
      { key: STORAGE_KEYS.PRODUCTS, coll: FIRESTORE_COLLECTIONS.PRODUCTS },
      { key: STORAGE_KEYS.STOCK_ADDITIONS, coll: FIRESTORE_COLLECTIONS.STOCK_ADDITIONS },
      { key: STORAGE_KEYS.EXPENSES, coll: FIRESTORE_COLLECTIONS.EXPENSES },
      { key: STORAGE_KEYS.DISCREPANCIES, coll: FIRESTORE_COLLECTIONS.DISCREPANCIES },
      { key: STORAGE_KEYS.STOCK_MOVEMENTS, coll: FIRESTORE_COLLECTIONS.STOCK_MOVEMENTS },
      { key: STORAGE_KEYS.USERS, coll: FIRESTORE_COLLECTIONS.USERS },
    ];

    tenantCollections.forEach(({ key, coll }) => {
      const q = query(collection(db, coll), where('businessId', '==', bizId));
      const unsub = onSnapshot(
        q,
        (snapshot) => {
          const incomingDocs = snapshot.docs.map((d) => d.data() as any);
          const currentLocal = this.get<any[]>(key, []);
          const otherBizDocs = currentLocal.filter((item) => item && item.businessId && item.businessId !== bizId);
          const currentBizDocs = currentLocal.filter((item) => !item.businessId || item.businessId === bizId);

          const deletedAdditionIds = key === STORAGE_KEYS.STOCK_ADDITIONS
            ? new Set(this.get<string[]>(STORAGE_KEYS.DELETED_STOCK_ADDITIONS, []))
            : null;
          const deletedProductIds = key === STORAGE_KEYS.PRODUCTS
            ? new Set(this.get<string[]>(STORAGE_KEYS.DELETED_PRODUCT_IDS, []))
            : null;

          const mergedMap = new Map<string, any>();
          incomingDocs.forEach((doc) => {
            if (doc && doc.id) {
              if (deletedAdditionIds && deletedAdditionIds.has(doc.id)) {
                // Ensure Firestore remote doc is deleted if still lingering in cloud
                this.deleteFromFirestore(FIRESTORE_COLLECTIONS.STOCK_ADDITIONS, doc.id);
                return;
              }
              if (deletedProductIds && deletedProductIds.has(doc.id)) {
                this.deleteFromFirestore(FIRESTORE_COLLECTIONS.PRODUCTS, doc.id);
                return;
              }
              mergedMap.set(doc.id, doc);
            }
          });

          // Protect local changes against stale cloud snapshots
          currentBizDocs.forEach((localDoc) => {
            if (localDoc && localDoc.id) {
              if (deletedAdditionIds && deletedAdditionIds.has(localDoc.id)) {
                return;
              }
              if (deletedProductIds && deletedProductIds.has(localDoc.id)) {
                return;
              }
              const incoming = mergedMap.get(localDoc.id);
              if (incoming) {
                if (!this.shouldAcceptCloudChange(localDoc, incoming)) {
                  mergedMap.set(localDoc.id, localDoc);
                }
              } else if (this.isLocallyModified(localDoc.id, 4000)) {
                mergedMap.set(localDoc.id, localDoc);
              }
            }
          });

          const mergedValues = Array.from(mergedMap.values());
          mergedValues.forEach((docItem) => {
            if (docItem?.id) {
              const cleanId = String(docItem.id).replace(/[^a-zA-Z0-9_-]/g, '_');
              this.syncedDocHashes.set(`${coll}/${cleanId}`, this.computeDocSignature(docItem));
            }
          });
          this.isRemoteMutating = true;
          this.set(key, [...otherBizDocs, ...mergedValues], false);
          this.isRemoteMutating = false;
          this.notifySubscribersOnly();
        },
        (error) => {
          handleFirestoreError(error, OperationType.GET, coll);
        }
      );
      this.activeTenantUnsubscribers.push(unsub);
    });

    // Business profile document listener
    const unsubBiz = onSnapshot(
      doc(db, FIRESTORE_COLLECTIONS.BUSINESSES, bizId),
      (snapshot) => {
        if (snapshot.exists()) {
          const bData = snapshot.data() as BusinessProfile;
          if (bData?.id) {
            const cleanId = String(bData.id).replace(/[^a-zA-Z0-9_-]/g, '_');
            this.syncedDocHashes.set(`${FIRESTORE_COLLECTIONS.BUSINESSES}/${cleanId}`, this.computeDocSignature(bData));
          }
          const currentBizs = this.get<BusinessProfile[]>(STORAGE_KEYS.BUSINESSES, []);
          const idx = currentBizs.findIndex((b) => b.id === bData.id);
          if (idx >= 0) currentBizs[idx] = bData;
          else currentBizs.push(bData);
          this.isRemoteMutating = true;
          this.set(STORAGE_KEYS.BUSINESSES, currentBizs, false);
          this.isRemoteMutating = false;
          this.notifySubscribersOnly();
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, FIRESTORE_COLLECTIONS.BUSINESSES);
      }
    );
    this.activeTenantUnsubscribers.push(unsubBiz);

    // Inventory Map for this business with timestamp conflict checks
    const invQ = query(collection(db, FIRESTORE_COLLECTIONS.INVENTORY), where('businessId', '==', bizId));
    const unsubInv = onSnapshot(
      invQ,
      (snapshot) => {
        const incomingItems = snapshot.docs.map((d) => d.data() as InventoryItem);
        const currentMap = this.get<Record<string, InventoryItem[]>>(STORAGE_KEYS.INVENTORY_MAP, {});
        const localItems = currentMap[bizId] || [];

        const mergedMap = new Map<string, InventoryItem>();
        incomingItems.forEach((item) => {
          if (item) {
            const id = item.id || `inv-${bizId}-${item.productId}`;
            mergedMap.set(id, { ...item, id });
          }
        });

        localItems.forEach((localItem) => {
          if (localItem) {
            const id = localItem.id || `inv-${bizId}-${localItem.productId}`;
            const incoming = mergedMap.get(id);
            if (incoming) {
              if (!this.shouldAcceptCloudChange(localItem, incoming)) {
                mergedMap.set(id, localItem);
              }
            } else if (this.isLocallyModified(id, 4000)) {
              mergedMap.set(id, localItem);
            }
          }
        });

        const invValues = Array.from(mergedMap.values());
        invValues.forEach((item) => {
          const id = item.id || `inv-${bizId}-${item.productId}`;
          const cleanId = String(id).replace(/[^a-zA-Z0-9_-]/g, '_');
          this.syncedDocHashes.set(
            `${FIRESTORE_COLLECTIONS.INVENTORY}/${cleanId}`,
            this.computeDocSignature({ ...item, id, businessId: bizId })
          );
        });
        currentMap[bizId] = invValues;
        this.isRemoteMutating = true;
        this.set(STORAGE_KEYS.INVENTORY_MAP, currentMap, false);
        this.isRemoteMutating = false;
        this.notifySubscribersOnly();
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, FIRESTORE_COLLECTIONS.INVENTORY);
      }
    );
    this.activeTenantUnsubscribers.push(unsubInv);

    // Shifts Map + active shift-scoped shiftStockItems listener (avoids 500-doc truncation on older bars)
    let activeSsiUnsub: Unsubscribe | null = null;
    let listeningShiftId: string | null = null;
    const shiftQ = query(collection(db, FIRESTORE_COLLECTIONS.SHIFTS), where('businessId', '==', bizId));
    const unsubShifts = onSnapshot(
      shiftQ,
      (snapshot) => {
        const shifts = snapshot.docs
          .map((d) => d.data() as Shift)
          .sort((a, b) => new Date(b.openedAt || 0).getTime() - new Date(a.openedAt || 0).getTime());
        shifts.forEach((s) => {
          if (s?.id) {
            const cleanId = String(s.id).replace(/[^a-zA-Z0-9_-]/g, '_');
            this.syncedDocHashes.set(
              `${FIRESTORE_COLLECTIONS.SHIFTS}/${cleanId}`,
              this.computeDocSignature({ ...s, businessId: bizId })
            );
          }
        });
        const currentMap = this.get<Record<string, Shift[]>>(STORAGE_KEYS.SHIFTS_MAP, {});
        currentMap[bizId] = shifts;
        this.isRemoteMutating = true;
        this.set(STORAGE_KEYS.SHIFTS_MAP, currentMap, false);
        this.isRemoteMutating = false;

        // Bind live listener strictly to the active (or latest) shift's stock items
        const visibleShifts = shifts.filter((s) => s.status !== 'DISCARDED');
        const targetShift =
          visibleShifts.find((s) => s.status === 'ACTIVE' || s.status === 'OPENING_VERIFICATION') || visibleShifts[0];
        if (targetShift?.id && targetShift.id !== listeningShiftId) {
          listeningShiftId = targetShift.id;
          if (activeSsiUnsub) {
            try { activeSsiUnsub(); } catch {}
            activeSsiUnsub = null;
          }
          const ssiQ = query(
            collection(db, FIRESTORE_COLLECTIONS.SHIFT_STOCK_ITEMS),
            where('shiftId', '==', targetShift.id)
          );
          activeSsiUnsub = onSnapshot(
            ssiQ,
            (ssiSnap) => {
              const incomingSSIs = ssiSnap.docs.map((d) => d.data() as ShiftStockItem);
              const existingLocal = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
              const otherShiftItems = existingLocal.filter((i) => i && i.shiftId !== targetShift.id);
              const localForShift = existingLocal.filter((i) => i && i.shiftId === targetShift.id);
              const merged = new Map<string, ShiftStockItem>();
              incomingSSIs.forEach((item) => {
                if (item?.id) merged.set(item.id, item);
              });
              localForShift.forEach((localItem) => {
                if (!localItem?.id) return;
                const incoming = merged.get(localItem.id);
                if (incoming) {
                  if (!this.shouldAcceptCloudChange(localItem, incoming)) {
                    merged.set(localItem.id, localItem);
                  }
                } else if (this.isLocallyModified(localItem.id, 4000)) {
                  merged.set(localItem.id, localItem);
                }
              });
              const mergedList = Array.from(merged.values());
              mergedList.forEach((docItem) => {
                if (docItem?.id) {
                  const cleanId = String(docItem.id).replace(/[^a-zA-Z0-9_-]/g, '_');
                  this.syncedDocHashes.set(
                    `${FIRESTORE_COLLECTIONS.SHIFT_STOCK_ITEMS}/${cleanId}`,
                    this.computeDocSignature(docItem)
                  );
                }
              });
              this.isRemoteMutating = true;
              this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, [...otherShiftItems, ...mergedList], false);
              this.isRemoteMutating = false;
              this.notifySubscribersOnly();
            },
            (error) => {
              handleFirestoreError(error, OperationType.GET, FIRESTORE_COLLECTIONS.SHIFT_STOCK_ITEMS);
            }
          );
        }

        this.notifySubscribersOnly();
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, FIRESTORE_COLLECTIONS.SHIFTS);
      }
    );
    this.activeTenantUnsubscribers.push(unsubShifts);
    this.activeTenantUnsubscribers.push(() => {
      if (activeSsiUnsub) {
        try { activeSsiUnsub(); } catch {}
        activeSsiUnsub = null;
      }
    });

    // Events Map for this business
    const eventQ = query(collection(db, FIRESTORE_COLLECTIONS.EVENTS), where('businessId', '==', bizId));
    const unsubEvents = onSnapshot(
      eventQ,
      (snapshot) => {
        const events = snapshot.docs.map((d) => d.data() as OperationalEvent);
        events.forEach((ev) => {
          if (ev?.id) {
            const cleanId = String(ev.id).replace(/[^a-zA-Z0-9_-]/g, '_');
            this.syncedDocHashes.set(
              `${FIRESTORE_COLLECTIONS.EVENTS}/${cleanId}`,
              this.computeDocSignature({ ...ev, businessId: bizId })
            );
          }
        });
        const currentMap = this.get<Record<string, OperationalEvent[]>>(STORAGE_KEYS.EVENTS_MAP, {});
        currentMap[bizId] = events;
        this.isRemoteMutating = true;
        this.set(STORAGE_KEYS.EVENTS_MAP, currentMap, false);
        this.isRemoteMutating = false;
        this.notifySubscribersOnly();
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, FIRESTORE_COLLECTIONS.EVENTS);
      }
    );
    this.activeTenantUnsubscribers.push(unsubEvents);

    // Mpesa Accounts Map for this business
    const mpesaQ = query(collection(db, FIRESTORE_COLLECTIONS.MPESA_ACCOUNTS), where('businessId', '==', bizId));
    const unsubMpesa = onSnapshot(
      mpesaQ,
      (snapshot) => {
        const accs = snapshot.docs.map((d) => d.data() as MpesaAccount);
        accs.forEach((acc) => {
          if (acc?.id) {
            const cleanId = String(acc.id).replace(/[^a-zA-Z0-9_-]/g, '_');
            this.syncedDocHashes.set(
              `${FIRESTORE_COLLECTIONS.MPESA_ACCOUNTS}/${cleanId}`,
              this.computeDocSignature({ ...acc, businessId: bizId })
            );
          }
        });
        const currentMap = this.get<Record<string, MpesaAccount[]>>(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, {});
        currentMap[bizId] = accs;
        this.isRemoteMutating = true;
        this.set(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, currentMap, false);
        this.isRemoteMutating = false;
        this.notifySubscribersOnly();
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, FIRESTORE_COLLECTIONS.MPESA_ACCOUNTS);
      }
    );
    this.activeTenantUnsubscribers.push(unsubMpesa);

    // Inter-Business Transfers for this business (incoming)
    const inTrfQ = query(collection(db, FIRESTORE_COLLECTIONS.INTER_TRANSFERS), where('toBusinessId', '==', bizId));
    const unsubInTrf = onSnapshot(
      inTrfQ,
      (snapshot) => {
        const trfs = snapshot.docs.map((d) => d.data() as InterBusinessTransfer);
        const currentTrfs = this.get<InterBusinessTransfer[]>(STORAGE_KEYS.INTER_TRANSFERS, []);
        const filtered = currentTrfs.filter((t) => t.toBusinessId !== bizId);
        this.isRemoteMutating = true;
        this.set(STORAGE_KEYS.INTER_TRANSFERS, [...filtered, ...trfs], false);
        this.isRemoteMutating = false;
        this.notifySubscribersOnly();
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, FIRESTORE_COLLECTIONS.INTER_TRANSFERS);
      }
    );
    this.activeTenantUnsubscribers.push(unsubInTrf);
  }

  public initFirestoreSync(): void {
    if (this.firestoreListenersInitialized || typeof window === 'undefined') return;
    this.firestoreListenersInitialized = true;

    const session = authService.getActiveSession();
    const currentBizId = this.getCurrentBusinessId();
    if (session && session.userId && currentBizId) {
      this.rebindTenantListeners(currentBizId);
    }
  }

  public async syncWithCloud(): Promise<{ success: boolean; message: string; syncedCount: number }> {
    if (!this.isOnline()) {
      return {
        success: false,
        message: 'Device is offline. Changes saved locally until connection returns.',
        syncedCount: 0,
      };
    }

    if (this.isCurrentlySyncing) {
      return {
        success: true,
        message: 'Sync is currently in progress.',
        syncedCount: 0,
      };
    }

    this.isCurrentlySyncing = true;
    this.notify();

    try {
      const directReachable = await firestoreReachablePromise;
      const queue = this.get<Array<{ id: string; operationName: string; payload: any }>>(STORAGE_KEYS.OFFLINE_QUEUE, []);
      const remainingQueue: Array<{ id: string; operationName: string; payload: any }> = [];
      let successfullySynced = 0;

      // Process queued offline mutations in FIFO order (direct Firestore first, then server relay)
      for (const item of queue) {
        try {
          if (item.operationName && item.operationName.startsWith('SAVE_') && item.payload) {
            const coll = item.operationName.replace('SAVE_', '');
            const cleanId = String(item.payload.docId).replace(/[^a-zA-Z0-9_-]/g, '_');
            const data = JSON.parse(JSON.stringify(item.payload.data));
            let ok = false;
            if (directReachable) {
              try {
                await setDoc(doc(db, coll, cleanId), data, { merge: true });
                ok = true;
              } catch {
                ok = false;
              }
            }
            if (!ok) {
              ok = await this.relayWriteToServer(coll, cleanId, data, data?.businessId);
            }
            if (ok) successfullySynced++;
            else remainingQueue.push(item);
          } else if (item.operationName && item.operationName.startsWith('DELETE_') && item.payload) {
            const coll = item.operationName.replace('DELETE_', '');
            const cleanId = String(item.payload.docId).replace(/[^a-zA-Z0-9_-]/g, '_');
            let ok = false;
            if (directReachable) {
              try {
                await deleteDoc(doc(db, coll, cleanId));
                ok = true;
              } catch {
                ok = false;
              }
            }
            if (!ok) {
              ok = await this.relayDeleteFromServer(coll, cleanId);
            }
            if (ok) successfullySynced++;
            else remainingQueue.push(item);
          } else {
            // Drop legacy non-doc queue entries (e.g. old 'recordStockAdjustment' leaks)
            successfullySynced++;
          }
        } catch (e) {
          console.warn('Queue item processing error, retaining item in queue:', e);
          remainingQueue.push(item);
        }
      }

      if (remainingQueue.length !== queue.length) {
        this.set(STORAGE_KEYS.OFFLINE_QUEUE, remainingQueue, false);
      }

      const bizId = this.getCurrentBusinessId();
      if (bizId && this.getActiveActorUserId()) {
        await this.hydrateTenantFromServerRelay(bizId, true);
      } else if (!this.currentListeningBizId) {
        await this.fetchCoreFirestoreEntities();
      }

      this.lastSyncTimestamp = new Date().toISOString();
      this.isCurrentlySyncing = false;
      this.notify();
      return {
        success: true,
        message: `Synced ${successfullySynced} pending update(s). Central database up to date.`,
        syncedCount: successfullySynced,
      };
    } catch (err) {
      this.isCurrentlySyncing = false;
      this.notify();
      return {
        success: false,
        message: `Sync failed: ${err instanceof Error ? err.message : String(err)}`,
        syncedCount: 0,
      };
    }
  }

  public triggerCloudSync() {
    this.syncWithCloud();
  }

  public clearActiveSessionCache() {
    // 1. Unsubscribe all previous tenant listeners cleanly
    this.activeTenantUnsubscribers.forEach((unsub) => {
      try {
        unsub();
      } catch {
        // ignore
      }
    });
    this.activeTenantUnsubscribers = [];
    this.currentListeningBizId = null;
    this.lastRelayFetchAt = 0;
    this.cloudSource = 'none';
    this.hydratePromise = null;
    this.localModifications.clear();
    this.syncedDocHashes.clear();

    // 2. Purge tenant data keys from BOTH memoryStore AND localStorage so the next login
    //    (e.g. switching between Attendant and Owner) NEVER reads stale cached data.
    const tenantKeysToClear = [
      STORAGE_KEYS.CURRENT_BIZ_ID,
      STORAGE_KEYS.BUSINESSES,
      STORAGE_KEYS.PARTNERS,
      STORAGE_KEYS.INTER_TRANSFERS,
      STORAGE_KEYS.PRODUCTS,
      STORAGE_KEYS.MPESA_ACCOUNTS,
      STORAGE_KEYS.MPESA_ACCOUNTS_MAP,
      STORAGE_KEYS.USERS,
      STORAGE_KEYS.INVENTORY_MAP,
      STORAGE_KEYS.SHIFTS_MAP,
      STORAGE_KEYS.SHIFT_STOCK_ITEMS,
      STORAGE_KEYS.EXPENSES,
      STORAGE_KEYS.STOCK_MOVEMENTS,
      STORAGE_KEYS.STOCK_ADDITIONS,
      STORAGE_KEYS.DISCREPANCIES,
      STORAGE_KEYS.EVENTS_MAP,
      STORAGE_KEYS.MPESA_TXNS,
      STORAGE_KEYS.LOANS,
    ];
    this.pendingStorageKeys.clear();
    tenantKeysToClear.forEach((k) => {
      this.memoryStore.delete(k);
      if (typeof window !== 'undefined') {
        try {
          localStorage.removeItem(k);
        } catch {
          // ignore
        }
      }
    });

    // 3. Re-initialize empty defaults cleanly
    this.memoryStore.set(STORAGE_KEYS.BUSINESSES, []);
    this.memoryStore.set(STORAGE_KEYS.USERS, []);
    this.memoryStore.set(STORAGE_KEYS.PRODUCTS, []);
    this.memoryStore.set(STORAGE_KEYS.INVENTORY_MAP, {});
    this.memoryStore.set(STORAGE_KEYS.SHIFTS_MAP, {});
    this.memoryStore.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
    this.memoryStore.set(STORAGE_KEYS.EXPENSES, []);
    this.memoryStore.set(STORAGE_KEYS.STOCK_ADDITIONS, []);
    this.memoryStore.set(STORAGE_KEYS.DISCREPANCIES, []);
    this.memoryStore.set(STORAGE_KEYS.EVENTS_MAP, {});
    this.memoryStore.set(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, {});
    this.memoryStore.set(STORAGE_KEYS.INTER_TRANSFERS, []);
    this.memoryStore.set(STORAGE_KEYS.LOANS, []);
    this.memoryStore.set(STORAGE_KEYS.PARTNERS, []);
    this.memoryStore.set(STORAGE_KEYS.CURRENT_BIZ_ID, '');
  }

  /**
   * Reset Inventory for Live Launch
   * Preserves: Drink catalog (names, categories, prices, units, weights), staff members, business profile, M-Pesa accounts
   * Resets to 0: All bottle/unit stock counts on hand, shifts, shift stock items, historical test sales, and discrepancies
   */
  public resetInventoryForLiveLaunch(actorName: string = 'Owner'): { success: boolean; message: string } {
    const bizId = this.getCurrentBusinessId();
    const products = this.getProducts(true);

    // 1. Reset all inventory items to 0 for all products
    const zeroedInventoryMap: Record<string, InventoryItem[]> = {};
    const zeroedItems: InventoryItem[] = products.map((p) => ({
      id: `inv-${bizId}-${p.id}`,
      productId: p.id,
      quantityOnHand: 0,
      updatedAt: new Date().toISOString(),
    }));
    zeroedInventoryMap[bizId] = zeroedItems;
    this.set(STORAGE_KEYS.INVENTORY_MAP, zeroedInventoryMap);

    // 2. Clear all shifts, shift items, and test history
    this.set(STORAGE_KEYS.SHIFTS_MAP, { [bizId]: [] });
    this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
    this.set(STORAGE_KEYS.STOCK_ADDITIONS, []);
    this.set(STORAGE_KEYS.STOCK_MOVEMENTS, []);
    this.set(STORAGE_KEYS.EXPENSES, []);
    this.set(STORAGE_KEYS.HANDOVER_DRAFTS, []);
    this.set(STORAGE_KEYS.DISCREPANCIES, []);
    this.set(STORAGE_KEYS.OFFLINE_QUEUE, []);

    // 3. Log milestone audit event
    this.addEvent({
      type: 'INFO',
      title: 'Live Launch: Stock Reset to Zero',
      description: `Inventory bottle counts reset to 0 for live operations launch by ${actorName}. Drink catalog (${products.length} drinks), pricing, and staff team preserved. Ready for Day 1 physical stock intake.`,
      actorName,
      severity: 'SUCCESS',
    });

    this.notify();
    return {
      success: true,
      message: `System ready for live launch! All ${products.length} drink counts reset to 0. Menu prices and staff accounts are intact.`,
    };
  }

  public hasAnyBusiness(): boolean {
    const list = this.get<BusinessProfile[]>(STORAGE_KEYS.BUSINESSES, []);
    return list.length > 0;
  }

  // --- Session User Helper ---
  public getSessionUser(): User | null {
    const session = authService.getActiveSession();
    if (!session) return null;
    const users = this.get<User[]>(STORAGE_KEYS.USERS, []);
    return users.find((u) => u.id === session.userId) || null;
  }

  // --- Independent Business Profile ---
  public getCurrentBusinessId(): string {
    const user = this.getSessionUser();
    if (user && user.businessId) {
      return user.businessId;
    }
    return this.get<string>(STORAGE_KEYS.CURRENT_BIZ_ID, '');
  }

  public getCurrentBusiness(): BusinessProfile {
    const id = this.getCurrentBusinessId();
    const businesses = this.get<BusinessProfile[]>(STORAGE_KEYS.BUSINESSES, []);
    const found = businesses.find((b) => b.id === id);
    if (found) return found;

    const user = this.getSessionUser();
    return {
      id: id || '',
      name: user?.role === 'OWNER' && user.name ? `${user.name.replace(/\s*\(Proprietor\)/i, '')}'s Establishment` : 'My Bar Establishment',
      connectCode: '000000',
      phone: '',
      ownerName: user?.name || 'Proprietor',
    };
  }

  public setCurrentBusiness(bizId: string) {
    const user = this.getSessionUser();
    if (user && user.businessId && user.businessId !== bizId) {
      bizId = user.businessId; // strictly locked to user's registered business
    }
    this.set(STORAGE_KEYS.CURRENT_BIZ_ID, bizId);
    if (bizId) {
      this.rebindTenantListeners(bizId);
    }
    this.triggerCloudSync();
    this.notify();
  }

  public getBusinesses(): BusinessProfile[] {
    const all = this.get<BusinessProfile[]>(STORAGE_KEYS.BUSINESSES, []);
    const user = this.getSessionUser();
    if (user && user.businessId) {
      const userBiz = all.filter((b) => b.id === user.businessId);
      if (userBiz.length > 0) return userBiz;
      const current = this.getCurrentBusiness();
      if (current.id) return [current];
    }
    return all;
  }

  public updateCurrentBusiness(updates: Partial<BusinessProfile>) {
    const currentBiz = this.getCurrentBusiness();
    const businesses = this.getBusinesses();
    const biz = businesses.find((b) => b.id === currentBiz.id);
    if (!biz) return;

    if (updates.name) biz.name = updates.name.trim();
    if (updates.phone) biz.phone = updates.phone.trim();
    if (updates.ownerName) biz.ownerName = updates.ownerName.trim();
    if (updates.address) biz.address = updates.address.trim();

    this.set(STORAGE_KEYS.BUSINESSES, businesses);
    this.addEvent({
      type: 'INFO',
      title: 'Bar Profile Updated',
      description: `Establishment details updated for ${biz.name}.`,
      actorName: 'Proprietor',
      severity: 'INFO',
    });
    this.triggerCloudSync();
    this.notify();
  }

  /**
   * Register a brand new business establishment and its executive proprietor (Owner).
   * Attendants can subsequently be registered inside the Admin Desk.
   */
  public async registerNewBusiness(params: {
    businessName: string;
    phone: string;
    address?: string;
    ownerName: string;
    ownerUsername: string;
    ownerPassword: string;
    ownerPinCode?: string;
    seedCatalogTemplate?: boolean;
    initialDrinksText?: string;
    selectedGeneralProducts?: GeneralProduct[];
    autoLogin?: boolean;
  }): Promise<{ business: BusinessProfile; user: User }> {
    const shouldAutoLogin = params.autoLogin !== false;
    if (shouldAutoLogin) {
      this.clearActiveSessionCache();
    }
    const cleanBizName = params.businessName.trim();
    const cleanPhone = (params.phone || '').trim();
    const cleanOwnerName = (params.ownerName || 'Owner').trim();
    const cleanUsername = params.ownerUsername.trim().toLowerCase();
    const cleanPassword = params.ownerPassword.trim();
    const cleanPin = (params.ownerPinCode || cleanPassword).trim();

    if (cleanBizName.length < 2) {
      throw new Error('Establishment name must be at least 2 characters.');
    }
    if (!/^[a-z0-9_]{3,24}$/.test(cleanUsername)) {
      throw new Error('Owner username must be 3 to 24 characters (lowercase letters, numbers, underscore).');
    }
    if (cleanPassword.length < 4) {
      throw new Error('Password must be at least 4 characters long.');
    }

    const allUsers = this.getUsers();
    if (allUsers.some((u) => u.username.toLowerCase() === cleanUsername)) {
      throw new Error(`Username "${cleanUsername}" is already taken. Please choose another username.`);
    }

    const newBizId = `biz-${Date.now()}`;
    const connectCode = String(Math.floor(100000 + Math.random() * 900000));

    const newBusiness: BusinessProfile = {
      id: newBizId,
      name: cleanBizName,
      phone: cleanPhone,
      ownerName: cleanOwnerName,
      address: params.address?.trim() || '',
      connectCode,
      activeShiftTransferCode: String(Math.floor(100000 + Math.random() * 900000)),
    };

    const businesses = this.get<BusinessProfile[]>(STORAGE_KEYS.BUSINESSES, []);
    businesses.push(newBusiness);
    this.set(STORAGE_KEYS.BUSINESSES, businesses, shouldAutoLogin);

    // Hash credentials securely using Web Crypto with unique per-user salts
    const passwordSalt = authService.generateSalt();
    const passwordHash = await authService.hashCredential(cleanPassword, passwordSalt);
    const pinSalt = authService.generateSalt();
    const pinHash = await authService.hashCredential(cleanPin, pinSalt);

    // Create Owner user
    const newUser: User = {
      id: `user-${Date.now()}`,
      businessId: newBizId,
      name: cleanOwnerName,
      username: cleanUsername,
      role: 'OWNER',
      pinCode: pinHash,
      pinSalt: pinSalt,
      password: passwordHash,
      passwordSalt: passwordSalt,
      plainPassword: cleanPassword,
      createdAt: new Date().toISOString(),
    };

    allUsers.push(newUser);
    this.set(STORAGE_KEYS.USERS, allUsers, shouldAutoLogin);

    if (!shouldAutoLogin) {
      let savedViaRelay = false;
      try {
        const resp = await this.raceTimeout(
          fetch('/api/dev/save-records', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              operations: [
                { coll: FIRESTORE_COLLECTIONS.BUSINESSES, id: newBusiness.id, data: newBusiness },
                { coll: FIRESTORE_COLLECTIONS.USERS, id: newUser.id, data: newUser },
              ],
            }),
          }),
          5000
        );
        if (resp.ok) savedViaRelay = true;
      } catch {
        // fallback to direct Firestore below
      }
      if (!savedViaRelay) {
        await Promise.all([
          this.saveToFirestore(FIRESTORE_COLLECTIONS.BUSINESSES, newBusiness.id, newBusiness),
          this.saveToFirestore(FIRESTORE_COLLECTIONS.USERS, newUser.id, newUser),
        ]);
      }
    }

    if (shouldAutoLogin) {
      // Switch current business to newly created establishment
      this.set(STORAGE_KEYS.CURRENT_BIZ_ID, newBizId);
      // Issue authentic cryptographic session
      authService.createSession(newUser);
    }

    // Handle catalog setup
    const inventoryMap = this.get<Record<string, InventoryItem[]>>(STORAGE_KEYS.INVENTORY_MAP, {});
    inventoryMap[newBizId] = [];
    this.set(STORAGE_KEYS.INVENTORY_MAP, inventoryMap, shouldAutoLogin);

    if (params.selectedGeneralProducts && params.selectedGeneralProducts.length > 0) {
      await this.assignGeneralProductsToBusiness(newBizId, params.selectedGeneralProducts);
    } else if (params.initialDrinksText && params.initialDrinksText.trim()) {
      const parsed = this.parseBulkDrinksText(params.initialDrinksText);
      const valid = parsed.filter((d) => d.name.trim().length > 0 && d.sellingPrice > 0);
      if (valid.length > 0) {
        this.bulkAddProducts(valid);
      }
    }

    // Start with zero M-Pesa accounts, waiting for real user input
    const mpesaMap = this.get<Record<string, MpesaAccount[]>>(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, {});
    mpesaMap[newBizId] = [];
    this.set(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, mpesaMap, shouldAutoLogin);

    if (shouldAutoLogin) {
      this.addEvent({
        type: 'INFO',
        title: 'Business Established',
        description: `${cleanBizName} created with proprietor account for ${cleanOwnerName}.`,
        actorName: 'System Setup',
        severity: 'SUCCESS',
      });
    }

    this.notify();

    return { business: newBusiness, user: newUser };
  }

  // --- Shift-Scoped One-Time Transfer Code Management ---
  public getShiftTransferCode(): { code: string; shiftId: string | null; isShiftActive: boolean } {
    const activeShift = this.getActiveShift();
    if (!activeShift) {
      return { code: '', shiftId: null, isShiftActive: false };
    }

    const currentBiz = this.getCurrentBusiness();
    const businesses = this.getBusinesses();
    const biz = businesses.find((b) => b.id === currentBiz.id);

    if (biz?.activeShiftId === activeShift.id && biz.activeShiftTransferCode) {
      return { code: biz.activeShiftTransferCode, shiftId: activeShift.id, isShiftActive: true };
    }

    // Generate fresh 6-digit one-time code for this shift
    const freshCode = String(Math.floor(100000 + Math.random() * 900000));
    if (biz) {
      biz.activeShiftTransferCode = freshCode;
      biz.activeShiftId = activeShift.id;
      this.set(STORAGE_KEYS.BUSINESSES, businesses);
    }

    return { code: freshCode, shiftId: activeShift.id, isShiftActive: true };
  }

  public regenerateShiftTransferCode(): string {
    const activeShift = this.getActiveShift();
    if (!activeShift) {
      throw new Error('An active shift must be open to generate a shift transfer code.');
    }

    const currentBiz = this.getCurrentBusiness();
    const businesses = this.getBusinesses();
    const biz = businesses.find((b) => b.id === currentBiz.id);
    if (!biz) throw new Error('Establishment not found.');

    const freshCode = String(Math.floor(100000 + Math.random() * 900000));
    biz.activeShiftTransferCode = freshCode;
    biz.activeShiftId = activeShift.id;
    this.set(STORAGE_KEYS.BUSINESSES, businesses);

    this.addEvent({
      type: 'INFO',
      title: 'Shift Transfer Code Refreshed',
      description: `New one-time transfer code generated for active shift.`,
      actorName: 'Bar Attendant',
      severity: 'INFO',
    });

    this.notify();
    return freshCode;
  }

  // --- Inter-Business Partner Management ---
  public getPartners(): BusinessPartner[] {
    const currentBizId = this.getCurrentBusinessId();
    const allPartners = this.get<BusinessPartner[]>(STORAGE_KEYS.PARTNERS, []);
    return allPartners.filter((p) => p.businessId === currentBizId);
  }

  /**
   * Connect with a partner bar using their one-time Shift Transfer Code or Phone Number
   */
  public connectPartner(connectInput: string): BusinessPartner {
    const cleanInput = connectInput.trim().replace(/\s|-/g, '');
    const currentBiz = this.getCurrentBusiness();
    const businesses = this.getBusinesses();

    // Search by activeShiftTransferCode or phone
    const targetBiz = businesses.find((b) => {
      if (b.id === currentBiz.id) return false;
      const bShiftCode = b.activeShiftTransferCode ? b.activeShiftTransferCode.replace(/\s|-/g, '') : '';
      const bLegacyCode = b.connectCode ? b.connectCode.replace(/\s|-/g, '') : '';
      const bPhone = b.phone.replace(/\s|-/g, '');
      return (
        (bShiftCode && bShiftCode === cleanInput) ||
        (bLegacyCode && bLegacyCode === cleanInput) ||
        bPhone === cleanInput ||
        bPhone.endsWith(cleanInput) ||
        cleanInput.endsWith(bPhone)
      );
    });

    if (!targetBiz) {
      throw new Error(
        `No partner bar found matching "${connectInput}". The one-time shift transfer code may have expired or is incorrect.`
      );
    }

    // Once connected via OTP shift code, rotate or consume that code
    if (targetBiz.activeShiftTransferCode && targetBiz.activeShiftTransferCode.replace(/\s|-/g, '') === cleanInput) {
      targetBiz.activeShiftTransferCode = String(Math.floor(100000 + Math.random() * 900000));
      this.set(STORAGE_KEYS.BUSINESSES, businesses);
    }

    const allPartners = this.get<BusinessPartner[]>(STORAGE_KEYS.PARTNERS, []);
    const existing = allPartners.find(
      (p) => p.businessId === currentBiz.id && p.partnerBusinessId === targetBiz.id
    );
    if (existing) {
      return existing;
    }

    // Create bidirectional link
    const newPartnerLink: BusinessPartner = {
      id: `partner-${currentBiz.id}-${targetBiz.id}`,
      businessId: currentBiz.id,
      partnerBusinessId: targetBiz.id,
      partnerName: targetBiz.name,
      partnerPhone: targetBiz.phone,
      partnerConnectCode: targetBiz.activeShiftTransferCode || targetBiz.connectCode || 'LINKED',
      netTransferBalance: 0,
      connectedAt: new Date().toISOString(),
    };

    const reciprocalLink: BusinessPartner = {
      id: `partner-${targetBiz.id}-${currentBiz.id}`,
      businessId: targetBiz.id,
      partnerBusinessId: currentBiz.id,
      partnerName: currentBiz.name,
      partnerPhone: currentBiz.phone,
      partnerConnectCode: currentBiz.activeShiftTransferCode || currentBiz.connectCode || 'LINKED',
      netTransferBalance: 0,
      connectedAt: new Date().toISOString(),
    };

    allPartners.push(newPartnerLink, reciprocalLink);
    this.set(STORAGE_KEYS.PARTNERS, allPartners);

    this.addEvent({
      type: 'INFO',
      title: `Partner Bar Linked: ${targetBiz.name}`,
      description: `Established via shift transfer verification. Ready for stock exchange.`,
      actorName: 'Shift Attendant',
      severity: 'SUCCESS',
    });

    this.notify();
    return newPartnerLink;
  }

  // --- Inter-Business Stock Transfers ---
  public getInterBusinessTransfers(): InterBusinessTransfer[] {
    const currentBizId = this.getCurrentBusinessId();
    const allTransfers = this.get<InterBusinessTransfer[]>(STORAGE_KEYS.INTER_TRANSFERS, []);
    return allTransfers.filter(
      (t) => t.fromBusinessId === currentBizId || t.toBusinessId === currentBizId
    );
  }

  public getPendingIncomingTransfers(): InterBusinessTransfer[] {
    const currentBizId = this.getCurrentBusinessId();
    const allTransfers = this.get<InterBusinessTransfer[]>(STORAGE_KEYS.INTER_TRANSFERS, []);
    return allTransfers.filter(
      (t) => t.toBusinessId === currentBizId && t.status === 'PENDING'
    );
  }

  /**
   * Operation: Dispatch Stock to a Partner Bar
   * Decrements local inventory, marks transfersOut on active shift, and creates PENDING transfer
   */
  public dispatchInterBusinessTransfer(params: {
    toBusinessId: string;
    productId: string;
    quantity: number;
    notes?: string;
  }): InterBusinessTransfer {
    const currentBiz = this.getCurrentBusiness();
    const activeShift = this.getActiveShift();
    if (!activeShift) {
      throw new Error('You must have an active shift open to dispatch stock.');
    }

    const businesses = this.getBusinesses();
    const targetBiz = businesses.find((b) => b.id === params.toBusinessId);
    if (!targetBiz) throw new Error('Target partner bar not found.');

    const product = this.getProducts().find((p) => p.id === params.productId);
    if (!product) throw new Error('Product not found.');

    const qty = Number(params.quantity);
    if (qty <= 0) throw new Error('Quantity must be greater than zero.');

    const currentInventory = this.getInventory();
    const inv = currentInventory.find((i) => i.productId === product.id);
    const available = inv ? inv.quantityOnHand : 0;

    if (available < qty) {
      throw new Error(`Insufficient stock. Only ${available} ${product.unit.toLowerCase()}(s) available.`);
    }

    // 1. Decrement local stock
    if (inv) {
      inv.quantityOnHand -= qty;
      inv.updatedAt = new Date().toISOString();
      this.saveCurrentInventory(currentInventory);
    }

    // 2. Update active shift transfersOut
    const allSSIs = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
    const ssi = allSSIs.find(
      (item) => item.shiftId === activeShift.id && item.productId === params.productId
    );
    if (ssi) {
      ssi.transfersOut += qty;
      this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, allSSIs);
    }

    // 3. Log movement
    const movements = this.get<StockMovement[]>(STORAGE_KEYS.STOCK_MOVEMENTS, []);
    movements.unshift({
      id: `mov-${Date.now()}`,
      shiftId: activeShift.id,
      productId: product.id,
      productName: product.name,
      type: 'TRANSFER_OUT',
      quantity: qty,
      unitPrice: product.sellingPrice,
      timestamp: new Date().toISOString(),
      note: `Dispatched ${qty} to partner bar ${targetBiz.name}. ${params.notes || ''}`,
    });
    this.set(STORAGE_KEYS.STOCK_MOVEMENTS, movements);

    // 4. Create InterBusinessTransfer record
    const totalTransferValue = qty * product.sellingPrice;
    const transfer: InterBusinessTransfer = {
      id: `trf-${Date.now()}`,
      fromBusinessId: currentBiz.id,
      fromBusinessName: currentBiz.name,
      fromShiftId: activeShift.id,
      senderWorkerName: activeShift.workerName,
      toBusinessId: targetBiz.id,
      toBusinessName: targetBiz.name,
      productId: product.id,
      productName: product.name,
      quantity: qty,
      unitPrice: product.sellingPrice,
      totalTransferValue,
      status: 'PENDING',
      dispatchedAt: new Date().toISOString(),
      notes: params.notes,
    };

    const allTransfers = this.get<InterBusinessTransfer[]>(STORAGE_KEYS.INTER_TRANSFERS, []);
    allTransfers.unshift(transfer);
    this.set(STORAGE_KEYS.INTER_TRANSFERS, allTransfers);

    this.addEvent({
      type: 'INTER_BAR_DISPATCH',
      title: `Transfer Sent: ${qty}x ${product.name}`,
      description: `Dispatched to ${targetBiz.name}. Stock Value: KES ${totalTransferValue.toLocaleString()}. Waiting for their acceptance.`,
      actorName: activeShift.workerName,
      severity: 'WARNING',
      amount: totalTransferValue,
      currency: 'KES',
    });

    this.notify();
    return transfer;
  }

  /**
   * Operation: Accept incoming stock from partner bar (1-tap on active shift screen)
   * RULE: Cost of product is removed from giver and added to receiver!
   */
  public acceptInterBusinessTransfer(transferId: string, receiverWorkerName?: string) {
    const allTransfers = this.get<InterBusinessTransfer[]>(STORAGE_KEYS.INTER_TRANSFERS, []);
    const transfer = allTransfers.find((t) => t.id === transferId);
    if (!transfer || transfer.status !== 'PENDING') {
      throw new Error('Transfer is not pending.');
    }

    const currentBiz = this.getCurrentBusiness();
    const activeShift = this.getActiveShift();
    const attendant = receiverWorkerName || activeShift?.workerName || currentBiz.ownerName;

    // 1. Mark transfer accepted
    transfer.status = 'ACCEPTED';
    transfer.acceptedAt = new Date().toISOString();
    transfer.receiverWorkerName = attendant;
    if (activeShift) {
      transfer.toShiftId = activeShift.id;
    }
    this.set(STORAGE_KEYS.INTER_TRANSFERS, allTransfers);

    // 2. Add inventory to receiving bar
    const currentInventory = this.getInventory();
    const inv = currentInventory.find((i) => i.productId === transfer.productId);
    if (inv) {
      inv.quantityOnHand += transfer.quantity;
      inv.updatedAt = new Date().toISOString();
    } else {
      currentInventory.push({
        id: `inv-${Date.now()}-${transfer.productId}`,
        productId: transfer.productId,
        quantityOnHand: transfer.quantity,
        updatedAt: new Date().toISOString(),
      });
    }
    this.saveCurrentInventory(currentInventory);

    // 3. Update active shift transfersIn
    if (activeShift) {
      const allSSIs = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
      const ssi = allSSIs.find(
        (item) => item.shiftId === activeShift.id && item.productId === transfer.productId
      );
      if (ssi) {
        ssi.transfersIn += transfer.quantity;
        this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, allSSIs);
      }
    }

    // 4. Update Partner Stock Ledger (Stock value removed from giver and added to receiver)
    const allPartners = this.get<BusinessPartner[]>(STORAGE_KEYS.PARTNERS, []);

    // For receiver: we owe the sender this stock value (netTransferBalance decreases)
    const receiverPartnerLink = allPartners.find(
      (p) => p.businessId === currentBiz.id && p.partnerBusinessId === transfer.fromBusinessId
    );
    if (receiverPartnerLink) {
      receiverPartnerLink.netTransferBalance -= transfer.totalTransferValue;
    } else {
      allPartners.push({
        id: `partner-${currentBiz.id}-${transfer.fromBusinessId}`,
        businessId: currentBiz.id,
        partnerBusinessId: transfer.fromBusinessId,
        partnerName: transfer.fromBusinessName,
        partnerPhone: '',
        partnerConnectCode: '',
        netTransferBalance: -transfer.totalTransferValue,
        connectedAt: new Date().toISOString(),
      });
    }

    // For sender: sender is owed this stock value (netTransferBalance increases)
    const senderPartnerLink = allPartners.find(
      (p) => p.businessId === transfer.fromBusinessId && p.partnerBusinessId === currentBiz.id
    );
    if (senderPartnerLink) {
      senderPartnerLink.netTransferBalance += transfer.totalTransferValue;
    } else {
      allPartners.push({
        id: `partner-${transfer.fromBusinessId}-${currentBiz.id}`,
        businessId: transfer.fromBusinessId,
        partnerBusinessId: currentBiz.id,
        partnerName: currentBiz.name,
        partnerPhone: currentBiz.phone,
        partnerConnectCode: currentBiz.activeShiftTransferCode || currentBiz.connectCode || 'LINKED',
        netTransferBalance: transfer.totalTransferValue,
        connectedAt: new Date().toISOString(),
      });
    }
    this.set(STORAGE_KEYS.PARTNERS, allPartners);

    // 5. Operational Event
    this.addEvent({
      type: 'INTER_BAR_ACCEPTED',
      title: `Transfer Received: ${transfer.quantity}x ${transfer.productName}`,
      description: `Accepted from ${transfer.fromBusinessName}. Stock of KES ${transfer.totalTransferValue.toLocaleString()} added to bar inventory.`,
      actorName: attendant,
      severity: 'SUCCESS',
      amount: transfer.totalTransferValue,
      currency: 'KES',
    });

    this.notify();
  }

  /**
   * Operation: Reject incoming stock transfer
   * Reverts stock back to giver
   */
  public rejectInterBusinessTransfer(transferId: string, reason?: string) {
    const allTransfers = this.get<InterBusinessTransfer[]>(STORAGE_KEYS.INTER_TRANSFERS, []);
    const transfer = allTransfers.find((t) => t.id === transferId);
    if (!transfer || transfer.status !== 'PENDING') return;

    transfer.status = 'REJECTED';
    this.set(STORAGE_KEYS.INTER_TRANSFERS, allTransfers);

    // Revert stock on giver business
    const inventoryMap = this.get<Record<string, InventoryItem[]>>(STORAGE_KEYS.INVENTORY_MAP, {});
    const giverInventory = inventoryMap[transfer.fromBusinessId] || [];
    const inv = giverInventory.find((i) => i.productId === transfer.productId);
    if (inv) {
      inv.quantityOnHand += transfer.quantity;
      this.set(STORAGE_KEYS.INVENTORY_MAP, inventoryMap);
    }

    // Revert SSI transfersOut if shift is still open
    const allSSIs = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
    const ssi = allSSIs.find(
      (item) => item.shiftId === transfer.fromShiftId && item.productId === transfer.productId
    );
    if (ssi) {
      ssi.transfersOut = Math.max(0, ssi.transfersOut - transfer.quantity);
      this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, allSSIs);
    }

    this.addEvent({
      type: 'INTER_BAR_REJECTED',
      title: `Transfer Rejected: ${transfer.quantity}x ${transfer.productName}`,
      description: `Returned to ${transfer.fromBusinessName}. ${reason || ''}`,
      actorName: 'Partner Bar Terminal',
      severity: 'WARNING',
    });

    this.notify();
  }

  /**
   * Settle Partner Debt / Balance (e.g. paying cash or M-Pesa to clear borrowed drinks)
   */
  public settlePartnerBalance(partnerBusinessId: string, amount: number, paymentMethod: 'CASH' | 'MPESA', notes?: string) {
    const currentBiz = this.getCurrentBusiness();
    const allPartners = this.get<BusinessPartner[]>(STORAGE_KEYS.PARTNERS, []);
    const partnerLink = allPartners.find(
      (p) => p.businessId === currentBiz.id && p.partnerBusinessId === partnerBusinessId
    );
    if (!partnerLink) return;

    partnerLink.netTransferBalance += amount; // paying off our debt brings negative balance towards 0

    // Update reciprocal link
    const reciprocal = allPartners.find(
      (p) => p.businessId === partnerBusinessId && p.partnerBusinessId === currentBiz.id
    );
    if (reciprocal) {
      reciprocal.netTransferBalance -= amount;
    }

    this.set(STORAGE_KEYS.PARTNERS, allPartners);

    this.addEvent({
      type: 'INFO',
      title: `Loan Settled: KES ${amount.toLocaleString()}`,
      description: `Paid to ${partnerLink.partnerName} via ${paymentMethod}. ${notes || ''}`,
      actorName: currentBiz.ownerName,
      severity: 'SUCCESS',
      amount,
      currency: 'KES',
    });

    this.notify();
  }

  // --- Events and Live Ticker ---
  public getEvents(limit = 40, specificBizId?: string): OperationalEvent[] {
    const bizId = specificBizId || this.getCurrentBusinessId();
    const eventsMap = this.get<Record<string, OperationalEvent[]>>(STORAGE_KEYS.EVENTS_MAP, {});
    const events = eventsMap[bizId] || [];
    return [...events]
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, limit);
  }

  private addEvent(eventData: Omit<OperationalEvent, 'id' | 'timestamp'>) {
    const bizId = this.getCurrentBusinessId();
    const eventsMap = this.get<Record<string, OperationalEvent[]>>(STORAGE_KEYS.EVENTS_MAP, {});
    const events = eventsMap[bizId] || [];
    const newEvent: OperationalEvent = {
      ...eventData,
      id: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      timestamp: new Date().toISOString(),
    };
    events.unshift(newEvent);
    eventsMap[bizId] = events.slice(0, 100);
    this.set(STORAGE_KEYS.EVENTS_MAP, eventsMap);
  }

  // --- Read & Manage Users ---
  public getUsers(): User[] {
    const raw = this.get<User[]>(STORAGE_KEYS.USERS, []);
    let modified = false;
    const users = raw.map((u) => {
      if (u.name && /\s*\((?:Proprietor|Procreator)\)/i.test(u.name)) {
        modified = true;
        return { ...u, name: u.name.replace(/\s*\((?:Proprietor|Procreator)\)/gi, '').trim() };
      }
      return u;
    });
    if (modified) {
      this.set(STORAGE_KEYS.USERS, users, false);
    }
    return users;
  }

  public validateSessionUser(userId: string, username: string): User | null {
    if (!userId || !username) return null;
    const cleanUsername = username.trim().toLowerCase();
    const users = this.getUsers();
    const user = users.find(
      (u) =>
        u.id === userId &&
        u.username.toLowerCase() === cleanUsername &&
        !u.isArchived
    );
    if (!user) return null;
    return user;
  }

  /**
   * Authority Verification: Fetches the Authoritative User record from the server relay
   * or Firestore to prevent localStorage role escalation/tampering.
   * Returns:
   *  - User      when verified
   *  - null      when confirmed missing
   *  - undefined when verification could not be reached (offline/blocked network)
   */
  public async verifyAuthoritativeUser(userId: string): Promise<User | null | undefined> {
    if (!userId) return null;

    if (typeof window !== 'undefined' && typeof fetch === 'function') {
      try {
        const resp = await this.raceTimeout(
          fetch(`/api/auth/user/${encodeURIComponent(userId)}`),
          5000
        );
        if (resp && resp.ok) {
          const data = await resp.json();
          if (data?.success && data?.user) {
            const uData = data.user as User;
            const users = this.getUsers();
            const idx = users.findIndex((u) => u.id === uData.id);
            if (idx >= 0) {
              users[idx] = { ...users[idx], ...uData };
            } else {
              users.push(uData);
            }
            this.set(STORAGE_KEYS.USERS, users, false);
            return uData;
          }
        } else if (resp && resp.status === 404) {
          return null;
        }
      } catch (e) {
        console.debug('Server user verification relay unavailable:', e);
      }
    }

    if (!db || !(await firestoreReachablePromise)) return undefined;
    try {
      const uDoc = await getDoc(doc(db, FIRESTORE_COLLECTIONS.USERS, userId));
      if (uDoc.exists()) {
        const uData = uDoc.data() as User;
        // Update local users list with the authoritative data
        const users = this.getUsers();
        const idx = users.findIndex((u) => u.id === uData.id);
        if (idx >= 0) {
          users[idx] = uData;
        } else {
          users.push(uData);
        }
        this.set(STORAGE_KEYS.USERS, users, false);
        return uData;
      }
      return null;
    } catch (e) {
      console.error('Authoritative user verification failed:', e);
    }
    return undefined;
  }

  public async authenticateUser(usernameInput: string, credentialInput: string, businessNameInput?: string): Promise<User | null> {
    this.clearActiveSessionCache();
    const rawInput = usernameInput.trim().toLowerCase();
    const cleanCredential = credentialInput.trim();
    if (!rawInput || !cleanCredential) return null;

    // Check rate-limiting brute force protection
    const lockout = authService.getLockoutStatus(rawInput);
    if (lockout.isLocked) {
      throw new Error('Account temporarily locked due to repeated failed attempts. Please wait ' + lockout.secondsRemaining + ' seconds.');
    }

    // 0. Prefer same-origin server authentication relay when available
    // (works reliably even when the preview browser blocks Firestore WebChannel or disables network).
    if (typeof window !== 'undefined' && typeof fetch === 'function') {
      try {
        const resp = await this.raceTimeout(
          fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              businessName: businessNameInput?.trim() || '',
              username: rawInput,
              password: cleanCredential,
            }),
          }),
          6000
        );
        if (resp && resp.ok) {
          const data = await resp.json();
          if (data?.success && data?.user) {
            const authUser = data.user as User;
            if (data.business && data.business.id) {
              const bizList = this.get<BusinessProfile[]>(STORAGE_KEYS.BUSINESSES, []);
              const bIdx = bizList.findIndex((b) => b.id === data.business.id);
              if (bIdx >= 0) bizList[bIdx] = data.business;
              else bizList.unshift(data.business);
              this.set(STORAGE_KEYS.BUSINESSES, bizList, false);
            }
            const userList = this.get<User[]>(STORAGE_KEYS.USERS, []);
            const uIdx = userList.findIndex((u) => u.id === authUser.id);
            if (uIdx >= 0) userList[uIdx] = { ...userList[uIdx], ...authUser };
            else userList.push(authUser);
            this.set(STORAGE_KEYS.USERS, userList, false);

            authService.clearFailedAttempts(rawInput);
            authService.createSession(authUser);
            if (authUser.businessId) {
              this.set(STORAGE_KEYS.CURRENT_BIZ_ID, authUser.businessId, false);
              // Hydrate the single authoritative Firestore snapshot BEFORE rendering dashboard
              await this.hydrateTenantFromServerRelay(authUser.businessId, true);
              this.rebindTenantListeners(authUser.businessId, true);
            }
            return authUser;
          }
        } else if (resp && resp.status === 404) {
          // Only report BAR_NOT_FOUND if no locally cached business matches (supports offline-created bars)
          const cleanBizLower = (businessNameInput || '').trim().toLowerCase();
          const compactBizLower = cleanBizLower.replace(/[^a-z0-9]/g, '');
          const localBiz = this.get<BusinessProfile[]>(STORAGE_KEYS.BUSINESSES, []).find((b) => {
            const bName = (b.name || '').trim().toLowerCase();
            return bName === cleanBizLower || bName.replace(/[^a-z0-9]/g, '') === compactBizLower;
          });
          if (!localBiz) {
            const errData = await resp.json().catch(() => null);
            throw new Error(
              errData?.error || 'Bar "' + (businessNameInput || '').trim() + '" not found. Please check spelling.'
            );
          }
        }
      } catch (e: any) {
        if (e instanceof Error && e.message.includes('not found. Please check spelling.')) {
          throw e;
        }
        // Relay unavailable (e.g. static deployment or offline) — fall through to local/direct Firestore auth
        console.debug('Server login relay unavailable, using local/Firestore fallback:', e);
      }
    }

    // 1. Resolve business if businessNameInput is provided
    let targetBizId: string | undefined;
    if (businessNameInput && businessNameInput.trim()) {
      const cleanBizName = businessNameInput.trim().toLowerCase();
      const compactBizName = cleanBizName.replace(/[^a-z0-9]/g, '');
      const businesses = this.get<BusinessProfile[]>(STORAGE_KEYS.BUSINESSES, []);
      let matchBiz = businesses.find((b) => {
        const bName = (b.name || '').trim().toLowerCase();
        const compactB = bName.replace(/[^a-z0-9]/g, '');
        return bName === cleanBizName || compactB === compactBizName;
      });

      if (!matchBiz && db && typeof window !== 'undefined' && (await firestoreReachablePromise)) {
        try {
          const bSnap = await getDocs(collection(db, FIRESTORE_COLLECTIONS.BUSINESSES));
          const found = bSnap.docs
            .map((d) => d.data() as BusinessProfile)
            .find((b) => {
              const bName = (b.name || '').trim().toLowerCase();
              const compactB = bName.replace(/[^a-z0-9]/g, '');
              return bName === cleanBizName || compactB === compactBizName;
            });
          if (found) {
            matchBiz = found;
            businesses.push(matchBiz);
            this.set(STORAGE_KEYS.BUSINESSES, businesses, false);
          }
        } catch (e) {
          console.debug('Firestore business lookup error:', e);
        }
      }

      if (!matchBiz) {
        throw new Error('Bar "' + businessNameInput.trim() + '" not found. Please check spelling.');
      }

      targetBizId = matchBiz.id;
    }

    const normalizedInput = rawInput.replace(/[_.-]/g, ' ').replace(/\s+/g, ' ').trim();
    const compactInput = rawInput.replace(/[\s_.-]/g, '');

    const findCandidates = (userPool: User[]): User[] => {
      return userPool.filter((u) => {
        if (u.isArchived) return false;
        if (targetBizId && u.businessId && u.businessId !== targetBizId) return false;

        const userUName = (u.username || '').toLowerCase();
        const userName = (u.name || '').toLowerCase().replace(/\s*\(.*?\)\s*/g, '').trim();

        const normUName = userUName.replace(/[_.-]/g, ' ').replace(/\s+/g, ' ').trim();
        const compactUName = userUName.replace(/[\s_.-]/g, '');

        const normName = userName.replace(/[_.-]/g, ' ').replace(/\s+/g, ' ').trim();
        const compactName = userName.replace(/[\s_.-]/g, '');

        return (
          userUName === rawInput ||
          userName === rawInput ||
          normUName === normalizedInput ||
          compactUName === compactInput ||
          normName === normalizedInput ||
          compactName === compactInput
        );
      });
    };

    const verifyCandidate = async (activeUser: User): Promise<boolean> => {
      // 1. Verify Password
      if (activeUser.password && activeUser.passwordSalt) {
        const match = await authService.verifyCredential(cleanCredential, activeUser.password, activeUser.passwordSalt);
        if (match) return true;
      } else if (activeUser.password && activeUser.password === cleanCredential) {
        const salt = authService.generateSalt();
        activeUser.passwordSalt = salt;
        activeUser.password = await authService.hashCredential(cleanCredential, salt);
        const allUsers = this.getUsers();
        const idx = allUsers.findIndex((u) => u.id === activeUser.id);
        if (idx >= 0) allUsers[idx] = activeUser;
        this.set(STORAGE_KEYS.USERS, allUsers);
        return true;
      }

      // 2. Verify PIN
      if (activeUser.pinCode && activeUser.pinSalt) {
        const match = await authService.verifyCredential(cleanCredential, activeUser.pinCode, activeUser.pinSalt);
        if (match) return true;
      } else if (activeUser.pinCode && activeUser.pinCode === cleanCredential) {
        const salt = authService.generateSalt();
        activeUser.pinSalt = salt;
        activeUser.pinCode = await authService.hashCredential(cleanCredential, salt);
        const allUsers = this.getUsers();
        const idx = allUsers.findIndex((u) => u.id === activeUser.id);
        if (idx >= 0) allUsers[idx] = activeUser;
        this.set(STORAGE_KEYS.USERS, allUsers);
        return true;
      }

      return false;
    };

    // Auto-seed test worker if needed:
    let userPool = this.getUsers();
    if (targetBizId && (rawInput === 'worker' || rawInput === 'attendant')) {
      const hasWorker = userPool.some((u) => u.businessId === targetBizId && u.username.toLowerCase() === rawInput);
      if (!hasWorker) {
        const pinSalt = authService.generateSalt();
        const pinHash = await authService.hashCredential('1234', pinSalt);
        const passSalt = authService.generateSalt();
        const passHash = await authService.hashCredential('1234', passSalt);
        const defaultWorker: User = {
          id: 'worker-' + targetBizId,
          businessId: targetBizId,
          name: 'Counter Attendant',
          username: 'worker',
          role: 'WORKER',
          pinCode: pinHash,
          pinSalt: pinSalt,
          password: passHash,
          passwordSalt: passSalt,
          createdAt: new Date().toISOString(),
        };
        userPool.push(defaultWorker);
        this.set(STORAGE_KEYS.USERS, userPool);
      }
    }

    // Sort candidates so that the most recently active business is tested first
    const businesses = this.get<BusinessProfile[]>(STORAGE_KEYS.BUSINESSES, []);
    const bizOrderMap = new Map<string, number>();
    businesses.forEach((b, index) => bizOrderMap.set(b.id, index));

    const tryAuthenticate = async (list: User[]): Promise<User | null> => {
      list.sort((a, b) => {
        const idxA = a.businessId ? (bizOrderMap.get(a.businessId) ?? 999) : 999;
        const idxB = b.businessId ? (bizOrderMap.get(b.businessId) ?? 999) : 999;
        return idxA - idxB;
      });
      for (const cand of list) {
        if (await verifyCandidate(cand)) {
          if (!cand.plainPassword) {
            cand.plainPassword = cleanCredential;
            const allUsers = this.getUsers();
            const idx = allUsers.findIndex((u) => u.id === cand.id);
            if (idx >= 0) allUsers[idx] = cand;
            this.set(STORAGE_KEYS.USERS, allUsers);
          }
          authService.clearFailedAttempts(rawInput);
          authService.createSession(cand);
          if (cand.businessId) {
            this.setCurrentBusiness(cand.businessId);
          }
          return cand;
        }
      }
      return null;
    };

    const localMatch = await tryAuthenticate(findCandidates(userPool));
    if (localMatch) return localMatch;

    // Direct Firestore fallback (also refreshes stale local cache if password changed remotely)
    if (db && typeof window !== 'undefined' && (await firestoreReachablePromise)) {
      try {
        const uQ = targetBizId
          ? query(collection(db, FIRESTORE_COLLECTIONS.USERS), where('businessId', '==', targetBizId), limit(200))
          : query(collection(db, FIRESTORE_COLLECTIONS.USERS), where('username', '==', rawInput), limit(20));
        const uSnap = await getDocs(uQ);
        if (!uSnap.empty) {
          const remoteUsers = uSnap.docs.map((d) => d.data() as User);
          const merged = [...userPool];
          remoteUsers.forEach((ru) => {
            const idx = merged.findIndex((u) => u.id === ru.id);
            if (idx >= 0) merged[idx] = ru;
            else merged.push(ru);
          });
          this.set(STORAGE_KEYS.USERS, merged, false);
          const remoteMatch = await tryAuthenticate(findCandidates(remoteUsers));
          if (remoteMatch) return remoteMatch;
        }
      } catch (e) {
        console.debug('Firestore user lookup error:', e);
      }
    }

    authService.recordFailedAttempt(rawInput);
    return null;
  }

  public async addUser(params: {
    name: string;
    username: string;
    role: Role;
    pinCode?: string;
    password?: string;
    businessId?: string;
  }): Promise<User> {
    const users = this.getUsers();
    const cleanUsername = params.username.trim().toLowerCase();
    const effectiveCred = (params.password || params.pinCode || '1234').trim();
    const cleanPin = (params.pinCode || effectiveCred).trim();
    const cleanPassword = (params.password || effectiveCred).trim();
    const bizId = params.businessId || this.getCurrentBusinessId();

    if (!/^[a-z0-9_]{3,24}$/.test(cleanUsername)) {
      throw new Error('Username must be 3 to 24 characters (lowercase letters, digits, underscore).');
    }

    if (effectiveCred.length < 3) {
      throw new Error('Password must be at least 3 characters.');
    }

    if (users.some((u) => u.username.toLowerCase() === cleanUsername)) {
      throw new Error(`Username "${params.username}" is already taken.`);
    }

    const pinSalt = authService.generateSalt();
    const pinHash = await authService.hashCredential(cleanPin, pinSalt);

    const passwordSalt = authService.generateSalt();
    const passwordHash = await authService.hashCredential(cleanPassword, passwordSalt);

    const newUser: User = {
      id: `user-${Date.now()}`,
      businessId: bizId,
      name: params.name.trim(),
      username: cleanUsername,
      role: params.role,
      pinCode: pinHash,
      pinSalt: pinSalt,
      password: passwordHash,
      passwordSalt: passwordSalt,
      plainPassword: cleanPassword,
      createdAt: new Date().toISOString(),
    };

    users.push(newUser);
    this.set(STORAGE_KEYS.USERS, users);

    this.addEvent({
      type: 'INFO',
      title: `Staff Member Added: ${newUser.name}`,
      description: `Role: ${newUser.role} (@${newUser.username}) added to system access.`,
      actorName: 'Owner Admin',
      severity: 'INFO',
    });

    this.notify();
    return newUser;
  }

  public async verifyUserCredential(userId: string, credentialInput: string): Promise<boolean> {
    const users = this.getUsers();
    const user = users.find((u) => u.id === userId);
    if (!user) return false;
    const cleanCredential = credentialInput.trim();
    if (!cleanCredential) return false;

    // Check Password
    if (user.password && user.passwordSalt) {
      const match = await authService.verifyCredential(cleanCredential, user.password, user.passwordSalt);
      if (match) return true;
    } else if (user.password && user.password === cleanCredential) {
      return true;
    }

    // Check PIN
    if (user.pinCode && user.pinSalt) {
      const match = await authService.verifyCredential(cleanCredential, user.pinCode, user.pinSalt);
      if (match) return true;
    } else if (user.pinCode && user.pinCode === cleanCredential) {
      return true;
    }

    return false;
  }

  public async updateUser(userId: string, updates: Partial<User>): Promise<User> {
    const users = this.getUsers();
    const user = users.find((u) => u.id === userId);
    if (!user) throw new Error('User not found.');

    if (updates.username) {
      const cleanUsername = updates.username.trim().toLowerCase();
      if (!/^[a-z0-9_]{3,24}$/.test(cleanUsername)) {
        throw new Error('Username must be 3 to 24 characters (lowercase letters, digits, underscore).');
      }
      if (users.some((u) => u.id !== userId && u.username.toLowerCase() === cleanUsername)) {
        throw new Error(`Username "${updates.username}" is already taken.`);
      }
      user.username = cleanUsername;
    }

    if (updates.name) user.name = updates.name.trim();
    if (updates.role) user.role = updates.role;
    if (updates.pinCode !== undefined) {
      const cleanPin = updates.pinCode.trim();
      if (!/^\d{4,6}$/.test(cleanPin)) {
        throw new Error('Security PIN must be between 4 and 6 numeric digits.');
      }
      const pinSalt = authService.generateSalt();
      user.pinSalt = pinSalt;
      user.pinCode = await authService.hashCredential(cleanPin, pinSalt);
    }
    if (updates.password !== undefined) {
      const cleanPassword = updates.password.trim();
      if (cleanPassword) {
        if (cleanPassword.length < 4) {
          throw new Error('Password must be at least 4 characters.');
        }
        const passwordSalt = authService.generateSalt();
        user.passwordSalt = passwordSalt;
        user.password = await authService.hashCredential(cleanPassword, passwordSalt);
        user.plainPassword = cleanPassword;
      } else {
        user.password = undefined;
        user.passwordSalt = undefined;
        user.plainPassword = undefined;
      }
    }
    if (updates.pinCode !== undefined && updates.password === undefined) {
      user.plainPassword = updates.pinCode.trim();
    }

    this.set(STORAGE_KEYS.USERS, users);

    this.notify();
    return user;
  }

  public deleteUser(userId: string) {
    const users = this.getUsers();
    const target = users.find((u) => u.id === userId);
    if (!target) return;

    if (target.role === 'OWNER') {
      const ownerCount = users.filter((u) => u.role === 'OWNER').length;
      if (ownerCount <= 1) {
        throw new Error('Cannot delete the sole proprietor/owner account.');
      }
    }

    const remaining = users.filter((u) => u.id !== userId);
    this.set(STORAGE_KEYS.USERS, remaining);

    this.addEvent({
      type: 'INFO',
      title: `Staff Access Revoked: ${target.name}`,
      description: `Username @${target.username} was removed from the system.`,
      actorName: 'Owner Admin',
      severity: 'WARNING',
    });

    this.notify();
  }

  public getProducts(includeArchived = false, specificBizId?: string): Product[] {
    const list = this.get<Product[]>(STORAGE_KEYS.PRODUCTS, []);
    const bizId = specificBizId || this.getCurrentBusinessId();

    const filtered = list.filter((p) => {
      return p.businessId === bizId;
    });

    // Disambiguate duplicate product names (e.g. multiple "KC" entries)
    const nameCounts = new Map<string, number>();
    filtered.forEach((p) => {
      const clean = (p.name || '').trim();
      nameCounts.set(clean, (nameCounts.get(clean) || 0) + 1);
    });

    nameCounts.forEach((count, name) => {
      if (count > 1) {
        let idx = 1;
        filtered.forEach((p) => {
          if ((p.name || '').trim() === name) {
            if (!p.name.includes('(')) {
              const suffix = idx === 1 ? ' (750ml)' : idx === 2 ? ' (250ml)' : ` (#${idx})`;
              p.name = `${name}${suffix}`;
            }
            idx++;
          }
        });
      }
    });

    if (includeArchived) return filtered;
    return filtered.filter((p) => !p.isArchived);
  }

  public getMpesaAccounts(includeArchived = false): MpesaAccount[] {
    const bizId = this.getCurrentBusinessId();
    if (!bizId) return [];
    const map = this.get<Record<string, MpesaAccount[]>>(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, {});

    // Seed initial accounts if not yet set for this business
    if (!map[bizId]) {
      const biz = this.getCurrentBusiness();
      const defaultAccounts: MpesaAccount[] = [
        {
          id: `mpesa-${bizId}-till-1`,
          businessId: bizId,
          accountName: `${biz?.name || 'Bar'} Counter Till`,
          accountType: 'BUY_GOODS_TILL',
          identifier: '5421980',
          currentBalance: 0,
          isPrimary: true,
          createdAt: new Date().toISOString(),
          notes: 'Main bar front counter customer till',
        },
        {
          id: `mpesa-${bizId}-paybill-1`,
          businessId: bizId,
          accountName: `${biz?.name || 'Bar'} Paybill`,
          accountType: 'PAYBILL',
          identifier: '889900',
          accountNumber: 'BAR',
          currentBalance: 0,
          isPrimary: false,
          createdAt: new Date().toISOString(),
          notes: 'Business paybill for direct customer settlements',
        },
        {
          id: `mpesa-${bizId}-pochi-1`,
          businessId: bizId,
          accountName: 'Manager Pochi la Biashara',
          accountType: 'POCHI_LA_BIASHARA',
          identifier: '0722 841 902',
          currentBalance: 0,
          isPrimary: false,
          createdAt: new Date().toISOString(),
          notes: 'Dedicated mobile number for direct bar payments',
        },
      ];
      map[bizId] = defaultAccounts;
      this.set(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, map);
    }

    const accounts = map[bizId] || [];
    if (includeArchived) return accounts;
    return accounts.filter((a) => !a.isArchived);
  }

  public getPrimaryMpesaAccount(): MpesaAccount | undefined {
    const accounts = this.getMpesaAccounts(false);
    return accounts.find((a) => a.isPrimary) || accounts[0];
  }

  public addMpesaAccount(params: {
    accountName: string;
    accountType: MpesaAccountType;
    identifier: string;
    accountNumber?: string;
    currentBalance?: number;
    isPrimary?: boolean;
    notes?: string;
  }): MpesaAccount {
    const bizId = this.getCurrentBusinessId();
    const map = this.get<Record<string, MpesaAccount[]>>(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, {});
    const accounts = this.getMpesaAccounts(true);

    const isFirst = accounts.filter((a) => !a.isArchived).length === 0;
    const shouldBePrimary = Boolean(params.isPrimary) || isFirst;

    if (shouldBePrimary) {
      accounts.forEach((a) => {
        a.isPrimary = false;
      });
    }

    const newAccount: MpesaAccount = {
      id: `mpesa-${Date.now()}`,
      businessId: bizId,
      accountName: params.accountName.trim(),
      accountType: params.accountType,
      identifier: params.identifier.trim(),
      accountNumber: params.accountNumber ? params.accountNumber.trim() : undefined,
      currentBalance: 0,
      isPrimary: shouldBePrimary,
      isArchived: false,
      notes: params.notes ? params.notes.trim() : undefined,
      createdAt: new Date().toISOString(),
    };

    accounts.unshift(newAccount);
    map[bizId] = accounts;
    this.set(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, map);

    this.addEvent({
      type: 'INFO',
      title: `M-Pesa Account Configured`,
      description: `Configured ${newAccount.accountType.replace(/_/g, ' ')}: "${newAccount.accountName}" (${newAccount.identifier})`,
      actorName: 'Owner Management',
      severity: 'INFO',
    });

    this.notify();
    this.triggerCloudSync();
    return newAccount;
  }

  public updateMpesaAccount(
    accountId: string,
    updates: Partial<Omit<MpesaAccount, 'id' | 'businessId'>>
  ): MpesaAccount {
    const bizId = this.getCurrentBusinessId();
    const map = this.get<Record<string, MpesaAccount[]>>(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, {});
    const accounts = this.getMpesaAccounts(true);

    const account = accounts.find((a) => a.id === accountId);
    if (!account) throw new Error('M-Pesa account not found.');

    if (updates.isPrimary) {
      accounts.forEach((a) => {
        a.isPrimary = false;
      });
    }

    if (updates.accountName !== undefined) account.accountName = updates.accountName.trim();
    if (updates.accountType !== undefined) account.accountType = updates.accountType;
    if (updates.identifier !== undefined) account.identifier = updates.identifier.trim();
    if (updates.accountNumber !== undefined) account.accountNumber = updates.accountNumber ? updates.accountNumber.trim() : undefined;
    if (updates.isPrimary !== undefined) account.isPrimary = updates.isPrimary;
    if (updates.isArchived !== undefined) account.isArchived = updates.isArchived;
    if (updates.notes !== undefined) account.notes = updates.notes ? updates.notes.trim() : undefined;

    map[bizId] = accounts;
    this.set(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, map);

    this.addEvent({
      type: 'INFO',
      title: `M-Pesa Account Updated`,
      description: `Updated account "${account.accountName}" (${account.identifier})`,
      actorName: 'Owner Management',
      severity: 'INFO',
    });

    this.notify();
    this.triggerCloudSync();
    return account;
  }

  public toggleMpesaAccountActive(accountId: string): MpesaAccount {
    const accounts = this.getMpesaAccounts(true);
    const account = accounts.find((a) => a.id === accountId);
    if (!account) throw new Error('M-Pesa account not found.');
    const newStatus = account.isActive === false ? true : false;
    return this.updateMpesaAccount(accountId, { isActive: newStatus });
  }

  public setPrimaryMpesaAccount(accountId: string): void {
    const bizId = this.getCurrentBusinessId();
    const map = this.get<Record<string, MpesaAccount[]>>(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, {});
    const accounts = this.getMpesaAccounts(true);

    accounts.forEach((a) => {
      a.isPrimary = a.id === accountId;
    });

    map[bizId] = accounts;
    this.set(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, map);
    this.triggerCloudSync();
    this.notify();
  }

  public deleteMpesaAccount(accountId: string): boolean {
    const bizId = this.getCurrentBusinessId();
    const map = this.get<Record<string, MpesaAccount[]>>(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, {});
    const accounts = this.getMpesaAccounts(true);

    const index = accounts.findIndex((a) => a.id === accountId);
    if (index === -1) return false;

    const removed = accounts.splice(index, 1)[0];
    if (removed.isPrimary) {
      const remainingActive = accounts.find((a) => !a.isArchived);
      if (remainingActive) remainingActive.isPrimary = true;
    }

    map[bizId] = accounts;
    this.set(STORAGE_KEYS.MPESA_ACCOUNTS_MAP, map);

    this.addEvent({
      type: 'DISCREPANCY_FLAGGED',
      title: `M-Pesa Account Removed`,
      description: `Removed ${removed.accountName} (${removed.identifier})`,
      actorName: 'Owner Management',
      severity: 'WARNING',
    });

    this.notify();
    this.triggerCloudSync();
    return true;
  }

  public getInventory(): InventoryItem[] {
    const bizId = this.getCurrentBusinessId();
    if (!bizId) return [];
    const inventoryMap = this.get<Record<string, InventoryItem[]>>(STORAGE_KEYS.INVENTORY_MAP, {});
    const list = inventoryMap[bizId] || [];

    // Aggressive deduplication strictly by productId (newest updatedAt wins)
    const seen = new Map<string, InventoryItem>();
    let hasDups = false;
    list.forEach((item) => {
      if (!item.productId) return;
      const existing = seen.get(item.productId);
      if (!existing) {
        seen.set(item.productId, item);
      } else {
        hasDups = true;
        const tExisting = existing.updatedAt ? new Date(existing.updatedAt).getTime() : 0;
        const tItem = item.updatedAt ? new Date(item.updatedAt).getTime() : 0;
        if (tItem >= tExisting) {
          seen.set(item.productId, item);
        }
      }
    });

    const deduped = Array.from(seen.values());
    if (hasDups) {
      inventoryMap[bizId] = deduped;
      this.set(STORAGE_KEYS.INVENTORY_MAP, inventoryMap, false);
    }
    return deduped;
  }

  /**
   * Single Source of Truth stock selector shared by BOTH Owner and Attendant views.
   * Rule:
   *  - If an active shift exists and tracks this product, the active shift's live stock
   *    (closing count if entered, else opening + additions + transfersIn - transfersOut - damages + ownerAdjustments)
   *    is authoritative for EVERYONE (Owner Catalog, Low Stock Alerts, Counter, Shift Audit).
   *  - Otherwise, falls back to the persisted inventory document.
   */
  public getCanonicalStockMap(): Map<string, InventoryItem & { source: 'ACTIVE_SHIFT' | 'INVENTORY'; shiftId?: string; shiftNumber?: string }> {
    const bizId = this.getCurrentBusinessId();
    const products = this.getProducts(true);
    const productMap = new Map(products.map((p) => [p.id, p]));
    const rawInv = this.getInventory();
    const rawInvMap = new Map(rawInv.map((i) => [i.productId, i]));

    const activeShift = this.getActiveShift();
    const activeSSIs = activeShift ? this.getShiftStockItems(activeShift.id) : [];
    const ssiMap = new Map(activeSSIs.map((s) => [s.productId, s]));

    const result = new Map<string, InventoryItem & { source: 'ACTIVE_SHIFT' | 'INVENTORY'; shiftId?: string; shiftNumber?: string }>();
    const allProductIds = new Set<string>([
      ...products.map((p) => p.id),
      ...rawInv.map((i) => i.productId),
      ...activeSSIs.map((s) => s.productId),
    ]);

    allProductIds.forEach((productId) => {
      const prod = productMap.get(productId);
      const baseInv = rawInvMap.get(productId);
      const ssi = ssiMap.get(productId);

      if (activeShift && ssi) {
        if (prod && isKegProduct(prod)) {
          const kegState = resolveCurrentKeg(ssi, prod);
          result.set(productId, {
            id: baseInv?.id || `inv-${bizId}-${productId}`,
            productId,
            quantityOnHand: kegToCompatCount(kegState.activeTankGrossKg, kegState.pendingTankList, prod, ssi),
            activeTankGrossKg: kegState.activeTankGrossKg,
            ...(ssi.activeTankFullKg !== undefined ? { activeTankFullKg: ssi.activeTankFullKg } : {}),
            ...(ssi.activeTankEmptyKg !== undefined ? { activeTankEmptyKg: ssi.activeTankEmptyKg } : {}),
            ...(ssi.activeTankSellingPrice !== undefined ? { activeTankSellingPrice: ssi.activeTankSellingPrice } : {}),
            ...(ssi.activeTankBuyingPrice !== undefined ? { activeTankBuyingPrice: ssi.activeTankBuyingPrice } : {}),
            pendingTanks: kegState.pendingTanks,
            pendingTankList: kegState.pendingTankList,
            updatedAt: (ssi as any).updatedAt || activeShift.updatedAt || activeShift.openedAt,
            source: 'ACTIVE_SHIFT',
            shiftId: activeShift.id,
            shiftNumber: activeShift.shiftNumber,
          });
          return;
        }
        if (prod && isUnitPlusCashProduct(prod)) {
          const price = getMakaliUnitPrice(prod, ssi.sellingPrice);
          const hasClosing =
            ssi.closingUnits !== undefined ||
            ssi.closingValueRemainder !== undefined ||
            ssi.closingPhysicalCount !== undefined;
          const m = hasClosing
            ? resolveClosingMakali(ssi, prod)
            : resolveAvailableMakali(ssi, prod);
          result.set(productId, {
            id: baseInv?.id || `inv-${bizId}-${productId}`,
            productId,
            quantityOnHand: makaliToCompatNumber(m.totalKes, price),
            unitsOnHand: m.units,
            valueRemainder: m.remainderKes,
            updatedAt: (ssi as any).updatedAt || activeShift.updatedAt || activeShift.openedAt,
            source: 'ACTIVE_SHIFT',
            shiftId: activeShift.id,
            shiftNumber: activeShift.shiftNumber,
          });
          return;
        }

        const hasClosing = ssi.closingPhysicalCount !== undefined && ssi.closingPhysicalCount !== null;
        const available =
          Number(ssi.openingPhysicalCount || 0) +
          Number(ssi.additions || 0) +
          Number(ssi.transfersIn || 0) -
          Number(ssi.transfersOut || 0) -
          Number(ssi.damages || 0) +
          Number(ssi.ownerAdjustments || 0);
        const qty = hasClosing ? Number(ssi.closingPhysicalCount) : Math.max(0, available);
        result.set(productId, {
          id: baseInv?.id || `inv-${bizId}-${productId}`,
          productId,
          quantityOnHand: Math.round(qty * 100) / 100,
          updatedAt: (ssi as any).updatedAt || activeShift.updatedAt || activeShift.openedAt,
          source: 'ACTIVE_SHIFT',
          shiftId: activeShift.id,
          shiftNumber: activeShift.shiftNumber,
        });
        return;
      }

      if (baseInv) {
        result.set(productId, {
          ...baseInv,
          source: 'INVENTORY',
        });
      } else {
        result.set(productId, {
          id: `inv-${bizId}-${productId}`,
          productId,
          quantityOnHand: 0,
          updatedAt: '',
          source: 'INVENTORY',
        });
      }
    });

    return result;
  }

  public getCanonicalInventory(): InventoryItem[] {
    return Array.from(this.getCanonicalStockMap().values());
  }

  private saveCurrentInventory(inv: InventoryItem[]) {
    const bizId = this.getCurrentBusinessId();
    const inventoryMap = this.get<Record<string, InventoryItem[]>>(STORAGE_KEYS.INVENTORY_MAP, {});
    
    // Strict deduplication by productId
    const seen = new Map<string, InventoryItem>();
    inv.forEach((item) => {
      if (!item.productId) return;
      seen.set(item.productId, {
        ...item,
        id: item.id && item.id.startsWith('inv-') ? item.id : `inv-${bizId}-${item.productId}`,
        updatedAt: item.updatedAt || new Date().toISOString(),
      });
    });

    inventoryMap[bizId] = Array.from(seen.values());
    this.set(STORAGE_KEYS.INVENTORY_MAP, inventoryMap);
    this.triggerCloudSync();
  }

  private getDiscardedShiftIds(): Set<string> {
    const bizId = this.getCurrentBusinessId();
    if (!bizId) return new Set();
    const shiftsMap = this.get<Record<string, Shift[]>>(STORAGE_KEYS.SHIFTS_MAP, {});
    const list = shiftsMap[bizId] || [];
    return new Set(list.filter((s) => s.status === 'DISCARDED').map((s) => s.id));
  }

  public isDraftShift(shift?: Shift | null): boolean {
    if (!shift) return false;
    return shift.status !== 'CLOSED' && shift.status !== 'DISCARDED';
  }

  public getShifts(): Shift[] {
    const bizId = this.getCurrentBusinessId();
    if (!bizId) return [];
    const shiftsMap = this.get<Record<string, Shift[]>>(STORAGE_KEYS.SHIFTS_MAP, {});
    const list = shiftsMap[bizId] || [];
    return list.filter(
      (s) =>
        s.status !== 'DISCARDED' &&
        s.shiftNumber !== 'SH-261022-676' &&
        !s.shiftNumber?.includes('261022-676')
    );
  }

  public deleteShift(shiftIdOrNumber: string): void {
    const bizId = this.getCurrentBusinessId();
    const shiftsMap = this.get<Record<string, Shift[]>>(STORAGE_KEYS.SHIFTS_MAP, {});
    if (shiftsMap[bizId]) {
      shiftsMap[bizId] = shiftsMap[bizId].filter(
        (s) => s.id !== shiftIdOrNumber && s.shiftNumber !== shiftIdOrNumber && !s.shiftNumber?.includes(shiftIdOrNumber)
      );
      this.set(STORAGE_KEYS.SHIFTS_MAP, shiftsMap);
      this.notify();
    }
  }

  public discardDraftShift(shiftId: string, actorName?: string): boolean {
    const bizId = this.getCurrentBusinessId();
    if (!bizId || !shiftId) return false;

    const shiftsMap = this.get<Record<string, Shift[]>>(STORAGE_KEYS.SHIFTS_MAP, {});
    const rawShifts = shiftsMap[bizId] || [];
    const shift = rawShifts.find((s) => s.id === shiftId);
    if (!shift || shift.status === 'CLOSED' || shift.status === 'DISCARDED') {
      return false;
    }

    const nowIso = new Date().toISOString();
    const allSSIs = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
    const shiftSSIs = allSSIs.filter((item) => item.shiftId === shiftId);
    const products = this.getProducts(true);
    const productMap = new Map(products.map((p) => [p.id, p]));

    // 1. Restore canonical pre-shift inventory ONLY if no newer CLOSED shift exists
    const hasNewerClosedShift = rawShifts.some(
      (s) =>
        s.id !== shiftId &&
        s.status === 'CLOSED' &&
        (s.closedAt || s.openedAt) > shift.openedAt
    );

    if (!hasNewerClosedShift) {
      const currentInventory = this.getInventory();
      const invMap = new Map(currentInventory.map((i) => [i.productId, i]));
      if (shift.openingInventorySnapshot && Object.keys(shift.openingInventorySnapshot).length > 0) {
        Object.entries(shift.openingInventorySnapshot).forEach(([productId, snap]) => {
          const existing = invMap.get(productId);
          if (existing) {
            existing.quantityOnHand = Number(snap.quantityOnHand) || 0;
            if (snap.unitsOnHand !== undefined) existing.unitsOnHand = snap.unitsOnHand;
            else delete existing.unitsOnHand;
            if (snap.valueRemainder !== undefined) existing.valueRemainder = snap.valueRemainder;
            else delete existing.valueRemainder;
            if (snap.activeTankGrossKg !== undefined) existing.activeTankGrossKg = snap.activeTankGrossKg;
            else delete existing.activeTankGrossKg;
            if (snap.activeTankFullKg !== undefined) existing.activeTankFullKg = snap.activeTankFullKg;
            else delete existing.activeTankFullKg;
            if (snap.activeTankEmptyKg !== undefined) existing.activeTankEmptyKg = snap.activeTankEmptyKg;
            else delete existing.activeTankEmptyKg;
            if (snap.activeTankSellingPrice !== undefined) existing.activeTankSellingPrice = snap.activeTankSellingPrice;
            else delete existing.activeTankSellingPrice;
            if (snap.activeTankBuyingPrice !== undefined) existing.activeTankBuyingPrice = snap.activeTankBuyingPrice;
            else delete existing.activeTankBuyingPrice;
            if (snap.pendingTanks !== undefined) existing.pendingTanks = snap.pendingTanks;
            else delete existing.pendingTanks;
            if (snap.pendingTankList !== undefined) existing.pendingTankList = snap.pendingTankList;
            else delete existing.pendingTankList;
            existing.updatedAt = nowIso;
          } else {
            invMap.set(productId, {
              id: `inv-${bizId}-${productId}`,
              productId,
              quantityOnHand: Number(snap.quantityOnHand) || 0,
              ...(snap.unitsOnHand !== undefined ? { unitsOnHand: snap.unitsOnHand } : {}),
              ...(snap.valueRemainder !== undefined ? { valueRemainder: snap.valueRemainder } : {}),
              ...(snap.activeTankGrossKg !== undefined ? { activeTankGrossKg: snap.activeTankGrossKg } : {}),
              ...(snap.activeTankFullKg !== undefined ? { activeTankFullKg: snap.activeTankFullKg } : {}),
              ...(snap.activeTankEmptyKg !== undefined ? { activeTankEmptyKg: snap.activeTankEmptyKg } : {}),
              ...(snap.activeTankSellingPrice !== undefined ? { activeTankSellingPrice: snap.activeTankSellingPrice } : {}),
              ...(snap.activeTankBuyingPrice !== undefined ? { activeTankBuyingPrice: snap.activeTankBuyingPrice } : {}),
              ...(snap.pendingTanks !== undefined ? { pendingTanks: snap.pendingTanks } : {}),
              ...(snap.pendingTankList !== undefined ? { pendingTankList: snap.pendingTankList } : {}),
              updatedAt: nowIso,
            });
          }
        });
      } else {
        // Fallback for legacy active shifts opened before snapshot support
        shiftSSIs.forEach((ssi) => {
          const existing = invMap.get(ssi.productId);
          const prod = productMap.get(ssi.productId);
          const sysQty = Number(ssi.openingSystemCount ?? 0);
          if (existing) {
            existing.quantityOnHand = sysQty;
            if (prod && isUnitPlusCashProduct(prod)) {
              const m = decimalToMakali(sysQty, getMakaliUnitPrice(prod, ssi.sellingPrice));
              existing.unitsOnHand = m.units;
              existing.valueRemainder = m.remainderKes;
            }
            existing.updatedAt = nowIso;
          }
        });
      }
      this.saveCurrentInventory(Array.from(invMap.values()));
    }

    // 2. Delete draft stock additions locally and in Firestore
    const allAdditions = this.get<StockAdditionRecord[]>(STORAGE_KEYS.STOCK_ADDITIONS, []);
    const removedAdditions = allAdditions.filter((a) => a.shiftId === shiftId);
    if (removedAdditions.length > 0) {
      const remainingAdditions = allAdditions.filter((a) => a.shiftId !== shiftId);
      const deletedIds = this.get<string[]>(STORAGE_KEYS.DELETED_STOCK_ADDITIONS, []);
      removedAdditions.forEach((rec) => {
        this.recordLocalModification(rec.id);
        if (!deletedIds.includes(rec.id)) deletedIds.push(rec.id);
        if (typeof window !== 'undefined' && db) {
          void this.deleteFromFirestore(FIRESTORE_COLLECTIONS.STOCK_ADDITIONS, rec.id);
        }
      });
      this.set(STORAGE_KEYS.DELETED_STOCK_ADDITIONS, deletedIds);
      this.set(STORAGE_KEYS.STOCK_ADDITIONS, remainingAdditions);
    }

    // 3. Delete draft expenses locally and in Firestore
    const allExpenses = this.get<Expense[]>(STORAGE_KEYS.EXPENSES, []);
    const removedExpenses = allExpenses.filter((e) => e.shiftId === shiftId);
    if (removedExpenses.length > 0) {
      const remainingExpenses = allExpenses.filter((e) => e.shiftId !== shiftId);
      removedExpenses.forEach((rec) => {
        this.recordLocalModification(rec.id);
        if (typeof window !== 'undefined' && db) {
          void this.deleteFromFirestore(FIRESTORE_COLLECTIONS.EXPENSES, rec.id);
        }
      });
      this.set(STORAGE_KEYS.EXPENSES, remainingExpenses);
    }

    // 4. Resolve & hide any draft discrepancies flagged during this shift
    const allDiscrepancies = this.get<Discrepancy[]>(STORAGE_KEYS.DISCREPANCIES, []);
    const shiftDiscrepancies = allDiscrepancies.filter((d) => d.shiftId === shiftId);
    if (shiftDiscrepancies.length > 0) {
      shiftDiscrepancies.forEach((d) => {
        const closedDisc: Discrepancy = {
          ...d,
          status: 'RESOLVED',
          ownerNotes: `Auto-cleared: draft shift ${shift.shiftNumber} discarded.`,
          updatedAt: nowIso,
        };
        this.recordLocalModification(d.id);
        this.saveToFirestore(FIRESTORE_COLLECTIONS.DISCREPANCIES, d.id, closedDisc);
      });
      this.set(
        STORAGE_KEYS.DISCREPANCIES,
        allDiscrepancies.filter((d) => d.shiftId !== shiftId)
      );
    }

    // 5. Drop draft shift stock items, movements, and handover draft
    if (shiftSSIs.length > 0) {
      this.set(
        STORAGE_KEYS.SHIFT_STOCK_ITEMS,
        allSSIs.filter((item) => item.shiftId !== shiftId)
      );
    }
    const allMovements = this.get<StockMovement[]>(STORAGE_KEYS.STOCK_MOVEMENTS, []);
    if (allMovements.some((m) => m.shiftId === shiftId)) {
      this.set(
        STORAGE_KEYS.STOCK_MOVEMENTS,
        allMovements.filter((m) => m.shiftId !== shiftId)
      );
    }
    this.clearHandoverDraft(shiftId);

    // 6. Drop any queued offline ops targeting this discarded shift
    const queue = this.get<Array<{ id?: string; operationName?: string; payload?: any }>>(STORAGE_KEYS.OFFLINE_QUEUE, []);
    if (queue.length > 0) {
      const cleanedQueue = queue.filter((op) => {
        const p = op?.payload;
        if (!p || typeof p !== 'object') return true;
        if (p.shiftId === shiftId) return false;
        if (p.docId === shiftId) return false;
        if (p.data && p.data.shiftId === shiftId) return false;
        return true;
      });
      if (cleanedQueue.length !== queue.length) {
        this.set(STORAGE_KEYS.OFFLINE_QUEUE, cleanedQueue, false);
      }
    }

    // 7. Clear one-time transfer code if bound to this discarded draft
    const businesses = this.getBusinesses();
    const targetB = businesses.find((b) => b.id === bizId);
    if (targetB && targetB.activeShiftId === shiftId) {
      targetB.activeShiftTransferCode = undefined;
      targetB.activeShiftId = undefined;
      this.set(STORAGE_KEYS.BUSINESSES, businesses);
    }

    // 8. Mark shift DISCARDED in local state and Firestore so all devices exit cleanly
    shift.status = 'DISCARDED';
    shift.isDraft = false;
    shift.discardedAt = nowIso;
    shift.discardedBy = actorName || shift.workerName;
    shift.updatedAt = nowIso;
    delete shift.openingInventorySnapshot;

    this.recordLocalModification(shift.id);
    shiftsMap[bizId] = rawShifts;
    this.set(STORAGE_KEYS.SHIFTS_MAP, shiftsMap);
    this.saveToFirestore(FIRESTORE_COLLECTIONS.SHIFTS, shift.id, { ...shift, businessId: bizId });

    this.addEvent({
      type: 'SHIFT_DISCARDED',
      title: 'Draft Shift Discarded',
      description: `${shift.discardedBy} discarded draft shift ${shift.shiftNumber}. Stock restored to opening.`,
      actorName: shift.discardedBy,
      severity: 'WARNING',
    });

    this.notify();
    this.triggerCloudSync();
    return true;
  }

  public getActiveShift(): Shift | undefined {
    const shifts = this.getShifts();
    return shifts.find(
      (s) => s.status === 'ACTIVE' || s.status === 'OPENING_VERIFICATION'
    );
  }

  public getLastClosedShift(): Shift | undefined {
    const shifts = this.getShifts();
    return shifts.find((s) => s.status === 'CLOSED');
  }

  public getShiftById(shiftId: string): Shift | undefined {
    return this.getShifts().find((s) => s.id === shiftId);
  }

  public getAllShiftStockItems(): ShiftStockItem[] {
    const items = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
    const seen = new Map<string, ShiftStockItem>();
    items.forEach((item) => {
      seen.set(`${item.shiftId}__${item.productId}`, item);
    });
    return Array.from(seen.values());
  }

  /**
   * Single canonical constructor for a ShiftStockItem row.
   * Every code path that needs to materialise a missing counter row must go
   * through here, otherwise the auto-heal path and the explicit-edit paths
   * drift apart on opening counts (the root cause of owner/worker desync).
   */
  private buildShiftStockItem(
    shiftId: string,
    product: Product,
    quantity: number,
    options?: { additions?: number; closingPhysicalCount?: number }
  ): ShiftStockItem {
    const qty = Number(quantity) || 0;
    return {
      id: `ssi-${shiftId}-${product.id}`,
      shiftId,
      productId: product.id,
      productName: product.name,
      unit: product.unit || 'BOTTLE',
      sellingPrice: product.sellingPrice || 0,
      buyingPrice: product.buyingPrice,
      openingSystemCount: qty,
      openingPhysicalCount: qty,
      openingVerified: true,
      additions: options?.additions !== undefined ? options.additions : 0,
      recordedSales: 0,
      transfersIn: 0,
      transfersOut: 0,
      damages: 0,
      ownerAdjustments: 0,
      closingPhysicalCount: options?.closingPhysicalCount,
    };
  }

  public getShiftStockItems(shiftId: string): ShiftStockItem[] {
    const items = this.getAllShiftStockItems();
    const rawShiftItems = items.filter((i) => i.shiftId === shiftId);

    // Strict deduplication by productId
    const seen = new Map<string, ShiftStockItem>();
    rawShiftItems.forEach((si) => {
      seen.set(si.productId, si);
    });
    const shiftItems = Array.from(seen.values());

    // Step 3: Pure query - do NOT auto-heal or reconstruct shift items from base inventory.
    // The shift's opening count is authoritative and verified during openShift().
    // We only synchronize confirmed additions directly from persistent StockAddition records:
    const recordedAdditions = this.getStockAdditions(shiftId);
    let modified = false;
    shiftItems.forEach((si) => {
      const totalAdded = recordedAdditions
        .filter((a) => a.productId === si.productId)
        .reduce((sum, a) => sum + Number(a.quantity || 0), 0);
      if ((si.additions || 0) !== totalAdded) {
        si.additions = totalAdded;
        modified = true;
      }
    });

    if (modified) {
      this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, items, false);
    }

    return shiftItems;
  }

  public getExpenses(shiftId?: string): Expense[] {
    const expenses = this.get<Expense[]>(STORAGE_KEYS.EXPENSES, []);
    const bizId = this.getCurrentBusinessId();
    const discardedIds = this.getDiscardedShiftIds();
    const scoped = expenses.filter(
      (e) => (!bizId || !e.businessId || e.businessId === bizId) && !discardedIds.has(e.shiftId)
    );
    return shiftId ? scoped.filter((e) => e.shiftId === shiftId) : scoped;
  }

  public getStockMovements(shiftId?: string): StockMovement[] {
    const movements = this.get<StockMovement[]>(STORAGE_KEYS.STOCK_MOVEMENTS, []);
    const discardedIds = this.getDiscardedShiftIds();
    const scoped = movements.filter((m) => !discardedIds.has(m.shiftId));
    return shiftId ? scoped.filter((m) => m.shiftId === shiftId) : scoped;
  }

  public getDiscrepancies(filter?: { status?: string }): Discrepancy[] {
    const discrepancies = this.get<Discrepancy[]>(STORAGE_KEYS.DISCREPANCIES, []);
    const bizId = this.getCurrentBusinessId();
    const discardedIds = this.getDiscardedShiftIds();
    const scoped = discrepancies.filter(
      (d) => (!bizId || !d.businessId || d.businessId === bizId) && !discardedIds.has(d.shiftId)
    );
    if (filter?.status) {
      return scoped.filter((d) => d.status === filter.status);
    }
    return scoped;
  }

  // --- Shift Stock Item Row Editing (Single Unified Counter Sheet) ---
  public updateShiftStockItemRow(params: {
    shiftId: string;
    productId: string;
    openingPhysicalCount?: number;
    additions?: number;
    closingPhysicalCount?: number;
    adjustmentNote?: string;
    closingNote?: string;
    closingUnits?: number;
    closingValueRemainder?: number;
    closingLitres?: number;
    closingGrossWeightKg?: number;
  }) {
    const allSSIs = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
    let ssi = allSSIs.find(
      (item) => item.shiftId === params.shiftId && item.productId === params.productId
    );

    const product = this.getProducts().find((p) => p.id === params.productId);
    if (!product) return;

    if (!ssi) {
      const inv = this.getInventory().find((i) => i.productId === params.productId);
      const openCount = params.openingPhysicalCount !== undefined
        ? params.openingPhysicalCount
        : (inv ? Number(inv.quantityOnHand || 0) : 0);
      ssi = this.buildShiftStockItem(params.shiftId, product, openCount, {
        additions: params.additions !== undefined ? params.additions : 0,
        closingPhysicalCount: params.closingPhysicalCount,
      });
      ssi.openingSystemCount = openCount;
      ssi.openingPhysicalCount =
        params.openingPhysicalCount !== undefined ? params.openingPhysicalCount : openCount;
      if (params.adjustmentNote !== undefined) ssi.adjustmentNote = params.adjustmentNote;
      if (params.closingNote !== undefined) ssi.closingNote = params.closingNote;
      if (params.closingUnits !== undefined) ssi.closingUnits = params.closingUnits;
      if (params.closingValueRemainder !== undefined) ssi.closingValueRemainder = params.closingValueRemainder;
      if (params.closingLitres !== undefined) ssi.closingLitres = params.closingLitres;
      if (params.closingGrossWeightKg !== undefined) ssi.closingGrossWeightKg = params.closingGrossWeightKg;
      allSSIs.push(ssi);
    } else {
      if (params.openingPhysicalCount !== undefined) {
        ssi.openingPhysicalCount = Math.max(0, params.openingPhysicalCount);
      }
      if (params.additions !== undefined) {
        const oldAdditions = Number(ssi.additions || 0);
        const newAdditions = Number(params.additions);
        const delta = newAdditions - oldAdditions;
        ssi.additions = newAdditions;
        if (ssi.closingPhysicalCount !== undefined && ssi.closingPhysicalCount !== null && delta !== 0) {
          ssi.closingPhysicalCount = Math.max(0, Number(ssi.closingPhysicalCount) + delta);
        }
      }
      if ('closingPhysicalCount' in params) {
        ssi.closingPhysicalCount =
          params.closingPhysicalCount !== undefined
            ? Math.max(0, params.closingPhysicalCount)
            : undefined;
      }
      if (params.adjustmentNote !== undefined) ssi.adjustmentNote = params.adjustmentNote;
      if (params.closingNote !== undefined) ssi.closingNote = params.closingNote;
      if (params.closingUnits !== undefined) ssi.closingUnits = params.closingUnits;
      if (params.closingValueRemainder !== undefined) ssi.closingValueRemainder = params.closingValueRemainder;
      if (params.closingLitres !== undefined) ssi.closingLitres = params.closingLitres;
      if (params.closingGrossWeightKg !== undefined) ssi.closingGrossWeightKg = params.closingGrossWeightKg;
    }

    const available = Number(ssi.openingPhysicalCount || 0) + Number(ssi.additions || 0) + Number(ssi.transfersIn || 0) - Number(ssi.transfersOut || 0) - Number(ssi.damages || 0) + Number(ssi.ownerAdjustments || 0);
    const isMakali = isUnitPlusCashProduct(product);
    const isKeg = isKegProduct(product);
    const makaliPrice = getMakaliUnitPrice(product, ssi.sellingPrice);
    let nextInvUnits: number | undefined;
    let nextInvRem: number | undefined;

    if (isKeg) {
      const grossKg =
        params.closingGrossWeightKg !== undefined
          ? clampKegGrossKg(params.closingGrossWeightKg, product, ssi)
          : resolveCurrentKeg(ssi, product).activeTankGrossKg;
      const curList = getPendingTankList(ssi, product);
      const curPending = curList.length;
      const kegSales = calculateKegShiftSales(ssi, product, grossKg);
      ssi.closingGrossWeightKg = grossKg;
      ssi.pendingTanks = curPending;
      ssi.pendingTankList = curList;
      ssi.closingPhysicalCount = kegToCompatCount(grossKg, curList, product, ssi);
      ssi.recordedSales = kegSales.soldTankFraction;
      ssi.expectedSalesValue = kegSales.revenue;
    } else if (isMakali) {
      const availMakali = resolveAvailableMakali(ssi, product);
      if (ssi.closingUnits !== undefined || ssi.closingValueRemainder !== undefined || ssi.closingPhysicalCount !== undefined) {
        const closeMakali = resolveClosingMakali(ssi, product);
        const { sold } = calculateMakaliSold(availMakali, closeMakali, makaliPrice);
        ssi.closingUnits = closeMakali.units;
        ssi.closingValueRemainder = closeMakali.remainderKes;
        ssi.closingPhysicalCount = makaliToCompatNumber(closeMakali.totalKes, makaliPrice);
        ssi.expectedClosingValue = availMakali.totalKes;
        ssi.soldUnits = sold.units;
        ssi.soldValueRemainder = sold.remainderKes;
        ssi.expectedSalesValue = sold.totalKes;
        ssi.recordedSales = makaliPrice > 0 ? Math.round((sold.totalKes / makaliPrice) * 10000) / 10000 : 0;
        nextInvUnits = closeMakali.units;
        nextInvRem = closeMakali.remainderKes;
      } else {
        ssi.recordedSales = 0;
        nextInvUnits = availMakali.units;
        nextInvRem = availMakali.remainderKes;
      }
    } else if (ssi.closingPhysicalCount !== undefined) {
      ssi.recordedSales = Math.round(Math.max(0, available - ssi.closingPhysicalCount) * 100) / 100;
    } else {
      ssi.recordedSales = 0;
    }

    const nowIso = new Date().toISOString();
    (ssi as any).updatedAt = nowIso;
    const currentBizId = this.getCurrentBusinessId();
    if (currentBizId && !ssi.businessId) {
      ssi.businessId = currentBizId;
    }
    this.recordLocalModification(ssi.id);
    this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, allSSIs, false);
    this.saveToFirestore(FIRESTORE_COLLECTIONS.SHIFT_STOCK_ITEMS, ssi.id, ssi);

    // Keep inventory in sync for this specific product only
    const currentInventory = this.getInventory();
    const inv = currentInventory.find((i) => i.productId === params.productId);
    if (inv) {
      inv.quantityOnHand = ssi.closingPhysicalCount !== undefined ? ssi.closingPhysicalCount : available;
      if (isMakali) {
        inv.unitsOnHand = nextInvUnits;
        inv.valueRemainder = nextInvRem;
      }
      if (isKeg) {
        inv.activeTankGrossKg = ssi.closingGrossWeightKg;
        inv.pendingTanks = ssi.pendingTanks ?? 0;
      }
      inv.updatedAt = nowIso;
      const invId = inv.id || `inv-${currentBizId}-${inv.productId}`;
      inv.id = invId;
      this.recordLocalModification(invId);
      const invMap = this.get<Record<string, InventoryItem[]>>(STORAGE_KEYS.INVENTORY_MAP, {});
      invMap[currentBizId] = currentInventory;
      this.set(STORAGE_KEYS.INVENTORY_MAP, invMap, false);
      this.saveToFirestore(FIRESTORE_COLLECTIONS.INVENTORY, invId, { ...inv, id: invId, businessId: currentBizId });
    }

    // Keep StockAdditionRecord in sync if additions were edited or note was added (Consolidated to prevent multi-record inflation)
    if (params.additions !== undefined || params.adjustmentNote !== undefined) {
      const shift = this.getShiftById(params.shiftId);
      let additions = this.get<StockAdditionRecord[]>(STORAGE_KEYS.STOCK_ADDITIONS, []);
      const currentAdditions = params.additions !== undefined ? params.additions : (ssi.additions || 0);

      // Filter out existing addition records for this specific shift and product to prevent inflation
      additions = additions.filter((a) => !(a.shiftId === params.shiftId && a.productId === params.productId));

      let targetRecord: StockAdditionRecord | null = null;
      if (currentAdditions !== 0) {
        const isReduction = currentAdditions < 0;
        const newRecord: StockAdditionRecord = {
          id: `add-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          businessId: this.getCurrentBusinessId(),
          shiftId: params.shiftId,
          shiftNumber: shift ? shift.shiftNumber : 'ACTIVE',
          productId: params.productId,
          productName: product.name,
          quantity: currentAdditions,
          adjustmentType: isReduction ? 'REDUCE' : 'ADD',
          reason: params.adjustmentNote || '',
          workerName: shift ? shift.workerName : 'Attendant',
          timestamp: nowIso,
          status: 'SAVED_LOCKED',
          isImmutable: true,
          savedAt: nowIso,
          savedBy: shift ? shift.workerName : 'Attendant',
        };
        additions.unshift(newRecord);
        targetRecord = newRecord;
      }
      this.set(STORAGE_KEYS.STOCK_ADDITIONS, additions, false);
      if (targetRecord) {
        this.saveToFirestore(FIRESTORE_COLLECTIONS.STOCK_ADDITIONS, targetRecord.id, targetRecord);
      }
    }

    this.enqueueOfflineAction('updateShiftStockItemRow', params);
    this.notify();
  }

  public bulkUpdateShiftClosingStock(
    shiftId: string,
    updates: Array<{ productId: string; closingPhysicalCount: number }>
  ): void {
    if (!updates || updates.length === 0) return;
    const allSSIs = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
    const products = this.getProducts();
    const currentInventory = this.getInventory();
    const currentBizId = this.getCurrentBusinessId();
    const nowIso = new Date().toISOString();

    const updatedSSIs: ShiftStockItem[] = [];
    const updatedInvs: InventoryItem[] = [];

    updates.forEach(({ productId, closingPhysicalCount }) => {
      const product = products.find((p) => p.id === productId);
      if (!product) return;

      let ssi = allSSIs.find((item) => item.shiftId === shiftId && item.productId === productId);
      const inv = currentInventory.find((i) => i.productId === productId);
      const defaultOpen = inv ? Number(inv.quantityOnHand || 0) : 0;
      const validClosing = Math.max(0, closingPhysicalCount);

      if (!ssi) {
        ssi = this.buildShiftStockItem(shiftId, product, defaultOpen, {
          closingPhysicalCount: validClosing,
        });
        allSSIs.push(ssi);
      } else {
        ssi.closingPhysicalCount = validClosing;
      }

      const available =
        Number(ssi.openingPhysicalCount || 0) +
        Number(ssi.additions || 0) +
        Number(ssi.transfersIn || 0) -
        Number(ssi.transfersOut || 0) -
        Number(ssi.damages || 0) +
        Number(ssi.ownerAdjustments || 0);

      const isMakali = isUnitPlusCashProduct(product);
      const makaliPrice = getMakaliUnitPrice(product, ssi.sellingPrice);
      if (isMakali) {
        const availMakali = resolveAvailableMakali(ssi, product);
        const closeMakali = decimalToMakali(validClosing, makaliPrice);
        const { sold } = calculateMakaliSold(availMakali, closeMakali, makaliPrice);
        ssi.closingUnits = closeMakali.units;
        ssi.closingValueRemainder = closeMakali.remainderKes;
        ssi.closingPhysicalCount = makaliToCompatNumber(closeMakali.totalKes, makaliPrice);
        ssi.soldUnits = sold.units;
        ssi.soldValueRemainder = sold.remainderKes;
        ssi.expectedClosingValue = availMakali.totalKes;
        ssi.expectedSalesValue = sold.totalKes;
        ssi.recordedSales = makaliPrice > 0 ? Math.round((sold.totalKes / makaliPrice) * 10000) / 10000 : 0;
      } else {
        ssi.recordedSales = Math.round(Math.max(0, available - validClosing) * 100) / 100;
      }
      (ssi as any).updatedAt = nowIso;
      if (currentBizId && !ssi.businessId) {
        ssi.businessId = currentBizId;
      }
      this.recordLocalModification(ssi.id);
      updatedSSIs.push(ssi);

      if (inv) {
        inv.quantityOnHand = ssi.closingPhysicalCount ?? validClosing;
        if (isMakali) {
          inv.unitsOnHand = ssi.closingUnits;
          inv.valueRemainder = ssi.closingValueRemainder;
        }
        inv.updatedAt = nowIso;
        const invId = inv.id || `inv-${currentBizId}-${inv.productId}`;
        inv.id = invId;
        this.recordLocalModification(invId);
        updatedInvs.push(inv);
      }
    });

    this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, allSSIs, false);
    const invMap = this.get<Record<string, InventoryItem[]>>(STORAGE_KEYS.INVENTORY_MAP, {});
    invMap[currentBizId] = currentInventory;
    this.set(STORAGE_KEYS.INVENTORY_MAP, invMap, false);

    updatedSSIs.forEach((ssi) => {
      this.saveToFirestore(FIRESTORE_COLLECTIONS.SHIFT_STOCK_ITEMS, ssi.id, ssi);
    });
    updatedInvs.forEach((inv) => {
      const invId = inv.id || `inv-${currentBizId}-${inv.productId}`;
      this.saveToFirestore(FIRESTORE_COLLECTIONS.INVENTORY, invId, { ...inv, id: invId, businessId: currentBizId });
    });

    this.enqueueOfflineAction('bulkUpdateShiftClosingStock', { shiftId, updates });
    this.notify();
  }

  public batchUpdateShiftStockItems(
    shiftId: string,
    updates: Record<string, { opening?: number; added?: number; closing?: number }>
  ) {
    const allSSIs = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
    const products = this.getProducts();
    const currentInventory = this.getInventory();
    const shift = this.getShiftById(shiftId);
    const additions = this.get<StockAdditionRecord[]>(STORAGE_KEYS.STOCK_ADDITIONS, []);

    Object.entries(updates).forEach(([productId, vals]) => {
      const product = products.find((p) => p.id === productId);
      if (!product) return;

      let ssi = allSSIs.find((item) => item.shiftId === shiftId && item.productId === productId);
      const inv = currentInventory.find((i) => i.productId === productId);
      const defaultOpen = inv ? Number(inv.quantityOnHand || 0) : 0;

      if (!ssi) {
        const openVal = vals.opening !== undefined ? vals.opening : defaultOpen;
        ssi = this.buildShiftStockItem(shiftId, product, openVal, {
          additions: vals.added !== undefined ? vals.added : 0,
          closingPhysicalCount: vals.closing,
        });
        allSSIs.push(ssi);
      } else {
        if (vals.opening !== undefined) {
          ssi.openingPhysicalCount = Math.max(0, vals.opening);
          ssi.openingSystemCount = ssi.openingPhysicalCount;
        }
        if (vals.added !== undefined) ssi.additions = Number(vals.added);
        if (vals.closing !== undefined) ssi.closingPhysicalCount = Math.max(0, vals.closing);
      }

      const available = Number(ssi.openingPhysicalCount || 0) + Number(ssi.additions || 0) + Number(ssi.transfersIn || 0) - Number(ssi.transfersOut || 0) - Number(ssi.damages || 0) + Number(ssi.ownerAdjustments || 0);
      if (ssi.closingPhysicalCount !== undefined) {
        ssi.recordedSales = Math.round(Math.max(0, available - ssi.closingPhysicalCount) * 100) / 100;
      }

      if (inv) {
        inv.quantityOnHand = ssi.closingPhysicalCount !== undefined ? ssi.closingPhysicalCount : available;
        inv.updatedAt = new Date().toISOString();
      }

      if (vals.added !== undefined) {
        const recIdx = additions.findIndex((a) => a.shiftId === shiftId && a.productId === productId);
        if (vals.added !== 0) {
          const isReduction = vals.added < 0;
          if (recIdx !== -1) {
            additions[recIdx].quantity = vals.added;
            additions[recIdx].adjustmentType = isReduction ? 'REDUCE' : 'ADD';
            additions[recIdx].timestamp = new Date().toISOString();
          } else {
            const rec: StockAdditionRecord = {
              id: `add-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
              shiftId,
              shiftNumber: shift ? shift.shiftNumber : 'ACTIVE',
              productId,
              productName: product.name,
              quantity: vals.added,
              adjustmentType: isReduction ? 'REDUCE' : 'ADD',
              workerName: shift ? shift.workerName : 'Attendant',
              timestamp: new Date().toISOString(),
              status: 'SAVED_LOCKED',
              isImmutable: true,
              savedAt: new Date().toISOString(),
              savedBy: shift ? shift.workerName : 'Attendant',
            };
            additions.unshift(rec);
          }
        } else if (vals.added === 0 && recIdx !== -1) {
          additions.splice(recIdx, 1);
        }
      }
    });

    this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, allSSIs);
    this.saveCurrentInventory(currentInventory);
    this.set(STORAGE_KEYS.STOCK_ADDITIONS, additions);
    this.enqueueOfflineAction('batchUpdateShiftStockItems', { shiftId, updates });
    this.notify();
    this.triggerCloudSync();
  }

  // --- Shift Operations ---
  public openShift(params: {
    workerId: string;
    workerName: string;
    openingCoinsFloat: number;
    openingCashFloat: number;
    openingMpesaBalance: number;
    physicalCounts: Record<string, number>;
    measuredCounts?: Record<string, { units: number; remainderKes: number }>;
    kegCounts?: Record<string, { activeTankGrossKg: number; pendingTanks: number; pendingTankList?: PendingKegTank[] }>;
    inconsistencyNote?: string;
  }): Shift {
    this.queueOfflineOperation('openShift', params);

    const products = this.getProducts();
    const currentInventory = this.getInventory();

    const shiftId = `shift-${Date.now()}`;
    const shiftNumber = `SH-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${Math.floor(
      100 + Math.random() * 900
    )}`;

    let hasOpeningInconsistency = false;
    let handoverMismatchCount = 0;
    const shiftStockItems: ShiftStockItem[] = [];
    const stockMovements: StockMovement[] = [];
    const lastClosedShift = this.getLastClosedShift();
    const prevAttendant = lastClosedShift ? lastClosedShift.workerName : 'Previous Attendant';
    const discrepancies = this.get<Discrepancy[]>(STORAGE_KEYS.DISCREPANCIES, []);
    const currentBizId = this.getCurrentBusinessId();
    const openingInventorySnapshot: NonNullable<Shift['openingInventorySnapshot']> = {};
    currentInventory.forEach((inv) => {
      openingInventorySnapshot[inv.productId] = {
        quantityOnHand: Number(inv.quantityOnHand) || 0,
        ...(inv.unitsOnHand !== undefined ? { unitsOnHand: inv.unitsOnHand } : {}),
        ...(inv.valueRemainder !== undefined ? { valueRemainder: inv.valueRemainder } : {}),
        ...(inv.activeTankGrossKg !== undefined ? { activeTankGrossKg: inv.activeTankGrossKg } : {}),
        ...(inv.activeTankFullKg !== undefined ? { activeTankFullKg: inv.activeTankFullKg } : {}),
        ...(inv.activeTankEmptyKg !== undefined ? { activeTankEmptyKg: inv.activeTankEmptyKg } : {}),
        ...(inv.activeTankSellingPrice !== undefined ? { activeTankSellingPrice: inv.activeTankSellingPrice } : {}),
        ...(inv.activeTankBuyingPrice !== undefined ? { activeTankBuyingPrice: inv.activeTankBuyingPrice } : {}),
        ...(inv.pendingTanks !== undefined ? { pendingTanks: inv.pendingTanks } : {}),
        ...(inv.pendingTankList !== undefined ? { pendingTankList: inv.pendingTankList } : {}),
      };
    });

    products.forEach((product) => {
      const inv = currentInventory.find((i) => i.productId === product.id);
      const isMakali = isUnitPlusCashProduct(product);
      const isKeg = isKegProduct(product);
      const makaliPrice = getMakaliUnitPrice(product);
      const systemCount = inv ? inv.quantityOnHand : 0;
      const sysKeg = isKeg ? resolveInventoryKeg(inv, product) : null;
      const explicitKeg = isKeg ? params.kegCounts?.[product.id] : undefined;
      const physKeg = isKeg
        ? (explicitKeg
            ? (() => {
                const list = Array.isArray(explicitKeg.pendingTankList)
                  ? explicitKeg.pendingTankList.map((t) => normalizePendingTank(t, product, params.workerName))
                  : getPendingTankList({ pendingTanks: explicitKeg.pendingTanks }, product);
                return {
                  activeTankGrossKg: clampKegGrossKg(explicitKeg.activeTankGrossKg, product, inv),
                  pendingTanks: list.length,
                  pendingTankList: list,
                };
              })()
            : {
                activeTankGrossKg: sysKeg!.activeTankGrossKg,
                pendingTanks: sysKeg!.pendingTanks,
                pendingTankList: sysKeg!.pendingTankList,
              })
        : null;
      const sysMakali = isMakali
        ? (inv && (inv.unitsOnHand !== undefined || inv.valueRemainder !== undefined)
            ? normalizeMakali(inv.unitsOnHand ?? 0, inv.valueRemainder ?? 0, makaliPrice)
            : decimalToMakali(systemCount, makaliPrice))
        : null;
      const explicitMeasured = isMakali ? params.measuredCounts?.[product.id] : undefined;
      const physMakali = isMakali
        ? (explicitMeasured
            ? normalizeMakali(explicitMeasured.units, explicitMeasured.remainderKes, makaliPrice)
            : params.physicalCounts[product.id] !== undefined
            ? decimalToMakali(params.physicalCounts[product.id], makaliPrice)
            : sysMakali!)
        : null;

      const physicalCount = isKeg
        ? kegToCompatCount(physKeg!.activeTankGrossKg, physKeg!.pendingTankList, product, inv)
        : isMakali
        ? makaliToCompatNumber(physMakali!.totalKes, makaliPrice)
        : (params.physicalCounts[product.id] !== undefined
            ? params.physicalCounts[product.id]
            : systemCount);

      const physKegPendingNet = physKeg
        ? physKeg.pendingTankList.reduce((sum, t) => sum + t.netWeightKg, 0)
        : 0;
      const diff = isKeg
        ? (getKegNetKg(physKeg!.activeTankGrossKg, product, inv) + physKegPendingNet) -
          (sysKeg!.netKg + sysKeg!.pendingNetKg)
        : isMakali
        ? (physMakali!.totalKes - sysMakali!.totalKes)
        : (physicalCount - systemCount);
      if (diff !== 0) {
        hasOpeningInconsistency = true;
        handoverMismatchCount += 1;

        const nowIso = new Date().toISOString();
        if (diff < 0) {
          // Shortage: previous attendant held accountable
          const moneyVal = isMakali
            ? Math.abs(diff)
            : Math.round(Math.abs(diff) * product.sellingPrice * 100) / 100;
          const shortageQty = isMakali
            ? Math.round((Math.abs(diff) / Math.max(1, makaliPrice)) * 100) / 100
            : Math.abs(diff);
          const shortageLabel = isMakali
            ? `${formatMakali(kesToMakali(Math.abs(diff), makaliPrice).units, kesToMakali(Math.abs(diff), makaliPrice).remainderKes, makaliPrice, product)} (KES ${moneyVal.toLocaleString()})`
            : `${shortageQty} bottle(s)`;
          discrepancies.unshift({
            id: `disc-${Date.now()}-${product.id}`,
            businessId: currentBizId,
            shiftId,
            shiftNumber,
            workerName: params.workerName,
            responsibleWorkerName: prevAttendant,
            previousShiftId: lastClosedShift?.id,
            type: 'STOCK_SHORTAGE',
            itemId: product.id,
            itemName: product.name,
            expected: isMakali ? sysMakali!.totalKes : systemCount,
            actual: isMakali ? physMakali!.totalKes : physicalCount,
            variance: isMakali ? diff : diff,
            monetaryValue: moneyVal,
            severity: moneyVal >= product.sellingPrice * 3 ? 'HIGH' : 'MEDIUM',
            status: 'FLAGGED',
            ownerNotes: `Opening handover shortage: ${shortageLabel} fewer than expected left by ${prevAttendant}. Reported by incoming attendant ${params.workerName}.`,
            timestamp: nowIso,
            updatedAt: nowIso,
          });
        } else {
          // Surplus: previous attendant credited to balance the scale!
          const moneyVal = isMakali
            ? diff
            : Math.round(diff * product.sellingPrice * 100) / 100;
          const surplusLabel = isMakali
            ? `${formatMakali(kesToMakali(diff, makaliPrice).units, kesToMakali(diff, makaliPrice).remainderKes, makaliPrice, product)} (KES ${moneyVal.toLocaleString()})`
            : `${diff} extra bottle(s)`;
          discrepancies.unshift({
            id: `disc-${Date.now()}-${product.id}`,
            businessId: currentBizId,
            shiftId,
            shiftNumber,
            workerName: params.workerName,
            responsibleWorkerName: prevAttendant,
            previousShiftId: lastClosedShift?.id,
            type: 'STOCK_OVERAGE',
            itemId: product.id,
            itemName: product.name,
            expected: isMakali ? sysMakali!.totalKes : systemCount,
            actual: isMakali ? physMakali!.totalKes : physicalCount,
            variance: diff,
            monetaryValue: moneyVal,
            severity: 'LOW',
            status: 'RESOLVED',
            ownerNotes: `Opening handover surplus: +${surplusLabel} found on shelf left by ${prevAttendant}. Credited to previous attendant to balance their scale fairly.`,
            timestamp: nowIso,
            updatedAt: nowIso,
          });
        }
      }

      const item: ShiftStockItem = {
        id: `ssi-${shiftId}-${product.id}`,
        shiftId,
        businessId: currentBizId,
        productId: product.id,
        productName: product.name,
        unit: product.unit,
        sellingPrice: product.sellingPrice,
        buyingPrice: product.buyingPrice,
        openingSystemCount: systemCount,
        openingPhysicalCount: physicalCount,
        ...(isMakali
          ? {
              openingUnits: physMakali!.units,
              openingValueRemainder: physMakali!.remainderKes,
            }
          : {}),
        ...(isKeg
          ? {
              openingTankGrossKg: physKeg!.activeTankGrossKg,
              openingPendingTanks: physKeg!.pendingTanks,
              openingPendingTankList: physKeg!.pendingTankList,
              ...(inv?.activeTankFullKg !== undefined ? { activeTankFullKg: inv.activeTankFullKg } : {}),
              ...(inv?.activeTankEmptyKg !== undefined ? { activeTankEmptyKg: inv.activeTankEmptyKg } : {}),
              ...(inv?.activeTankSellingPrice !== undefined ? { activeTankSellingPrice: inv.activeTankSellingPrice } : {}),
              ...(inv?.activeTankBuyingPrice !== undefined ? { activeTankBuyingPrice: inv.activeTankBuyingPrice } : {}),
              closingGrossWeightKg: physKeg!.activeTankGrossKg,
              pendingTanks: physKeg!.pendingTanks,
              pendingTankList: physKeg!.pendingTankList,
              tanksSwitchedCount: 0,
              tanksFinishedSoldKg: 0,
              tanksFinishedRevenue: 0,
              tanksFinishedCogs: 0,
            }
          : {}),
        openingVerified: true,
        additions: 0,
        recordedSales: 0,
        transfersIn: 0,
        transfersOut: 0,
        damages: 0,
      };
      shiftStockItems.push(item);

      stockMovements.push({
        id: `mov-${Date.now()}-${product.id}`,
        shiftId,
        businessId: currentBizId,
        productId: product.id,
        productName: product.name,
        type: 'OPENING_COUNT',
        quantity: physicalCount,
        unitPrice: product.sellingPrice,
        timestamp: new Date().toISOString(),
        note: isKeg
          ? `Opening keg: ${physKeg!.activeTankGrossKg}kg · Pending: ${physKeg!.pendingTanks} by ${params.workerName}`
          : isMakali
          ? `Opening count verified: ${formatMakali(physMakali!.units, physMakali!.remainderKes, makaliPrice, product)} (KES ${physMakali!.totalKes.toLocaleString()}) by ${params.workerName}`
          : `Opening physical count verified by ${params.workerName}`,
      });
    });

    // Update actual inventory to reflect opening physical reality
    shiftStockItems.forEach((ssi) => {
      const existing = currentInventory.find((i) => i.productId === ssi.productId);
      const isMakali = ssi.openingUnits !== undefined || ssi.openingValueRemainder !== undefined;
      const isKeg = ssi.openingTankGrossKg !== undefined;
      if (existing) {
        existing.quantityOnHand = ssi.openingPhysicalCount;
        if (isMakali) {
          existing.unitsOnHand = ssi.openingUnits;
          existing.valueRemainder = ssi.openingValueRemainder;
        }
        if (isKeg) {
          existing.activeTankGrossKg = ssi.openingTankGrossKg;
          existing.pendingTanks = ssi.openingPendingTanks ?? 0;
          existing.pendingTankList = ssi.openingPendingTankList || [];
          if (ssi.activeTankFullKg !== undefined) existing.activeTankFullKg = ssi.activeTankFullKg;
          if (ssi.activeTankEmptyKg !== undefined) existing.activeTankEmptyKg = ssi.activeTankEmptyKg;
          if (ssi.activeTankSellingPrice !== undefined) existing.activeTankSellingPrice = ssi.activeTankSellingPrice;
          if (ssi.activeTankBuyingPrice !== undefined) existing.activeTankBuyingPrice = ssi.activeTankBuyingPrice;
        }
        existing.updatedAt = new Date().toISOString();
      } else {
        currentInventory.push({
          id: `inv-${Date.now()}-${ssi.productId}`,
          productId: ssi.productId,
          quantityOnHand: ssi.openingPhysicalCount,
          ...(isMakali
            ? {
                unitsOnHand: ssi.openingUnits,
                valueRemainder: ssi.openingValueRemainder,
              }
            : {}),
          ...(isKeg
            ? {
                activeTankGrossKg: ssi.openingTankGrossKg,
                pendingTanks: ssi.openingPendingTanks ?? 0,
                pendingTankList: ssi.openingPendingTankList || [],
                ...(ssi.activeTankFullKg !== undefined ? { activeTankFullKg: ssi.activeTankFullKg } : {}),
                ...(ssi.activeTankEmptyKg !== undefined ? { activeTankEmptyKg: ssi.activeTankEmptyKg } : {}),
                ...(ssi.activeTankSellingPrice !== undefined ? { activeTankSellingPrice: ssi.activeTankSellingPrice } : {}),
                ...(ssi.activeTankBuyingPrice !== undefined ? { activeTankBuyingPrice: ssi.activeTankBuyingPrice } : {}),
              }
            : {}),
          updatedAt: new Date().toISOString(),
        });
      }
    });
    this.saveCurrentInventory(currentInventory);

    if (hasOpeningInconsistency) {
      this.set(STORAGE_KEYS.DISCREPANCIES, discrepancies);
    }

    const nowIso = new Date().toISOString();
    shiftStockItems.forEach((ssi) => {
      (ssi as any).updatedAt = nowIso;
      this.recordLocalModification(ssi.id);
      this.saveToFirestore(FIRESTORE_COLLECTIONS.SHIFT_STOCK_ITEMS, ssi.id, ssi);
    });

    // Save shift stock items (strictly deduplicated)
    const existingSSIs = this.getAllShiftStockItems().filter((s) => s.shiftId !== shiftId);
    this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, [...shiftStockItems, ...existingSSIs]);

    // Save movements
    const existingMovs = this.get<StockMovement[]>(STORAGE_KEYS.STOCK_MOVEMENTS, []);
    this.set(STORAGE_KEYS.STOCK_MOVEMENTS, [...stockMovements, ...existingMovs]);

    const bizId = this.getCurrentBusinessId();
    const newShift: Shift = {
      id: shiftId,
      shiftNumber,
      workerId: params.workerId,
      workerName: params.workerName,
      status: 'ACTIVE',
      openedAt: nowIso,
      updatedAt: nowIso,
      openingCoinsFloat: Number(params.openingCoinsFloat) || 0,
      openingCashFloat: Number(params.openingCashFloat) || 0,
      openingMpesaBalance: Number(params.openingMpesaBalance) || 0,
      recordedSalesCount: 0,
      openingInconsistencyNote: params.inconsistencyNote,
      previousShiftId: lastClosedShift?.id,
      previousWorkerName: lastClosedShift?.workerName,
      handoverMismatchCount,
      isDraft: true,
      openingInventorySnapshot,
    };

    this.recordLocalModification(shiftId);
    const shiftsMap = this.get<Record<string, Shift[]>>(STORAGE_KEYS.SHIFTS_MAP, {});
    const shifts = shiftsMap[bizId] || [];
    // Supersede any older dangling active drafts so they can never resurface after this shift closes
    shifts.forEach((s) => {
      if (s.status === 'ACTIVE' || s.status === 'OPENING_VERIFICATION') {
        s.status = 'DISCARDED';
        s.isDraft = false;
        delete s.openingInventorySnapshot;
        s.updatedAt = nowIso;
        this.recordLocalModification(s.id);
        this.saveToFirestore(FIRESTORE_COLLECTIONS.SHIFTS, s.id, { ...s, businessId: bizId });
      }
    });
    shifts.unshift(newShift);
    shiftsMap[bizId] = shifts;
    this.set(STORAGE_KEYS.SHIFTS_MAP, shiftsMap);
    this.saveToFirestore(FIRESTORE_COLLECTIONS.SHIFTS, shiftId, { ...newShift, businessId: bizId });

    this.addEvent({
      type: 'SHIFT_OPENED',
      title: hasOpeningInconsistency ? 'Shift Opened (Handover Discrepancy/Surplus)' : 'Shift Opened',
      description: `${params.workerName} opened shift. Cash Float: KES ${params.openingCashFloat.toLocaleString()}, M-Pesa Entry: KES ${params.openingMpesaBalance.toLocaleString()}${
        params.inconsistencyNote ? ` · Handover Note: ${params.inconsistencyNote}` : ''
      }`,
      actorName: params.workerName,
      severity: hasOpeningInconsistency ? 'WARNING' : 'SUCCESS',
      amount: params.openingMpesaBalance,
      currency: 'KES',
    });

    this.notify();
    this.triggerCloudSync();
    return newShift;
  }

  public updateShiftOpeningFloats(
    shiftId: string,
    params: {
      openingCoinsFloat: number;
      openingCashFloat: number;
      openingMpesaBalance: number;
    }
  ): Shift | null {
    const bizId = this.getCurrentBusinessId();
    const shiftsMap = this.get<Record<string, Shift[]>>(STORAGE_KEYS.SHIFTS_MAP, {});
    const list = shiftsMap[bizId] || [];
    const shift = list.find((s) => s.id === shiftId);
    if (!shift) return null;

    shift.openingCoinsFloat = Number(params.openingCoinsFloat) || 0;
    shift.openingCashFloat = Number(params.openingCashFloat) || 0;
    shift.openingMpesaBalance = Number(params.openingMpesaBalance) || 0;
    shift.updatedAt = new Date().toISOString();

    shiftsMap[bizId] = list;
    this.set(STORAGE_KEYS.SHIFTS_MAP, shiftsMap);
    this.notify();
    this.triggerCloudSync();
    return shift;
  }

  public recordStockAdjustment(params: {
    shiftId: string;
    productId: string;
    quantity?: number;
    units?: number;
    valueRemainder?: number;
    type?: 'ADD' | 'REDUCE';
    reason?: string;
    workerName?: string;
    source?: string;
    note?: string;
  }): StockAdditionRecord {
    const shift = this.getShiftById(params.shiftId);
    if (!shift) throw new Error('Shift not found.');
    const product = this.getProducts().find((p) => p.id === params.productId);
    if (!product) throw new Error('Product not found.');

    const isMakali = isUnitPlusCashProduct(product);
    const makaliPrice = getMakaliUnitPrice(product);
    const hasMakaliFields =
      isMakali && (params.units !== undefined || params.valueRemainder !== undefined);

    const signedFallbackQty = Number(params.quantity ?? 0);
    const isReduce =
      params.type === 'REDUCE' ||
      (!hasMakaliFields && signedFallbackQty < 0) ||
      (hasMakaliFields && (Number(params.units ?? 0) < 0 || Number(params.valueRemainder ?? 0) < 0));

    let rawQty = Math.abs(signedFallbackQty);
    let makaliDelta: { units: number; remainderKes: number; totalKes: number } | null = null;
    if (isMakali) {
      if (hasMakaliFields) {
        const u = Math.max(0, Math.floor(Math.abs(Number(params.units ?? 0) || 0)));
        const rem = Math.max(0, Math.round(Math.abs(Number(params.valueRemainder ?? 0) || 0)));
        makaliDelta = normalizeMakali(u, rem, makaliPrice);
        if (makaliDelta.totalKes <= 0) {
          throw new Error('Enter units or KES value greater than 0.');
        }
        rawQty = makaliToCompatNumber(makaliDelta.totalKes, makaliPrice);
      } else {
        if (rawQty <= 0) throw new Error('Quantity must be greater than 0.');
        makaliDelta = decimalToMakali(rawQty, makaliPrice);
      }
    } else if (rawQty <= 0) {
      throw new Error('Quantity must be greater than 0.');
    }

    const effectiveQty = isReduce ? -rawQty : rawQty;
    const effectiveDeltaKes = makaliDelta
      ? isReduce
        ? -makaliDelta.totalKes
        : makaliDelta.totalKes
      : 0;

    // Verify reduction does not make counter stock negative
    const allSSIs = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
    let ssi = allSSIs.find(
      (item) => item.shiftId === params.shiftId && item.productId === params.productId
    );
    const currentInventory = this.getInventory();
    const invItem = currentInventory.find((i) => i.productId === params.productId);
    const openingCount = invItem ? Number(invItem.quantityOnHand || 0) : 0;

    if (!ssi) {
      ssi = this.buildShiftStockItem(params.shiftId, product, openingCount);
      allSSIs.push(ssi);
    }

    if (isMakali && makaliDelta) {
      const availM = resolveAvailableMakali(ssi, product);
      if (isReduce && makaliDelta.totalKes > availM.totalKes) {
        throw new Error(
          `Cannot subtract ${formatMakali(makaliDelta.units, makaliDelta.remainderKes, makaliPrice, product)}. Only ${formatMakali(availM.units, availM.remainderKes, makaliPrice, product)} available.`
        );
      }
    } else {
      const currentCounterStock =
        Number(ssi.openingPhysicalCount || 0) +
        Number(ssi.additions || 0) +
        Number(ssi.transfersIn || 0) -
        Number(ssi.transfersOut || 0) -
        Number(ssi.damages || 0) +
        Number(ssi.ownerAdjustments || 0);

      if (isReduce && rawQty > currentCounterStock) {
        throw new Error(`Cannot reduce ${rawQty} ${product.unit.toLowerCase()}s. Current counter stock is only ${currentCounterStock}.`);
      }
    }

    const nowIso = new Date().toISOString();

    // Apply to SSI additions
    (ssi as any).updatedAt = nowIso;
    ssi.additions = (ssi.additions || 0) + effectiveQty;
    if (ssi.closingPhysicalCount !== undefined && ssi.closingPhysicalCount !== null) {
      if (isMakali && makaliDelta) {
        const curClose = resolveClosingMakali(ssi, product);
        const nextClose = kesToMakali(
          Math.max(0, curClose.totalKes + effectiveDeltaKes),
          makaliPrice
        );
        ssi.closingUnits = nextClose.units;
        ssi.closingValueRemainder = nextClose.remainderKes;
        ssi.closingPhysicalCount = makaliToCompatNumber(nextClose.totalKes, makaliPrice);
      } else {
        ssi.closingPhysicalCount = Math.max(0, Number(ssi.closingPhysicalCount) + effectiveQty);
      }
    }
    this.recordLocalModification(ssi.id);
    this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, allSSIs);
    this.saveToFirestore(FIRESTORE_COLLECTIONS.SHIFT_STOCK_ITEMS, ssi.id, ssi);

    // Apply to bar inventory
    if (invItem) {
      if (isMakali && makaliDelta) {
        const curInv = invItem.unitsOnHand !== undefined || invItem.valueRemainder !== undefined
          ? normalizeMakali(invItem.unitsOnHand ?? 0, invItem.valueRemainder ?? 0, makaliPrice)
          : decimalToMakali(invItem.quantityOnHand || 0, makaliPrice);
        const nextInv = kesToMakali(
          Math.max(0, curInv.totalKes + effectiveDeltaKes),
          makaliPrice
        );
        invItem.unitsOnHand = nextInv.units;
        invItem.valueRemainder = nextInv.remainderKes;
        invItem.quantityOnHand = makaliToCompatNumber(nextInv.totalKes, makaliPrice);
      } else {
        invItem.quantityOnHand = Math.max(0, invItem.quantityOnHand + effectiveQty);
      }
      invItem.updatedAt = nowIso;
      this.saveCurrentInventory(currentInventory);
    }

    const adjDisplayLabel = makaliDelta
      ? formatMakali(makaliDelta.units, makaliDelta.remainderKes, makaliPrice, product)
      : `${rawQty}`;

    // Log movement
    const movements = this.get<StockMovement[]>(STORAGE_KEYS.STOCK_MOVEMENTS, []);
    movements.unshift({
      id: `mov-${Date.now()}`,
      shiftId: params.shiftId,
      productId: params.productId,
      productName: product.name,
      type: isReduce ? 'REDUCTION' : 'ADDITION',
      quantity: effectiveQty,
      unitPrice: product.sellingPrice,
      timestamp: nowIso,
      note: makaliDelta
        ? isReduce
          ? `Reduced stock: -${adjDisplayLabel} (KES ${makaliDelta.totalKes.toLocaleString()}) (${params.reason || 'Returned / Recount'}).`
          : `Restocked stock: +${adjDisplayLabel} (KES ${makaliDelta.totalKes.toLocaleString()}) (${params.source || 'Central Storekeeper'}).`
        : isReduce
        ? `Reduced stock: -${rawQty} units (${params.reason || 'Returned / Recount'}).`
        : `Restocked stock: +${rawQty} units (${params.source || 'Central Storekeeper'}).`,
    });
    this.set(STORAGE_KEYS.STOCK_MOVEMENTS, movements);

    // Create persistent StockAdditionRecord
    const workerName = params.workerName || shift.workerName;
    const additionRecord: StockAdditionRecord = {
      id: `add-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      businessId: this.getCurrentBusinessId(),
      shiftId: params.shiftId,
      shiftNumber: shift.shiftNumber,
      productId: params.productId,
      productName: product.name,
      quantity: effectiveQty,
      ...(makaliDelta
        ? {
            units: makaliDelta.units,
            valueRemainder: makaliDelta.remainderKes,
          }
        : {}),
      adjustmentType: isReduce ? 'REDUCE' : 'ADD',
      reason: params.reason || '',
      workerName,
      timestamp: nowIso,
      updatedAt: nowIso,
      status: 'SAVED_LOCKED',
      savedAt: nowIso,
      savedBy: workerName,
      isImmutable: false,
    };
    const additions = this.get<StockAdditionRecord[]>(STORAGE_KEYS.STOCK_ADDITIONS, []);
    additions.unshift(additionRecord);
    this.recordLocalModification(additionRecord.id);
    this.set(STORAGE_KEYS.STOCK_ADDITIONS, additions);
    this.saveToFirestore(FIRESTORE_COLLECTIONS.STOCK_ADDITIONS, additionRecord.id, additionRecord);

    // Ensure removed from deleted list if present
    const deletedIds = this.get<string[]>(STORAGE_KEYS.DELETED_STOCK_ADDITIONS, []);
    if (deletedIds.includes(additionRecord.id)) {
      this.set(STORAGE_KEYS.DELETED_STOCK_ADDITIONS, deletedIds.filter((id) => id !== additionRecord.id));
    }

    // Report directly to owner in events audit
    this.addEvent({
      type: 'ADDITION_RECORDED',
      title: isReduce ? `Stock Reduced: -${adjDisplayLabel} ${product.name}` : `Stock Restock: +${adjDisplayLabel} ${product.name}`,
      description: isReduce
        ? `${workerName} reduced -${adjDisplayLabel} ${product.name} (${params.reason || 'Returned to store'}).`
        : `${workerName} restocked +${adjDisplayLabel} ${product.name}.${params.source ? ` Source: ${params.source}.` : ''}`,
      actorName: workerName,
      severity: isReduce ? 'WARNING' : 'INFO',
    });

    this.notify();
    return additionRecord;
  }

  public recordStockAddition(params: {
    shiftId: string;
    productId: string;
    quantity?: number;
    units?: number;
    valueRemainder?: number;
    workerName?: string;
    source?: string;
    note?: string;
  }): StockAdditionRecord {
    return this.recordStockAdjustment({
      ...params,
      type: 'ADD',
    });
  }

  public getStockAdditions(shiftId?: string): StockAdditionRecord[] {
    const list = this.get<StockAdditionRecord[]>(STORAGE_KEYS.STOCK_ADDITIONS, []);
    const discardedIds = this.getDiscardedShiftIds();
    const scoped = list.filter((a) => !discardedIds.has(a.shiftId));
    if (shiftId) return scoped.filter((a) => a.shiftId === shiftId);
    return scoped;
  }

  public saveAndLockStockAddition(additionId: string, ownerName: string): boolean {
    const additions = this.get<StockAdditionRecord[]>(STORAGE_KEYS.STOCK_ADDITIONS, []);
    const record = additions.find((a) => a.id === additionId);
    if (!record) return false;

    const nowIso = new Date().toISOString();
    record.status = 'SAVED_LOCKED';
    record.isImmutable = true;
    record.savedAt = nowIso;
    record.savedBy = ownerName;
    record.updatedAt = nowIso;
    this.recordLocalModification(record.id);
    this.set(STORAGE_KEYS.STOCK_ADDITIONS, additions);
    this.saveToFirestore(FIRESTORE_COLLECTIONS.STOCK_ADDITIONS, record.id, record);

    this.addEvent({
      type: 'INFO',
      title: `Stock Adjustment Verified & Saved: ${record.quantity > 0 ? `+${record.quantity}` : record.quantity} ${record.productName}`,
      description: `Owner ${ownerName} confirmed and locked stock adjustment. Record is now permanently immutable.`,
      actorName: ownerName,
      severity: 'SUCCESS',
    });

    this.notify();
    return true;
  }

  public markStockAdditionRead(additionId: string, isRead: boolean = true): boolean {
    const additions = this.get<StockAdditionRecord[]>(STORAGE_KEYS.STOCK_ADDITIONS, []);
    const record = additions.find((a) => a.id === additionId);
    if (!record) return false;
    record.isReadByOwner = isRead;
    record.readAt = isRead ? new Date().toISOString() : undefined;
    record.updatedAt = new Date().toISOString();
    this.recordLocalModification(record.id);
    this.set(STORAGE_KEYS.STOCK_ADDITIONS, additions);
    this.saveToFirestore(FIRESTORE_COLLECTIONS.STOCK_ADDITIONS, record.id, record);
    this.notify();
    return true;
  }

  public markAllStockAdditionsRead(): boolean {
    const additions = this.get<StockAdditionRecord[]>(STORAGE_KEYS.STOCK_ADDITIONS, []);
    const nowIso = new Date().toISOString();
    let changed = false;
    additions.forEach((a) => {
      if (!a.isReadByOwner) {
        a.isReadByOwner = true;
        a.readAt = nowIso;
        a.updatedAt = nowIso;
        changed = true;
        this.recordLocalModification(a.id);
        this.saveToFirestore(FIRESTORE_COLLECTIONS.STOCK_ADDITIONS, a.id, a);
      }
    });
    if (changed) {
      this.set(STORAGE_KEYS.STOCK_ADDITIONS, additions);
      this.notify();
    }
    return true;
  }

  public markExpenseRead(expenseId: string, isRead: boolean = true): boolean {
    const expenses = this.get<Expense[]>(STORAGE_KEYS.EXPENSES, []);
    const record = expenses.find((e) => e.id === expenseId);
    if (!record) return false;
    record.isReadByOwner = isRead;
    record.readAt = isRead ? new Date().toISOString() : undefined;
    record.updatedAt = new Date().toISOString();
    this.recordLocalModification(record.id);
    this.set(STORAGE_KEYS.EXPENSES, expenses);
    this.saveToFirestore(FIRESTORE_COLLECTIONS.EXPENSES, record.id, record);
    this.notify();
    return true;
  }

  public markAllExpensesRead(): boolean {
    const expenses = this.get<Expense[]>(STORAGE_KEYS.EXPENSES, []);
    const nowIso = new Date().toISOString();
    let changed = false;
    expenses.forEach((e) => {
      if (!e.isReadByOwner) {
        e.isReadByOwner = true;
        e.readAt = nowIso;
        e.updatedAt = nowIso;
        changed = true;
        this.recordLocalModification(e.id);
        this.saveToFirestore(FIRESTORE_COLLECTIONS.EXPENSES, e.id, e);
      }
    });
    if (changed) {
      this.set(STORAGE_KEYS.EXPENSES, expenses);
      this.notify();
    }
    return true;
  }

  public deleteStockAddition(additionId: string, force = true): boolean {
    const additions = this.get<StockAdditionRecord[]>(STORAGE_KEYS.STOCK_ADDITIONS, []);
    const record = additions.find((a) => a.id === additionId);
    if (!record) return false;

    // Check immutability only if force is explicitly false
    if (!force && record.isImmutable && record.status === 'SAVED_LOCKED') {
      throw new Error('This stock adjustment has been verified and saved by the owner. It is immutable to deletion.');
    }

    // Revert bar inventory
    const product = this.getProducts().find((p) => p.id === record.productId);
    const isMakali = isUnitPlusCashProduct(product);
    const makaliPrice = getMakaliUnitPrice(product);
    const recordDeltaKes = isMakali
      ? ((record.quantity < 0 || record.adjustmentType === 'REDUCE' ? -1 : 1) *
          (record.units !== undefined || record.valueRemainder !== undefined
            ? normalizeMakali(Math.abs(record.units ?? 0), Math.abs(record.valueRemainder ?? 0), makaliPrice).totalKes
            : decimalToMakali(Math.abs(record.quantity || 0), makaliPrice).totalKes))
      : 0;

    const currentInventory = this.getInventory();
    const inv = currentInventory.find((i) => i.productId === record.productId);
    if (inv) {
      if (isMakali) {
        const curInv = inv.unitsOnHand !== undefined || inv.valueRemainder !== undefined
          ? normalizeMakali(inv.unitsOnHand ?? 0, inv.valueRemainder ?? 0, makaliPrice)
          : decimalToMakali(inv.quantityOnHand || 0, makaliPrice);
        const nextInv = kesToMakali(Math.max(0, curInv.totalKes - recordDeltaKes), makaliPrice);
        inv.unitsOnHand = nextInv.units;
        inv.valueRemainder = nextInv.remainderKes;
        inv.quantityOnHand = makaliToCompatNumber(nextInv.totalKes, makaliPrice);
      } else {
        inv.quantityOnHand = Math.max(0, inv.quantityOnHand - record.quantity);
      }
      inv.updatedAt = new Date().toISOString();
      this.saveCurrentInventory(currentInventory);
    }

    // Remove from additions
    const remaining = additions.filter((a) => a.id !== additionId);
    this.set(STORAGE_KEYS.STOCK_ADDITIONS, remaining);

    // Revert SSI additions with exact sum of remaining additions for this shift and product
    const allSSIs = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
    const ssi = allSSIs.find((item) => item.shiftId === record.shiftId && item.productId === record.productId);
    if (ssi) {
      const newTotalAdded = remaining
        .filter((a) => a.shiftId === record.shiftId && a.productId === record.productId)
        .reduce((sum, a) => sum + Number(a.quantity || 0), 0);
      ssi.additions = newTotalAdded;
      if (isMakali && ssi.closingPhysicalCount !== undefined) {
        const curClose = resolveClosingMakali(ssi, product);
        const nextClose = kesToMakali(Math.max(0, curClose.totalKes - recordDeltaKes), makaliPrice);
        ssi.closingUnits = nextClose.units;
        ssi.closingValueRemainder = nextClose.remainderKes;
        ssi.closingPhysicalCount = makaliToCompatNumber(nextClose.totalKes, makaliPrice);
      } else {
        const available = Number(ssi.openingPhysicalCount || 0) + Number(ssi.additions || 0) + Number(ssi.transfersIn || 0) - Number(ssi.transfersOut || 0) - Number(ssi.damages || 0) + Number(ssi.ownerAdjustments || 0);
        if (ssi.closingPhysicalCount !== undefined) {
          ssi.recordedSales = Math.round(Math.max(0, available - ssi.closingPhysicalCount) * 100) / 100;
        }
      }
      (ssi as any).updatedAt = new Date().toISOString();
      this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, allSSIs);
      this.saveToFirestore(FIRESTORE_COLLECTIONS.SHIFT_STOCK_ITEMS, ssi.id, ssi);
    }

    // Track in deleted list so cloud sync never resurrects it
    const deletedIds = this.get<string[]>(STORAGE_KEYS.DELETED_STOCK_ADDITIONS, []);
    if (!deletedIds.includes(additionId)) {
      deletedIds.push(additionId);
      this.set(STORAGE_KEYS.DELETED_STOCK_ADDITIONS, deletedIds);
    }

    // Delete doc in Firestore
    if (typeof window !== 'undefined' && db) {
      void this.deleteFromFirestore(FIRESTORE_COLLECTIONS.STOCK_ADDITIONS, additionId);
    }

    const isReduction = record.quantity < 0 || record.adjustmentType === 'REDUCE';
    const revertLabel = isMakali
      ? formatMakaliDelta(record.quantity, makaliPrice, record.units, record.valueRemainder, product)
      : `${isReduction ? '-' : '+'}${Math.abs(record.quantity)}`;
    this.addEvent({
      type: 'INFO',
      title: isReduction
        ? `Stock Reduction Removed: ${revertLabel} ${record.productName}`
        : `Stock Addition Removed: ${revertLabel} ${record.productName}`,
      description: `Stock event was removed. Counter stock updated.`,
      actorName: 'Counter Attendant',
      severity: 'INFO',
    });

    this.notify();
    this.triggerCloudSync();
    return true;
  }

  public updateStockAddition(
    additionId: string,
    updates: { quantity?: number; units?: number; valueRemainder?: number; reason?: string }
  ): boolean {
    const additions = this.get<StockAdditionRecord[]>(STORAGE_KEYS.STOCK_ADDITIONS, []);
    const record = additions.find((a) => a.id === additionId);
    if (!record) return false;

    const product = this.getProducts().find((p) => p.id === record.productId);
    const isMakali = isUnitPlusCashProduct(product);
    const makaliPrice = getMakaliUnitPrice(product);
    const oldQty = Number(record.quantity || 0);
    const oldDeltaKes = isMakali
      ? ((oldQty < 0 || record.adjustmentType === 'REDUCE' ? -1 : 1) *
          (record.units !== undefined || record.valueRemainder !== undefined
            ? normalizeMakali(Math.abs(record.units ?? 0), Math.abs(record.valueRemainder ?? 0), makaliPrice).totalKes
            : decimalToMakali(Math.abs(oldQty), makaliPrice).totalKes))
      : 0;

    let newQty = Number(updates.quantity ?? oldQty);
    let newDeltaKes = oldDeltaKes;
    if (isMakali) {
      if (updates.units !== undefined || updates.valueRemainder !== undefined) {
        const isReduceUpdate =
          updates.quantity !== undefined
            ? Number(updates.quantity) < 0
            : oldQty < 0 || record.adjustmentType === 'REDUCE';
        const norm = normalizeMakali(
          Math.max(0, Math.floor(Math.abs(Number(updates.units ?? 0) || 0))),
          Math.max(0, Math.round(Math.abs(Number(updates.valueRemainder ?? 0) || 0))),
          makaliPrice
        );
        if (norm.totalKes <= 0) return false;
        newDeltaKes = isReduceUpdate ? -norm.totalKes : norm.totalKes;
        newQty = isReduceUpdate
          ? -makaliToCompatNumber(norm.totalKes, makaliPrice)
          : makaliToCompatNumber(norm.totalKes, makaliPrice);
        record.units = norm.units;
        record.valueRemainder = norm.remainderKes;
      } else {
        const norm = decimalToMakali(Math.abs(newQty), makaliPrice);
        newDeltaKes = newQty < 0 ? -norm.totalKes : norm.totalKes;
        record.units = norm.units;
        record.valueRemainder = norm.remainderKes;
      }
    }

    const diff = newQty - oldQty;
    const diffKes = newDeltaKes - oldDeltaKes;
    const nowIso = new Date().toISOString();

    record.quantity = newQty;
    record.adjustmentType = newQty < 0 ? 'REDUCE' : 'ADD';
    if (updates.reason !== undefined) {
      record.reason = updates.reason;
    }
    record.updatedAt = nowIso;
    this.recordLocalModification(record.id);
    this.set(STORAGE_KEYS.STOCK_ADDITIONS, additions);
    this.saveToFirestore(FIRESTORE_COLLECTIONS.STOCK_ADDITIONS, record.id, record);

    // Adjust inventory
    const currentInventory = this.getInventory();
    const inv = currentInventory.find((i) => i.productId === record.productId);
    if (inv) {
      if (isMakali) {
        const curInv = inv.unitsOnHand !== undefined || inv.valueRemainder !== undefined
          ? normalizeMakali(inv.unitsOnHand ?? 0, inv.valueRemainder ?? 0, makaliPrice)
          : decimalToMakali(inv.quantityOnHand || 0, makaliPrice);
        const nextInv = kesToMakali(Math.max(0, curInv.totalKes + diffKes), makaliPrice);
        inv.unitsOnHand = nextInv.units;
        inv.valueRemainder = nextInv.remainderKes;
        inv.quantityOnHand = makaliToCompatNumber(nextInv.totalKes, makaliPrice);
      } else {
        inv.quantityOnHand = Math.max(0, inv.quantityOnHand + diff);
      }
      inv.updatedAt = nowIso;
      this.saveCurrentInventory(currentInventory);
    }

    // Adjust SSI additions with exact sum of all additions for this shift and product
    const allSSIs = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
    const ssi = allSSIs.find((item) => item.shiftId === record.shiftId && item.productId === record.productId);
    if (ssi) {
      const newTotalAdded = additions
        .filter((a) => a.shiftId === record.shiftId && a.productId === record.productId)
        .reduce((sum, a) => sum + Number(a.quantity || 0), 0);
      ssi.additions = newTotalAdded;
      if (isMakali && ssi.closingPhysicalCount !== undefined) {
        const curClose = resolveClosingMakali(ssi, product);
        const nextClose = kesToMakali(Math.max(0, curClose.totalKes + diffKes), makaliPrice);
        ssi.closingUnits = nextClose.units;
        ssi.closingValueRemainder = nextClose.remainderKes;
        ssi.closingPhysicalCount = makaliToCompatNumber(nextClose.totalKes, makaliPrice);
      } else {
        const available = Number(ssi.openingPhysicalCount || 0) + Number(ssi.additions || 0) + Number(ssi.transfersIn || 0) - Number(ssi.transfersOut || 0) - Number(ssi.damages || 0) + Number(ssi.ownerAdjustments || 0);
        if (ssi.closingPhysicalCount !== undefined) {
          ssi.recordedSales = Math.round(Math.max(0, available - ssi.closingPhysicalCount) * 100) / 100;
        }
      }
      (ssi as any).updatedAt = nowIso;
      this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, allSSIs);
      this.saveToFirestore(FIRESTORE_COLLECTIONS.SHIFT_STOCK_ITEMS, ssi.id, ssi);
    }

    this.notify();
    this.triggerCloudSync();
    return true;
  }

  public recordExpense(params: {
    shiftId: string;
    category?: ExpenseCategory;
    amount: number;
    paymentMethod?: 'CASH' | 'MPESA';
    description: string;
    receiptRef?: string;
  }): Expense {
    this.queueOfflineOperation('recordExpense', params);

    const shift = this.getShiftById(params.shiftId);
    if (!shift) throw new Error('Shift not found.');

    const category = params.category || 'OTHER';
    const paymentMethod = params.paymentMethod || 'CASH';

    const nowIso = new Date().toISOString();
    const expense: Expense = {
      id: `exp-${Date.now()}`,
      businessId: this.getCurrentBusinessId(),
      shiftId: params.shiftId,
      category,
      amount: Number(params.amount) || 0,
      paymentMethod,
      description: params.description,
      receiptRef: params.receiptRef,
      timestamp: nowIso,
      updatedAt: nowIso,
      isReadByOwner: false,
    };

    const expenses = this.get<Expense[]>(STORAGE_KEYS.EXPENSES, []);
    expenses.unshift(expense);
    this.recordLocalModification(expense.id);
    this.set(STORAGE_KEYS.EXPENSES, expenses);
    this.saveToFirestore(FIRESTORE_COLLECTIONS.EXPENSES, expense.id, expense);

    this.addEvent({
      type: 'EXPENSE_LOGGED',
      title: `Expense: KES ${expense.amount.toLocaleString()} - ${params.description}`,
      description: `${params.description} (KES ${expense.amount.toLocaleString()})`,
      actorName: shift.workerName,
      severity: 'INFO',
      amount: expense.amount,
      currency: 'KES',
    });

    this.notify();
    return expense;
  }

  public recordLoan(params: { name: string; amount: number; note?: string }): Loan {
    const loan: Loan = {
      id: `loan-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      businessId: this.getCurrentBusinessId(),
      name: params.name,
      amount: Number(params.amount) || 0,
      note: params.note,
      createdAt: new Date().toISOString(),
      status: 'ACTIVE',
    };
    const loans = this.get<Loan[]>(STORAGE_KEYS.LOANS, []);
    loans.push(loan);
    this.set(STORAGE_KEYS.LOANS, loans);
    this.saveToFirestore(FIRESTORE_COLLECTIONS.LOANS, loan.id, loan);
    this.notify();
    return loan;
  }

  public getLoans(): Loan[] {
    return this.get<Loan[]>(STORAGE_KEYS.LOANS, []);
  }

  public deleteLoan(loanId: string): void {
    const loans = this.get<Loan[]>(STORAGE_KEYS.LOANS, []);
    this.set(STORAGE_KEYS.LOANS, loans.filter((l) => l.id !== loanId));
    this.deleteFromFirestore(FIRESTORE_COLLECTIONS.LOANS, loanId);
    this.notify();
  }

  public deleteExpense(expenseId: string): boolean {
    const expenses = this.get<Expense[]>(STORAGE_KEYS.EXPENSES, []);
    const record = expenses.find((e) => e.id === expenseId);
    if (!record) return false;

    const remaining = expenses.filter((e) => e.id !== expenseId);
    this.recordLocalModification(expenseId);
    this.set(STORAGE_KEYS.EXPENSES, remaining);

    if (db && typeof window !== 'undefined') {
      void this.deleteFromFirestore(FIRESTORE_COLLECTIONS.EXPENSES, expenseId);
    }

    this.addEvent({
      type: 'INFO',
      title: `Expense Removed: ${record.description}`,
      description: `Removed expense of KES ${record.amount.toLocaleString()}`,
      actorName: 'Counter Attendant',
      severity: 'INFO',
    });

    this.notify();
    this.triggerCloudSync();
    return true;
  }

  public calculateShiftReconciliation(params: {
    shiftId: string;
    closingPhysicalCounts: Record<string, number>;
    closingCoinsActual: number;
    closingCashActual: number;
    closingMpesaBalance: number;
  }) {
    const shift = this.getShiftById(params.shiftId);
    if (!shift) throw new Error('Shift not found.');

    const shiftStockItems = this.getShiftStockItems(params.shiftId);
    const expenses = this.getExpenses(params.shiftId);

    const openingMpesa = shift.openingMpesaBalance || 0;
    const closingMpesa = Number(params.closingMpesaBalance) || 0;
    const calculatedMpesaIncome = closingMpesa - openingMpesa;

    const rawOpeningCoins = shift.openingCoinsFloat;
    const rawOpeningCash = shift.openingCashFloat || 0;
    const openingCoinsFloat = (rawOpeningCoins !== undefined && rawOpeningCoins > 0)
      ? rawOpeningCoins
      : rawOpeningCash;
    const openingCashFloat = (rawOpeningCoins !== undefined && rawOpeningCoins > 0)
      ? rawOpeningCash
      : 0;

    const closingCashActual = Number(params.closingCashActual) || 0;
    const calculatedCashIncome = closingCashActual - openingCashFloat;

    const closingCoinsActual = Number(params.closingCoinsActual) || 0;
    const calculatedCoinsIncome = closingCoinsActual - openingCoinsFloat;

    const totalIncomeReturned = calculatedCashIncome + calculatedMpesaIncome + calculatedCoinsIncome;

    const productsMap = new Map(this.getProducts(true).map((p) => [p.id, p]));
    let expectedSalesRevenue = 0;
    let estimatedCogs = 0;
    let costedRevenue = 0;

    const reconciledStockItems = shiftStockItems.map((item) => {
      const prod = productsMap.get(item.productId);
      const mode = prod?.measurementMode || 'STANDARD';
      const availableStock =
        item.openingPhysicalCount +
        item.additions +
        item.transfersIn -
        item.transfersOut -
        item.damages +
        (item.ownerAdjustments || 0);

      let physicalClosing = availableStock;
      let calculatedSold = 0;
      let overageCount = 0;
      let discrepancyValue = 0;
      let itemRevenue = 0;
      let makaliExtras: Partial<ShiftStockItem> = {};

      if (mode === 'KEG') {
        const kegSales = calculateKegShiftSales(item, prod);
        const curPending = kegSales.pendingTanks;
        physicalClosing = kegToCompatCount(kegSales.currentGrossKg, kegSales.pendingTankList, prod, item);
        calculatedSold = kegSales.soldTankFraction;
        itemRevenue = kegSales.revenue; // Exact (soldKg / netPerTank) * sellingPrice — zero 2-decimal drift
        overageCount = 0;
        discrepancyValue = 0;
        makaliExtras = {
          closingGrossWeightKg: kegSales.currentGrossKg,
          pendingTanks: curPending,
          pendingTankList: kegSales.pendingTankList,
          tanksSwitchedCount: kegSales.tanksSwitchedCount,
          tanksFinishedSoldKg: kegSales.finishedSoldKg,
          expectedSalesValue: kegSales.revenue,
        };

        expectedSalesRevenue += itemRevenue;
        const unitCost = item.buyingPrice ?? prod?.buyingPrice;
        if (unitCost !== undefined && unitCost > 0) {
          estimatedCogs += kegSales.cogs;
          costedRevenue += itemRevenue;
        }
      } else if (mode === 'MAKALI' || mode === 'MURATINA') {
        const pricePerUnit = getMakaliUnitPrice(prod, item.sellingPrice);
        const availMakali = resolveAvailableMakali(item, prod);
        const closeMakali = resolveClosingMakali(item, prod, params.closingPhysicalCounts[item.productId]);
        const { sold, overage, soldExactRatio } = calculateMakaliSold(availMakali, closeMakali, pricePerUnit);

        physicalClosing = makaliToCompatNumber(closeMakali.totalKes, pricePerUnit);
        calculatedSold = pricePerUnit > 0 ? Math.round(soldExactRatio * 10000) / 10000 : 0;
        itemRevenue = sold.totalKes; // Exact integer KES — zero decimal rounding drift!
        overageCount = pricePerUnit > 0 ? Math.round((overage.totalKes / pricePerUnit) * 10000) / 10000 : 0;
        discrepancyValue = overage.totalKes;
        makaliExtras = {
          closingUnits: closeMakali.units,
          closingValueRemainder: closeMakali.remainderKes,
          soldUnits: sold.units,
          soldValueRemainder: sold.remainderKes,
          expectedClosingValue: availMakali.totalKes,
          expectedSalesValue: sold.totalKes,
        };

        expectedSalesRevenue += itemRevenue;
        const unitCost = item.buyingPrice ?? prod?.buyingPrice;
        if (unitCost !== undefined && unitCost > 0) {
          estimatedCogs += Math.round(soldExactRatio * unitCost * 100) / 100;
          costedRevenue += itemRevenue;
        }
      } else {
        physicalClosing =
          params.closingPhysicalCounts[item.productId] !== undefined
            ? params.closingPhysicalCounts[item.productId]
            : availableStock;
        calculatedSold = Math.round(Math.max(0, availableStock - physicalClosing) * 100) / 100;

        overageCount = physicalClosing > availableStock ? Math.round((physicalClosing - availableStock) * 100) / 100 : 0;
        discrepancyValue = Math.round(overageCount * item.sellingPrice * 100) / 100;

        itemRevenue = Math.round(calculatedSold * item.sellingPrice * 100) / 100;
        expectedSalesRevenue += itemRevenue;

        const unitCost = item.buyingPrice ?? prod?.buyingPrice;
        if (unitCost !== undefined && unitCost > 0) {
          estimatedCogs += Math.round(calculatedSold * unitCost * 100) / 100;
          costedRevenue += itemRevenue;
        }
      }

      const unitCost = item.buyingPrice ?? prod?.buyingPrice;

      return {
        ...item,
        ...makaliExtras,
        buyingPrice: unitCost,
        recordedSales: calculatedSold,
        closingPhysicalCount: physicalClosing,
        expectedClosingCount: availableStock,
        discrepancyCount: overageCount,
        discrepancyValue,
      };
    });

    const totalExpensesCents = expenses.reduce((sum, e) => sum + Math.round(e.amount * 100), 0);
    const totalExpenses = totalExpensesCents / 100;
    const rawFinancialVariance = Math.round(totalIncomeReturned * 100) + totalExpensesCents - Math.round(expectedSalesRevenue * 100);
    // Negligible threshold: sub-shilling variances (< KES 0.50) are normalized to zero to eliminate floating-point ghost cents
    const financialVariance = Math.abs(rawFinancialVariance) < 50 ? 0 : rawFinancialVariance / 100;

    const estimatedGrossProfit = Math.round((expectedSalesRevenue - estimatedCogs) * 100) / 100;
    const estimatedNetProfit = Math.round((estimatedGrossProfit - totalExpenses) * 100) / 100;
    const costedRevenueShare = expectedSalesRevenue > 0 ? Math.min(1, costedRevenue / expectedSalesRevenue) : 0;

    return {
      shift,
      openingMpesa,
      closingMpesa,
      calculatedMpesaIncome,
      openingCashFloat,
      closingCashActual,
      calculatedCashIncome,
      openingCoinsFloat,
      closingCoinsActual,
      calculatedCoinsIncome,
      totalIncomeReturned,
      expectedSalesRevenue,
      estimatedCogs,
      estimatedGrossProfit,
      estimatedNetProfit,
      costedRevenueShare,
      totalExpenses,
      financialVariance,
      reconciledStockItems,
    };
  }

  public closeShift(params: {
    shiftId: string;
    closingPhysicalCounts: Record<string, number>;
    closingCoinsActual: number;
    closingCashActual: number;
    closingMpesaBalance: number;
    closingNotes?: string;
  }): Shift {
    this.queueOfflineOperation('closeShift', params);

    const recon = this.calculateShiftReconciliation(params);
    const shifts = this.getShifts();
    const shift = shifts.find((s) => s.id === params.shiftId);
    if (!shift) throw new Error('Shift not found.');

    const nowIso = new Date().toISOString();
    shift.status = 'CLOSED';
    shift.isDraft = false;
    delete shift.openingInventorySnapshot;
    shift.closedAt = nowIso;
    shift.updatedAt = nowIso;
    shift.closingCoinsActual = recon.closingCoinsActual;
    shift.closingCashActual = recon.closingCashActual;
    shift.closingMpesaBalance = recon.closingMpesa;
    shift.calculatedMpesaIncome = recon.calculatedMpesaIncome;
    shift.calculatedCashIncome = recon.calculatedCashIncome;
    shift.calculatedCoinsIncome = recon.calculatedCoinsIncome;
    shift.totalIncomeReturned = recon.totalIncomeReturned;
    shift.expectedSalesRevenue = recon.expectedSalesRevenue;
    shift.estimatedCogs = recon.estimatedCogs;
    shift.estimatedGrossProfit = recon.estimatedGrossProfit;
    shift.estimatedNetProfit = recon.estimatedNetProfit;
    shift.costedRevenueShare = recon.costedRevenueShare;
    shift.totalExpenses = recon.totalExpenses;
    shift.financialVariance = recon.financialVariance;
    shift.closingNotes = params.closingNotes;
    shift.recordedSalesCount = recon.reconciledStockItems.reduce(
      (sum, item) => sum + item.recordedSales,
      0
    );

    const bizId = this.getCurrentBusinessId();
    this.recordLocalModification(shift.id);
    const shiftsMap = this.get<Record<string, Shift[]>>(STORAGE_KEYS.SHIFTS_MAP, {});
    shiftsMap[bizId] = shifts;
    this.set(STORAGE_KEYS.SHIFTS_MAP, shiftsMap);
    this.saveToFirestore(FIRESTORE_COLLECTIONS.SHIFTS, shift.id, { ...shift, businessId: bizId });

    // Update Shift Stock Items (strictly deduplicated and synced atomically)
    recon.reconciledStockItems.forEach((item) => {
      (item as any).updatedAt = nowIso;
      this.recordLocalModification(item.id);
      this.saveToFirestore(FIRESTORE_COLLECTIONS.SHIFT_STOCK_ITEMS, item.id, item);
    });

    const allSSIs = this.getAllShiftStockItems();
    const remainingSSIs = allSSIs.filter((i) => i.shiftId !== params.shiftId);
    this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, [
      ...recon.reconciledStockItems,
      ...remainingSSIs,
    ]);

    // Update physical inventory to closing verified counts (carrying exact whole units + sh for Makali, exact tank gross kg + pending for Keg)
    const currentInventory = this.getInventory();
    recon.reconciledStockItems.forEach((item) => {
      const inv = currentInventory.find((i) => i.productId === item.productId);
      if (inv && item.closingPhysicalCount !== undefined) {
        inv.quantityOnHand = item.closingPhysicalCount;
        if (item.closingUnits !== undefined || item.closingValueRemainder !== undefined) {
          inv.unitsOnHand = item.closingUnits;
          inv.valueRemainder = item.closingValueRemainder;
        }
        if (item.closingGrossWeightKg !== undefined) {
          inv.activeTankGrossKg = item.closingGrossWeightKg;
          const nextList = Array.isArray(item.pendingTankList) ? item.pendingTankList : [];
          inv.pendingTankList = nextList;
          inv.pendingTanks = Array.isArray(item.pendingTankList)
            ? nextList.length
            : Math.max(0, Math.floor(Number(item.pendingTanks ?? 0) || 0));
          if (item.activeTankFullKg !== undefined) inv.activeTankFullKg = item.activeTankFullKg;
          if (item.activeTankEmptyKg !== undefined) inv.activeTankEmptyKg = item.activeTankEmptyKg;
          if (item.activeTankSellingPrice !== undefined) inv.activeTankSellingPrice = item.activeTankSellingPrice;
          if (item.activeTankBuyingPrice !== undefined) inv.activeTankBuyingPrice = item.activeTankBuyingPrice;
        }
        inv.updatedAt = new Date().toISOString();
      }
    });
    this.saveCurrentInventory(currentInventory);

    this.addEvent({
      type: 'SHIFT_CLOSED',
      title: `Shift Closed`,
      description: `Reconciled by ${shift.workerName}. Net Money Returned: KES ${recon.totalIncomeReturned.toLocaleString()} | Expected Sales: KES ${recon.expectedSalesRevenue.toLocaleString()}`,
      actorName: shift.workerName,
      severity: Math.abs(recon.financialVariance) > 5 ? 'WARNING' : 'SUCCESS',
      amount: recon.totalIncomeReturned,
      currency: 'KES',
    });

    // Invalidate one-time shift transfer code at shift closure (lasts strictly one shift)
    const businesses = this.getBusinesses();
    const targetB = businesses.find((b) => b.id === bizId);
    if (targetB) {
      targetB.activeShiftTransferCode = undefined;
      targetB.activeShiftId = undefined;
      this.set(STORAGE_KEYS.BUSINESSES, businesses);
    }

    // Clear handover draft on successful close
    this.clearHandoverDraft(params.shiftId);

    this.notify();
    this.triggerCloudSync();
    return shift;
  }

  public markCounterFinished(shiftId: string, finished: boolean = true) {
    const shifts = this.getShifts();
    const shift = shifts.find((s) => s.id === shiftId);
    if (shift) {
      shift.counterFinished = finished;
      const bizId = this.getCurrentBusinessId();
      const shiftsMap = this.get<Record<string, Shift[]>>(STORAGE_KEYS.SHIFTS_MAP, {});
      shiftsMap[bizId] = shifts;
      this.set(STORAGE_KEYS.SHIFTS_MAP, shiftsMap);
      this.notify();
      this.triggerCloudSync();
    }
  }

  public markShiftReviewed(shiftId: string, reviewedBy: string, isReviewed: boolean = true): boolean {
    const shifts = this.getShifts();
    const shift = shifts.find((s) => s.id === shiftId);
    if (!shift) return false;

    shift.isReviewedByOwner = isReviewed;
    shift.reviewedAt = isReviewed ? new Date().toISOString() : undefined;
    shift.reviewedBy = isReviewed ? reviewedBy : undefined;

    const bizId = this.getCurrentBusinessId();
    const shiftsMap = this.get<Record<string, Shift[]>>(STORAGE_KEYS.SHIFTS_MAP, {});
    shiftsMap[bizId] = shifts;
    this.set(STORAGE_KEYS.SHIFTS_MAP, shiftsMap);

    this.addEvent({
      type: 'INFO',
      title: isReviewed ? `Shift Reviewed` : `Shift Marked Unread`,
      description: isReviewed
        ? `Owner ${reviewedBy} reviewed and verified Shift submitted by ${shift.workerName}.`
        : `Shift marked as unread.`,
      actorName: reviewedBy,
      severity: isReviewed ? 'SUCCESS' : 'INFO',
    });

    this.notify();
    this.triggerCloudSync();
    return true;
  }

  public getHandoverDraft(shiftId: string): HandoverDraft | null {
    const drafts = this.get<Record<string, HandoverDraft>>(STORAGE_KEYS.HANDOVER_DRAFTS, {});
    return drafts[shiftId] || null;
  }

  public saveHandoverDraft(shiftId: string, draft: HandoverDraft) {
    const drafts = this.get<Record<string, HandoverDraft>>(STORAGE_KEYS.HANDOVER_DRAFTS, {});
    drafts[shiftId] = draft;
    this.set(STORAGE_KEYS.HANDOVER_DRAFTS, drafts);
  }

  public clearHandoverDraft(shiftId: string) {
    const drafts = this.get<Record<string, HandoverDraft>>(STORAGE_KEYS.HANDOVER_DRAFTS, {});
    delete drafts[shiftId];
    this.set(STORAGE_KEYS.HANDOVER_DRAFTS, drafts);
  }

  public getWorkerMaxAllowedStep(): 'start' | 'counter' | 'end_shift' {
    const activeShift = this.getActiveShift();
    if (!activeShift) {
      return 'start';
    }
    if (activeShift.counterFinished) {
      return 'end_shift';
    }
    return 'counter';
  }

  public updateProductPricing(productId: string, sellingPrice: number, buyingPrice?: number) {
    const allProducts = this.get<Product[]>(STORAGE_KEYS.PRODUCTS, []);
    const product = allProducts.find((p) => p.id === productId);
    if (!product) return;

    if (!product.businessId) {
      product.businessId = this.getCurrentBusinessId();
    }

    product.sellingPrice = sellingPrice;
    if (buyingPrice !== undefined) {
      product.buyingPrice = buyingPrice > 0 ? buyingPrice : undefined;
    }
    this.set(STORAGE_KEYS.PRODUCTS, allProducts);

    this.addEvent({
      type: 'INFO',
      title: `Price Updated: ${product.name}`,
      description: `Selling Price: KES ${sellingPrice.toLocaleString()}${buyingPrice !== undefined ? ` | Cost: KES ${buyingPrice.toLocaleString()}` : ''}`,
      actorName: 'Owner Audit Desk',
      severity: 'INFO',
    });

    this.notify();
  }

  public adjustProductStock(
    productId: string,
    newQuantity: number,
    options?: {
      mode?: 'REAL_RESTOCK' | 'CLERICAL_CORRECTION' | 'SHRINKAGE_VARIANCE';
      reason?: string;
      actorName?: string;
      actorRole?: string;
      units?: number;
      remainderKes?: number;
    }
  ): boolean {
    const products = this.getProducts(true);
    const product = products.find((p) => p.id === productId);
    const isMakali = isUnitPlusCashProduct(product);
    const makaliPrice = getMakaliUnitPrice(product);
    const targetMakali = isMakali
      ? (options?.units !== undefined || options?.remainderKes !== undefined
          ? normalizeMakali(options.units ?? 0, options.remainderKes ?? 0, makaliPrice)
          : decimalToMakali(Math.max(0, Number(newQuantity) || 0), makaliPrice))
      : null;
    const cleanQty = isMakali
      ? makaliToCompatNumber(targetMakali!.totalKes, makaliPrice)
      : Math.max(0, Number(newQuantity) || 0);
    const inv = this.getInventory();
    const item = inv.find((i) => i.productId === productId);
    const canonicalPrev = this.getCanonicalStockMap().get(productId);
    const prevQty = canonicalPrev ? canonicalPrev.quantityOnHand : (item ? item.quantityOnHand : 0);
    const delta = cleanQty - prevQty;
    const bizId = this.getCurrentBusinessId();
    const mode = options?.mode || (delta > 0 ? 'REAL_RESTOCK' : 'CLERICAL_CORRECTION');
    const reason = options?.reason?.trim() || (
      mode === 'REAL_RESTOCK'
        ? 'Direct stock addition to attendant'
        : mode === 'CLERICAL_CORRECTION'
        ? 'Correction / Wrong entry'
        : 'Physical count audit discrepancy'
    );
    const actorName = options?.actorName || 'Owner Audit Desk';

    // Cleanly purge any duplicate rows and store a single canonical inventory record
    const otherInv = inv.filter((i) => i.productId !== productId);
    const updatedItem: InventoryItem = {
      id: `inv-${bizId}-${productId}`,
      productId,
      quantityOnHand: cleanQty,
      ...(isMakali
        ? {
            unitsOnHand: targetMakali!.units,
            valueRemainder: targetMakali!.remainderKes,
          }
        : {}),
      updatedAt: new Date().toISOString(),
    };
    this.saveCurrentInventory([...otherInv, updatedItem]);

    // Synchronize active shifts as an AUDITABLE DELTA without erasing historical baselines:
    const activeShifts = this.getShifts().filter(
      (s) => s.status === 'ACTIVE' || s.status === 'OPENING_VERIFICATION'
    );
    const productName = product ? product.name : 'Drink';

    if (product) {
      const allSSIs = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
      let ssiModified = false;

      activeShifts.forEach((shift) => {
        let ssi = allSSIs.find(
          (s) => s.shiftId === shift.id && s.productId === productId
        );

        if (!ssi) {
          // Product not yet in shift: initialize with cleanQty
          ssi = this.buildShiftStockItem(shift.id, product, cleanQty);
          if (isMakali) {
            ssi.openingUnits = targetMakali!.units;
            ssi.openingValueRemainder = targetMakali!.remainderKes;
          }
          allSSIs.push(ssi);
          ssiModified = true;
        } else if (shift.status === 'OPENING_VERIFICATION') {
          // Pre-shift verification (before sales commence): updating baseline is valid
          ssi.openingPhysicalCount = cleanQty;
          ssi.openingSystemCount = cleanQty;
          if (isMakali) {
            ssi.openingUnits = targetMakali!.units;
            ssi.openingValueRemainder = targetMakali!.remainderKes;
          }
          ssi.ownerAdjustments = 0;
          ssiModified = true;
        } else if (mode === 'REAL_RESTOCK') {
          // DIRECT STOCK ADDITION TO ATTENDANT:
          // 1. Add delta to shiftStockItem additions
          ssi.additions = Number(ssi.additions || 0) + delta;
          ssi.updatedAt = new Date().toISOString();

          // 2. Create official verified & locked StockAdditionRecord
          if (delta !== 0) {
            const additionRecord: StockAdditionRecord = {
              id: `stock-add-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
              shiftId: shift.id,
              shiftNumber: shift.shiftNumber,
              businessId: bizId,
              productId: product.id,
              productName: product.name,
              quantity: delta,
              workerName: actorName,
              timestamp: new Date().toISOString(),
              status: 'SAVED_LOCKED',
              savedAt: new Date().toISOString(),
              savedBy: actorName,
              isImmutable: true,
              adjustmentType: delta >= 0 ? 'ADD' : 'REDUCE',
              reason: 'Owner direct counter addition',
              updatedAt: new Date().toISOString(),
            };
            const additions = this.get<StockAdditionRecord[]>(STORAGE_KEYS.STOCK_ADDITIONS, []);
            additions.unshift(additionRecord);
            this.set(STORAGE_KEYS.STOCK_ADDITIONS, additions);
            this.saveToFirestore(FIRESTORE_COLLECTIONS.STOCK_ADDITIONS, additionRecord.id, additionRecord);
          }

          // 3. Recompute recordedSales from total available if closing draft is present
          if (ssi.closingPhysicalCount !== undefined) {
            const available =
              Number(ssi.openingPhysicalCount || 0) +
              Number(ssi.additions || 0) +
              Number(ssi.transfersIn || 0) -
              Number(ssi.transfersOut || 0) -
              Number(ssi.damages || 0) +
              Number(ssi.ownerAdjustments || 0);
            ssi.recordedSales = Math.round(Math.max(0, available - ssi.closingPhysicalCount) * 100) / 100;
          }
          ssiModified = true;
        } else {
          // CLERICAL OR SHORTAGE VARIANCE:
          // Apply delta to ownerAdjustments:
          const prevAdj = Number(ssi.ownerAdjustments || 0);
          ssi.ownerAdjustments = Math.round((prevAdj + delta) * 100) / 100;
          ssi.updatedAt = new Date().toISOString();

          // If a closing physical count was already entered in draft, recompute recordedSales from total available
          if (ssi.closingPhysicalCount !== undefined) {
            const available =
              Number(ssi.openingPhysicalCount || 0) +
              Number(ssi.additions || 0) +
              Number(ssi.transfersIn || 0) -
              Number(ssi.transfersOut || 0) -
              Number(ssi.damages || 0) +
              Number(ssi.ownerAdjustments || 0);
            ssi.recordedSales = Math.round(Math.max(0, available - ssi.closingPhysicalCount) * 100) / 100;
          }
          ssiModified = true;
        }
      });

      if (ssiModified) {
        this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, allSSIs);
      }
    }

    if (mode === 'REAL_RESTOCK') {
      this.addEvent({
        type: 'ADDITION_RECORDED',
        title: `Stock Added to Attendant: ${delta >= 0 ? `+${delta}` : delta} ${productName}`,
        description: `Owner ${actorName} directly added ${delta} ${product?.unit.toLowerCase() || 'units'} to active shift attendant. Current count: ${cleanQty}.`,
        actorName,
        severity: 'SUCCESS',
        amount: Math.abs(delta) * (product?.sellingPrice || 0),
        currency: 'KES',
      });
    } else if (mode === 'SHRINKAGE_VARIANCE' && delta < 0) {
      // Physical count is lower than expected and flagged as true shrinkage/theft/breakage
      const missingCount = Math.abs(delta);
      const unitVal = product?.sellingPrice || 0;
      const lossKes = Math.round(missingCount * unitVal);

      const nowIso = new Date().toISOString();
      const disc: Discrepancy = {
        id: `disc-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        businessId: this.getCurrentBusinessId(),
        shiftId: activeShifts[0]?.id || 'GENERAL',
        shiftNumber: activeShifts[0]?.shiftNumber || 'AUDIT',
        workerName: actorName,
        type: 'STOCK_SHORTAGE',
        itemId: productId,
        itemName: productName,
        expected: prevQty,
        actual: cleanQty,
        variance: delta,
        monetaryValue: lossKes,
        severity: missingCount > 5 ? 'HIGH' : 'MEDIUM',
        status: 'FLAGGED',
        ownerNotes: `Physical audit variance: ${reason}. Recorded by ${actorName}. Delta of ${delta} applied to shift ledger without altering opening physical count.`,
        timestamp: nowIso,
        updatedAt: nowIso,
      };

      const discrepancies = this.get<Discrepancy[]>(STORAGE_KEYS.DISCREPANCIES, []);
      this.set(STORAGE_KEYS.DISCREPANCIES, [disc, ...discrepancies]);

      this.addEvent({
        type: 'DISCREPANCY_FLAGGED',
        title: `Shrinkage Loss Flagged: ${productName}`,
        description: `Audit shortage of ${missingCount} bottles (-KES ${lossKes.toLocaleString()}). Reason: ${reason}`,
        actorName,
        severity: 'ALERT',
        amount: lossKes,
        currency: 'KES',
      });
    } else {
      // Clerical / Entry Error Correction - Zero shrinkage penalty, pure baseline correction with audit reason
      this.addEvent({
        type: 'INFO',
        title: `Clerical Correction: ${productName}`,
        description: `Stock count baseline corrected from ${prevQty} to ${cleanQty} (${delta >= 0 ? `+${delta}` : delta}). Reason: ${reason}. (Zero shrinkage penalty)`,
        actorName,
        severity: 'INFO',
      });
    }

    this.enqueueOfflineAction('ADJUST_PRODUCT_STOCK', {
      productId,
      newQuantity: cleanQty,
      mode,
      reason,
      actorName,
    });

    try {
      this.liveChannel?.postMessage({
        type: 'LOCAL_STORE_MUTATED',
        action: 'adjustProductStock',
        productId,
        quantity: cleanQty,
      });
    } catch {
      // ignore
    }

    this.notify();
    return true;
  }

  public addProduct(params: {
    name: string;
    category: import('../types').ProductCategory;
    unit: import('../types').ProductUnit;
    sellingPrice: number;
    buyingPrice?: number;
    reorderLevel?: number;
    volumeMl?: number;
    initialStock?: number;
    initialUnits?: number;
    initialValueRemainder?: number;
    businessId?: string;
    measurementMode?: import('../types').MeasurementMode;
    kegPricingMode?: import('../types').KegPricingMode;
    pricePerUnit?: number;
    volumeTotal?: number;
    fullWeightKg?: number;
    emptyWeightKg?: number;
    lowStockWeightKg?: number;
    initialTankGrossKg?: number;
    initialPendingTanks?: number;
  }): Product {
    const currentBizId = params.businessId || this.getCurrentBusinessId();
    const products = this.get<Product[]>(STORAGE_KEYS.PRODUCTS, []);
    const cleanSellingPrice = Number(params.sellingPrice) || 0;
    const cleanBuyingPrice = params.buyingPrice !== undefined && Number(params.buyingPrice) > 0 ? Number(params.buyingPrice) : undefined;
    const isMakali = params.measurementMode === 'MAKALI' || params.measurementMode === 'MURATINA';
    const isKeg = params.measurementMode === 'KEG';
    const kegPricingMode: import('../types').KegPricingMode =
      params.kegPricingMode === 'PER_KG' ? 'PER_KG' : 'PER_TANK';
    const makaliPrice = isMakali
      ? Math.max(0, Math.round(Number(params.pricePerUnit || cleanSellingPrice) || 0))
      : 0;
    const initialMakali = isMakali
      ? (params.initialUnits !== undefined || params.initialValueRemainder !== undefined
          ? normalizeMakali(params.initialUnits ?? 0, params.initialValueRemainder ?? 0, makaliPrice)
          : decimalToMakali(Number(params.initialStock) || 0, makaliPrice))
      : null;

    const kegCfg = isKeg
      ? getKegConfig({
          kegPricingMode,
          fullWeightKg: params.fullWeightKg,
          emptyWeightKg: params.emptyWeightKg,
          lowStockWeightKg: params.lowStockWeightKg,
          sellingPrice: cleanSellingPrice,
          buyingPrice: cleanBuyingPrice,
        })
      : null;
    const initialKegGross = isKeg
      ? clampKegGrossKg(
          params.initialTankGrossKg !== undefined ? params.initialTankGrossKg : kegCfg!.fullWeightKg,
          kegCfg
        )
      : 0;
    const initialKegPending = isKeg
      ? Math.max(0, Math.floor(Number(params.initialPendingTanks ?? 0) || 0))
      : 0;

    const initialQty = isKeg
      ? kegToCompatCount(initialKegGross, initialKegPending, kegCfg)
      : isMakali
      ? makaliToCompatNumber(initialMakali!.totalKes, makaliPrice)
      : (Number(params.initialStock) || 0);

    const newProduct: Product = {
      id: `prod-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      businessId: currentBizId,
      name: params.name.trim(),
      category: params.category,
      unit: params.unit,
      sellingPrice: cleanSellingPrice,
      buyingPrice: cleanBuyingPrice,
      reorderLevel: Number(params.reorderLevel) || 5,
      volumeMl: params.volumeMl ? Number(params.volumeMl) : undefined,
      isArchived: false,
      measurementMode: params.measurementMode || 'STANDARD',
      kegPricingMode: isKeg ? kegPricingMode : undefined,
      pricePerUnit: params.pricePerUnit !== undefined ? Number(params.pricePerUnit) : (isMakali ? makaliPrice : undefined),
      volumeTotal:
        params.volumeTotal !== undefined && Number.isFinite(Number(params.volumeTotal)) && Number(params.volumeTotal) >= 0
          ? Number(params.volumeTotal)
          : undefined,
      fullWeightKg: isKeg ? kegCfg!.fullWeightKg : (params.fullWeightKg !== undefined ? Number(params.fullWeightKg) : undefined),
      emptyWeightKg: isKeg ? kegCfg!.emptyWeightKg : (params.emptyWeightKg !== undefined ? Number(params.emptyWeightKg) : undefined),
      lowStockWeightKg: isKeg ? kegCfg!.lowStockWeightKg : (params.lowStockWeightKg !== undefined ? Number(params.lowStockWeightKg) : undefined),
    };

    products.push(newProduct);
    this.set(STORAGE_KEYS.PRODUCTS, products);

    // Initialize inventory for current business
    const inv = this.getInventory();
    const existingInv = inv.find((i) => i.productId === newProduct.id);
    if (!existingInv) {
      inv.push({
        productId: newProduct.id,
        quantityOnHand: initialQty,
        ...(isMakali
          ? {
              unitsOnHand: initialMakali!.units,
              valueRemainder: initialMakali!.remainderKes,
            }
          : {}),
        ...(isKeg
          ? {
              activeTankGrossKg: initialKegGross,
              pendingTanks: initialKegPending,
            }
          : {}),
        updatedAt: new Date().toISOString(),
      });
      this.saveCurrentInventory(inv);
    }

    // If an active shift exists, add shift stock item so it's immediately available to the worker
    const activeShift = this.getActiveShift();
    if (activeShift) {
      const allSSIs = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
      const nowIso = new Date().toISOString();
      const newSSI: ShiftStockItem = {
        id: `ssi-${activeShift.id}-${newProduct.id}`,
        shiftId: activeShift.id,
        businessId: currentBizId,
        productId: newProduct.id,
        productName: newProduct.name,
        unit: newProduct.unit,
        sellingPrice: newProduct.sellingPrice,
        buyingPrice: newProduct.buyingPrice,
        openingSystemCount: initialQty,
        openingPhysicalCount: initialQty,
        ...(isMakali
          ? {
              openingUnits: initialMakali!.units,
              openingValueRemainder: initialMakali!.remainderKes,
            }
          : {}),
        ...(isKeg
          ? {
              openingTankGrossKg: initialKegGross,
              openingPendingTanks: initialKegPending,
              closingGrossWeightKg: initialKegGross,
              pendingTanks: initialKegPending,
              tanksSwitchedCount: 0,
              tanksFinishedSoldKg: 0,
            }
          : {}),
        openingVerified: true,
        additions: 0,
        recordedSales: 0,
        transfersIn: 0,
        transfersOut: 0,
        damages: 0,
        updatedAt: nowIso,
      };
      allSSIs.push(newSSI);
      this.recordLocalModification(newSSI.id);
      this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, allSSIs);
      this.saveToFirestore(FIRESTORE_COLLECTIONS.SHIFT_STOCK_ITEMS, newSSI.id, newSSI);
    }

    const stockLabel = isMakali
      ? `${formatMakali(initialMakali!.units, initialMakali!.remainderKes, makaliPrice, newProduct)} (KES ${initialMakali!.totalKes.toLocaleString()})`
      : `${initialQty} ${(newProduct.unit || 'unit').toLowerCase()}s`;

    this.addEvent({
      type: 'INFO',
      title: `Drink Added to Catalog: ${newProduct.name}`,
      description: `Category: ${newProduct.category} | Sell: KES ${newProduct.sellingPrice} | Stock: ${stockLabel}`,
      actorName: 'Owner Audit Desk',
      severity: 'INFO',
    });

    this.notify();
    return newProduct;
  }

  /**
   * Universal smart parser for bulk real drinks text (supports CSV, TSV, hyphens, colons)
   */
  public parseBulkDrinksText(
    text: string,
    defaultStock = 0
  ): Array<{
    name: string;
    sellingPrice: number;
    buyingPrice?: number;
    category: import('../types').ProductCategory;
    unit: import('../types').ProductUnit;
    initialStock?: number;
    reorderLevel?: number;
  }> {
    if (!text || !text.trim()) return [];
    const lines = text.split('\n').filter((l) => l.trim().length > 0);
    return lines.map((line, idx) => {
      const parts = line.includes(',')
        ? line.split(',').map((p) => p.trim())
        : line.includes('\t')
        ? line.split('\t').map((p) => p.trim())
        : line.includes(' - ')
        ? line.split(' - ').map((p) => p.trim())
        : line.includes(':')
        ? line.split(':').map((p) => p.trim())
        : [line.trim()];

      const rawName = parts[0] || `Drink ${idx + 1}`;
      const rawSell = parts[1] ? parseFloat(parts[1].replace(/[^0-9.]/g, '')) : 0;
      const rawCost = parts[2] ? parseFloat(parts[2].replace(/[^0-9.]/g, '')) : undefined;
      const rawCat = parts[3]?.toUpperCase();
      const rawStock = parts[4] ? parseFloat(parts[4].replace(/[^0-9.]/g, '')) : undefined;

      // Smart category detection from drink keywords
      let guessedCat: import('../types').ProductCategory = 'BEER';
      const lower = rawName.toLowerCase();
      if (
        lower.includes('whisky') ||
        lower.includes('whiskey') ||
        lower.includes('gin') ||
        lower.includes('vodka') ||
        lower.includes('rum') ||
        lower.includes('brandy') ||
        lower.includes('cognac') ||
        lower.includes('tequila') ||
        lower.includes('liqueur') ||
        lower.includes('spirit') ||
        lower.includes('jameson') ||
        lower.includes('gilbeys') ||
        lower.includes('johnnie') ||
        lower.includes('black label') ||
        lower.includes('red label') ||
        lower.includes('flagon') ||
        lower.includes('richot') ||
        lower.includes('viceroy') ||
        lower.includes('captain morgan') ||
        lower.includes('jack daniel') ||
        lower.includes('gordon') ||
        lower.includes('tanqueray') ||
        lower.includes('chrome') ||
        lower.includes('kibao') ||
        lower.includes('best') ||
        lower.includes('county') ||
        lower.includes('hunters choice')
      ) {
        guessedCat = 'SPIRIT';
      } else if (
        lower.includes('cider') ||
        lower.includes('savanna') ||
        lower.includes('hunters cider') ||
        lower.includes('snapp') ||
        lower.includes('tusker cider')
      ) {
        guessedCat = 'CIDER';
      } else if (
        lower.includes('wine') ||
        lower.includes('sauvignon') ||
        lower.includes('merlot') ||
        lower.includes('chardonnay') ||
        lower.includes('cabernet') ||
        lower.includes('cellar cask') ||
        lower.includes('4th street') ||
        lower.includes('drostdy') ||
        lower.includes('four cousins') ||
        lower.includes('robertson') ||
        lower.includes('rosso')
      ) {
        guessedCat = 'WINE';
      } else if (
        lower.includes('soda') ||
        lower.includes('coca') ||
        lower.includes('coke') ||
        lower.includes('fanta') ||
        lower.includes('sprite') ||
        lower.includes('water') ||
        lower.includes('juice') ||
        lower.includes('red bull') ||
        lower.includes('energy') ||
        lower.includes('tonic') ||
        lower.includes('ginger ale') ||
        lower.includes('krest') ||
        lower.includes('stoney') ||
        lower.includes('del monte') ||
        lower.includes('minute maid')
      ) {
        guessedCat = 'SOFT_DRINK';
      } else if (
        lower.includes('smoke') ||
        lower.includes('cigarette') ||
        lower.includes('dunhill') ||
        lower.includes('sportsman') ||
        lower.includes('embassy') ||
        lower.includes('rothmans') ||
        lower.includes('vape')
      ) {
        guessedCat = 'CIGARETTE';
      }

      const validCats: import('../types').ProductCategory[] = ['BEER', 'CIDER', 'SPIRIT', 'WINE', 'SOFT_DRINK', 'CIGARETTE'];
      const category: import('../types').ProductCategory = validCats.includes(rawCat as any) ? (rawCat as any) : guessedCat;

      const sellingPrice = isNaN(rawSell) ? 0 : rawSell;
      const buyingPrice = rawCost !== undefined && !isNaN(rawCost) && rawCost >= 0 ? rawCost : undefined;
      const stock = rawStock !== undefined && !isNaN(rawStock) ? rawStock : defaultStock;

      return {
        name: rawName,
        sellingPrice,
        buyingPrice,
        category,
        unit: 'BOTTLE' as import('../types').ProductUnit,
        initialStock: stock,
        reorderLevel: 5,
      };
    });
  }

  /**
   * Fast Bulk Import of products and prices
   */
  public bulkAddProducts(
    items: Array<{
      name: string;
      sellingPrice: number;
      buyingPrice?: number;
      category?: import('../types').ProductCategory;
      unit?: import('../types').ProductUnit;
      initialStock?: number;
      reorderLevel?: number;
    }>
  ): Product[] {
    const currentBizId = this.getCurrentBusinessId();
    const products = this.get<Product[]>(STORAGE_KEYS.PRODUCTS, []);
    const inv = this.getInventory();
    const added: Product[] = [];

    items.forEach((item) => {
      const cleanName = item.name.trim();
      if (!cleanName) return;

      const sellPrice = Number(item.sellingPrice) || 0;
      const buyPrice =
        item.buyingPrice !== undefined && !isNaN(Number(item.buyingPrice)) && Number(item.buyingPrice) >= 0
          ? Number(item.buyingPrice)
          : undefined;

      const newProduct: Product = {
        id: `prod-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        businessId: currentBizId,
        name: cleanName,
        category: item.category || 'BEER',
        unit: item.unit || 'BOTTLE',
        sellingPrice: sellPrice,
        buyingPrice: buyPrice,
        reorderLevel: Number(item.reorderLevel) || 5,
        isArchived: false,
      };

      products.push(newProduct);
      added.push(newProduct);

      const initialQty = Number(item.initialStock) || 0;
      const existingInv = inv.find((i) => i.productId === newProduct.id);
      if (existingInv) {
        existingInv.quantityOnHand = initialQty;
      } else {
        inv.push({
          productId: newProduct.id,
          quantityOnHand: initialQty,
          updatedAt: new Date().toISOString(),
        });
      }
    });

    this.set(STORAGE_KEYS.PRODUCTS, products);
    this.saveCurrentInventory(inv);

    this.addEvent({
      type: 'INFO',
      title: `Bulk Catalog Import (${added.length} drinks)`,
      description: `Imported ${added.length} real drinks into active menu.`,
      actorName: 'Owner Audit Desk',
      severity: 'SUCCESS',
    });

    this.notify();
    return added;
  }

  /**
   * Wipe all sample or test drinks to start with a 100% clean slate
   */
  public clearAllProducts(): void {
    const currentBizId = this.getCurrentBusinessId();
    const allProducts = this.get<Product[]>(STORAGE_KEYS.PRODUCTS, []);

    // Filter out products belonging to current business
    const remaining: Product[] = allProducts.filter((p) => p.businessId !== currentBizId);

    this.set(STORAGE_KEYS.PRODUCTS, remaining);
    this.saveCurrentInventory([]);

    this.addEvent({
      type: 'INFO',
      title: 'Catalog Reset to Blank Slate',
      description: 'All sample/test drinks cleared. Ready for real inventory entry.',
      actorName: 'Owner Audit Desk',
      severity: 'WARNING',
    });

    this.notify();
  }

  /**
   * Restore Kenyan Bar Staples catalog template
   */
  public restoreDefaultCatalog(): void {
    // No mock data loaded. Empty catalog by default.
    this.notify();
  }

  public updateProduct(productId: string, updates: Partial<Product>): Product | null {
    const allProducts = this.get<Product[]>(STORAGE_KEYS.PRODUCTS, []);
    const product = allProducts.find((p) => p.id === productId);
    if (!product) return null;

    const bizId = this.getCurrentBusinessId();
    if (!product.businessId) {
      product.businessId = bizId;
    }

    Object.assign(product, updates);
    const nowIso = new Date().toISOString();
    this.set(STORAGE_KEYS.PRODUCTS, allProducts);
    this.saveToFirestore(FIRESTORE_COLLECTIONS.PRODUCTS, productId, product);

    // Also update any active shift stock items so attendant UI immediately displays updated name and price
    const allSSIs = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
    const activeShiftIds = new Set(
      this.getShifts()
        .filter((sh) => ['PENDING_OPENING', 'OPENING_VERIFICATION', 'ACTIVE', 'CLOSING_COUNT'].includes(sh.status))
        .map((sh) => sh.id)
    );
    let ssiChanged = false;
    allSSIs.forEach((ssi) => {
      if (ssi.productId === productId) {
        ssi.productName = product.name;
        ssi.unit = product.unit;
        ssi.sellingPrice = product.sellingPrice;
        ssi.buyingPrice = product.buyingPrice;
        if (isKegProduct(product) && product.kegPricingMode === 'PER_KG' && activeShiftIds.has(ssi.shiftId)) {
          ssi.activeTankSellingPrice = product.sellingPrice;
          if (product.buyingPrice !== undefined && product.buyingPrice > 0) {
            ssi.activeTankBuyingPrice = product.buyingPrice;
          } else {
            delete ssi.activeTankBuyingPrice;
          }
          const finishedKg = Math.max(0, Number(ssi.tanksFinishedSoldKg || 0));
          if (finishedKg > 0) {
            ssi.tanksFinishedRevenue = Math.round(finishedKg * product.sellingPrice * 100) / 100;
            ssi.tanksFinishedCogs =
              product.buyingPrice && product.buyingPrice > 0
                ? Math.round(finishedKg * product.buyingPrice * 100) / 100
                : 0;
          }
          const kegSales = calculateKegShiftSales(ssi, product);
          ssi.expectedSalesValue = kegSales.revenue;
          ssi.updatedAt = nowIso;
          this.recordLocalModification(ssi.id);
          this.saveToFirestore(FIRESTORE_COLLECTIONS.SHIFT_STOCK_ITEMS, ssi.id, ssi);
        }
        ssiChanged = true;
      }
    });
    if (ssiChanged) {
      this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, allSSIs, false);
    }

    if (isKegProduct(product) && product.kegPricingMode === 'PER_KG') {
      const currentInventory = this.getInventory();
      const inv = currentInventory.find((i) => i.productId === productId);
      if (inv) {
        inv.activeTankSellingPrice = product.sellingPrice;
        if (product.buyingPrice !== undefined && product.buyingPrice > 0) {
          inv.activeTankBuyingPrice = product.buyingPrice;
        } else {
          delete inv.activeTankBuyingPrice;
        }
        inv.updatedAt = nowIso;
        this.saveCurrentInventory(currentInventory);
      }
    }

    this.addEvent({
      type: 'INFO',
      title: `Catalog Updated: ${product.name}`,
      description:
        isKegProduct(product) && product.kegPricingMode === 'PER_KG'
          ? `Selling Price: KES ${product.sellingPrice}/kg`
          : `Selling Price: KES ${product.sellingPrice}`,
      actorName: 'Owner Audit Desk',
      severity: 'INFO',
    });

    this.notify();
    return product;
  }

  public deleteProduct(productId: string, permanent = false): boolean {
    const allProducts = this.get<Product[]>(STORAGE_KEYS.PRODUCTS, []);
    const product = allProducts.find((p) => p.id === productId);
    if (!product) return false;

    const bizId = this.getCurrentBusinessId();

    if (permanent) {
      const filtered = allProducts.filter((p) => p.id !== productId);
      this.set(STORAGE_KEYS.PRODUCTS, filtered);

      // Clean from local inventory
      const inv = this.getInventory().filter((i) => i.productId !== productId);
      const inventoryMap = this.get<Record<string, InventoryItem[]>>(STORAGE_KEYS.INVENTORY_MAP, {});
      inventoryMap[bizId] = inv;
      this.set(STORAGE_KEYS.INVENTORY_MAP, inventoryMap);

      // Clean from local shift stock items
      const allSSIs = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []).filter(
        (i) => i.productId !== productId
      );
      this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, allSSIs);

      const deleted = this.get<string[]>(STORAGE_KEYS.DELETED_PRODUCT_IDS, []);
      if (!deleted.includes(productId)) {
        deleted.push(productId);
        this.set(STORAGE_KEYS.DELETED_PRODUCT_IDS, deleted);
      }

      // Explicitly delete from Firestore cloud database immediately
      if (typeof window !== 'undefined' && db) {
        void this.deleteFromFirestore(FIRESTORE_COLLECTIONS.PRODUCTS, productId);
        const invId = `inv-${bizId}-${productId}`;
        void this.deleteFromFirestore(FIRESTORE_COLLECTIONS.INVENTORY, invId);
      }
    } else {
      product.isArchived = true;
      this.set(STORAGE_KEYS.PRODUCTS, allProducts);
      // Sync update to Firestore cloud database
      if (typeof window !== 'undefined' && db) {
        try {
          this.saveToFirestore(FIRESTORE_COLLECTIONS.PRODUCTS, productId, product);
        } catch (e) {
          console.debug('Firestore product archive error:', e);
        }
      }
    }

    this.addEvent({
      type: 'INFO',
      title: `${permanent ? 'Drink Deleted' : 'Drink Archived'}: ${product.name}`,
      description: `${product.name} removed from active catalog shelves`,
      actorName: 'Owner Audit Desk',
      severity: 'WARNING',
    });

    this.notify();
    return true;
  }

  public restoreProduct(productId: string): boolean {
    const allProducts = this.get<Product[]>(STORAGE_KEYS.PRODUCTS, []);
    const product = allProducts.find((p) => p.id === productId);
    if (!product) return false;

    // Remove from deleted list if present
    const deleted = this.get<string[]>(STORAGE_KEYS.DELETED_PRODUCT_IDS, []);
    if (deleted.includes(productId)) {
      this.set(
        STORAGE_KEYS.DELETED_PRODUCT_IDS,
        deleted.filter((id) => id !== productId)
      );
    }

    product.isArchived = false;
    this.set(STORAGE_KEYS.PRODUCTS, allProducts);

    this.addEvent({
      type: 'INFO',
      title: `Drink Restored: ${product.name}`,
      description: `${product.name} restored to catalog shelves`,
      actorName: 'Owner Audit Desk',
      severity: 'INFO',
    });

    this.notify();
    return true;
  }

  public resolveDiscrepancy(
    idOrParams: string | { discrepancyId: string; resolutionStatus: 'RESOLVED' | 'INVESTIGATING'; ownerNotes: string },
    notes?: string,
    status?: 'RESOLVED' | 'INVESTIGATING'
  ) {
    const discrepancyId = typeof idOrParams === 'string' ? idOrParams : idOrParams.discrepancyId;
    const ownerNotes = typeof idOrParams === 'string' ? (notes || '') : idOrParams.ownerNotes;
    const resolutionStatus = typeof idOrParams === 'string' ? (status || 'RESOLVED') : idOrParams.resolutionStatus;

    const discrepancies = this.get<Discrepancy[]>(STORAGE_KEYS.DISCREPANCIES, []);
    const item = discrepancies.find((d) => d.id === discrepancyId);
    if (!item) throw new Error('Discrepancy not found.');

    item.status = resolutionStatus;
    item.ownerNotes = ownerNotes;
    this.set(STORAGE_KEYS.DISCREPANCIES, discrepancies);

    this.addEvent({
      type: 'INFO',
      title: `Discrepancy ${resolutionStatus}`,
      description: `Shift (${item.itemName}): ${ownerNotes}`,
      actorName: 'Owner Audit Desk',
      severity: resolutionStatus === 'RESOLVED' ? 'SUCCESS' : 'INFO',
    });

    this.notify();
  }

  // --- Owner & Attendant Operational Intelligence Selectors ---
  public getLiveShiftEstimate(shiftId: string) {
    const shift = this.getShiftById(shiftId);
    if (!shift) return null;
    const products = this.getProducts();
    const productsMap = new Map(products.map((p) => [p.id, p]));
    const stockItems = this.getShiftStockItems(shiftId);
    const expenses = this.getExpenses(shiftId);
    const draft = this.getHandoverDraft(shiftId);
    const countedSet = new Set(draft?.countedProductIds || []);

    let revenue = 0;
    let cogs = 0;
    let costedRevenue = 0;
    let unitsSold = 0;
    let countedCount = 0;
    let restocksCount = 0;

    stockItems.forEach((item) => {
      const prod = productsMap.get(item.productId);

      if (item.additions !== 0) restocksCount += 1;

      const draftVal = draft?.closingPhysicalCounts?.[item.productId];
      const hasCounted =
        item.closingPhysicalCount !== undefined ||
        draftVal !== undefined ||
        countedSet.has(item.productId);

      if (hasCounted) countedCount += 1;

      if (prod && isKegProduct(prod)) {
        const kegSales = calculateKegShiftSales(item, prod);
        revenue += kegSales.revenue;
        unitsSold += kegSales.soldTankFraction;
        const unitCost = item.buyingPrice ?? prod?.buyingPrice;
        if (unitCost !== undefined && unitCost > 0) {
          cogs += kegSales.cogs;
          costedRevenue += kegSales.revenue;
        }
        return;
      }

      if (prod && isUnitPlusCashProduct(prod)) {
        const pricePerUnit = getMakaliUnitPrice(prod, item.sellingPrice);
        const availMakali = resolveAvailableMakali(item, prod);
        const closeMakali = resolveClosingMakali(
          item,
          prod,
          draftVal !== undefined ? Number(draftVal) : undefined
        );
        const { sold, soldExactRatio } = calculateMakaliSold(availMakali, closeMakali, pricePerUnit);
        const itemRev = sold.totalKes; // Exact integer KES — zero decimal rounding drift!
        revenue += itemRev;
        unitsSold += soldExactRatio;
        const unitCost = item.buyingPrice ?? prod?.buyingPrice;
        if (unitCost !== undefined && unitCost > 0) {
          cogs += Math.round(soldExactRatio * unitCost * 100) / 100;
          costedRevenue += itemRev;
        }
        return;
      }

      const available =
        Number(item.openingPhysicalCount || 0) +
        Number(item.additions || 0) +
        Number(item.transfersIn || 0) -
        Number(item.transfersOut || 0) -
        Number(item.damages || 0) +
        Number(item.ownerAdjustments || 0);

      const closing =
        item.closingPhysicalCount !== undefined
          ? Number(item.closingPhysicalCount)
          : draftVal !== undefined
          ? Number(draftVal)
          : available;

      const sold = Math.round(Math.max(0, available - closing) * 100) / 100;
      const rate = item.sellingPrice || 0;
      const itemRev = Math.round(sold * rate * 100) / 100;
      const unitCost = item.buyingPrice ?? prod?.buyingPrice;

      revenue += itemRev;
      unitsSold += sold;
      if (unitCost !== undefined && unitCost > 0) {
        cogs += Math.round(sold * unitCost * 100) / 100;
        costedRevenue += itemRev;
      }
    });

    const totalExpenses = expenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);
    const grossProfit = Math.round((revenue - cogs) * 100) / 100;
    const netProfit = Math.round((grossProfit - totalExpenses) * 100) / 100;
    const costedShare = revenue > 0 ? Math.min(1, costedRevenue / revenue) : 0;
    const totalProducts = products.length || stockItems.length;

    return {
      shift,
      revenue: Math.round(revenue * 100) / 100,
      cogs: Math.round(cogs * 100) / 100,
      grossProfit,
      netProfit,
      totalExpenses,
      costedShare,
      unitsSold: Math.round(unitsSold * 100) / 100,
      countedCount,
      totalProducts,
      restocksCount,
    };
  }

  public getTopMovingDrinks(options?: { days?: number; limit?: number }) {
    const days = options?.days ?? 7;
    const limit = options?.limit ?? 8;
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;

    const products = this.getProducts();
    const productsMap = new Map(products.map((p) => [p.id, p]));
    const inventoryMap = new Map(
      Array.from(this.getCanonicalStockMap().entries()).map(([pid, entry]) => [pid, entry.quantityOnHand])
    );
    const shifts = this.getShifts().filter((s) => {
      const ts = new Date(s.closedAt || s.openedAt).getTime();
      return !isNaN(ts) && ts >= cutoff;
    });
    const shiftIds = new Set(shifts.map((s) => s.id));
    const allSSIs = this.getAllShiftStockItems().filter((i) => shiftIds.has(i.shiftId));

    const agg = new Map<
      string,
      {
        productId: string;
        name: string;
        category: string;
        unit: string;
        unitsSold: number;
        revenue: number;
        profit: number;
        hasCost: boolean;
        stockOnHand: number;
        reorderLevel: number;
      }
    >();

    allSSIs.forEach((item) => {
      const prod = productsMap.get(item.productId);
      const sold = Number(item.recordedSales || 0);
      let rev = 0;
      let profit = 0;
      let hasCost = false;

      if (prod && isKegProduct(prod)) {
        const kegSales = calculateKegShiftSales(item, prod);
        rev = item.expectedSalesValue ?? kegSales.revenue;
        if (rev <= 0 && sold <= 0) return;
        const buyCost = item.buyingPrice ?? prod.buyingPrice;
        hasCost = buyCost !== undefined && buyCost > 0;
        profit = hasCost ? Math.round((rev - kegSales.cogs) * 100) / 100 : 0;
      } else if (prod && isUnitPlusCashProduct(prod)) {
        const pricePerUnit = getMakaliUnitPrice(prod, item.sellingPrice);
        const availM = resolveAvailableMakali(item, prod);
        const closeM = resolveClosingMakali(item, prod);
        const { sold: soldM, soldExactRatio } = calculateMakaliSold(availM, closeM, pricePerUnit);
        rev = item.expectedSalesValue ?? soldM.totalKes;
        if (rev <= 0 && sold <= 0) return;
        const buyCost = item.buyingPrice ?? prod.buyingPrice;
        hasCost = buyCost !== undefined && buyCost > 0;
        profit = buyCost !== undefined && buyCost > 0 ? Math.round((rev - soldExactRatio * buyCost) * 100) / 100 : 0;
      } else {
        if (sold <= 0) return;
        const rate = prod?.sellingPrice || item.sellingPrice || 0;
        rev = Math.round(sold * rate * 100) / 100;
        const buyCost = item.buyingPrice ?? prod?.buyingPrice;
        hasCost = buyCost !== undefined && buyCost > 0;
        profit = buyCost !== undefined && buyCost > 0 ? Math.round((rev - sold * buyCost) * 100) / 100 : 0;
      }

      const existing = agg.get(item.productId);
      if (existing) {
        existing.unitsSold += sold;
        existing.revenue += rev;
        existing.profit += profit;
        existing.hasCost = existing.hasCost || hasCost;
      } else {
        agg.set(item.productId, {
          productId: item.productId,
          name: prod?.name || item.productName,
          category: prod?.category || 'OTHER',
          unit: prod?.unit || item.unit,
          unitsSold: sold,
          revenue: rev,
          profit,
          hasCost,
          stockOnHand: inventoryMap.get(item.productId) ?? 0,
          reorderLevel: prod?.reorderLevel ?? 5,
        });
      }
    });

    return Array.from(agg.values())
      .sort((a, b) => b.revenue - a.revenue || b.unitsSold - a.unitsSold)
      .slice(0, limit);
  }

  public getLowStockAlerts() {
    const products = this.getProducts();
    const canonicalMap = this.getCanonicalStockMap();

    return products
      .map((product) => {
        const entry = canonicalMap.get(product.id);
        const quantityOnHand = Number(entry?.quantityOnHand ?? 0);
        if (isKegProduct(product)) {
          const kegState = resolveInventoryKeg(entry, product);
          if (kegState.status === 'OK') return null;
          return {
            product,
            quantityOnHand,
            unitsOnHand: entry?.unitsOnHand,
            valueRemainder: entry?.valueRemainder,
            activeTankGrossKg: kegState.activeTankGrossKg,
            pendingTanks: kegState.pendingTanks,
            reorderLevel: getKegConfig(product).lowStockWeightKg,
            severity: (kegState.status === 'EMPTY' ? 'OUT' : 'LOW') as 'OUT' | 'LOW',
          };
        }
        const reorderLevel = Number(product.reorderLevel ?? 5);
        if (quantityOnHand > reorderLevel) return null;
        return {
          product,
          quantityOnHand,
          unitsOnHand: entry?.unitsOnHand,
          valueRemainder: entry?.valueRemainder,
          reorderLevel,
          severity: (quantityOnHand <= 0 ? 'OUT' : 'LOW') as 'OUT' | 'LOW',
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => a.quantityOnHand - b.quantityOnHand);
  }

  // --- Keg Tank Operations (Pending Queue, Active Weight, One-Tap Switch) ---

  public getKegAlerts(): Array<{
    product: Product;
    pricingMode: import('../types').KegPricingMode;
    activeTankGrossKg: number;
    netKg: number;
    pendingTanks: number;
    pendingTankList: PendingKegTank[];
    fullWeightKg: number;
    emptyWeightKg: number;
    lowStockWeightKg: number;
    sellingPricePerTank: number;
    buyingPricePerTank: number;
    sellingPricePerKg: number;
    buyingPricePerKg: number;
    status: KegStatus;
  }> {
    const products = this.getProducts().filter((p) => !p.isArchived && isKegProduct(p));
    const canonicalMap = this.getCanonicalStockMap();
    return products.map((product) => {
      const entry = canonicalMap.get(product.id);
      const cfg = getKegConfig(product, entry);
      const state = resolveInventoryKeg(entry, product);
      return {
        product,
        pricingMode: cfg.pricingMode,
        activeTankGrossKg: state.activeTankGrossKg,
        netKg: state.netKg,
        pendingTanks: state.pendingTanks,
        pendingTankList: state.pendingTankList,
        fullWeightKg: cfg.fullWeightKg,
        emptyWeightKg: cfg.emptyWeightKg,
        lowStockWeightKg: cfg.lowStockWeightKg,
        sellingPricePerTank: cfg.sellingPricePerTank,
        buyingPricePerTank: cfg.buyingPricePerTank,
        sellingPricePerKg: cfg.sellingPricePerKg,
        buyingPricePerKg: cfg.buyingPricePerKg,
        status: state.status,
      };
    });
  }

  public addKegPendingTank(params: {
    productId: string;
    count?: number;
    tank?: {
      fullWeightKg: number;
      emptyWeightKg?: number;
      netWeightKg?: number;
      sellingPrice?: number;
      buyingPrice?: number;
      note?: string;
    };
    actorName?: string;
    shiftId?: string;
    note?: string;
  }) {
    const product = this.getProducts().find((p) => p.id === params.productId);
    if (!product || !isKegProduct(product)) throw new Error('Keg not found.');
    const count = Math.max(1, Math.floor(Number(params.count ?? 1) || 1));
    const nowIso = new Date().toISOString();
    const bizId = this.getCurrentBusinessId();
    const activeShift = params.shiftId ? this.getShiftById(params.shiftId) : this.getActiveShift();
    const actor = params.actorName || 'Staff';

    const newTanks: PendingKegTank[] = Array.from({ length: count }, (_, idx) =>
      normalizePendingTank(
        {
          id: `keg-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
          netWeightKg: params.tank?.netWeightKg,
          emptyWeightKg: params.tank?.emptyWeightKg,
          fullWeightKg: params.tank?.fullWeightKg,
          sellingPrice: params.tank?.sellingPrice,
          buyingPrice: params.tank?.buyingPrice,
          addedAt: nowIso,
          addedBy: actor,
          note: params.tank?.note || params.note,
        },
        product,
        actor
      )
    );

    const currentInventory = this.getInventory();
    let inv = currentInventory.find((i) => i.productId === product.id);
    const prevState = resolveInventoryKeg(inv, product);
    const nextList = [...prevState.pendingTankList, ...newTanks];
    const nextPending = nextList.length;
    const compatQty = kegToCompatCount(prevState.activeTankGrossKg, nextList, product, inv);

    if (inv) {
      inv.activeTankGrossKg = prevState.activeTankGrossKg;
      inv.pendingTanks = nextPending;
      inv.pendingTankList = nextList;
      inv.quantityOnHand = compatQty;
      inv.updatedAt = nowIso;
    } else {
      inv = {
        id: `inv-${bizId}-${product.id}`,
        productId: product.id,
        quantityOnHand: compatQty,
        activeTankGrossKg: prevState.activeTankGrossKg,
        pendingTanks: nextPending,
        pendingTankList: nextList,
        updatedAt: nowIso,
      };
      currentInventory.push(inv);
    }
    this.saveCurrentInventory(currentInventory);

    const firstTank = newTanks[0];
    const isPerKg = product.kegPricingMode === 'PER_KG';
    const rateLabel = isPerKg
      ? `KES ${firstTank.sellingPrice.toLocaleString()}/kg`
      : `KES ${firstTank.sellingPrice.toLocaleString()}`;
    const tankSummary =
      count === 1
        ? `${firstTank.fullWeightKg}kg (empty ${firstTank.emptyWeightKg}kg) · ${rateLabel}`
        : `${count}× ${firstTank.fullWeightKg}kg · ${rateLabel}`;

    if (activeShift) {
      const allSSIs = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
      let ssi = allSSIs.find((s) => s.shiftId === activeShift.id && s.productId === product.id);
      if (!ssi) {
        ssi = this.buildShiftStockItem(activeShift.id, product, compatQty);
        ssi.openingTankGrossKg = prevState.activeTankGrossKg;
        ssi.openingPendingTanks = prevState.pendingTanks;
        ssi.openingPendingTankList = prevState.pendingTankList;
        ssi.closingGrossWeightKg = prevState.activeTankGrossKg;
        ssi.pendingTanks = nextPending;
        ssi.pendingTankList = nextList;
        ssi.tanksSwitchedCount = 0;
        ssi.tanksFinishedSoldKg = 0;
        ssi.tanksFinishedRevenue = 0;
        ssi.tanksFinishedCogs = 0;
        allSSIs.push(ssi);
      } else {
        const curKeg = resolveCurrentKeg(ssi, product);
        const ssiNextList = [...curKeg.pendingTankList, ...newTanks];
        ssi.closingGrossWeightKg = curKeg.activeTankGrossKg;
        ssi.pendingTankList = ssiNextList;
        ssi.pendingTanks = ssiNextList.length;
        ssi.closingPhysicalCount = kegToCompatCount(curKeg.activeTankGrossKg, ssiNextList, product, ssi);
      }
      ssi.additions = Number(ssi.additions || 0) + count;
      (ssi as any).updatedAt = nowIso;
      if (bizId && !ssi.businessId) ssi.businessId = bizId;
      this.recordLocalModification(ssi.id);
      this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, allSSIs, false);
      this.saveToFirestore(FIRESTORE_COLLECTIONS.SHIFT_STOCK_ITEMS, ssi.id, ssi);

      const additions = this.get<StockAdditionRecord[]>(STORAGE_KEYS.STOCK_ADDITIONS, []);
      const addRec: StockAdditionRecord = {
        id: `add-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        businessId: bizId,
        shiftId: activeShift.id,
        shiftNumber: activeShift.shiftNumber,
        productId: product.id,
        productName: product.name,
        quantity: count,
        workerName: actor,
        timestamp: nowIso,
        status: 'SAVED_LOCKED',
        isImmutable: false,
        adjustmentType: 'ADD',
        reason: params.tank?.note || params.note || `Added keg: ${tankSummary}`,
        updatedAt: nowIso,
        isReadByOwner: false,
      };
      additions.unshift(addRec);
      this.recordLocalModification(addRec.id);
      this.set(STORAGE_KEYS.STOCK_ADDITIONS, additions, false);
      this.saveToFirestore(FIRESTORE_COLLECTIONS.STOCK_ADDITIONS, addRec.id, addRec);
    }

    this.addEvent({
      type: 'ADDITION_RECORDED',
      title: `Keg Added: ${product.name}`,
      description: `${tankSummary} · Queued: ${nextPending}`,
      actorName: actor,
      severity: 'INFO',
    });

    this.notify();
    this.triggerCloudSync();
    return {
      activeTankGrossKg: prevState.activeTankGrossKg,
      pendingTanks: nextPending,
      pendingTankList: nextList,
      addedTank: firstTank,
    };
  }

  public removeKegPendingTank(params: {
    productId: string;
    tankId: string;
    shiftId?: string;
    actorName?: string;
  }) {
    const product = this.getProducts().find((p) => p.id === params.productId);
    if (!product || !isKegProduct(product)) throw new Error('Keg not found.');
    const nowIso = new Date().toISOString();
    const activeShift = params.shiftId ? this.getShiftById(params.shiftId) : this.getActiveShift();

    const currentInventory = this.getInventory();
    const inv = currentInventory.find((i) => i.productId === product.id);
    if (inv) {
      const curState = resolveInventoryKeg(inv, product);
      const nextList = curState.pendingTankList.filter((t) => t.id !== params.tankId);
      inv.pendingTankList = nextList;
      inv.pendingTanks = nextList.length;
      inv.quantityOnHand = kegToCompatCount(curState.activeTankGrossKg, nextList, product, inv);
      inv.updatedAt = nowIso;
      this.saveCurrentInventory(currentInventory);
    }

    if (activeShift) {
      const allSSIs = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
      const ssi = allSSIs.find((s) => s.shiftId === activeShift.id && s.productId === product.id);
      if (ssi) {
        const curKeg = resolveCurrentKeg(ssi, product);
        const nextList = curKeg.pendingTankList.filter((t) => t.id !== params.tankId);
        ssi.pendingTankList = nextList;
        ssi.pendingTanks = nextList.length;
        ssi.closingPhysicalCount = kegToCompatCount(curKeg.activeTankGrossKg, nextList, product, ssi);
        (ssi as any).updatedAt = nowIso;
        this.recordLocalModification(ssi.id);
        this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, allSSIs, false);
        this.saveToFirestore(FIRESTORE_COLLECTIONS.SHIFT_STOCK_ITEMS, ssi.id, ssi);
      }
    }

    this.notify();
    this.triggerCloudSync();
  }

  public updateKegWeight(params: {
    productId: string;
    grossWeightKg: number;
    shiftId?: string;
    actorName?: string;
  }) {
    const product = this.getProducts().find((p) => p.id === params.productId);
    if (!product || !isKegProduct(product)) throw new Error('Keg not found.');
    const activeShift = params.shiftId ? this.getShiftById(params.shiftId) : this.getActiveShift();
    const nowIso = new Date().toISOString();
    const bizId = this.getCurrentBusinessId();

    const ssiOverride = activeShift
      ? this.getShiftStockItems(activeShift.id).find((s) => s.productId === product.id)
      : undefined;
    const invOverride = this.getInventory().find((i) => i.productId === product.id);
    const activeOverride = ssiOverride || invOverride;
    const cleanGross = clampKegGrossKg(params.grossWeightKg, product, activeOverride);

    if (activeShift) {
      this.updateShiftStockItemRow({
        shiftId: activeShift.id,
        productId: product.id,
        closingGrossWeightKg: cleanGross,
      });
    } else {
      const currentInventory = this.getInventory();
      let inv = currentInventory.find((i) => i.productId === product.id);
      const prevState = resolveInventoryKeg(inv, product);
      const compatQty = kegToCompatCount(cleanGross, prevState.pendingTankList, product, inv);
      if (inv) {
        inv.activeTankGrossKg = cleanGross;
        inv.pendingTanks = prevState.pendingTanks;
        inv.pendingTankList = prevState.pendingTankList;
        inv.quantityOnHand = compatQty;
        inv.updatedAt = nowIso;
      } else {
        currentInventory.push({
          id: `inv-${bizId}-${product.id}`,
          productId: product.id,
          quantityOnHand: compatQty,
          activeTankGrossKg: cleanGross,
          pendingTanks: 0,
          pendingTankList: [],
          updatedAt: nowIso,
        });
      }
      this.saveCurrentInventory(currentInventory);
    }

    this.notify();
    this.triggerCloudSync();
    return { activeTankGrossKg: cleanGross, status: getKegStatus(cleanGross, product, activeOverride) };
  }

  public switchKegTank(params: {
    productId: string;
    shiftId?: string;
    actorName?: string;
  }) {
    const product = this.getProducts().find((p) => p.id === params.productId);
    if (!product || !isKegProduct(product)) throw new Error('Keg not found.');
    const activeShift = params.shiftId ? this.getShiftById(params.shiftId) : this.getActiveShift();
    const nowIso = new Date().toISOString();
    const bizId = this.getCurrentBusinessId();
    const actor = params.actorName || 'Staff';

    const currentInventory = this.getInventory();
    const inv = currentInventory.find((i) => i.productId === product.id);

    let switchedFullKg = getKegConfig(product, inv).fullWeightKg;

    if (activeShift) {
      const allSSIs = this.get<ShiftStockItem[]>(STORAGE_KEYS.SHIFT_STOCK_ITEMS, []);
      const ssi = allSSIs.find((s) => s.shiftId === activeShift.id && s.productId === product.id);
      if (!ssi) throw new Error('Keg not in active shift.');
      const curCfg = getKegConfig(product, ssi);
      const curState = resolveCurrentKeg(ssi, product);
      if (curState.activeTankGrossKg > curCfg.emptyWeightKg + 0.001) {
        throw new Error(`Finish current tank first (${curCfg.emptyWeightKg}kg).`);
      }
      if (curState.pendingTankList.length < 1) {
        throw new Error('Add a keg tank first.');
      }

      // Lock finished tank's exact sold kg, revenue, and COGS at its OWN specs (or constant per-kg rate) before switching
      const openState = resolveOpeningKeg(ssi, product);
      const prevSwitched = Math.max(0, Math.floor(Number(ssi.tanksSwitchedCount || 0)));
      const finishedTankNet = prevSwitched === 0 ? openState.netKg : curCfg.netPerTank;
      const isPerKg = curCfg.pricingMode === 'PER_KG';

      let finishedRev: number;
      let finishedCogs: number;
      if (isPerKg) {
        finishedRev = Math.round(finishedTankNet * curCfg.sellingPricePerKg * 100) / 100;
        finishedCogs =
          curCfg.buyingPricePerKg > 0 ? Math.round(finishedTankNet * curCfg.buyingPricePerKg * 100) / 100 : 0;
      } else {
        const curSellPrice =
          ssi.activeTankSellingPrice !== undefined && Number(ssi.activeTankSellingPrice) >= 0
            ? Number(ssi.activeTankSellingPrice)
            : Number(ssi.sellingPrice ?? curCfg.sellingPricePerTank) || curCfg.sellingPricePerTank;
        const curBuyPrice =
          ssi.activeTankBuyingPrice !== undefined && Number(ssi.activeTankBuyingPrice) >= 0
            ? Number(ssi.activeTankBuyingPrice)
            : Number(ssi.buyingPrice ?? curCfg.buyingPricePerTank) || curCfg.buyingPricePerTank;
        finishedRev = Math.round((finishedTankNet / curCfg.netPerTank) * curSellPrice * 100) / 100;
        finishedCogs =
          curBuyPrice > 0 ? Math.round((finishedTankNet / curCfg.netPerTank) * curBuyPrice * 100) / 100 : 0;
      }

      // Pop next queued tank with its own weight & prices (keeping per-kg rate locked when PER_KG)
      const [nextTank, ...remainingQueue] = curState.pendingTankList;
      switchedFullKg = nextTank.fullWeightKg;
      const nextSell = isPerKg ? curCfg.sellingPricePerKg : nextTank.sellingPrice;
      const nextBuy = isPerKg
        ? curCfg.buyingPricePerKg > 0
          ? curCfg.buyingPricePerKg
          : undefined
        : nextTank.buyingPrice;

      ssi.tanksFinishedSoldKg = Math.round((Number(ssi.tanksFinishedSoldKg || 0) + finishedTankNet) * 100) / 100;
      ssi.tanksFinishedRevenue = Math.round((Number(ssi.tanksFinishedRevenue || 0) + finishedRev) * 100) / 100;
      ssi.tanksFinishedCogs = Math.round((Number(ssi.tanksFinishedCogs || 0) + finishedCogs) * 100) / 100;
      ssi.tanksSwitchedCount = prevSwitched + 1;
      ssi.pendingTankList = remainingQueue;
      ssi.pendingTanks = remainingQueue.length;
      ssi.activeTankFullKg = nextTank.fullWeightKg;
      ssi.activeTankEmptyKg = nextTank.emptyWeightKg;
      ssi.activeTankSellingPrice = nextSell;
      if (nextBuy !== undefined) ssi.activeTankBuyingPrice = nextBuy;
      else delete ssi.activeTankBuyingPrice;
      ssi.closingGrossWeightKg = nextTank.fullWeightKg;

      const kegSales = calculateKegShiftSales(ssi, product, nextTank.fullWeightKg);
      ssi.closingPhysicalCount = kegToCompatCount(nextTank.fullWeightKg, remainingQueue, product, ssi);
      ssi.recordedSales = kegSales.soldTankFraction;
      ssi.expectedSalesValue = kegSales.revenue;
      (ssi as any).updatedAt = nowIso;
      if (bizId && !ssi.businessId) ssi.businessId = bizId;

      this.recordLocalModification(ssi.id);
      this.set(STORAGE_KEYS.SHIFT_STOCK_ITEMS, allSSIs, false);
      this.saveToFirestore(FIRESTORE_COLLECTIONS.SHIFT_STOCK_ITEMS, ssi.id, ssi);

      if (inv) {
        inv.activeTankGrossKg = nextTank.fullWeightKg;
        inv.activeTankFullKg = nextTank.fullWeightKg;
        inv.activeTankEmptyKg = nextTank.emptyWeightKg;
        inv.activeTankSellingPrice = nextSell;
        if (nextBuy !== undefined) inv.activeTankBuyingPrice = nextBuy;
        else delete inv.activeTankBuyingPrice;
        inv.pendingTankList = remainingQueue;
        inv.pendingTanks = remainingQueue.length;
        inv.quantityOnHand = ssi.closingPhysicalCount;
        inv.updatedAt = nowIso;
        this.saveCurrentInventory(currentInventory);
      }

      const movements = this.get<StockMovement[]>(STORAGE_KEYS.STOCK_MOVEMENTS, []);
      movements.unshift({
        id: `mov-${Date.now()}-${product.id}`,
        shiftId: activeShift.id,
        businessId: bizId,
        productId: product.id,
        productName: product.name,
        type: 'ADDITION',
        quantity: 1,
        unitPrice: nextTank.sellingPrice,
        timestamp: nowIso,
        note: `Switched keg to ${nextTank.fullWeightKg}kg (empty ${nextTank.emptyWeightKg}kg) by ${actor}`,
      });
      this.set(STORAGE_KEYS.STOCK_MOVEMENTS, movements, false);
    } else {
      const curCfg = getKegConfig(product, inv);
      const curState = resolveInventoryKeg(inv, product);
      if (curState.activeTankGrossKg > curCfg.emptyWeightKg + 0.001) {
        throw new Error(`Finish current tank first (${curCfg.emptyWeightKg}kg).`);
      }
      if (curState.pendingTankList.length < 1) {
        throw new Error('Add a keg tank first.');
      }
      const [nextTank, ...remainingQueue] = curState.pendingTankList;
      switchedFullKg = nextTank.fullWeightKg;
      if (inv) {
        inv.activeTankGrossKg = nextTank.fullWeightKg;
        inv.activeTankFullKg = nextTank.fullWeightKg;
        inv.activeTankEmptyKg = nextTank.emptyWeightKg;
        inv.activeTankSellingPrice = nextTank.sellingPrice;
        if (nextTank.buyingPrice !== undefined) inv.activeTankBuyingPrice = nextTank.buyingPrice;
        else delete inv.activeTankBuyingPrice;
        inv.pendingTankList = remainingQueue;
        inv.pendingTanks = remainingQueue.length;
        inv.quantityOnHand = kegToCompatCount(nextTank.fullWeightKg, remainingQueue, product, inv);
        inv.updatedAt = nowIso;
        this.saveCurrentInventory(currentInventory);
      }
    }

    this.addEvent({
      type: 'INFO',
      title: `Keg Switched: ${product.name}`,
      description: `New active tank: ${switchedFullKg}kg full`,
      actorName: actor,
      severity: 'SUCCESS',
    });

    this.notify();
    this.triggerCloudSync();
    return { activeTankGrossKg: switchedFullKg };
  }

  public getHandoverTrail(limit = 12) {
    const shifts = [...this.getShifts()]
      .filter((s) => s.shiftNumber !== 'SH-261022-676' && !s.shiftNumber?.includes('261022-676'))
      .sort((a, b) => new Date(b.openedAt).getTime() - new Date(a.openedAt).getTime());

    const discrepancies = this.getDiscrepancies();
    const discByShift = new Map<string, Discrepancy[]>();
    discrepancies.forEach((d) => {
      const list = discByShift.get(d.shiftId);
      if (list) list.push(d);
      else discByShift.set(d.shiftId, [d]);
    });

    return shifts.slice(0, limit).map((shift, idx) => {
      const olderShift = shifts[idx + 1];
      const shiftDiscs = discByShift.get(shift.id) || [];
      const openingIssues = shiftDiscs.filter((d) => d.previousShiftId || d.responsibleWorkerName);
      const flaggedIssues = shiftDiscs.filter((d) => d.status !== 'RESOLVED');

      return {
        shift,
        previousWorkerName: shift.previousWorkerName || olderShift?.workerName,
        previousShiftNumber: olderShift?.shiftNumber,
        previousClosedAt: olderShift?.closedAt,
        openingIssues,
        flaggedCount: flaggedIssues.length,
      };
    });
  }

  // --- Shared General Bar Products Container & Selective Business Assignment ---

  private raceTimeout<T>(promise: Promise<T>, ms = 2500): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), ms);
      promise.then(
        (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        }
      );
    });
  }

  public getGeneralProducts(): GeneralProduct[] {
    const list = this.get<GeneralProduct[]>(STORAGE_KEYS.GENERAL_PRODUCTS, []);
    return [...list].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  }

  public async fetchGeneralProducts(): Promise<GeneralProduct[]> {
    if (typeof window === 'undefined') {
      return this.getGeneralProducts();
    }

    let items: GeneralProduct[] | null = null;

    try {
      const resp = await this.raceTimeout(fetch('/api/dev/general-products'), 5000);
      if (resp.ok) {
        const json = await resp.json();
        if (json?.success && Array.isArray(json.items)) {
          items = (json.items as GeneralProduct[])
            .filter((item) => item && item.id && item.name)
            .sort((a, b) => a.name.localeCompare(b.name));
        }
      }
    } catch {
      // fallback to direct Firestore below
    }

    if (!items && db && (await firestoreReachablePromise)) {
      try {
        const q = query(collection(db, FIRESTORE_COLLECTIONS.GENERAL_PRODUCTS), limit(500));
        const snap = await this.raceTimeout(getDocs(q), 3000);
        items = snap.docs
          .map((d) => d.data() as GeneralProduct)
          .filter((item) => item && item.id && item.name)
          .sort((a, b) => a.name.localeCompare(b.name));
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, FIRESTORE_COLLECTIONS.GENERAL_PRODUCTS);
      }
    }

    if (items) {
      this.isRemoteMutating = true;
      this.set(STORAGE_KEYS.GENERAL_PRODUCTS, items, false);
      this.isRemoteMutating = false;
      this.notifySubscribersOnly();
      return items;
    }

    return this.getGeneralProducts();
  }

  public async upsertGeneralProduct(input: {
    id?: string;
    name: string;
    buyingPrice: number;
    sellingPrice: number;
    category?: ProductCategory;
    unit?: ProductUnit;
  }): Promise<GeneralProduct> {
    const cleanName = input.name.trim().slice(0, 150);
    if (!cleanName) {
      throw new Error('Product name is required.');
    }
    const buyingPrice = Math.max(0, Number(input.buyingPrice) || 0);
    const sellingPrice = Math.max(0, Number(input.sellingPrice) || 0);
    if (sellingPrice <= 0) {
      throw new Error('Selling price must be greater than 0.');
    }

    const current = this.getGeneralProducts();
    const duplicate = current.find(
      (p) => p.name.trim().toLowerCase() === cleanName.toLowerCase() && p.id !== input.id
    );
    if (duplicate) {
      throw new Error(`"${cleanName}" is already in the general list.`);
    }

    const slug = cleanName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40);
    const cleanId = (
      input.id || `gen-${slug || 'drink'}-${Date.now().toString(36)}`
    ).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);

    const existing = current.find((p) => p.id === cleanId);
    const record: GeneralProduct = {
      id: cleanId,
      name: cleanName,
      buyingPrice,
      sellingPrice,
      category: (input.category || existing?.category || 'BEER') as ProductCategory,
      unit: (input.unit || existing?.unit || 'BOTTLE') as ProductUnit,
      updatedAt: new Date().toISOString(),
    };

    const next = current.filter((p) => p.id !== cleanId);
    next.push(record);
    next.sort((a, b) => a.name.localeCompare(b.name));
    this.set(STORAGE_KEYS.GENERAL_PRODUCTS, next, false);

    let persisted = false;
    if (typeof window !== 'undefined') {
      try {
        const resp = await this.raceTimeout(
          fetch('/api/dev/general-products', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(record),
          }),
          5000
        );
        if (resp.ok) persisted = true;
      } catch {
        // fallback to direct Firestore
      }
    }

    if (!persisted && db && this.isOnline() && (await firestoreReachablePromise)) {
      try {
        await this.raceTimeout(
          setDoc(doc(db, FIRESTORE_COLLECTIONS.GENERAL_PRODUCTS, cleanId), record, { merge: true }),
          3000
        );
        persisted = true;
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `${FIRESTORE_COLLECTIONS.GENERAL_PRODUCTS}/${cleanId}`);
      }
    }

    if (!persisted) {
      this.queueOfflineOperation(`SAVE_${FIRESTORE_COLLECTIONS.GENERAL_PRODUCTS}`, {
        docId: cleanId,
        data: record,
      });
    }

    this.notify();
    return record;
  }

  public async deleteGeneralProduct(id: string): Promise<void> {
    if (!id) return;
    const cleanId = String(id).replace(/[^a-zA-Z0-9_-]/g, '_');
    const current = this.getGeneralProducts().filter((p) => p.id !== id && p.id !== cleanId);
    this.set(STORAGE_KEYS.GENERAL_PRODUCTS, current, false);

    let deleted = false;
    if (typeof window !== 'undefined') {
      try {
        const resp = await this.raceTimeout(
          fetch(`/api/dev/general-products/${encodeURIComponent(cleanId)}`, { method: 'DELETE' }),
          5000
        );
        if (resp.ok) deleted = true;
      } catch {
        // fallback
      }
    }

    if (!deleted && db && this.isOnline() && (await firestoreReachablePromise)) {
      try {
        await this.raceTimeout(
          deleteDoc(doc(db, FIRESTORE_COLLECTIONS.GENERAL_PRODUCTS, cleanId)),
          3000
        );
        deleted = true;
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `${FIRESTORE_COLLECTIONS.GENERAL_PRODUCTS}/${cleanId}`);
      }
    }

    if (!deleted) {
      this.queueOfflineOperation(`DELETE_${FIRESTORE_COLLECTIONS.GENERAL_PRODUCTS}`, { docId: cleanId });
    }

    this.notify();
  }

  public async fetchAllBusinessesForDeveloper(): Promise<BusinessProfile[]> {
    if (typeof window === 'undefined') {
      return this.get<BusinessProfile[]>(STORAGE_KEYS.BUSINESSES, []);
    }

    let list: BusinessProfile[] | null = null;
    try {
      const resp = await this.raceTimeout(fetch('/api/dev/businesses'), 5000);
      if (resp.ok) {
        const json = await resp.json();
        if (json?.success && Array.isArray(json.items)) {
          list = (json.items as BusinessProfile[])
            .filter((b) => b && b.id && b.name)
            .sort((a, b) => a.name.localeCompare(b.name));
        }
      }
    } catch {
      // fallback
    }

    if (!list && db && (await firestoreReachablePromise)) {
      try {
        const snap = await this.raceTimeout(
          getDocs(query(collection(db, FIRESTORE_COLLECTIONS.BUSINESSES), limit(200))),
          3000
        );
        list = snap.docs
          .map((d) => d.data() as BusinessProfile)
          .filter((b) => b && b.id && b.name)
          .sort((a, b) => a.name.localeCompare(b.name));
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, FIRESTORE_COLLECTIONS.BUSINESSES);
      }
    }

    if (list) {
      this.isRemoteMutating = true;
      this.set(STORAGE_KEYS.BUSINESSES, list, false);
      this.isRemoteMutating = false;
      return list;
    }

    return this.get<BusinessProfile[]>(STORAGE_KEYS.BUSINESSES, []);
  }

  public async fetchProductsForBusiness(bizId: string): Promise<Product[]> {
    if (!bizId) return [];
    if (typeof window === 'undefined') {
      return this.getProducts(true, bizId);
    }

    try {
      const resp = await this.raceTimeout(
        fetch(`/api/dev/businesses/${encodeURIComponent(bizId)}/products`),
        5000
      );
      if (resp.ok) {
        const json = await resp.json();
        if (json?.success && Array.isArray(json.items)) {
          return json.items as Product[];
        }
      }
    } catch {
      // fallback
    }

    if (db && (await firestoreReachablePromise)) {
      try {
        const q = query(
          collection(db, FIRESTORE_COLLECTIONS.PRODUCTS),
          where('businessId', '==', bizId),
          limit(500)
        );
        const snap = await this.raceTimeout(getDocs(q), 3000);
        return snap.docs.map((d) => d.data() as Product).filter((p) => p && p.id);
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, FIRESTORE_COLLECTIONS.PRODUCTS);
      }
    }

    return this.getProducts(true, bizId);
  }

  public async assignGeneralProductsToBusiness(
    bizId: string,
    templates: GeneralProduct[]
  ): Promise<Product[]> {
    if (!bizId || !templates.length) return [];

    const existingRemote = await this.fetchProductsForBusiness(bizId);
    const existingTemplateIds = new Set(
      existingRemote.map((p) => p.sourceTemplateId).filter((v): v is string => !!v)
    );
    const existingNames = new Set(
      existingRemote.map((p) => (p.name || '').trim().toLowerCase()).filter(Boolean)
    );

    const now = new Date().toISOString();
    const createdProducts: Product[] = [];
    const createdInventory: Array<InventoryItem & { businessId: string }> = [];

    templates.forEach((tpl, index) => {
      const cleanName = (tpl.name || '').trim().slice(0, 150);
      if (!cleanName) return;
      if (existingTemplateIds.has(tpl.id) || existingNames.has(cleanName.toLowerCase())) {
        return;
      }
      existingNames.add(cleanName.toLowerCase());

      const uniqueSuffix = `${Date.now().toString(36)}${index.toString(36)}`;
      const prodId = `prod-${uniqueSuffix}-${Math.random().toString(36).substring(2, 6)}`.slice(0, 128);
      const product: Product = {
        id: prodId,
        businessId: bizId,
        sourceTemplateId: tpl.id,
        name: cleanName,
        category: tpl.category || 'BEER',
        unit: tpl.unit || 'BOTTLE',
        sellingPrice: Math.max(0, Number(tpl.sellingPrice) || 0),
        buyingPrice: Math.max(0, Number(tpl.buyingPrice) || 0),
        reorderLevel: 5,
        isArchived: false,
      };
      createdProducts.push(product);

      const invId = `inv-${bizId}-${prodId}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
      createdInventory.push({
        id: invId,
        businessId: bizId,
        productId: prodId,
        quantityOnHand: 0,
        updatedAt: now,
      });
    });

    if (createdProducts.length === 0) return [];

    // Update local caches cleanly without wiping other businesses
    const localProducts = this.get<Product[]>(STORAGE_KEYS.PRODUCTS, []);
    this.set(STORAGE_KEYS.PRODUCTS, [...localProducts, ...createdProducts], false);

    const invMap = this.get<Record<string, InventoryItem[]>>(STORAGE_KEYS.INVENTORY_MAP, {});
    invMap[bizId] = [...(invMap[bizId] || []), ...createdInventory];
    this.set(STORAGE_KEYS.INVENTORY_MAP, invMap, false);

    const writeOps: Array<{ coll: string; id: string; data: any }> = [];
    createdProducts.forEach((p) => {
      writeOps.push({ coll: FIRESTORE_COLLECTIONS.PRODUCTS, id: p.id, data: { ...p, updatedAt: now } });
    });
    createdInventory.forEach((inv) => {
      writeOps.push({ coll: FIRESTORE_COLLECTIONS.INVENTORY, id: inv.id!, data: inv });
    });

    let persisted = false;
    if (typeof window !== 'undefined') {
      try {
        const resp = await this.raceTimeout(
          fetch('/api/dev/save-records', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ operations: writeOps }),
          }),
          6000
        );
        if (resp.ok) persisted = true;
      } catch {
        // fallback to direct Firestore below
      }
    }

    if (!persisted && db && this.isOnline() && (await firestoreReachablePromise)) {
      try {
        for (let i = 0; i < writeOps.length; i += 200) {
          const chunk = writeOps.slice(i, i + 200);
          const batch = writeBatch(db);
          chunk.forEach((op) => {
            batch.set(doc(db, op.coll, op.id), JSON.parse(JSON.stringify(op.data)), { merge: true });
          });
          await this.raceTimeout(batch.commit(), 3000);
        }
        persisted = true;
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, FIRESTORE_COLLECTIONS.PRODUCTS);
      }
    }

    if (!persisted) {
      writeOps.forEach((op) => {
        this.queueOfflineOperation(`SAVE_${op.coll}`, { docId: op.id, data: op.data });
      });
    }

    this.notify();
    return createdProducts;
  }
}

export const store = new StoreService();
