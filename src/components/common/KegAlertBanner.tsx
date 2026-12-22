import React, { useMemo, useState } from 'react';
import { store } from '../../services/store';
import { User } from '../../types';
import { AlertTriangle, Plus, RefreshCw, Scale, Check, X } from 'lucide-react';

interface KegAlertBannerProps {
  currentUser: User;
  tick?: number;
}

export const KegAlertBanner: React.FC<KegAlertBannerProps> = ({ currentUser, tick }) => {
  const [weighingProductId, setWeighingProductId] = useState<string | null>(null);
  const [weightInput, setWeightInput] = useState<string>('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const kegAlerts = useMemo(() => {
    return store.getKegAlerts().filter((k) => k.status === 'LOW' || k.status === 'EMPTY');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  if (kegAlerts.length === 0 && !feedback) return null;

  const flash = (msg: string) => {
    setFeedback(msg);
    setTimeout(() => setFeedback(null), 2600);
  };

  const handleAddTank = (productId: string, productName: string) => {
    try {
      const res = store.addKegPendingTank({
        productId,
        count: 1,
        actorName: currentUser.name,
      });
      flash(`${productName}: Pending ${res.pendingTanks}`);
    } catch (err: any) {
      flash(err?.message || 'Error');
    }
  };

  const handleSwitchTank = (productId: string, productName: string, fullKg: number) => {
    try {
      store.switchKegTank({
        productId,
        actorName: currentUser.name,
      });
      flash(`${productName}: ${fullKg}kg Active`);
    } catch (err: any) {
      flash(err?.message || 'Error');
    }
  };

  const handleSaveWeight = (productId: string, productName: string, rawVal: string) => {
    const parsed = parseFloat(rawVal);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    try {
      const res = store.updateKegWeight({
        productId,
        grossWeightKg: parsed,
        actorName: currentUser.name,
      });
      setWeighingProductId(null);
      flash(`${productName}: ${res.activeTankGrossKg}kg`);
    } catch (err: any) {
      flash(err?.message || 'Error');
    }
  };

  return (
    <div className="space-y-2 mb-3">
      {feedback && (
        <div className="px-3.5 py-2 rounded-xl bg-brand-tint border border-brand-line text-brand-strong text-xs font-semibold flex items-center gap-2">
          <Check className="w-4 h-4 shrink-0" />
          <span>{feedback}</span>
        </div>
      )}

      {kegAlerts.map((k) => {
        const isEmpty = k.status === 'EMPTY';
        const hasPending = k.pendingTanks > 0;
        const isWeighing = weighingProductId === k.product.id;

        return (
          <div
            key={k.product.id}
            className={`rounded-2xl border p-3 sm:px-4 flex flex-col gap-2.5 ${
              isEmpty
                ? hasPending
                  ? 'bg-amber-950/35 border-amber-500/60'
                  : 'bg-rose-950/40 border-rose-500/60'
                : hasPending
                ? 'bg-emerald-950/25 border-emerald-500/40'
                : 'bg-amber-950/30 border-amber-500/45'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle
                  className={`w-4 h-4 shrink-0 ${
                    isEmpty
                      ? hasPending
                        ? 'text-amber-400'
                        : 'text-rose-400'
                      : hasPending
                      ? 'text-emerald-400'
                      : 'text-amber-400'
                  }`}
                />
                <div className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs sm:text-sm">
                  <span className="font-bold text-content truncate">{k.product.name}</span>
                  <span
                    className={`font-mono font-bold tabular-nums ${
                      isEmpty ? 'text-rose-300' : 'text-amber-300'
                    }`}
                  >
                    {isEmpty ? `EMPTY (${k.emptyWeightKg}kg)` : `${k.activeTankGrossKg}kg`}
                  </span>
                  <span
                    className={`font-mono text-xs font-semibold tabular-nums ${
                      hasPending ? 'text-emerald-300' : 'text-muted'
                    }`}
                  >
                    Pending: {k.pendingTanks}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                {!isEmpty && (
                  <button
                    type="button"
                    onClick={() => {
                      setWeighingProductId(isWeighing ? null : k.product.id);
                      setWeightInput(String(k.activeTankGrossKg));
                    }}
                    className="min-h-[40px] px-3 rounded-xl bg-surface-2 hover:bg-surface-3 border border-line text-content text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Scale className="w-3.5 h-3.5" />
                    <span>Weigh</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => handleAddTank(k.product.id, k.product.name)}
                  className={`min-h-[40px] px-3 rounded-xl border text-xs font-bold flex items-center gap-1 cursor-pointer ${
                    !hasPending
                      ? isEmpty
                        ? 'bg-rose-500 hover:bg-rose-400 border-rose-400 text-white'
                        : 'bg-amber-500 hover:bg-amber-400 border-amber-400 text-ink'
                      : 'bg-surface-2 hover:bg-surface-3 border-line text-content'
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Tank</span>
                </button>

                {isEmpty && hasPending && (
                  <button
                    type="button"
                    onClick={() => handleSwitchTank(k.product.id, k.product.name, k.fullWeightKg)}
                    className="min-h-[40px] px-3.5 rounded-xl bg-brand hover:bg-brand-strong text-ink text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Switch Tank</span>
                  </button>
                )}
              </div>
            </div>

            {isWeighing && (
              <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-line-soft">
                <input
                  type="number"
                  step="any"
                  inputMode="decimal"
                  min={k.emptyWeightKg}
                  max={k.fullWeightKg}
                  value={weightInput}
                  onChange={(e) => setWeightInput(e.target.value)}
                  className="w-24 min-h-[40px] rounded-xl bg-ink-soft border border-line-strong px-3 font-mono text-sm font-bold text-content tabular-nums focus:outline-none focus:border-brand"
                />
                <span className="text-xs font-mono text-muted">kg</span>
                <button
                  type="button"
                  onClick={() => handleSaveWeight(k.product.id, k.product.name, weightInput)}
                  className="min-h-[40px] px-3.5 rounded-xl bg-brand hover:bg-brand-strong text-ink text-xs font-bold cursor-pointer"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => handleSaveWeight(k.product.id, k.product.name, String(k.emptyWeightKg))}
                  className="min-h-[40px] px-3 rounded-xl bg-rose-950/70 hover:bg-rose-900/70 border border-rose-500/50 text-rose-300 text-xs font-bold cursor-pointer"
                >
                  Empty ({k.emptyWeightKg}kg)
                </button>
                <button
                  type="button"
                  onClick={() => setWeighingProductId(null)}
                  className="min-w-[40px] min-h-[40px] rounded-xl bg-surface-2 text-muted hover:text-content flex items-center justify-center cursor-pointer ml-auto"
                  aria-label="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
