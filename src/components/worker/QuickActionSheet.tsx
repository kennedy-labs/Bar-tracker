import React, { useMemo, useState } from 'react';
import { Product, ShiftStockItem } from '../../types';
import { store } from '../../services/store';
import { useBackHandler } from '../../services/navigationHistory';
import { intelligentMatch } from '../../utils/searchMatcher';
import {
  isUnitPlusCashProduct,
  isMuratinaProduct,
  getContainerVolumeLabel,
  getMakaliUnitPrice,
  resolveAvailableMakali,
  normalizeMakali,
  kesToMakali,
  formatMakali,
  formatMakaliWithCash,
} from '../../utils/makali';
import {
  isKegProduct,
  getKegConfig,
  resolveCurrentKeg,
  formatKegBadge,
  formatKegWeight,
} from '../../utils/keg';
import {
  X,
  Search,
  Plus,
  Minus,
  Check,
  Banknote,
  PackagePlus,
  AlertTriangle,
} from 'lucide-react';

export type QuickActionMode = 'RESTOCK' | 'REDUCE' | 'EXPENSE';

interface QuickActionSheetProps {
  mode: QuickActionMode;
  shiftId: string;
  workerName: string;
  products: Product[];
  shiftStockItems: ShiftStockItem[];
  initialProductId?: string;
  onClose: () => void;
  onDone: (toastMessage: string) => void;
}

const EXPENSE_PRESETS = ['Ice Cubes', 'Cooking Gas', 'Transport / Boda', 'Cleaning', 'Airtime / Data'];

export const QuickActionSheet: React.FC<QuickActionSheetProps> = ({
  mode,
  shiftId,
  workerName,
  products,
  shiftStockItems,
  initialProductId,
  onClose,
  onDone,
}) => {
  useBackHandler(true, onClose, `quick-action-${mode.toLowerCase()}`);

  const [stockAction, setStockAction] = useState<'ADD' | 'REDUCE'>(
    mode === 'REDUCE' ? 'REDUCE' : 'ADD'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedProductId, setSelectedProductId] = useState<string>(initialProductId || '');
  const [quantityStr, setQuantityStr] = useState<string>('');
  const [unitsStr, setUnitsStr] = useState<string>('');
  const [valueKesStr, setValueKesStr] = useState<string>('');
  const [kegFullStr, setKegFullStr] = useState<string>('');
  const [kegEmptyStr, setKegEmptyStr] = useState<string>('');
  const [kegSellStr, setKegSellStr] = useState<string>('');
  const [kegBuyStr, setKegBuyStr] = useState<string>('');
  const [reason, setReason] = useState<string>('');

  const [expenseDesc, setExpenseDesc] = useState<string>('');
  const [expenseAmount, setExpenseAmount] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isAdding = stockAction === 'ADD';

  const ssiMap = useMemo(() => new Map(shiftStockItems.map((s) => [s.productId, s])), [shiftStockItems]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim();
    if (!q) return products;
    return products.filter((p) => intelligentMatch(q, p.name) || p.category.toLowerCase().includes(q.toLowerCase()));
  }, [products, searchQuery]);

  const selectedProduct = useMemo(
    () => products.find((p) => p.id === selectedProductId) || null,
    [products, selectedProductId]
  );

  const getAvailableForProduct = (productId: string) => {
    const ssi = ssiMap.get(productId);
    if (!ssi) return 0;
    return Math.round(
      (Number(ssi.openingPhysicalCount || 0) +
        Number(ssi.additions || 0) +
        Number(ssi.transfersIn || 0) -
        Number(ssi.transfersOut || 0) -
        Number(ssi.damages || 0) +
        Number(ssi.ownerAdjustments || 0)) *
        100
    ) / 100;
  };

  const currentAvail = selectedProduct ? getAvailableForProduct(selectedProduct.id) : 0;
  const isSelectedMakali = Boolean(selectedProduct && isUnitPlusCashProduct(selectedProduct));
  const isSelectedKegAdd = Boolean(selectedProduct && isKegProduct(selectedProduct) && isAdding);
  const selectedKegCfg = selectedProduct && isKegProduct(selectedProduct) ? getKegConfig(selectedProduct) : null;
  const isSelectedKegPerKg = selectedKegCfg?.pricingMode === 'PER_KG';
  const effectiveKegFull =
    kegFullStr !== '' ? Math.max(0, parseFloat(kegFullStr) || 0) : selectedKegCfg?.fullWeightKg || 0;
  const effectiveKegEmpty =
    kegEmptyStr !== '' ? Math.max(0, parseFloat(kegEmptyStr) || 0) : selectedKegCfg?.emptyWeightKg || 0;
  const effectiveKegNet = Math.max(0, Math.round((effectiveKegFull - effectiveKegEmpty) * 100) / 100);
  const effectiveKegSell = isSelectedKegPerKg
    ? selectedKegCfg?.sellingPricePerKg || 0
    : kegSellStr !== '' ? Math.max(0, parseFloat(kegSellStr) || 0) : selectedKegCfg?.sellingPricePerTank || 0;
  const effectiveKegBuy = isSelectedKegPerKg
    ? selectedKegCfg?.buyingPricePerKg && selectedKegCfg.buyingPricePerKg > 0
      ? selectedKegCfg.buyingPricePerKg
      : undefined
    : kegBuyStr.trim() !== ''
    ? Math.max(0, parseFloat(kegBuyStr) || 0)
    : selectedKegCfg?.buyingPricePerTank || undefined;
  const selectedMakaliPrice = selectedProduct ? getMakaliUnitPrice(selectedProduct) : 0;
  const selectedMakaliVol = selectedProduct ? getContainerVolumeLabel(selectedProduct) : '';
  const currentMakaliAvail =
    isSelectedMakali && selectedProduct && ssiMap.get(selectedProduct.id)
      ? resolveAvailableMakali(ssiMap.get(selectedProduct.id)!, selectedProduct)
      : normalizeMakali(0, 0, selectedMakaliPrice);

  const parsedMakaliUnits = Math.max(0, Math.floor(Number(unitsStr) || 0));
  const parsedMakaliKes = Math.max(0, Math.round(Number(valueKesStr) || 0));
  const makaliDelta = isSelectedMakali
    ? normalizeMakali(parsedMakaliUnits, parsedMakaliKes, selectedMakaliPrice)
    : null;
  const hasValidMakali = Boolean(makaliDelta && makaliDelta.totalKes > 0);
  const nextMakaliAvail =
    makaliDelta && hasValidMakali
      ? kesToMakali(
          Math.max(0, currentMakaliAvail.totalKes + (isAdding ? makaliDelta.totalKes : -makaliDelta.totalKes)),
          selectedMakaliPrice
        )
      : currentMakaliAvail;

  const parsedQty = parseFloat(quantityStr);
  const hasValidQty = isSelectedMakali ? hasValidMakali : !isNaN(parsedQty) && parsedQty > 0;
  const nextAvail = !isSelectedMakali && hasValidQty
    ? Math.round((isAdding ? currentAvail + parsedQty : currentAvail - parsedQty) * 100) / 100
    : currentAvail;
  const exceedsAvailable =
    !isAdding &&
    hasValidQty &&
    (isSelectedMakali && makaliDelta
      ? makaliDelta.totalKes > currentMakaliAvail.totalKes
      : parsedQty > currentAvail);

  const makaliDeltaLabel =
    makaliDelta && hasValidMakali && selectedProduct
      ? formatMakali(makaliDelta.units, makaliDelta.remainderKes, selectedMakaliPrice, selectedProduct)
      : '';

  const handleStockSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!selectedProduct) {
      setErrorMsg('Select a drink first.');
      return;
    }

    if (isSelectedMakali && makaliDelta) {
      if (makaliDelta.totalKes <= 0) {
        setErrorMsg('Enter units or KES value greater than 0.');
        return;
      }
      if (!isAdding && makaliDelta.totalKes > currentMakaliAvail.totalKes) {
        setErrorMsg(
          `Cannot subtract ${makaliDeltaLabel} — only ${formatMakali(currentMakaliAvail.units, currentMakaliAvail.remainderKes, selectedMakaliPrice, selectedProduct)} available.`
        );
        return;
      }
      try {
        store.recordStockAdjustment({
          shiftId,
          productId: selectedProduct.id,
          units: makaliDelta.units,
          valueRemainder: makaliDelta.remainderKes,
          type: stockAction,
          reason: reason.trim() || (isAdding ? 'Stock Added' : 'Stock Subtracted'),
          workerName,
        });
        const nextLabel = formatMakali(nextMakaliAvail.units, nextMakaliAvail.remainderKes, selectedMakaliPrice, selectedProduct);
        onDone(
          isAdding
            ? `Added +${makaliDeltaLabel} ${selectedProduct.name} (now ${nextLabel})`
            : `Subtracted -${makaliDeltaLabel} ${selectedProduct.name} (now ${nextLabel})`
        );
        onClose();
      } catch (err: any) {
        setErrorMsg(err?.message || 'Could not update stock.');
      }
      return;
    }

    if (isSelectedKegAdd && selectedProduct) {
      if (effectiveKegFull <= effectiveKegEmpty) {
        setErrorMsg('Full weight must be greater than empty tank.');
        return;
      }
      if (!Number.isFinite(effectiveKegSell) || effectiveKegSell < 0) {
        setErrorMsg('Enter valid selling price.');
        return;
      }
      try {
        const res = store.addKegPendingTank({
          productId: selectedProduct.id,
          count: 1,
          tank: {
            fullWeightKg: Math.round(effectiveKegFull * 100) / 100,
            emptyWeightKg: Math.round(effectiveKegEmpty * 100) / 100,
            netWeightKg: effectiveKegNet,
            sellingPrice: Math.round(effectiveKegSell * 100) / 100,
            ...(effectiveKegBuy && effectiveKegBuy > 0 ? { buyingPrice: Math.round(effectiveKegBuy * 100) / 100 } : {}),
            ...(reason.trim() ? { note: reason.trim() } : {}),
          },
          shiftId,
          actorName: workerName,
        });
        onDone(`${selectedProduct.name}: +${formatKegWeight(res.addedTank.fullWeightKg)}kg keg added`);
        onClose();
      } catch (err: any) {
        setErrorMsg(err?.message || 'Could not add keg.');
      }
      return;
    }

    const qty = parseFloat(quantityStr);
    if (isNaN(qty) || qty <= 0) {
      setErrorMsg('Type a quantity greater than 0.');
      return;
    }
    if (!isAdding && qty > currentAvail) {
      setErrorMsg(`Cannot subtract ${qty} — only ${currentAvail} available on the counter.`);
      return;
    }

    try {
      store.recordStockAdjustment({
        shiftId,
        productId: selectedProduct.id,
        quantity: qty,
        type: stockAction,
        reason: reason.trim() || (isAdding ? 'Stock Added' : 'Stock Subtracted'),
        workerName,
      });
      onDone(
        isAdding
          ? `Added +${qty} ${selectedProduct.name} (now ${nextAvail})`
          : `Subtracted -${qty} ${selectedProduct.name} (now ${nextAvail})`
      );
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not update stock.');
    }
  };

  const handleExpenseSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const amount = parseFloat(expenseAmount);
    if (!expenseDesc.trim()) {
      setErrorMsg('Enter what was paid for.');
      return;
    }
    if (isNaN(amount) || amount <= 0) {
      setErrorMsg('Enter a valid KES amount.');
      return;
    }

    try {
      store.recordExpense({
        shiftId,
        description: expenseDesc.trim(),
        amount,
        category: 'OTHER',
        paymentMethod: 'CASH',
      });
      onDone(`Logged expense: ${expenseDesc.trim()} (KES ${amount.toLocaleString()})`);
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not save expense.');
    }
  };

  const title = mode === 'EXPENSE' ? 'Expense' : 'Stock';

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-black/75 backdrop-blur-xs">
      <div className="w-full sm:max-w-lg max-h-[92dvh] flex flex-col bg-surface border-t sm:border border-line rounded-t-2xl sm:rounded-[var(--radius-card)] shadow-2xl overflow-hidden animate-in fade-in slide-in-from-bottom-4 duration-200 pb-safe">
        <div className="w-10 h-1 rounded-full bg-line-strong mx-auto mt-2.5 sm:hidden shrink-0" />
        {/* Header */}
        <div className="px-4 py-3 border-b border-line-soft flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5">
            {mode === 'EXPENSE' ? (
              <Banknote className="w-5 h-5 text-danger shrink-0" />
            ) : isAdding ? (
              <PackagePlus className="w-5 h-5 text-success shrink-0" />
            ) : (
              <AlertTriangle className="w-5 h-5 text-danger shrink-0" />
            )}
            <h3 className="text-base font-display font-bold text-content">{title}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-[var(--radius-control)] text-muted hover:text-content hover:bg-surface-2 cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 overflow-y-auto flex-1 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-[var(--radius-control)] bg-danger-tint border border-danger-line text-xs font-semibold text-danger">
              {errorMsg}
            </div>
          )}

          {mode === 'EXPENSE' ? (
            <form onSubmit={handleExpenseSubmit} className="space-y-4">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-2">
                  Picks
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {EXPENSE_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setExpenseDesc(preset)}
                      className={`min-h-[38px] px-3 rounded-[var(--radius-control)] text-xs font-medium border transition-colors cursor-pointer ${
                        expenseDesc === preset
                          ? 'bg-brand-tint border-brand-line text-brand-strong'
                          : 'bg-ink-soft border-line text-muted hover:text-content'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                  Item
                </label>
                <input
                  type="text"
                  required
                  value={expenseDesc}
                  onChange={(e) => setExpenseDesc(e.target.value)}
                  className="w-full min-h-[46px] bg-ink-soft border border-line-strong focus:border-brand rounded-[var(--radius-control)] px-3.5 text-sm text-content focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                  KES
                </label>
                <input
                  type="number"
                  step="any"
                  inputMode="decimal"
                  min="1"
                  required
                  value={expenseAmount}
                  onChange={(e) => setExpenseAmount(e.target.value)}
                  className="w-full min-h-[48px] bg-ink-soft border border-line-strong focus:border-brand rounded-[var(--radius-control)] px-3.5 text-lg font-mono font-bold text-content tabular-nums focus:outline-none"
                />
              </div>

              <button
                type="submit"
                className="w-full min-h-[48px] rounded-[var(--radius-control)] bg-brand hover:bg-brand-strong text-brand-ink font-bold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Check className="w-4 h-4" />
                <span>Save</span>
              </button>
            </form>
          ) : (
            <form onSubmit={handleStockSubmit} className="space-y-4">
              {/* Add / Subtract Segmented Toggle */}
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-[var(--radius-panel)] bg-ink-soft border border-line">
                <button
                  type="button"
                  onClick={() => {
                    setStockAction('ADD');
                    setErrorMsg(null);
                  }}
                  className={`min-h-[46px] px-3 rounded-[var(--radius-control)] text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                    isAdding
                      ? 'bg-success text-brand-ink'
                      : 'text-success/80 hover:bg-success-tint hover:text-success'
                  }`}
                >
                  <Plus className="w-4 h-4 stroke-[2.75]" />
                  <span>Add</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStockAction('REDUCE');
                    setErrorMsg(null);
                  }}
                  className={`min-h-[46px] px-3 rounded-[var(--radius-control)] text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                    !isAdding
                      ? 'bg-danger text-white'
                      : 'text-danger/80 hover:bg-danger-tint hover:text-danger'
                  }`}
                >
                  <Minus className="w-4 h-4 stroke-[2.75]" />
                  <span>Subtract</span>
                </button>
              </div>

              {!selectedProduct ? (
                <div className="space-y-2.5">
                  <div className="relative">
                    <Search className="w-4 h-4 text-faint absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      autoFocus
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      aria-label="Search drinks"
                      className="w-full min-h-[44px] bg-ink-soft border border-line-strong focus:border-brand rounded-xl pl-9 pr-3 text-sm text-content focus:outline-none"
                    />
                  </div>

                  <div className="max-h-72 overflow-y-auto divide-y divide-line-soft border border-line rounded-xl bg-ink-soft">
                    {filteredProducts.length === 0 ? (
                      <div className="p-6 text-center text-xs text-muted">No matching drinks found.</div>
                    ) : (
                      filteredProducts.map((p) => {
                        const avail = getAvailableForProduct(p.id);
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => setSelectedProductId(p.id)}
                            className="w-full min-h-[52px] px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-surface-2 transition-colors cursor-pointer"
                          >
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-content truncate">{p.name}</div>
                              <div className="text-[11px] text-muted font-mono tabular-nums">
                                {isKegProduct(p) && ssiMap.get(p.id)
                                  ? formatKegBadge(resolveCurrentKeg(ssiMap.get(p.id)!, p))
                                  : isUnitPlusCashProduct(p) && ssiMap.get(p.id)
                                  ? (() => {
                                      const m = resolveAvailableMakali(ssiMap.get(p.id)!, p);
                                      return `On counter: ${formatMakaliWithCash(m.units, m.remainderKes, getMakaliUnitPrice(p), p)}`;
                                    })()
                                  : `On counter: ${avail} · KES ${p.sellingPrice.toLocaleString()}`}
                              </div>
                            </div>
                            <span
                              className={`text-xs font-bold shrink-0 ${
                                isAdding ? 'text-success' : 'text-danger'
                              }`}
                            >
                              Pick
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <div className="p-3.5 rounded-xl bg-ink-soft border border-line flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-content truncate">{selectedProduct.name}</div>
                      <div className="text-xs text-muted font-mono tabular-nums">
                        Stock:{' '}
                        <span className="text-content font-bold">
                          {isKegProduct(selectedProduct) && ssiMap.get(selectedProduct.id)
                            ? formatKegBadge(resolveCurrentKeg(ssiMap.get(selectedProduct.id)!, selectedProduct))
                            : isUnitPlusCashProduct(selectedProduct) && ssiMap.get(selectedProduct.id)
                            ? (() => {
                                const m = resolveAvailableMakali(ssiMap.get(selectedProduct.id)!, selectedProduct);
                                return formatMakaliWithCash(m.units, m.remainderKes, getMakaliUnitPrice(selectedProduct), selectedProduct);
                              })()
                            : currentAvail}
                        </span>
                      </div>
                    </div>
                    {!initialProductId && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedProductId('');
                          setQuantityStr('');
                          setUnitsStr('');
                          setValueKesStr('');
                          setKegFullStr('');
                          setKegEmptyStr('');
                          setKegSellStr('');
                          setKegBuyStr('');
                          setErrorMsg(null);
                        }}
                        className="min-h-[38px] px-3 rounded-lg bg-surface-2 text-xs font-semibold text-muted hover:text-content cursor-pointer shrink-0"
                      >
                        Change
                      </button>
                    )}
                  </div>

                  {/* Quantity Input: Add Keg details for Keg, Dual Units+KES for Makali/Muratina, Stepper otherwise */}
                  {isSelectedKegAdd && selectedKegCfg ? (
                    <div className="space-y-2.5">
                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[11px] font-semibold text-muted uppercase tracking-wider mb-1">
                            Full Weight (kg)
                          </label>
                          <input
                            type="number"
                            step="any"
                            min="0.1"
                            inputMode="decimal"
                            autoFocus
                            value={kegFullStr !== '' ? kegFullStr : String(selectedKegCfg.fullWeightKg)}
                            onChange={(e) => {
                              setKegFullStr(e.target.value);
                              setErrorMsg(null);
                            }}
                            className="w-full min-h-[48px] bg-ink-soft border border-line focus:border-brand rounded-[var(--radius-control)] text-center font-mono text-lg font-bold text-content tabular-nums focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-muted uppercase tracking-wider mb-1">
                            Empty Tank (kg)
                          </label>
                          <input
                            type="number"
                            step="any"
                            min="0"
                            inputMode="decimal"
                            value={kegEmptyStr !== '' ? kegEmptyStr : String(selectedKegCfg.emptyWeightKg)}
                            onChange={(e) => {
                              setKegEmptyStr(e.target.value);
                              setErrorMsg(null);
                            }}
                            className="w-full min-h-[48px] bg-ink-soft border border-line focus:border-brand rounded-[var(--radius-control)] text-center font-mono text-lg font-bold text-content tabular-nums focus:outline-none"
                          />
                        </div>
                      </div>
                      <div className="px-3 py-2 rounded-[var(--radius-control)] bg-brand-tint border border-brand-line text-xs font-mono font-bold text-brand-strong flex items-center justify-between tabular-nums">
                        <span>Full / Empty</span>
                        <span>
                          {formatKegWeight(effectiveKegFull)}kg / {formatKegWeight(effectiveKegEmpty)}kg
                        </span>
                      </div>
                      {isSelectedKegPerKg ? (
                        <div className="px-3 py-2.5 rounded-[var(--radius-control)] bg-success-tint border border-success-line text-xs font-mono font-bold text-success flex items-center justify-between tabular-nums">
                          <span>Rate</span>
                          <span>
                            KES {selectedKegCfg.sellingPricePerKg.toLocaleString()}/kg
                            {selectedKegCfg.buyingPricePerKg > 0
                              ? ` · BP ${selectedKegCfg.buyingPricePerKg.toLocaleString()}`
                              : ''}
                          </span>
                        </div>
                      ) : (
                        <div className="grid grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-[11px] font-semibold text-muted uppercase tracking-wider mb-1">
                              Sell Price (KES)
                            </label>
                            <input
                              type="number"
                              step="any"
                              min="0"
                              inputMode="numeric"
                              value={kegSellStr !== '' ? kegSellStr : String(selectedKegCfg.sellingPricePerTank || '')}
                              onChange={(e) => {
                                setKegSellStr(e.target.value);
                                setErrorMsg(null);
                              }}
                              className="w-full min-h-[48px] bg-ink-soft border border-line focus:border-brand rounded-[var(--radius-control)] text-center font-mono text-base font-bold text-success tabular-nums focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-muted uppercase tracking-wider mb-1">
                              Buy Price (KES)
                            </label>
                            <input
                              type="number"
                              step="any"
                              min="0"
                              inputMode="numeric"
                              placeholder="Optional"
                              value={
                                kegBuyStr !== ''
                                  ? kegBuyStr
                                  : selectedKegCfg.buyingPricePerTank > 0
                                  ? String(selectedKegCfg.buyingPricePerTank)
                                  : ''
                              }
                              onChange={(e) => {
                                setKegBuyStr(e.target.value);
                                setErrorMsg(null);
                              }}
                              className="w-full min-h-[48px] bg-ink-soft border border-line focus:border-brand rounded-[var(--radius-control)] text-center font-mono text-base font-bold text-content placeholder:text-faint tabular-nums focus:outline-none"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  ) : isSelectedMakali ? (
                    <div className="space-y-2">
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-muted uppercase tracking-wider mb-1.5">
                            {isMuratinaProduct(selectedProduct)
                              ? selectedMakaliVol ? `Units (${selectedMakaliVol})` : 'Containers'
                              : 'Full Units'}
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="1"
                            inputMode="numeric"
                            autoFocus
                            value={unitsStr}
                            onChange={(e) => {
                              setUnitsStr(e.target.value);
                              setErrorMsg(null);
                            }}
                            aria-label="Restock units"
                            className={`w-full min-h-[50px] bg-ink-soft border-2 rounded-[var(--radius-control)] text-center font-mono text-xl font-bold tabular-nums focus:outline-none ${
                              isAdding
                                ? 'border-success-line focus:border-success text-success'
                                : 'border-danger-line focus:border-danger text-danger'
                            }`}
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-muted uppercase tracking-wider mb-1.5">
                            KES
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="1"
                            inputMode="numeric"
                            value={valueKesStr}
                            onChange={(e) => {
                              setValueKesStr(e.target.value);
                              setErrorMsg(null);
                            }}
                            aria-label="Restock value in KES"
                            className={`w-full min-h-[50px] bg-ink-soft border-2 rounded-[var(--radius-control)] text-center font-mono text-xl font-bold tabular-nums focus:outline-none ${
                              isAdding
                                ? 'border-success-line focus:border-success text-success'
                                : 'border-danger-line focus:border-danger text-danger'
                            }`}
                          />
                        </div>
                      </div>
                      <div className="text-[11px] font-mono text-muted text-center tabular-nums">
                        KES {selectedMakaliPrice.toLocaleString()} / {isMuratinaProduct(selectedProduct) ? (selectedMakaliVol || 'unit') : 'unit'}
                      </div>
                    </div>
                  ) : (
                    <div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const cur = parseFloat(quantityStr) || 0;
                            const next = Math.round(Math.max(1, cur - 1) * 100) / 100;
                            setQuantityStr(String(next));
                          }}
                          className="min-w-[48px] min-h-[50px] rounded-[var(--radius-control)] bg-surface-2 hover:bg-surface-3 border border-line text-content flex items-center justify-center cursor-pointer"
                          aria-label="Decrease quantity"
                        >
                          <Minus className="w-5 h-5" />
                        </button>
                        <input
                          type="number"
                          step="any"
                          inputMode="decimal"
                          min="0.01"
                          required
                          autoFocus
                          value={quantityStr}
                          onChange={(e) => {
                            setQuantityStr(e.target.value);
                            setErrorMsg(null);
                          }}
                          className={`flex-1 min-h-[50px] bg-ink-soft border-2 rounded-[var(--radius-control)] text-center font-mono text-xl font-bold tabular-nums focus:outline-none ${
                            isAdding
                              ? 'border-success-line focus:border-success text-success'
                              : 'border-danger-line focus:border-danger text-danger'
                          }`}
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const cur = parseFloat(quantityStr) || 0;
                            const next = Math.round((cur + 1) * 100) / 100;
                            setQuantityStr(String(next));
                          }}
                          className="min-w-[48px] min-h-[50px] rounded-[var(--radius-control)] bg-surface-2 hover:bg-surface-3 border border-line text-content flex items-center justify-center cursor-pointer"
                          aria-label="Increase quantity"
                        >
                          <Plus className="w-5 h-5" />
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Minimal Numeric Stock Feedback */}
                  {!isSelectedKegAdd && hasValidQty && (
                    <div
                      className={`px-3.5 py-2.5 rounded-[var(--radius-control)] border text-sm font-mono font-bold tabular-nums flex items-center justify-between gap-2 ${
                        isAdding
                          ? 'bg-success-tint border-success-line text-success'
                          : 'bg-danger-tint border-danger-line text-danger'
                      }`}
                    >
                      {exceedsAvailable ? (
                        <span className="text-xs font-sans">
                          Max:{' '}
                          {isSelectedMakali
                            ? formatMakali(currentMakaliAvail.units, currentMakaliAvail.remainderKes, selectedMakaliPrice, selectedProduct)
                            : currentAvail}
                        </span>
                      ) : isSelectedMakali && makaliDelta ? (
                        <>
                          <span className="shrink-0">
                            {isAdding ? '+' : '-'}{makaliDeltaLabel}
                          </span>
                          <span className="text-xs text-right">
                            {formatMakali(currentMakaliAvail.units, currentMakaliAvail.remainderKes, selectedMakaliPrice, selectedProduct)} →{' '}
                            {formatMakaliWithCash(nextMakaliAvail.units, nextMakaliAvail.remainderKes, selectedMakaliPrice, selectedProduct)}
                          </span>
                        </>
                      ) : (
                        <>
                          <span>{isAdding ? `+${parsedQty}` : `-${parsedQty}`}</span>
                          <span>
                            {currentAvail} → {nextAvail}
                          </span>
                        </>
                      )}
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                      Note
                    </label>
                    <input
                      type="text"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      className="w-full min-h-[44px] bg-ink-soft border border-line rounded-xl px-3.5 text-sm text-content focus:outline-none focus:border-brand"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={!isSelectedKegAdd && exceedsAvailable}
                    className={`w-full min-h-[50px] rounded-[var(--radius-control)] font-bold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                      isSelectedKegAdd
                        ? 'bg-brand hover:bg-brand-strong text-brand-ink'
                        : isAdding
                        ? 'bg-success hover:opacity-90 text-brand-ink'
                        : 'bg-danger hover:opacity-90 text-white'
                    }`}
                  >
                    {isSelectedKegAdd ? <Plus className="w-4 h-4" /> : <Check className="w-4 h-4" />}
                    <span>
                      {isSelectedKegAdd
                        ? `Add Keg (${formatKegWeight(effectiveKegFull)}kg)`
                        : isAdding
                        ? hasValidQty
                          ? `Add +${isSelectedMakali ? makaliDeltaLabel : parsedQty}`
                          : 'Add'
                        : hasValidQty
                        ? `Subtract -${isSelectedMakali ? makaliDeltaLabel : parsedQty}`
                        : 'Subtract'}
                    </span>
                  </button>
                </>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
