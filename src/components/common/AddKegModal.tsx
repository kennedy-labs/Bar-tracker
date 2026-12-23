import React, { useState } from 'react';
import { PendingKegTank, Product } from '../../types';
import { getKegConfig, formatKegWeight } from '../../utils/keg';
import { useBackHandler } from '../../services/navigationHistory';
import { X, Plus, Trash2 } from 'lucide-react';

export interface AddKegTankPayload {
  fullWeightKg: number;
  emptyWeightKg: number;
  netWeightKg: number;
  sellingPrice: number;
  buyingPrice?: number;
  note?: string;
}

interface AddKegModalProps {
  product: Product;
  currentGrossKg?: number;
  queuedTanks?: PendingKegTank[];
  onClose: () => void;
  onAdd: (tank: AddKegTankPayload) => void;
  onRemoveQueued?: (tankId: string) => void;
}

export const AddKegModal: React.FC<AddKegModalProps> = ({
  product,
  currentGrossKg,
  queuedTanks = [],
  onClose,
  onAdd,
  onRemoveQueued,
}) => {
  useBackHandler(true, onClose, 'add-keg-modal');

  const cfg = getKegConfig(product);
  const isPerKg = cfg.pricingMode === 'PER_KG';
  const [fullKgStr, setFullKgStr] = useState<string>(String(cfg.fullWeightKg));
  const [emptyKgStr, setEmptyKgStr] = useState<string>(String(cfg.emptyWeightKg));
  const [sellingPriceStr, setSellingPriceStr] = useState<string>(
    isPerKg
      ? cfg.sellingPricePerKg > 0 ? String(cfg.sellingPricePerKg) : ''
      : cfg.sellingPricePerTank > 0 ? String(cfg.sellingPricePerTank) : ''
  );
  const [buyingPriceStr, setBuyingPriceStr] = useState<string>(
    isPerKg
      ? cfg.buyingPricePerKg > 0 ? String(cfg.buyingPricePerKg) : ''
      : cfg.buyingPricePerTank > 0 ? String(cfg.buyingPricePerTank) : ''
  );
  const [note, setNote] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const parsedFull = parseFloat(fullKgStr);
  const parsedEmpty = parseFloat(emptyKgStr);
  const cleanFull = Number.isFinite(parsedFull) && parsedFull > 0 ? Math.round(parsedFull * 100) / 100 : 0;
  const cleanEmpty = Number.isFinite(parsedEmpty) && parsedEmpty >= 0 ? Math.round(parsedEmpty * 100) / 100 : 0;
  const derivedLiquidKg = Math.max(0, Math.round((cleanFull - cleanEmpty) * 100) / 100);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (cleanFull <= cleanEmpty) {
      setErrorMsg('Full weight must be greater than empty tank.');
      return;
    }
    if (isPerKg) {
      onAdd({
        fullWeightKg: cleanFull,
        emptyWeightKg: cleanEmpty,
        netWeightKg: derivedLiquidKg,
        sellingPrice: cfg.sellingPricePerKg,
        ...(cfg.buyingPricePerKg > 0 ? { buyingPrice: cfg.buyingPricePerKg } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      return;
    }

    const sellingPrice = parseFloat(sellingPriceStr);
    if (!Number.isFinite(sellingPrice) || sellingPrice < 0) {
      setErrorMsg('Enter valid selling price.');
      return;
    }
    const buyingRaw = buyingPriceStr.trim() === '' ? undefined : parseFloat(buyingPriceStr);
    if (buyingRaw !== undefined && (!Number.isFinite(buyingRaw) || buyingRaw < 0)) {
      setErrorMsg('Enter valid buying price.');
      return;
    }

    onAdd({
      fullWeightKg: cleanFull,
      emptyWeightKg: cleanEmpty,
      netWeightKg: derivedLiquidKg,
      sellingPrice: Math.round(sellingPrice * 100) / 100,
      ...(buyingRaw !== undefined && buyingRaw > 0 ? { buyingPrice: Math.round(buyingRaw * 100) / 100 } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md bg-surface border border-line rounded-[var(--radius-card)] p-4 sm:p-5 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-2 pb-2 border-b border-line-soft">
          <div className="min-w-0">
            <h3 className="text-base font-display font-bold text-content truncate">
              Add Keg · {product.name}
            </h3>
            {currentGrossKg !== undefined && (
              <div className="text-xs font-mono text-muted tabular-nums mt-0.5">
                Active: {formatKegWeight(currentGrossKg)}kg
                {queuedTanks.length > 0 ? ` · +${queuedTanks.length} queued` : ''}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="min-w-[38px] min-h-[38px] rounded-xl text-muted hover:text-content hover:bg-surface-2 flex items-center justify-center cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Queued Pending Tanks */}
        {queuedTanks.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-mono uppercase tracking-wider text-muted">
              Queued ({queuedTanks.length})
            </div>
            <div className="divide-y divide-line-soft border border-line rounded-[var(--radius-control)] bg-ink-soft">
              {queuedTanks.map((tank, idx) => (
                <div
                  key={tank.id}
                  className="px-3 py-2 flex items-center justify-between gap-2 text-xs font-mono"
                >
                  <div className="min-w-0 truncate">
                    <span className="text-muted">#{idx + 1}</span>{' '}
                    <span className="text-content font-bold">{formatKegWeight(tank.fullWeightKg)}kg</span>{' '}
                    <span className="text-muted">(empty {formatKegWeight(tank.emptyWeightKg)}kg)</span>
                    <div className="text-[11px] text-success tabular-nums">
                      {isPerKg
                        ? `KES ${cfg.sellingPricePerKg.toLocaleString()}/kg`
                        : `SP ${tank.sellingPrice.toLocaleString()}${tank.buyingPrice ? ` · BP ${tank.buyingPrice.toLocaleString()}` : ''}`}
                    </div>
                  </div>
                  {onRemoveQueued && (
                    <button
                      type="button"
                      onClick={() => onRemoveQueued(tank.id)}
                      aria-label="Remove queued keg"
                      className="min-w-[36px] min-h-[36px] rounded-lg flex items-center justify-center text-muted hover:text-danger hover:bg-danger-tint/40 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* New Tank Form */}
        <form onSubmit={handleSubmit} className="space-y-3">
          {errorMsg && (
            <div className="px-3 py-2 rounded-[var(--radius-control)] bg-danger-tint border border-danger-line text-danger text-xs font-semibold">
              {errorMsg}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-muted mb-1">
                Full Weight (kg)
              </label>
              <input
                type="number"
                step="any"
                min="0.1"
                inputMode="decimal"
                autoFocus
                required
                value={fullKgStr}
                onChange={(e) => {
                  setFullKgStr(e.target.value);
                  setErrorMsg(null);
                }}
                className="w-full min-h-[48px] px-3 rounded-[var(--radius-control)] bg-ink-soft border border-line focus:border-brand text-center font-mono text-lg font-bold text-content tabular-nums focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-muted mb-1">
                Empty Tank (kg)
              </label>
              <input
                type="number"
                step="any"
                min="0"
                inputMode="decimal"
                value={emptyKgStr}
                onChange={(e) => {
                  setEmptyKgStr(e.target.value);
                  setErrorMsg(null);
                }}
                className="w-full min-h-[48px] px-3 rounded-[var(--radius-control)] bg-ink-soft border border-line focus:border-brand text-center font-mono text-lg font-bold text-content tabular-nums focus:outline-none"
              />
            </div>
          </div>

          <div className="px-3 py-2 rounded-[var(--radius-control)] bg-brand-tint border border-brand-line text-xs font-mono font-bold text-brand-strong flex items-center justify-between tabular-nums">
            <span>Full / Empty</span>
            <span>
              {formatKegWeight(cleanFull)}kg / {formatKegWeight(cleanEmpty)}kg
            </span>
          </div>

          {isPerKg ? (
            <div className="px-3 py-2.5 rounded-[var(--radius-control)] bg-success-tint border border-success-line text-xs font-mono font-bold text-success flex items-center justify-between tabular-nums">
              <span>Rate</span>
              <span>
                KES {cfg.sellingPricePerKg.toLocaleString()}/kg
                {cfg.buyingPricePerKg > 0 ? ` · BP ${cfg.buyingPricePerKg.toLocaleString()}` : ''}
              </span>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-muted mb-1">
                  Sell Price (KES)
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  inputMode="numeric"
                  required
                  value={sellingPriceStr}
                  onChange={(e) => {
                    setSellingPriceStr(e.target.value);
                    setErrorMsg(null);
                  }}
                  className="w-full min-h-[48px] px-3 rounded-[var(--radius-control)] bg-ink-soft border border-line focus:border-brand text-center font-mono text-base font-bold text-success tabular-nums focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-muted mb-1">
                  Buy Price (KES)
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  inputMode="numeric"
                  placeholder="Optional"
                  value={buyingPriceStr}
                  onChange={(e) => {
                    setBuyingPriceStr(e.target.value);
                    setErrorMsg(null);
                  }}
                  className="w-full min-h-[48px] px-3 rounded-[var(--radius-control)] bg-ink-soft border border-line focus:border-brand text-center font-mono text-base font-bold text-content placeholder:text-faint tabular-nums focus:outline-none"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-muted mb-1">
              Note
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional"
              className="w-full min-h-[44px] px-3 rounded-[var(--radius-control)] bg-ink-soft border border-line focus:border-brand text-sm text-content placeholder:text-faint focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[48px] px-4 rounded-[var(--radius-control)] bg-surface-2 hover:bg-surface-3 border border-line text-sm font-semibold text-content cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="min-h-[48px] px-4 rounded-[var(--radius-control)] bg-brand hover:bg-brand-strong text-brand-ink text-sm font-bold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Add Keg</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
