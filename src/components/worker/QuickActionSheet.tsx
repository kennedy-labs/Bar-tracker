import React, { useMemo, useState } from 'react';
import { Product, ShiftStockItem } from '../../types';
import { store } from '../../services/store';
import { useBackHandler } from '../../services/navigationHistory';
import { intelligentMatch } from '../../utils/searchMatcher';
import {
  isUnitPlusCashProduct,
  getMakaliUnitPrice,
  resolveAvailableMakali,
  kesToMakali,
  formatMakali,
  formatMakaliDelta,
  formatMakaliWithCash,
} from '../../utils/makali';
import {
  isKegProduct,
  resolveCurrentKeg,
  formatKegBadge,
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
  const parsedQty = parseFloat(quantityStr);
  const hasValidQty = !isNaN(parsedQty) && parsedQty > 0;
  const nextAvail = hasValidQty
    ? Math.round((isAdding ? currentAvail + parsedQty : currentAvail - parsedQty) * 100) / 100
    : currentAvail;
  const exceedsAvailable = !isAdding && hasValidQty && parsedQty > currentAvail;

  const handleStockSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!selectedProduct) {
      setErrorMsg('Select a drink first.');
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
      if (isKegProduct(selectedProduct) && isAdding) {
        const res = store.addKegPendingTank({
          productId: selectedProduct.id,
          count: Math.max(1, Math.floor(qty)),
          shiftId,
          actorName: workerName,
          note: reason.trim() || undefined,
        });
        onDone(`${selectedProduct.name}: Pending ${res.pendingTanks}`);
        onClose();
        return;
      }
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

  const title =
    mode === 'EXPENSE'
      ? 'Log Shift Expense'
      : '+/- Add Stock';

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-black/75 backdrop-blur-xs">
      <div className="w-full sm:max-w-lg max-h-[92dvh] flex flex-col bg-surface border-t sm:border border-line rounded-t-3xl sm:rounded-2xl shadow-2xl overflow-hidden animate-in fade-in slide-in-from-bottom-4 duration-200 pb-safe">
        <div className="w-10 h-1 rounded-full bg-line-strong mx-auto mt-2.5 sm:hidden shrink-0" />
        {/* Header */}
        <div className="px-4 py-3 border-b border-line-soft flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5">
            {mode === 'EXPENSE' ? (
              <Banknote className="w-5 h-5 text-danger shrink-0" />
            ) : isAdding ? (
              <PackagePlus className="w-5 h-5 text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0" />
            )}
            <h3 className="text-base font-bold text-content">{title}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-muted hover:text-content hover:bg-surface-2 cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 overflow-y-auto flex-1 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-500/50 text-xs font-medium text-rose-300">
              {errorMsg}
            </div>
          )}

          {mode === 'EXPENSE' ? (
            <form onSubmit={handleExpenseSubmit} className="space-y-4">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-2">
                  Quick Picks
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {EXPENSE_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setExpenseDesc(preset)}
                      className={`min-h-[38px] px-3 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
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
                  Description
                </label>
                <input
                  type="text"
                  required
                  value={expenseDesc}
                  onChange={(e) => setExpenseDesc(e.target.value)}
                  className="w-full min-h-[46px] bg-ink-soft border border-line-strong focus:border-brand rounded-xl px-3.5 text-sm text-content focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                  Amount Paid (KES)
                </label>
                <input
                  type="number"
                  step="any"
                  inputMode="decimal"
                  min="1"
                  required
                  value={expenseAmount}
                  onChange={(e) => setExpenseAmount(e.target.value)}
                  className="w-full min-h-[48px] bg-ink-soft border border-line-strong focus:border-brand rounded-xl px-3.5 text-lg font-mono font-bold text-content tabular-nums focus:outline-none"
                />
              </div>

              <button
                type="submit"
                className="w-full min-h-[48px] rounded-xl bg-brand hover:bg-brand-strong text-ink font-bold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Check className="w-4 h-4" />
                <span>Save Expense</span>
              </button>
            </form>
          ) : (
            <form onSubmit={handleStockSubmit} className="space-y-4">
              {/* Unmissable Add / Subtract Segmented Toggle */}
              <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-ink-soft border border-line">
                <button
                  type="button"
                  onClick={() => {
                    setStockAction('ADD');
                    setErrorMsg(null);
                  }}
                  className={`min-h-[48px] px-3 rounded-xl text-sm font-bold flex items-center justify-center gap-2 transition-all cursor-pointer ${
                    isAdding
                      ? 'bg-emerald-500 text-ink shadow-md'
                      : 'text-emerald-400/80 hover:bg-emerald-950/40 hover:text-emerald-400'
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
                  className={`min-h-[48px] px-3 rounded-xl text-sm font-bold flex items-center justify-center gap-2 transition-all cursor-pointer ${
                    !isAdding
                      ? 'bg-rose-500 text-white shadow-md'
                      : 'text-rose-400/80 hover:bg-rose-950/40 hover:text-rose-400'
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
                                isAdding ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              Select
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
                          setErrorMsg(null);
                        }}
                        className="min-h-[38px] px-3 rounded-lg bg-surface-2 text-xs font-semibold text-muted hover:text-content cursor-pointer shrink-0"
                      >
                        Change
                      </button>
                    )}
                  </div>

                  {/* Empty Quantity Input with Stepper */}
                  <div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const cur = parseFloat(quantityStr) || 0;
                          const next = Math.round(Math.max(1, cur - 1) * 100) / 100;
                          setQuantityStr(String(next));
                        }}
                        className="min-w-[48px] min-h-[50px] rounded-xl bg-surface-2 hover:bg-surface-3 border border-line text-content flex items-center justify-center cursor-pointer"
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
                        className={`flex-1 min-h-[50px] bg-ink-soft border-2 rounded-xl text-center font-mono text-xl font-bold tabular-nums focus:outline-none ${
                          isAdding
                            ? 'border-emerald-500/60 focus:border-emerald-400 text-emerald-400'
                            : 'border-rose-500/60 focus:border-rose-400 text-rose-400'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const cur = parseFloat(quantityStr) || 0;
                          const next = Math.round((cur + 1) * 100) / 100;
                          setQuantityStr(String(next));
                        }}
                        className="min-w-[48px] min-h-[50px] rounded-xl bg-surface-2 hover:bg-surface-3 border border-line text-content flex items-center justify-center cursor-pointer"
                        aria-label="Increase quantity"
                      >
                        <Plus className="w-5 h-5" />
                      </button>
                    </div>
                  </div>

                  {/* Minimal Numeric Stock Feedback */}
                  {hasValidQty && (
                    <div
                      className={`px-3.5 py-2.5 rounded-xl border text-sm font-mono font-bold tabular-nums flex items-center justify-between ${
                        isAdding
                          ? 'bg-emerald-950/35 border-emerald-500/40 text-emerald-400'
                          : 'bg-rose-950/35 border-rose-500/40 text-rose-400'
                      }`}
                    >
                      {exceedsAvailable ? (
                        <span className="text-xs font-sans">
                          Max:{' '}
                          {isUnitPlusCashProduct(selectedProduct) && ssiMap.get(selectedProduct.id)
                            ? (() => {
                                const m = resolveAvailableMakali(ssiMap.get(selectedProduct.id)!, selectedProduct);
                                return formatMakali(m.units, m.remainderKes, getMakaliUnitPrice(selectedProduct), selectedProduct);
                              })()
                            : currentAvail}
                        </span>
                      ) : isUnitPlusCashProduct(selectedProduct) && ssiMap.get(selectedProduct.id) ? (
                        (() => {
                          const price = getMakaliUnitPrice(selectedProduct);
                          const curM = resolveAvailableMakali(ssiMap.get(selectedProduct.id)!, selectedProduct);
                          const deltaKes = Math.round(parsedQty * price) * (isAdding ? 1 : -1);
                          const nextM = kesToMakali(Math.max(0, curM.totalKes + deltaKes), price);
                          return (
                            <>
                              <span>{formatMakaliDelta(isAdding ? parsedQty : -parsedQty, price, undefined, undefined, selectedProduct)}</span>
                              <span>
                                {formatMakali(curM.units, curM.remainderKes, price, selectedProduct)} →{' '}
                                {formatMakaliWithCash(nextM.units, nextM.remainderKes, price, selectedProduct)}
                              </span>
                            </>
                          );
                        })()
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
                    disabled={exceedsAvailable}
                    className={`w-full min-h-[50px] rounded-xl font-bold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                      isAdding
                        ? 'bg-emerald-500 hover:bg-emerald-400 text-ink'
                        : 'bg-rose-500 hover:bg-rose-400 text-white'
                    }`}
                  >
                    <Check className="w-4 h-4" />
                    <span>
                      {isAdding
                        ? hasValidQty
                          ? `Add +${parsedQty} to Counter`
                          : 'Add Stock'
                        : hasValidQty
                        ? `Subtract -${parsedQty} from Counter`
                        : 'Subtract Stock'}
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
