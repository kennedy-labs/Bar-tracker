import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { User, Shift, ShiftStockItem, Expense, StockAdditionRecord } from '../../types';
import { store } from '../../services/store';
import { ShiftOpeningWizard } from './ShiftOpeningWizard';
import { StartScreen } from './StartScreen';
import { IncomingTransferBanner } from '../common/IncomingTransferBanner';
import { QuickActionSheet, QuickActionMode } from './QuickActionSheet';
import { GuidedCountWizard } from './GuidedCountWizard';
import { InterBusinessDispatchModal } from './InterBusinessDispatchModal';
import {
  isUnitPlusCashProduct,
  getMakaliUnitPrice,
  normalizeMakali,
  decimalToMakali,
  makaliToCompatNumber,
  formatMakaliDelta,
} from '../../utils/makali';
import {
  CheckCircle2,
  PackagePlus,
  Banknote,
  ClipboardCheck,
  X,
  Truck,
  Trash2,
  Edit2,
  LogOut,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';

interface GuidedCounterWorkspaceProps {
  currentUser: User;
  initialOpenWizard?: boolean;
  isSettingUpShift?: boolean;
  onRequestStartShift?: () => void;
  onCancelSetup?: () => void;
  onShiftStarted?: () => void;
  onShiftSubmitted?: (closedShift: Shift) => void;
  onShiftDiscarded?: () => void;
}

export const GuidedCounterWorkspace: React.FC<GuidedCounterWorkspaceProps> = ({
  currentUser,
  initialOpenWizard = false,
  isSettingUpShift = false,
  onRequestStartShift,
  onCancelSetup,
  onShiftStarted,
  onShiftSubmitted,
  onShiftDiscarded,
}) => {
  const [storeTick, setStoreTick] = useState(0);
  useEffect(() => {
    return store.subscribe(() => setStoreTick((t) => t + 1));
  }, []);

  const [localSetup, setLocalSetup] = useState<boolean>(false);
  const [wizardMode, setWizardMode] = useState<'COUNT' | 'DRAWER' | null>(
    initialOpenWizard ? 'COUNT' : null
  );
  const [isRevisingFloats, setIsRevisingFloats] = useState<boolean>(false);
  const [quickActionMode, setQuickActionMode] = useState<QuickActionMode | null>(null);
  const [quickActionProductId, setQuickActionProductId] = useState<string | undefined>(undefined);
  const [showDispatchModal, setShowDispatchModal] = useState<boolean>(false);
  const [showDiscardModal, setShowDiscardModal] = useState<boolean>(false);
  const [expensesExpanded, setExpensesExpanded] = useState<boolean>(false);
  const [activityExpanded, setActivityExpanded] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [editingAdditionId, setEditingAdditionId] = useState<string | null>(null);
  const [editingQtyStr, setEditingQtyStr] = useState<string>('');
  const [editingUnitsStr, setEditingUnitsStr] = useState<string>('');
  const [editingKesStr, setEditingKesStr] = useState<string>('');

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3200);
  }, []);

  const floatPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const floatTouchStartRef = useRef<{ x: number; y: number } | null>(null);

  const startFloatLongPress = (clientX: number, clientY: number) => {
    floatTouchStartRef.current = { x: clientX, y: clientY };
    if (floatPressTimerRef.current) clearTimeout(floatPressTimerRef.current);
    floatPressTimerRef.current = setTimeout(() => {
      floatPressTimerRef.current = null;
      setIsRevisingFloats(true);
    }, 500);
  };

  const cancelFloatLongPress = () => {
    if (floatPressTimerRef.current) {
      clearTimeout(floatPressTimerRef.current);
      floatPressTimerRef.current = null;
    }
  };

  const moveFloatLongPress = (clientX: number, clientY: number) => {
    if (!floatTouchStartRef.current) return;
    if (
      Math.abs(clientX - floatTouchStartRef.current.x) > 10 ||
      Math.abs(clientY - floatTouchStartRef.current.y) > 10
    ) {
      cancelFloatLongPress();
    }
  };

  const activeShift = store.getActiveShift();
  const activeShiftId = activeShift?.id || '';
  const products = useMemo(() => store.getProducts(), [storeTick]);
  const inventory = useMemo(() => store.getCanonicalInventory(), [storeTick]);
  const incomingTransfers = useMemo(() => store.getPendingIncomingTransfers(), [storeTick]);
  const partners = useMemo(() => store.getPartners(), [storeTick]);

  const shiftStockItems: ShiftStockItem[] = useMemo(
    () => (activeShiftId ? store.getShiftStockItems(activeShiftId) : []),
    [activeShiftId, storeTick]
  );
  const expenses: Expense[] = useMemo(
    () => (activeShiftId ? store.getExpenses(activeShiftId) : []),
    [activeShiftId, storeTick]
  );
  const stockAdditions: StockAdditionRecord[] = useMemo(() => {
    if (!activeShiftId) return [];
    return [...store.getStockAdditions(activeShiftId)].sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    );
  }, [activeShiftId, storeTick]);

  const liveEstimate = useMemo(
    () => (activeShiftId ? store.getLiveShiftEstimate(activeShiftId) : null),
    [activeShiftId, storeTick]
  );

  const shiftStartStr = activeShift?.openedAt
    ? new Date(activeShift.openedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';

  return (
    <div className="space-y-4 max-w-4xl mx-auto">
      {toastMessage && (
        <div className="fixed top-14 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-[var(--radius-panel)] bg-surface-2 border border-line-strong text-content text-xs font-semibold shadow-xl flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

      <IncomingTransferBanner transfers={incomingTransfers} />

      {/* SCENARIO 1: NO ACTIVE SHIFT -> LANDING PAGE OR EXPLICIT SHIFT SETUP */}
      {!activeShift ? (
        isSettingUpShift || localSetup ? (
          <ShiftOpeningWizard
            products={products}
            inventory={inventory}
            workerName={currentUser.name}
            onCancel={() => {
              setLocalSetup(false);
              onCancelSetup?.();
            }}
            onConfirmOpen={({
              openingCoinsFloat,
              openingCashFloat,
              openingMpesaBalance,
              physicalCounts,
              measuredCounts,
              kegCounts,
              inconsistencyNote,
            }) => {
              store.openShift({
                workerId: currentUser.id,
                workerName: currentUser.name,
                openingCoinsFloat,
                openingCashFloat,
                openingMpesaBalance,
                physicalCounts,
                measuredCounts,
                kegCounts,
                inconsistencyNote,
              });
              setWizardMode(null);
              setLocalSetup(false);
              onShiftStarted?.();
              showToast('Shift started.');
            }}
          />
        ) : (
          <StartScreen
            currentUser={currentUser}
            onStartShift={() => {
              if (onRequestStartShift) {
                onRequestStartShift();
              } else {
                setLocalSetup(true);
              }
            }}
            onGoToCounter={() => {}}
            onGoToEndShift={() => {}}
          />
        )
      ) : isRevisingFloats ? (
        <ShiftOpeningWizard
          products={products}
          inventory={inventory}
          workerName={activeShift.workerName}
          isRevision={true}
          onCancel={() => setIsRevisingFloats(false)}
          onConfirmOpen={({ openingCoinsFloat, openingCashFloat, openingMpesaBalance }) => {
            store.updateShiftOpeningFloats(activeShift.id, {
              openingCoinsFloat,
              openingCashFloat,
              openingMpesaBalance,
            });
            setIsRevisingFloats(false);
            showToast('Opening floats updated.');
          }}
        />
      ) : wizardMode ? (
        /* SCENARIO 2B: CLOSING COUNT OR INCOME GENERATED (DRAWER) */
        <GuidedCountWizard
          shift={activeShift}
          products={products}
          shiftStockItems={shiftStockItems}
          stockAdditions={stockAdditions}
          initialMode={wizardMode}
          onExitToHub={() => setWizardMode(null)}
          onShiftClosed={(closed) => {
            setWizardMode(null);
            setLocalSetup(false);
            onShiftSubmitted?.(closed);
          }}
          onToast={showToast}
        />
      ) : (
        /* SCENARIO 2A: ACTIVE SHIFT ACTION HUB */
        (() => {
          const countedCount = liveEstimate?.countedCount || 0;
          const totalProducts = liveEstimate?.totalProducts || products.length;
          const allCounted = totalProducts > 0 && countedCount >= totalProducts;
          const handleSubmitShiftClick = () => {
            if (countedCount === 0) {
              showToast('Record closing count first.');
              setWizardMode('COUNT');
              return;
            }
            setWizardMode('DRAWER');
          };

          return (
        <div className="space-y-4 pb-6">
          {/* Shift Header & Live Stats */}
          <div className="bg-surface border border-line rounded-[var(--radius-card)] p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-line-soft">
              <div className="min-w-0">
                <div className="text-base font-display font-bold text-content truncate">
                  {activeShift.workerName}
                </div>
                <div className="text-xs text-muted font-mono tabular-nums">
                  {shiftStartStr} · <span className="text-warn font-semibold">Draft</span>
                  {activeShift.previousWorkerName ? ` · from ${activeShift.previousWorkerName}` : ''}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowDiscardModal(true)}
                  aria-label="Exit shift"
                  className="min-h-[40px] px-3 rounded-[var(--radius-control)] bg-surface-2 hover:bg-danger-tint border border-line hover:border-danger-line text-xs font-semibold text-muted hover:text-danger flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Exit</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 divide-x divide-line-soft bg-ink-soft border border-line rounded-[var(--radius-panel)] py-3 text-center">
              <div className="px-2">
                <span className="text-[11px] font-medium text-muted block">Sales</span>
                <span className="text-sm sm:text-base font-mono font-bold text-success tabular-nums">
                  {(liveEstimate?.revenue || 0).toLocaleString()}
                </span>
              </div>
              <div className="px-2">
                <span className="text-[11px] font-medium text-muted block">Expenses</span>
                <span className="text-sm sm:text-base font-mono font-bold text-warn tabular-nums">
                  {(liveEstimate?.totalExpenses || 0).toLocaleString()}
                </span>
              </div>
              <button
                type="button"
                aria-label="Floats"
                onTouchStart={(e) => e.touches[0] && startFloatLongPress(e.touches[0].clientX, e.touches[0].clientY)}
                onTouchMove={(e) => e.touches[0] && moveFloatLongPress(e.touches[0].clientX, e.touches[0].clientY)}
                onTouchEnd={cancelFloatLongPress}
                onTouchCancel={cancelFloatLongPress}
                onMouseDown={(e) => {
                  if (e.button === 0) startFloatLongPress(e.clientX, e.clientY);
                }}
                onMouseUp={cancelFloatLongPress}
                onMouseLeave={cancelFloatLongPress}
                onContextMenu={(e) => {
                  e.preventDefault();
                  cancelFloatLongPress();
                  setIsRevisingFloats(true);
                }}
                className="px-2 select-none cursor-pointer focus:outline-none hover:bg-surface-2/40 transition-colors"
              >
                <span className="text-[11px] font-medium text-muted block">Floats</span>
                <span className="text-sm sm:text-base font-mono font-bold text-content tabular-nums">
                  {(
                    Number(activeShift.openingCoinsFloat || 0) +
                    Number(activeShift.openingCashFloat || 0) +
                    Number(activeShift.openingMpesaBalance || 0)
                  ).toLocaleString()}
                </span>
              </button>
            </div>
          </div>

          {/* Primary Quick Stock Button */}
          <button
            type="button"
            onClick={() => {
              setQuickActionProductId(undefined);
              setQuickActionMode('RESTOCK');
            }}
            className="w-full min-h-[52px] px-4 sm:px-5 rounded-[var(--radius-panel)] bg-surface hover:bg-surface-2 border border-line flex items-center justify-between gap-2 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2.5">
              <PackagePlus className="w-5 h-5 text-success shrink-0" />
              <span className="text-sm font-bold text-content">+/- Stock</span>
            </div>
            <span className="text-xs font-mono font-bold text-muted">→</span>
          </button>

          {/* Closing Count CTA */}
          <button
            type="button"
            onClick={() => setWizardMode('COUNT')}
            className="w-full min-h-[52px] px-4 sm:px-5 py-3 rounded-[var(--radius-panel)] bg-info-tint hover:bg-info-line/35 border border-info-line text-content font-bold text-sm sm:text-base flex items-center justify-between gap-3 transition-colors active:scale-[0.99] cursor-pointer"
          >
            <div className="flex items-center gap-2.5 min-w-0 text-left">
              <ClipboardCheck className="w-5 h-5 text-info shrink-0" />
              <span className="truncate">Closing Count</span>
            </div>
            <span className="text-xs font-mono font-bold text-info tabular-nums shrink-0">
              {countedCount > 0 ? `${countedCount}/${totalProducts} →` : '→'}
            </span>
          </button>

          {/* Secondary Tools Row */}
          {partners.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setShowDispatchModal(true)}
                className="min-h-[42px] px-3.5 rounded-[var(--radius-control)] bg-surface border border-line hover:bg-surface-2 text-xs font-semibold text-content flex items-center gap-2 cursor-pointer"
              >
                <Truck className="w-4 h-4 text-info" />
                <span>Transfer</span>
              </button>
            </div>
          )}

          {/* Collapsible Shift Expenses Card */}
          <div className="bg-surface border border-line rounded-[var(--radius-card)] p-4">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setExpensesExpanded((v) => !v)}
                aria-expanded={expensesExpanded}
                className="flex-1 min-w-0 min-h-[38px] flex items-center gap-2 text-left cursor-pointer"
              >
                <Banknote className="w-4 h-4 text-danger shrink-0" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-content truncate">
                  Expenses
                </h3>
                <span className="text-xs font-mono font-bold text-warn tabular-nums shrink-0">
                  KES {expenses.reduce((sum, e) => sum + Number(e.amount || 0), 0).toLocaleString()}
                </span>
                {expensesExpanded ? (
                  <ChevronUp className="w-4 h-4 text-muted shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-muted shrink-0" />
                )}
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setQuickActionProductId(undefined);
                  setQuickActionMode('EXPENSE');
                }}
                className="min-h-[38px] px-3 rounded-[var(--radius-control)] bg-surface-2 hover:bg-surface-3 border border-line text-xs font-semibold text-content cursor-pointer shrink-0"
              >
                + Add
              </button>
            </div>

            {expensesExpanded && (
              <div className="mt-3">
                {expenses.length === 0 ? (
                  <div className="py-3 text-center text-xs text-muted border-t border-line-soft">
                    None
                  </div>
                ) : (
                  <div className="divide-y divide-line-soft border-t border-line-soft">
                    {expenses.map((exp) => (
                      <div key={exp.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-semibold text-content truncate">{exp.description}</div>
                          <div className="text-[11px] text-muted">
                            {new Date(exp.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <span className="font-mono font-bold text-danger tabular-nums">
                            -KES {Number(exp.amount || 0).toLocaleString()}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              store.deleteExpense(exp.id);
                              showToast('Expense removed.');
                            }}
                            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-muted hover:text-danger hover:bg-danger-tint/40 cursor-pointer"
                            aria-label="Remove expense"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Collapsible Shift Analytics / Actions Log */}
          {stockAdditions.length > 0 && (() => {
            const visibleActions = activityExpanded ? stockAdditions : stockAdditions.slice(0, 1);
            return (
              <div className="bg-surface border border-line rounded-[var(--radius-card)] p-4 space-y-3">
                <button
                  type="button"
                  onClick={() => setActivityExpanded((v) => !v)}
                  aria-expanded={activityExpanded}
                  className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-muted">
                      Activity
                    </h3>
                    <span className="text-xs font-mono text-faint tabular-nums">
                      {stockAdditions.length}
                    </span>
                  </div>
                  {stockAdditions.length > 1 && (
                    activityExpanded ? (
                      <ChevronUp className="w-4 h-4 text-muted shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-muted shrink-0" />
                    )
                  )}
                </button>

                <div className="space-y-1">
                  {visibleActions.map((ev, idx) => {
                    const isLatest = idx === 0;
                    const evProd = products.find((p) => p.id === ev.productId);
                    const isEvMakali = isUnitPlusCashProduct(evProd);
                    const evPrice = getMakaliUnitPrice(evProd);
                    const evDeltaLabel = isEvMakali
                      ? formatMakaliDelta(ev.quantity, evPrice, ev.units, ev.valueRemainder, evProd)
                      : ev.quantity >= 0
                      ? `+${ev.quantity}`
                      : `${ev.quantity}`;

                    return (
                      <div
                        key={ev.id}
                        className={
                          isLatest
                            ? 'p-3 rounded-[var(--radius-panel)] bg-ink-soft border border-line flex items-center justify-between gap-2 text-xs'
                            : 'ml-3 pl-3 border-l-2 border-line-soft py-2 flex items-center justify-between gap-2 text-xs relative'
                        }
                      >
                        {!isLatest && (
                          <span className="w-2 h-2 rounded-full bg-surface-3 border border-line-strong absolute -left-[5px] top-1/2 -translate-y-1/2" />
                        )}
                        {editingAdditionId === ev.id ? (
                          <div className="flex flex-wrap items-center gap-2 flex-1">
                            <span className="text-content font-semibold truncate">{ev.productName}</span>
                            {isEvMakali ? (
                              <>
                                <input
                                  type="number"
                                  min="0"
                                  step="1"
                                  inputMode="numeric"
                                  value={editingUnitsStr}
                                  onChange={(e) => setEditingUnitsStr(e.target.value)}
                                  aria-label="Edit units"
                                  className="w-16 min-h-[36px] bg-ink-soft border border-line-strong rounded-lg px-2 text-center font-mono text-content"
                                />
                                <span className="text-[11px] text-muted">u</span>
                                <input
                                  type="number"
                                  min="0"
                                  step="1"
                                  inputMode="numeric"
                                  value={editingKesStr}
                                  onChange={(e) => setEditingKesStr(e.target.value)}
                                  aria-label="Edit KES value"
                                  className="w-20 min-h-[36px] bg-ink-soft border border-line-strong rounded-lg px-2 text-center font-mono text-content"
                                />
                                <span className="text-[11px] text-muted">sh</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const u = Math.max(0, Math.floor(Number(editingUnitsStr) || 0));
                                    const rem = Math.max(0, Math.round(Number(editingKesStr) || 0));
                                    const norm = normalizeMakali(u, rem, evPrice);
                                    if (norm.totalKes > 0) {
                                      const isNeg = ev.quantity < 0 || ev.adjustmentType === 'REDUCE';
                                      store.updateStockAddition(ev.id, {
                                        quantity: isNeg
                                          ? -makaliToCompatNumber(norm.totalKes, evPrice)
                                          : makaliToCompatNumber(norm.totalKes, evPrice),
                                        units: norm.units,
                                        valueRemainder: norm.remainderKes,
                                      });
                                      showToast('Updated.');
                                    }
                                    setEditingAdditionId(null);
                                  }}
                                  className="min-h-[36px] px-3 rounded-lg bg-brand text-brand-ink font-bold cursor-pointer"
                                >
                                  Save
                                </button>
                              </>
                            ) : (
                              <>
                                <input
                                  type="number"
                                  step="any"
                                  value={editingQtyStr}
                                  onChange={(e) => setEditingQtyStr(e.target.value)}
                                  className="w-20 min-h-[36px] bg-ink-soft border border-line-strong rounded-lg px-2 text-center font-mono text-content"
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    const val = parseFloat(editingQtyStr);
                                    if (!isNaN(val) && val !== 0) {
                                      store.updateStockAddition(ev.id, { quantity: val });
                                      showToast('Updated.');
                                    }
                                    setEditingAdditionId(null);
                                  }}
                                  className="min-h-[36px] px-3 rounded-lg bg-brand text-brand-ink font-bold cursor-pointer"
                                >
                                  Save
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => setEditingAdditionId(null)}
                              className="min-h-[36px] px-2 text-muted hover:text-content cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <>
                            <div className="min-w-0 flex items-center gap-2.5">
                              {isLatest && (
                                <span
                                  className={`w-2 h-2 rounded-full shrink-0 ${
                                    ev.quantity >= 0 ? 'bg-success' : 'bg-danger'
                                  }`}
                                />
                              )}
                              <div className="min-w-0">
                                <div className={`${isLatest ? 'font-bold text-content text-xs' : 'font-medium text-muted text-xs'} truncate`}>
                                  <span className={ev.quantity >= 0 ? 'text-success font-mono' : 'text-danger font-mono'}>
                                    {evDeltaLabel}
                                  </span>{' '}
                                  {ev.productName}
                                </div>
                                <div className="text-[11px] text-faint truncate">
                                  {new Date(ev.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingAdditionId(ev.id);
                                  setEditingQtyStr(String(ev.quantity));
                                  if (isEvMakali) {
                                    const m =
                                      ev.units !== undefined || ev.valueRemainder !== undefined
                                        ? normalizeMakali(Math.abs(ev.units ?? 0), Math.abs(ev.valueRemainder ?? 0), evPrice)
                                        : decimalToMakali(Math.abs(ev.quantity || 0), evPrice);
                                    setEditingUnitsStr(String(m.units));
                                    setEditingKesStr(String(m.remainderKes));
                                  }
                                }}
                                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-muted hover:text-content hover:bg-surface-2 cursor-pointer"
                                aria-label="Edit entry"
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  store.deleteStockAddition(ev.id);
                                  showToast('Entry removed.');
                                }}
                                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-muted hover:text-danger hover:bg-danger-tint/40 cursor-pointer"
                                aria-label="Remove entry"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {/* Bottom Next Bar */}
          <div className="sticky bottom-0 z-30 -mx-1 px-1 py-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] bg-ink/90 backdrop-blur-md">
            <button
              type="button"
              onClick={handleSubmitShiftClick}
              className={`w-full min-h-[48px] px-4 rounded-[var(--radius-panel)] font-bold text-sm flex items-center justify-between gap-2 transition-colors active:scale-[0.99] cursor-pointer ${
                allCounted
                  ? 'bg-brand hover:bg-brand-strong text-brand-ink'
                  : 'bg-surface hover:bg-surface-2 border border-brand-line text-content'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2 className={`w-4 h-4 shrink-0 ${allCounted ? 'text-brand-ink' : 'text-brand'}`} />
                <span className="truncate">Next</span>
              </div>
              <span className={`text-xs font-mono font-bold shrink-0 ${allCounted ? 'text-brand-ink' : 'text-brand-strong'}`}>
                Income →
              </span>
            </button>
          </div>
        </div>
          );
        })()
      )}

      {/* Quick Action Modal Sheet */}
      {quickActionMode && activeShift && (
        <QuickActionSheet
          mode={quickActionMode}
          shiftId={activeShift.id}
          workerName={currentUser.name || activeShift.workerName}
          products={products}
          shiftStockItems={shiftStockItems}
          initialProductId={quickActionProductId}
          onClose={() => {
            setQuickActionMode(null);
            setQuickActionProductId(undefined);
          }}
          onDone={showToast}
        />
      )}

      {showDispatchModal && (
        <InterBusinessDispatchModal
          products={products}
          inventory={inventory}
          partners={partners}
          onClose={() => setShowDispatchModal(false)}
          onSuccess={({ partnerName, productName, quantity }) => {
            setShowDispatchModal(false);
            showToast(`Dispatched ${quantity}x ${productName} to ${partnerName}`);
          }}
        />
      )}

      {/* Discard Draft Shift Confirmation Modal */}
      {showDiscardModal && activeShift && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          onClick={() => setShowDiscardModal(false)}
        >
          <div
            className="w-full max-w-sm bg-surface border border-line rounded-[var(--radius-card)] p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <h3 className="text-base font-display font-bold text-content">
                  Discard draft shift?
                </h3>
                <p className="text-xs text-muted">
                  Stock resets to opening.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowDiscardModal(false)}
                aria-label="Close"
                className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-muted hover:text-content hover:bg-surface-2 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {(expenses.length > 0 || stockAdditions.length > 0) && (
              <div className="px-3 py-2 rounded-[var(--radius-control)] bg-danger-tint border border-danger-line text-xs font-mono text-danger flex items-center justify-between gap-2">
                <span>Clears draft</span>
                <span>
                  {[
                    expenses.length > 0 ? `${expenses.length} exp` : '',
                    stockAdditions.length > 0 ? `${stockAdditions.length} restock` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setShowDiscardModal(false)}
                className="min-h-[48px] px-4 rounded-[var(--radius-control)] bg-surface-2 hover:bg-surface-3 border border-line text-sm font-semibold text-content cursor-pointer"
              >
                Keep
              </button>
              <button
                type="button"
                onClick={() => {
                  const ok = store.discardDraftShift(
                    activeShift.id,
                    currentUser.name || activeShift.workerName
                  );
                  setShowDiscardModal(false);
                  if (ok) {
                    setWizardMode(null);
                    setIsRevisingFloats(false);
                    setLocalSetup(false);
                    setEditingAdditionId(null);
                    showToast('Shift discarded.');
                    onShiftDiscarded?.();
                  }
                }}
                className="min-h-[48px] px-4 rounded-[var(--radius-control)] bg-danger hover:opacity-90 text-sm font-bold text-white cursor-pointer"
              >
                Discard
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
