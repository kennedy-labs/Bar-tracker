import React, { useMemo, useState, useEffect } from 'react';
import { Product, Shift, ShiftStockItem, StockAdditionRecord } from '../../types';
import { store } from '../../services/store';
import { useBackHandler } from '../../services/navigationHistory';
import { AddKegModal } from '../common/AddKegModal';
import {
  isUnitPlusCashProduct,
  isMuratinaProduct,
  getContainerVolumeLabel,
  getMakaliUnitPrice,
  normalizeMakali,
  resolveOpeningMakali,
  resolveAvailableMakali,
  resolveClosingMakali,
  calculateMakaliSold,
  formatMakali,
  formatMakaliDelta,
  formatMakaliWithCash,
  makaliToCompatNumber,
} from '../../utils/makali';
import {
  isKegProduct,
  getKegConfig,
  clampKegGrossKg,
  kegToCompatCount,
  resolveCurrentKeg,
  calculateKegShiftSales,
  formatKegWeight,
} from '../../utils/keg';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Minus,
  Plus,
  Coins,
  Banknote,
  Smartphone,
  AlertTriangle,
  Search,
  X,
} from 'lucide-react';

interface GuidedCountWizardProps {
  shift: Shift;
  products: Product[];
  shiftStockItems: ShiftStockItem[];
  stockAdditions: StockAdditionRecord[];
  initialMode?: 'COUNT' | 'DRAWER';
  onExitToHub: () => void;
  onShiftClosed: (closedShift: Shift) => void;
  onToast: (msg: string) => void;
}

const CATEGORY_ORDER = [
  'BEER',
  'CIDER',
  'SPIRIT',
  'WINE',
  'SOFT_DRINK',
  'CIGARETTE',
];

const CATEGORY_LABELS: Record<string, string> = {
  ALL: 'All',
  BEER: 'Beers',
  CIDER: 'Ciders',
  SPIRIT: 'Spirits',
  WINE: 'Wines',
  SOFT_DRINK: 'Soft Drinks',
  CIGARETTE: 'Cigarettes',
  DRAWER: 'Drawer Cash',
};

export const GuidedCountWizard: React.FC<GuidedCountWizardProps> = ({
  shift,
  products,
  shiftStockItems,
  initialMode = 'COUNT',
  onExitToHub,
  onShiftClosed,
  onToast,
}) => {
  useBackHandler(true, onExitToHub, 'guided-count-wizard');

  const isDrawerMode = initialMode === 'DRAWER';
  const initialDraft = useMemo(() => store.getHandoverDraft(shift.id), [shift.id]);
  const [addKegProductId, setAddKegProductId] = useState<string | null>(null);

  const categories = useMemo(() => {
    const present = new Set(products.map((p) => p.category));
    const ordered = CATEGORY_ORDER.filter((c) => present.has(c as any));
    products.forEach((p) => {
      if (p.category && !ordered.includes(p.category)) {
        ordered.push(p.category);
      }
    });
    return ordered;
  }, [products]);

  const steps = useMemo(() => (isDrawerMode ? ['DRAWER'] : ['ALL', ...categories]), [categories, isDrawerMode]);

  const [activeStep, setActiveStep] = useState<string>(() => {
    if (isDrawerMode) return 'DRAWER';
    if (initialDraft?.activeCategory && initialDraft.activeCategory !== 'DRAWER' && steps.includes(initialDraft.activeCategory)) {
      return initialDraft.activeCategory;
    }
    return steps[0] || 'ALL';
  });

  const [countedIds, setCountedIds] = useState<string[]>(() => {
    const fromSsi = shiftStockItems
      .filter((s) => s.closingPhysicalCount !== undefined)
      .map((s) => s.productId);
    const merged = new Set([...(initialDraft?.countedProductIds || []), ...fromSsi]);
    return Array.from(merged);
  });

  const [closingCoinsStr, setClosingCoinsStr] = useState<string>(() =>
    initialDraft?.closingCoinsActual !== undefined ? String(initialDraft.closingCoinsActual) : ''
  );
  const [closingCashStr, setClosingCashStr] = useState<string>(() =>
    initialDraft?.closingCashActual !== undefined ? String(initialDraft.closingCashActual) : ''
  );
  const [closingMpesaStr, setClosingMpesaStr] = useState<string>(() =>
    initialDraft?.closingMpesaBalance !== undefined ? String(initialDraft.closingMpesaBalance) : ''
  );
  const [closingNotes, setClosingNotes] = useState<string>(() => initialDraft?.closingNotes || '');
  const [localInputs, setLocalInputs] = useState<Record<string, string>>({});
  const [filterQuery, setFilterQuery] = useState<string>('');

  const ssiMap = useMemo(() => new Map(shiftStockItems.map((s) => [s.productId, s])), [shiftStockItems]);
  const countedSet = useMemo(() => new Set(countedIds), [countedIds]);

  const getAvailable = (p: Product): number => {
    const ssi = ssiMap.get(p.id);
    if (!ssi) return 0;
    return Math.max(
      0,
      Math.round(
        (Number(ssi.openingPhysicalCount || 0) +
          Number(ssi.additions || 0) +
          Number(ssi.transfersIn || 0) -
          Number(ssi.transfersOut || 0) -
          Number(ssi.damages || 0) +
          Number(ssi.ownerAdjustments || 0)) *
          100
      ) / 100
    );
  };

  const getClosingValue = (p: Product): number => {
    const ssi = ssiMap.get(p.id);
    if (ssi?.closingPhysicalCount !== undefined) return Number(ssi.closingPhysicalCount);
    const draftVal = initialDraft?.closingPhysicalCounts?.[p.id];
    if (draftVal !== undefined) return Number(draftVal);
    return getAvailable(p);
  };

  const persistDraft = (
    nextStep: string,
    nextCountedIds: string[],
    overrides?: Partial<{
      closingCoinsActual: string;
      closingCashActual: string;
      closingMpesaBalance: string;
      closingNotes: string;
    }>
  ) => {
    const existingCounts: Record<string, number> = {};
    products.forEach((p) => {
      const ssi = ssiMap.get(p.id);
      if (ssi?.closingPhysicalCount !== undefined) {
        existingCounts[p.id] = Number(ssi.closingPhysicalCount);
      }
    });

    store.saveHandoverDraft(shift.id, {
      step: nextStep === 'DRAWER' ? 3 : 2,
      closingPhysicalCounts: existingCounts,
      countedProductIds: nextCountedIds,
      activeCategory: nextStep,
      closingCoinsActual: overrides?.closingCoinsActual ?? closingCoinsStr,
      closingCashActual: overrides?.closingCashActual ?? closingCashStr,
      closingMpesaBalance: overrides?.closingMpesaBalance ?? closingMpesaStr,
      closingNotes: overrides?.closingNotes ?? closingNotes,
    });
  };

  // Persist draft when money inputs or step change
  useEffect(() => {
    const timer = setTimeout(() => {
      persistDraft(activeStep, countedIds);
    }, 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStep, closingCoinsStr, closingCashStr, closingMpesaStr, closingNotes]);

  const setProductClosing = (product: Product, nextClosing: number) => {
    const clean = Math.max(0, Math.round(nextClosing * 100) / 100);
    store.updateShiftStockItemRow({
      shiftId: shift.id,
      productId: product.id,
      closingPhysicalCount: clean,
    });
    const nextCounted = countedSet.has(product.id) ? countedIds : [...countedIds, product.id];
    setCountedIds(nextCounted);
    setLocalInputs((prev) => {
      const copy = { ...prev };
      delete copy[product.id];
      return copy;
    });
    persistDraft(activeStep, nextCounted);
  };

  const setMakaliClosing = (product: Product, units: number, valueRemainder: number) => {
    const pricePerUnit = getMakaliUnitPrice(product);
    const norm = normalizeMakali(units, valueRemainder, pricePerUnit);
    const effectivePhysical = makaliToCompatNumber(norm.totalKes, pricePerUnit);

    store.updateShiftStockItemRow({
      shiftId: shift.id,
      productId: product.id,
      closingUnits: norm.units,
      closingValueRemainder: norm.remainderKes,
      closingPhysicalCount: effectivePhysical,
    });
    const nextCounted = countedSet.has(product.id) ? countedIds : [...countedIds, product.id];
    setCountedIds(nextCounted);
    persistDraft(activeStep, nextCounted);
  };

  const setKegClosing = (product: Product, grossWeightKg: number) => {
    const ssi = ssiMap.get(product.id);
    const cleanGross = clampKegGrossKg(grossWeightKg, product, ssi);
    const curState = resolveCurrentKeg(ssi, product);
    const effectivePhysical = kegToCompatCount(cleanGross, curState.pendingTankList, product, ssi);

    store.updateShiftStockItemRow({
      shiftId: shift.id,
      productId: product.id,
      closingGrossWeightKg: cleanGross,
      closingPhysicalCount: effectivePhysical,
    });
    const nextCounted = countedSet.has(product.id) ? countedIds : [...countedIds, product.id];
    setCountedIds(nextCounted);
    persistDraft(activeStep, nextCounted);
  };

  const stepIndex = steps.indexOf(activeStep);
  const currentCategoryProducts = useMemo(() => {
    if (activeStep === 'DRAWER') return [];
    const catProducts =
      activeStep === 'ALL' ? products : products.filter((p) => p.category === activeStep);
    const q = filterQuery.trim().toLowerCase();
    if (!q) return catProducts;
    return catProducts.filter((p) => p.name.toLowerCase().includes(q));
  }, [products, activeStep, filterQuery]);

  const totalVerifiedOverall = useMemo(() => {
    return products.filter((p) => countedSet.has(p.id) || ssiMap.get(p.id)?.closingPhysicalCount !== undefined).length;
  }, [products, countedSet, ssiMap]);

  const handleMarkRemainingUnsoldAndNext = () => {
    if (activeStep !== 'DRAWER') {
      const catAll =
        activeStep === 'ALL' ? products : products.filter((p) => p.category === activeStep);
      const updates: Array<{ productId: string; closingPhysicalCount: number }> = [];
      const newlyCounted = new Set(countedIds);

      catAll.forEach((p) => {
        const ssi = ssiMap.get(p.id);
        const alreadyVerified = countedSet.has(p.id) || ssi?.closingPhysicalCount !== undefined;
        if (!alreadyVerified) {
          updates.push({
            productId: p.id,
            closingPhysicalCount: getAvailable(p),
          });
        }
        newlyCounted.add(p.id);
      });

      if (updates.length > 0) {
        store.bulkUpdateShiftClosingStock(shift.id, updates);
      }

      const nextCountedArr = Array.from(newlyCounted);
      setCountedIds(nextCountedArr);

      const isFinishingCount = activeStep === 'ALL' || stepIndex >= steps.length - 1;
      if (isFinishingCount) {
        setFilterQuery('');
        persistDraft(activeStep, nextCountedArr);
        onToast('Count saved. Tap Submit when ready.');
        onExitToHub();
        return;
      }

      const nextStep = steps[stepIndex + 1];
      setFilterQuery('');
      setActiveStep(nextStep);
      persistDraft(nextStep, nextCountedArr);
    }
  };

  const handlePrevStep = () => {
    if (isDrawerMode || stepIndex <= 0) {
      onExitToHub();
    } else {
      setFilterQuery('');
      setActiveStep(steps[stepIndex - 1]);
    }
  };

  // Live final drawer reconciliation
  const closingCountsMap = useMemo(() => {
    const map: Record<string, number> = {};
    products.forEach((p) => {
      map[p.id] = getClosingValue(p);
    });
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products, shiftStockItems]);

  const coinsVal = parseFloat(closingCoinsStr) || 0;
  const cashVal = parseFloat(closingCashStr) || 0;
  const mpesaVal = parseFloat(closingMpesaStr) || 0;

  const reconciliation = useMemo(() => {
    try {
      return store.calculateShiftReconciliation({
        shiftId: shift.id,
        closingPhysicalCounts: closingCountsMap,
        closingCoinsActual: coinsVal,
        closingCashActual: cashVal,
        closingMpesaBalance: mpesaVal,
      });
    } catch {
      return null;
    }
  }, [shift.id, closingCountsMap, coinsVal, cashVal, mpesaVal]);

  const isDrawerEntered =
    closingCoinsStr.trim() !== '' && closingCashStr.trim() !== '' && closingMpesaStr.trim() !== '';

  const handleConfirmClose = () => {
    if (!isDrawerEntered) {
      onToast('Enter Coins, Cash Notes, and M-Pesa Closing Balance before closing.');
      return;
    }
    try {
      const closed = store.closeShift({
        shiftId: shift.id,
        closingPhysicalCounts: closingCountsMap,
        closingCoinsActual: coinsVal,
        closingCashActual: cashVal,
        closingMpesaBalance: mpesaVal,
        closingNotes: closingNotes.trim() || undefined,
      });
      onToast('Shift closed and handed over.');
      onShiftClosed(closed);
    } catch (err: any) {
      onToast(err?.message || 'Error closing shift.');
    }
  };

  return (
    <div className="max-w-3xl mx-auto pb-24 space-y-4">
      {/* Progress Header & Category Tabs (Scrollable in normal flow to keep fixed chrome <= 15%) */}
      <div className="bg-surface border border-line rounded-[var(--radius-card)] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-display font-bold text-content">
              {isDrawerMode ? 'Income' : (CATEGORY_LABELS[activeStep] || activeStep.replace(/_/g, ' '))}
            </h2>
          </div>

          <div className="text-right shrink-0 flex items-center gap-3">
            <span className="text-xs font-mono font-bold text-muted tabular-nums">
              {totalVerifiedOverall}/{products.length}
            </span>
            <button
              type="button"
              onClick={onExitToHub}
              className="min-h-[36px] px-2.5 rounded-[var(--radius-control)] bg-surface-2 hover:bg-surface-3 border border-line text-xs font-semibold text-content cursor-pointer inline-flex items-center"
            >
              Hub
            </button>
          </div>
        </div>

        {/* Progress Bar */}
        <div className="h-1.5 w-full bg-ink-soft rounded-full overflow-hidden">
          <div
            className="h-full bg-brand transition-all duration-300"
            style={{
              width: `${products.length > 0 ? Math.min(100, Math.round((totalVerifiedOverall / products.length) * 100)) : 0}%`,
            }}
          />
        </div>

        {/* Category Segmented Tabs (hidden in standalone Income Generated mode) */}
        {!isDrawerMode && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
            {steps.map((step) => {
              const isCurrent = activeStep === step;
              const catItems = step === 'ALL' ? products : products.filter((p) => p.category === step);
              const catCounted = catItems.filter(
                (p) => countedSet.has(p.id) || ssiMap.get(p.id)?.closingPhysicalCount !== undefined
              ).length;
              const catDone = catItems.length > 0 && catCounted === catItems.length;

              return (
                <button
                  key={step}
                  type="button"
                  onClick={() => {
                    setFilterQuery('');
                    setActiveStep(step);
                  }}
                  className={`min-h-[38px] px-3 rounded-lg text-xs font-medium whitespace-nowrap border transition-colors cursor-pointer shrink-0 flex items-center gap-1.5 tabular-nums ${
                    isCurrent
                      ? 'bg-brand-tint border-brand-line text-brand-strong font-semibold'
                      : catDone
                      ? 'bg-success-tint border-success-line/70 text-success'
                      : 'bg-ink-soft border-line text-muted hover:text-content'
                  }`}
                >
                  <span>{CATEGORY_LABELS[step] || step.replace(/_/g, ' ')}</span>
                  <span className="font-mono text-[11px]">
                    {catCounted}/{catItems.length}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Category Drink Cards OR Final Drawer Reconciliation */}
      {activeStep !== 'DRAWER' ? (
        <div className="space-y-3">
          {(activeStep === 'ALL' ? products.length : products.filter((p) => p.category === activeStep).length) > 5 && (
            <div className="relative">
              <Search className="w-4 h-4 text-faint absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                aria-label="Search drinks"
                className="w-full min-h-[42px] bg-surface border border-line rounded-xl pl-10 pr-9 text-sm text-content focus:outline-none focus:border-brand"
              />
              {filterQuery && (
                <button
                  type="button"
                  onClick={() => setFilterQuery('')}
                  className="absolute right-1 top-1/2 -translate-y-1/2 min-w-[40px] min-h-[40px] flex items-center justify-center text-muted hover:text-content cursor-pointer"
                  aria-label="Clear filter"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          )}

          <div className="bg-surface border border-line rounded-2xl divide-y divide-line-soft overflow-hidden">
            {currentCategoryProducts.length === 0 ? (
              <div className="p-8 text-center text-xs text-muted">No drinks match "{filterQuery}".</div>
            ) : (
              currentCategoryProducts.map((p) => {
                const ssi = ssiMap.get(p.id);
                const open = Number(ssi?.openingPhysicalCount || 0);
                const added = Number(ssi?.additions || 0);
                const available = getAvailable(p);
                const closing = getClosingValue(p);
                const isVerified = countedSet.has(p.id) || ssi?.closingPhysicalCount !== undefined;

                const isMakali = isUnitPlusCashProduct(p);
                const isKeg = isKegProduct(p);
                const volLabel = getContainerVolumeLabel(p);
                const makaliPrice = isMakali ? getMakaliUnitPrice(p) : 0;
                const openMakali = isMakali
                  ? (ssi ? resolveOpeningMakali(ssi, p) : normalizeMakali(0, 0, makaliPrice))
                  : null;
                const availMakali = isMakali
                  ? (ssi ? resolveAvailableMakali(ssi, p) : normalizeMakali(0, 0, makaliPrice))
                  : null;
                const rawUnitsStr = localInputs[`${p.id}_units`];
                const rawRemStr = localInputs[`${p.id}_rem`];
                const closeMakali = isMakali
                  ? (() => {
                      const base = ssi
                        ? resolveClosingMakali(ssi, p, closing)
                        : availMakali!;
                      const u = rawUnitsStr !== undefined ? (parseFloat(rawUnitsStr) || 0) : base.units;
                      const r = rawRemStr !== undefined ? (parseFloat(rawRemStr) || 0) : base.remainderKes;
                      return normalizeMakali(u, r, makaliPrice);
                    })()
                  : null;
                const makaliCalc = isMakali
                  ? calculateMakaliSold(availMakali!, closeMakali!, makaliPrice)
                  : null;

                const kegCfg = isKeg ? getKegConfig(p, ssi) : null;
                const kegCurState = isKeg ? resolveCurrentKeg(ssi, p) : null;
                const rawKegStr = localInputs[`${p.id}_keg`];
                const liveKegGross = isKeg
                  ? (rawKegStr !== undefined && rawKegStr !== '' && Number.isFinite(parseFloat(rawKegStr))
                      ? parseFloat(rawKegStr)
                      : kegCurState!.activeTankGrossKg)
                  : 0;
                const kegCalc = isKeg && ssi
                  ? calculateKegShiftSales(ssi, p, liveKegGross)
                  : null;

                const liveClosing =
                  !isKeg && !isMakali && localInputs[p.id] !== undefined && localInputs[p.id] !== '' && Number.isFinite(parseFloat(localInputs[p.id]))
                    ? Math.max(0, parseFloat(localInputs[p.id]))
                    : closing;

                const sold = isKeg
                  ? (kegCalc?.totalSoldKg ?? 0)
                  : isMakali
                  ? makaliCalc!.sold.totalKes
                  : Math.round(Math.max(0, available - liveClosing) * 100) / 100;
                const rate = p.sellingPrice || 0;
                const revenue = isKeg
                  ? (kegCalc?.revenue ?? 0)
                  : isMakali
                  ? makaliCalc!.sold.totalKes
                  : Math.round(sold * rate * 100) / 100;
                const displayInput = localInputs[p.id] !== undefined ? localInputs[p.id] : String(closing);

                return (
                  <div key={p.id} className="p-3.5 sm:p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <CheckCircle2
                            className={`w-4 h-4 shrink-0 ${
                              isVerified ? 'text-success' : 'text-line-strong'
                            }`}
                          />
                          <span className="text-sm sm:text-base font-semibold text-content truncate">
                            {p.name}
                          </span>
                        </div>
                        <div className="text-xs text-muted font-mono tabular-nums mt-0.5 sm:pl-5.5">
                          {isKeg && kegCalc && kegCfg ? (
                            <>
                              Open {formatKegWeight(kegCalc.openingTankGrossKg)}kg ·{' '}
                              {kegCalc.pendingTanks > 0
                                ? `Queued ${kegCalc.pendingTanks}${kegCalc.pendingTankList[0] ? ` (${formatKegWeight(kegCalc.pendingTankList[0].fullWeightKg)}kg)` : ''}`
                                : 'No keg queued'}{' '}
                              ·{' '}
                              {kegCalc.pricingMode === 'PER_KG'
                                ? `KES ${kegCalc.sellingPricePerKg.toLocaleString()}/kg`
                                : `KES ${kegCalc.sellingPricePerTank.toLocaleString()}/tank`}
                            </>
                          ) : isMakali ? (
                            <>
                              Open {formatMakali(openMakali!.units, openMakali!.remainderKes, makaliPrice, p)} ·{' '}
                              {formatMakaliDelta(added, makaliPrice, undefined, undefined, p)} · Avail{' '}
                              {formatMakali(availMakali!.units, availMakali!.remainderKes, makaliPrice, p)} · KES{' '}
                              {makaliPrice.toLocaleString()}/{volLabel || 'unit'}
                            </>
                          ) : (
                            <>
                              Open {open} · {added >= 0 ? `+${added}` : added} · Avail {available} · KES{' '}
                              {rate.toLocaleString()}
                            </>
                          )}
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div
                          className={`text-xs font-mono font-bold tabular-nums ${
                            sold > 0 ? 'text-success' : 'text-muted'
                          }`}
                        >
                          {isKeg
                            ? sold > 0
                              ? `Sold ${sold}kg`
                              : '0kg sold'
                            : isMakali
                            ? makaliCalc!.sold.totalKes > 0
                              ? `Sold ${formatMakali(makaliCalc!.sold.units, makaliCalc!.sold.remainderKes, makaliPrice, p)}`
                              : '0 sold'
                            : sold > 0
                            ? `Sold ${sold}`
                            : '0 sold'}
                        </div>
                        <div className="text-[11px] font-mono text-muted tabular-nums">
                          KES {revenue.toLocaleString()}
                        </div>
                      </div>
                    </div>

                    {/* Measured Inputs or Touch Stepper */}
                    {isMakali ? (
                      <div className="space-y-1.5 sm:pl-5.5 pt-1">
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="text-[10px] font-mono uppercase text-muted">
                              {isMuratinaProduct(p)
                                ? volLabel ? `Units (${volLabel})` : 'Units'
                                : 'Units'}
                            </label>
                            <input
                              type="number"
                              step="1"
                              inputMode="numeric"
                              min="0"
                              value={
                                rawUnitsStr !== undefined
                                  ? rawUnitsStr
                                  : String(closeMakali!.units)
                              }
                              onChange={(e) => {
                                const val = e.target.value;
                                const u = Math.max(0, Math.floor(parseFloat(val) || 0));
                                const r =
                                  rawRemStr !== undefined
                                    ? Math.max(0, Math.round(parseFloat(rawRemStr) || 0))
                                    : closeMakali!.remainderKes;
                                setLocalInputs((prev) => ({ ...prev, [`${p.id}_units`]: val }));
                                setMakaliClosing(p, u, r);
                              }}
                              onBlur={() => {
                                setLocalInputs((prev) => {
                                  const copy = { ...prev };
                                  delete copy[`${p.id}_units`];
                                  return copy;
                                });
                              }}
                              className="w-full min-h-[44px] rounded-[var(--radius-control)] bg-ink-soft border border-line px-3 text-sm font-mono font-bold text-content focus:outline-none focus:border-brand"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] font-mono uppercase text-muted">Extra (sh)</label>
                            <input
                              type="number"
                              step="1"
                              inputMode="numeric"
                              min="0"
                              value={
                                rawRemStr !== undefined
                                  ? rawRemStr
                                  : String(closeMakali!.remainderKes)
                              }
                              onChange={(e) => {
                                const val = e.target.value;
                                const u =
                                  rawUnitsStr !== undefined
                                    ? Math.max(0, Math.floor(parseFloat(rawUnitsStr) || 0))
                                    : closeMakali!.units;
                                const r = Math.max(0, Math.round(parseFloat(val) || 0));
                                setLocalInputs((prev) => ({ ...prev, [`${p.id}_rem`]: val }));
                                setMakaliClosing(p, u, r);
                              }}
                              onBlur={() => {
                                setLocalInputs((prev) => {
                                  const copy = { ...prev };
                                  delete copy[`${p.id}_rem`];
                                  return copy;
                                });
                              }}
                              className="w-full min-h-[44px] rounded-xl bg-ink-soft border border-line px-3 text-sm font-mono font-bold text-content focus:outline-none focus:border-brand"
                            />
                          </div>
                        </div>
                        <div className="text-[11px] font-mono text-muted tabular-nums">
                          Left: {formatMakaliWithCash(closeMakali!.units, closeMakali!.remainderKes, makaliPrice, p)}
                        </div>
                      </div>
                    ) : isKeg && kegCfg && kegCalc ? (
                      <div className="sm:pl-5.5 pt-1 space-y-2">
                        <div className="flex items-center justify-between text-[11px] font-mono">
                          <span className="text-muted">Weight (kg)</span>
                          <span className={kegCalc.status === 'EMPTY' ? 'text-danger font-bold' : kegCalc.status === 'LOW' ? 'text-warn font-bold' : 'text-success'}>
                            Net: {kegCalc.currentNetKg}kg · {kegCfg.emptyWeightKg}–{kegCfg.fullWeightKg}kg
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            step="any"
                            inputMode="decimal"
                            min={kegCfg.emptyWeightKg}
                            max={kegCfg.fullWeightKg}
                            value={localInputs[`${p.id}_keg`] !== undefined ? localInputs[`${p.id}_keg`] : String(kegCurState!.activeTankGrossKg)}
                            onChange={(e) => {
                              const val = e.target.value;
                              setLocalInputs((prev) => ({ ...prev, [`${p.id}_keg`]: val }));
                            }}
                            onBlur={() => {
                              const raw = localInputs[`${p.id}_keg`];
                              if (raw === undefined || raw === '') return;
                              const gross = parseFloat(raw);
                              if (Number.isFinite(gross)) {
                                const clamped = clampKegGrossKg(gross, p, ssi);
                                setKegClosing(p, clamped);
                                setLocalInputs((prev) => ({ ...prev, [`${p.id}_keg`]: String(clamped) }));
                              }
                            }}
                            className={`flex-1 min-h-[44px] rounded-[var(--radius-control)] bg-ink-soft border px-3 text-sm font-mono font-bold text-content tabular-nums focus:outline-none focus:border-brand ${
                              kegCalc.status === 'EMPTY' ? 'border-danger-line' : kegCalc.status === 'LOW' ? 'border-warn-line' : 'border-line'
                            }`}
                          />
                          <button
                            type="button"
                            onClick={() => {
                              setKegClosing(p, kegCfg.emptyWeightKg);
                              setLocalInputs((prev) => ({ ...prev, [`${p.id}_keg`]: String(kegCfg.emptyWeightKg) }));
                            }}
                            className="min-h-[44px] px-3 rounded-[var(--radius-control)] bg-danger-tint border border-danger-line text-danger text-xs font-bold cursor-pointer shrink-0"
                          >
                            Empty
                          </button>
                          <button
                            type="button"
                            onClick={() => setAddKegProductId(p.id)}
                            className="min-h-[44px] px-3 rounded-[var(--radius-control)] bg-surface-2 hover:bg-surface-3 border border-line hover:border-brand-line text-content text-xs font-bold cursor-pointer shrink-0"
                          >
                            Add Keg
                          </button>
                        </div>
                        {kegCalc.status === 'EMPTY' && kegCalc.pendingTanks > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              const res = store.switchKegTank({
                                productId: p.id,
                                shiftId: shift.id,
                                actorName: shift.workerName,
                              });
                              setLocalInputs((prev) => ({ ...prev, [`${p.id}_keg`]: String(res.activeTankGrossKg) }));
                              onToast?.(`${p.name}: ${formatKegWeight(res.activeTankGrossKg)}kg Active`);
                            }}
                            className="w-full min-h-[44px] rounded-[var(--radius-control)] bg-brand hover:bg-brand-strong text-brand-ink text-xs font-bold cursor-pointer"
                          >
                            Switch
                            {kegCalc.pendingTankList[0]
                              ? ` (${formatKegWeight(kegCalc.pendingTankList[0].fullWeightKg)}kg)`
                              : ` (${kegCfg.fullWeightKg}kg)`}
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-1.5 sm:gap-2 sm:pl-5.5">
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => setProductClosing(p, Math.max(0, closing - 1))}
                            className="min-w-[44px] min-h-[44px] rounded-xl bg-surface-2 hover:bg-surface-3 border border-line text-content flex items-center justify-center cursor-pointer active:scale-95 transition-transform"
                            aria-label={`Decrease closing count for ${p.name}`}
                          >
                            <Minus className="w-4 h-4" />
                          </button>

                          <input
                            type="number"
                            step="any"
                            inputMode="decimal"
                            min="0"
                            value={displayInput}
                            onChange={(e) => {
                              const val = e.target.value;
                              setLocalInputs((prev) => ({ ...prev, [p.id]: val }));
                            }}
                            onBlur={() => {
                              const raw = localInputs[p.id];
                              if (raw === undefined) return;
                              const parsed = parseFloat(raw);
                              setProductClosing(p, isNaN(parsed) ? available : parsed);
                            }}
                            className={`w-16 sm:w-20 min-h-[44px] rounded-xl bg-ink-soft border text-center font-mono text-base font-bold text-content tabular-nums focus:outline-none focus:border-brand ${
                              isVerified ? 'border-brand-line' : 'border-line-strong'
                            }`}
                          />

                          <button
                            type="button"
                            onClick={() => setProductClosing(p, closing + 1)}
                            className="min-w-[44px] min-h-[44px] rounded-xl bg-surface-2 hover:bg-surface-3 border border-line text-content flex items-center justify-center cursor-pointer active:scale-95 transition-transform"
                            aria-label={`Increase closing count for ${p.name}`}
                          >
                            <Plus className="w-4 h-4" />
                          </button>
                        </div>

                        <div
                          className={`min-h-[44px] px-3 rounded-xl border flex items-center justify-end font-mono text-sm font-bold whitespace-nowrap tabular-nums shrink-0 ${
                            revenue > 0
                              ? 'bg-success-tint border-success-line text-success'
                              : 'bg-ink-soft border-line-soft text-muted'
                          }`}
                        >
                          KES {revenue.toLocaleString()}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : (
        /* FINAL STEP: DRAWER MONEY & HANDOVER SIGN-OFF */
        <div className="space-y-4">
          <div className="bg-surface border border-line rounded-[var(--radius-card)] p-4 sm:p-5 space-y-4">
            <h3 className="text-base font-display font-bold text-content">Cash & M-Pesa</h3>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="bg-ink-soft border border-line rounded-[var(--radius-panel)] p-3.5 space-y-1.5">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-warn flex items-center gap-1.5">
                  <Coins className="w-3.5 h-3.5" />
                  <span>Coins</span>
                </label>
                <input
                  type="number"
                  step="any"
                  inputMode="decimal"
                  min="0"
                  value={closingCoinsStr}
                  onChange={(e) => setClosingCoinsStr(e.target.value)}
                  className="w-full min-h-[48px] bg-surface-2 border border-line-strong focus:border-brand rounded-[var(--radius-control)] px-3 text-lg font-mono font-bold text-content tabular-nums focus:outline-none"
                />
              </div>

              <div className="bg-ink-soft border border-line rounded-[var(--radius-panel)] p-3.5 space-y-1.5">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-success flex items-center gap-1.5">
                  <Banknote className="w-3.5 h-3.5" />
                  <span>Cash</span>
                </label>
                <input
                  type="number"
                  step="any"
                  inputMode="decimal"
                  min="0"
                  value={closingCashStr}
                  onChange={(e) => setClosingCashStr(e.target.value)}
                  className="w-full min-h-[48px] bg-surface-2 border border-line-strong focus:border-brand rounded-[var(--radius-control)] px-3 text-lg font-mono font-bold text-content tabular-nums focus:outline-none"
                />
              </div>

              <div className="bg-ink-soft border border-line rounded-[var(--radius-panel)] p-3.5 space-y-1.5">
                <label className="text-[11px] font-semibold uppercase tracking-wider text-info flex items-center gap-1.5">
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>M-Pesa</span>
                </label>
                <input
                  type="number"
                  step="any"
                  inputMode="decimal"
                  min="0"
                  value={closingMpesaStr}
                  onChange={(e) => setClosingMpesaStr(e.target.value)}
                  className="w-full min-h-[48px] bg-surface-2 border border-line-strong focus:border-brand rounded-[var(--radius-control)] px-3 text-lg font-mono font-bold text-content tabular-nums focus:outline-none"
                />
              </div>
            </div>

            {reconciliation && (
              <div className="border-t border-line-soft pt-4 space-y-3">
                <div className="grid grid-cols-3 gap-2 text-center bg-ink-soft border border-line rounded-[var(--radius-panel)] p-3">
                  <div>
                    <span className="text-[11px] text-muted block">Expected</span>
                    <span className="text-sm font-mono font-bold text-content tabular-nums">
                      {reconciliation.expectedSalesRevenue.toLocaleString()}
                    </span>
                  </div>
                  <div>
                    <span className="text-[11px] text-muted block">Expenses</span>
                    <span className="text-sm font-mono font-bold text-warn tabular-nums">
                      {reconciliation.totalExpenses.toLocaleString()}
                    </span>
                  </div>
                  <div>
                    <span className="text-[11px] text-muted block">Collected</span>
                    <span className="text-sm font-mono font-bold text-success tabular-nums">
                      {reconciliation.totalIncomeReturned.toLocaleString()}
                    </span>
                  </div>
                </div>

                {isDrawerEntered && (
                  <div
                    className={`p-3.5 rounded-[var(--radius-panel)] border flex items-center justify-between gap-2 ${
                      reconciliation.financialVariance === 0
                        ? 'bg-success-tint border-success-line text-success'
                        : reconciliation.financialVariance < 0
                        ? 'bg-danger-tint border-danger-line text-danger'
                        : 'bg-warn-tint border-warn-line text-warn'
                    }`}
                  >
                    <div className="flex items-center gap-2 text-xs font-semibold">
                      {reconciliation.financialVariance === 0 ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                      ) : (
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                      )}
                      <span>
                        {reconciliation.financialVariance === 0
                          ? 'Balanced'
                          : reconciliation.financialVariance < 0
                          ? 'Short'
                          : 'Over'}
                      </span>
                    </div>
                    <span className="font-mono text-sm font-bold tabular-nums">
                      {reconciliation.financialVariance === 0
                        ? 'KES 0'
                        : reconciliation.financialVariance < 0
                        ? `-KES ${Math.abs(reconciliation.financialVariance).toLocaleString()}`
                        : `+KES ${reconciliation.financialVariance.toLocaleString()}`}
                    </span>
                  </div>
                )}
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-muted mb-1.5">
                Note
              </label>
              <textarea
                rows={2}
                value={closingNotes}
                onChange={(e) => setClosingNotes(e.target.value)}
                className="w-full bg-ink-soft border border-line rounded-xl p-3 text-sm text-content focus:outline-none focus:border-brand"
              />
            </div>
          </div>
        </div>
      )}

      {/* Slim Sticky Bottom Bar (compact height + safe area) */}
      <div className="fixed bottom-0 inset-x-0 z-30 min-h-[58px] py-1.5 pb-safe bg-ink/95 backdrop-blur-md border-t border-line px-3 flex items-center">
        <div className="max-w-3xl mx-auto w-full flex items-center gap-2">
          <button
            type="button"
            onClick={handlePrevStep}
            className="min-h-[44px] px-3.5 rounded-xl bg-surface border border-line text-content text-xs font-semibold flex items-center gap-1 cursor-pointer shrink-0 active:scale-95"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>{!isDrawerMode && stepIndex > 0 ? 'Prev' : 'Hub'}</span>
          </button>

          {activeStep !== 'DRAWER' ? (
            <button
              type="button"
              onClick={handleMarkRemainingUnsoldAndNext}
              className="flex-1 min-h-[44px] px-3 sm:px-4 rounded-[var(--radius-control)] bg-brand hover:bg-brand-strong text-brand-ink font-bold text-xs sm:text-sm flex items-center justify-center gap-1.5 transition-colors active:scale-[0.99] cursor-pointer"
            >
              <span className="truncate">
                {activeStep === 'ALL' || stepIndex >= steps.length - 1 ? 'Save' : 'Next'}
              </span>
              <ChevronRight className="w-4 h-4 shrink-0" />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleConfirmClose}
              className="flex-1 min-h-[44px] px-4 rounded-[var(--radius-control)] bg-brand hover:bg-brand-strong text-brand-ink font-bold text-sm flex items-center justify-center gap-2 transition-colors active:scale-[0.99] cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>Submit</span>
            </button>
          )}
        </div>
      </div>

      {addKegProductId && (() => {
        const prod = products.find((x) => x.id === addKegProductId);
        if (!prod) return null;
        const ssi = ssiMap.get(prod.id);
        const curKeg = ssi ? resolveCurrentKeg(ssi, prod) : null;
        return (
          <AddKegModal
            product={prod}
            currentGrossKg={curKeg?.activeTankGrossKg}
            queuedTanks={curKeg?.pendingTankList || []}
            onClose={() => setAddKegProductId(null)}
            onAdd={(tank) => {
              const res = store.addKegPendingTank({
                productId: prod.id,
                count: 1,
                tank,
                shiftId: shift.id,
                actorName: shift.workerName,
              });
              setAddKegProductId(null);
              onToast?.(`${prod.name}: +${formatKegWeight(res.addedTank.fullWeightKg)}kg keg added`);
            }}
            onRemoveQueued={(tankId) => {
              store.removeKegPendingTank({
                productId: prod.id,
                tankId,
                shiftId: shift.id,
                actorName: shift.workerName,
              });
            }}
          />
        );
      })()}
    </div>
  );
};
