import React, { useState } from 'react';
import { Shift, User } from '../../types';
import { store } from '../../services/store';
import heroBarCounterImg from '../../assets/images/hero_bar_counter_1798005199372.jpg';
import {
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Check,
  PlayCircle,
  Wine,
  X,
} from 'lucide-react';

interface StartScreenProps {
  currentUser: User;
  justClosedShift?: Shift | null;
  onDismissSubmitted?: () => void;
  onStartShift: () => void;
  onGoToCounter: () => void;
  onGoToEndShift: () => void;
}

export const StartScreen: React.FC<StartScreenProps> = ({
  currentUser,
  justClosedShift,
  onDismissSubmitted,
  onStartShift,
  onGoToCounter,
  onGoToEndShift,
}) => {
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const currentBiz = store.getCurrentBusiness();
  const activeShift = store.getActiveShift();
  const lastShift = store.getLastClosedShift();
  const allShifts = store.getShifts();
  const closedShifts = [...allShifts]
    .filter((s) => s.status === 'CLOSED')
    .sort(
      (a, b) =>
        new Date(b.closedAt || b.openedAt).getTime() -
        new Date(a.closedAt || a.openedAt).getTime()
    )
    .slice(0, 4);

  const products = store.getProducts();
  const expenses = activeShift ? store.getExpenses(activeShift.id) : [];

  const totalExpenses = expenses.reduce((sum, e) => sum + e.amount, 0);

  const now = new Date();
  const hour = now.getHours();
  const greeting =
    hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : 'Evening';

  const dateFormatted = now.toLocaleDateString('en-KE', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });

  const firstName = currentUser.name.split(' ')[0] || currentUser.name;

  const carryOverFloat = activeShift
    ? Number(activeShift.openingCoinsFloat || 0) +
      Number(activeShift.openingCashFloat || 0) +
      Number(activeShift.openingMpesaBalance || 0)
    : lastShift
    ? Number(lastShift.closingCoinsActual || 0) +
      Number(lastShift.closingMpesaBalance || 0)
    : 0;

  const handleCopySummary = (shift: Shift) => {
    const netMpesa =
      shift.calculatedMpesaIncome ??
      (shift.closingMpesaBalance || 0) - shift.openingMpesaBalance;
    const netCash =
      shift.calculatedCashIncome ??
      (shift.closingCashActual || 0) - shift.openingCashFloat;
    const netCoins =
      shift.calculatedCoinsIncome ??
      (shift.closingCoinsActual || 0) - shift.openingCoinsFloat;
    const totalSales = shift.expectedSalesRevenue || 0;
    const variance = shift.financialVariance || 0;

    const text = [
      `${currentBiz.name} — ${shift.workerName}`,
      `Sales: KES ${totalSales.toLocaleString()}`,
      `Coins: KES ${netCoins.toLocaleString()} | Cash: KES ${netCash.toLocaleString()} | M-Pesa: KES ${netMpesa.toLocaleString()}`,
      `Expenses: KES ${(shift.totalExpenses || 0).toLocaleString()}`,
      `Variance: ${variance === 0 ? 'KES 0 (Balanced)' : `KES ${variance.toLocaleString()}`}`,
    ].join('\n');

    navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopiedId(shift.id);
        setTimeout(() => setCopiedId(null), 2500);
      })
      .catch(() => {});
  };

  return (
    <div className="max-w-5xl mx-auto pb-12 space-y-6">
      {/* Just Submitted Confirmation Banner */}
      {justClosedShift && !activeShift && (
        <section
          aria-label="Shift Submitted"
          className="bg-success-tint border border-success-line rounded-[var(--radius-card)] p-4 sm:p-5 space-y-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-[var(--radius-control)] bg-ink-soft border border-success-line flex items-center justify-center text-success shrink-0">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base sm:text-lg font-display font-bold text-content truncate">
                  Shift Submitted
                </h2>
                <p className="text-xs text-muted font-mono tabular-nums truncate">
                  {justClosedShift.workerName} ·{' '}
                  {new Date(
                    justClosedShift.closedAt || justClosedShift.openedAt
                  ).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => handleCopySummary(justClosedShift)}
                className="min-h-[40px] px-3 rounded-[var(--radius-control)] bg-surface hover:bg-surface-2 border border-line text-xs font-semibold text-content flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                {copiedId === justClosedShift.id ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-success" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-muted" />
                    <span>Copy</span>
                  </>
                )}
              </button>
              {onDismissSubmitted && (
                <button
                  type="button"
                  onClick={onDismissSubmitted}
                  aria-label="Dismiss"
                  className="min-w-[40px] min-h-[40px] rounded-[var(--radius-control)] text-muted hover:text-content hover:bg-surface flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-success-line/50 text-left">
            <div>
              <span className="text-[11px] text-muted block">Sales</span>
              <span className="text-sm sm:text-base font-mono font-bold text-content tabular-nums">
                KES {(justClosedShift.expectedSalesRevenue || 0).toLocaleString()}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-muted block">Returned</span>
              <span className="text-sm sm:text-base font-mono font-bold text-success tabular-nums">
                KES {(justClosedShift.totalIncomeReturned || 0).toLocaleString()}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-muted block">Expenses</span>
              <span className="text-sm sm:text-base font-mono font-bold text-warn tabular-nums">
                KES {(justClosedShift.totalExpenses || 0).toLocaleString()}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-muted block">Variance</span>
              {(() => {
                const submittedVariance = justClosedShift.financialVariance || 0;
                return (
                  <span
                    className={`text-sm sm:text-base font-mono font-bold tabular-nums ${
                      submittedVariance === 0
                        ? 'text-success'
                        : submittedVariance < 0
                        ? 'text-danger'
                        : 'text-warn'
                    }`}
                  >
                    {submittedVariance === 0
                      ? 'Balanced'
                      : submittedVariance > 0
                      ? `+KES ${submittedVariance.toLocaleString()}`
                      : `-KES ${Math.abs(submittedVariance).toLocaleString()}`}
                  </span>
                );
              })()}
            </div>
          </div>
        </section>
      )}

      {/* Atmospheric Hero Stage */}
      <section className="relative overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface min-h-[260px] sm:min-h-[320px] flex items-end">
        {!heroImgFailed ? (
          <img
            src={heroBarCounterImg}
            alt={`${currentBiz.name} counter`}
            referrerPolicy="no-referrer"
            onError={() => setHeroImgFailed(true)}
            className="absolute inset-0 w-full h-full object-cover object-center"
          />
        ) : (
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_right,_rgba(240,180,41,0.18),_transparent_55%),linear-gradient(135deg,#1a1b1e_0%,#0e0e0f_100%)]"
          />
        )}

        {/* Measured directional scrim for reliable WCAG contrast */}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-ink via-ink/85 to-ink/30 sm:bg-gradient-to-r sm:from-ink sm:via-ink/85 sm:to-ink/25"
        />

        <div className="relative z-10 w-full p-6 sm:p-8 lg:p-10 flex flex-col lg:flex-row lg:items-end justify-between gap-6">
          <div className="space-y-2 max-w-xl">
            <p className="text-xs sm:text-sm text-muted font-medium">
              {currentBiz.name} <span aria-hidden="true">·</span> {dateFormatted}
            </p>
            <h1 className="text-3xl sm:text-4xl lg:text-5xl font-display font-bold text-content tracking-tight leading-[1.1] text-balance">
              {greeting}, {firstName}
            </h1>
            <p className="text-sm text-muted font-mono tabular-nums">
              {activeShift
                ? `Active · ${activeShift.workerName} · ${new Date(
                    activeShift.openedAt
                  ).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                : 'Ready to open'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            {activeShift ? (
              <>
                <button
                  type="button"
                  onClick={onGoToCounter}
                  className="min-h-[50px] px-6 py-3 rounded-[var(--radius-panel)] bg-brand hover:bg-brand-strong text-brand-ink font-bold text-sm sm:text-base flex items-center justify-center gap-2 transition-colors active:scale-[0.99] cursor-pointer whitespace-nowrap"
                >
                  <Wine className="w-4 h-4 shrink-0" />
                  <span>Resume Shift</span>
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </button>
                <button
                  type="button"
                  onClick={onGoToEndShift}
                  className="min-h-[50px] px-5 py-3 rounded-[var(--radius-panel)] bg-info-tint hover:bg-info-line/40 border border-info-line text-content font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <ClipboardCheck className="w-4 h-4 text-info shrink-0" />
                  <span>Closing Count</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={onStartShift}
                className="w-full sm:w-auto min-h-[52px] px-7 py-3.5 rounded-[var(--radius-panel)] bg-brand hover:bg-brand-strong text-brand-ink font-bold text-sm sm:text-base flex items-center justify-center gap-2.5 transition-colors active:scale-[0.99] cursor-pointer whitespace-nowrap"
              >
                <PlayCircle className="w-5 h-5 shrink-0" />
                <span>Start Shift</span>
                <ArrowRight className="w-4 h-4 shrink-0" />
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Two-Column Overview Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Counter Snapshot */}
        <section className="lg:col-span-5 bg-surface border border-line rounded-[var(--radius-card)] p-5 sm:p-6 flex flex-col justify-between space-y-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-display font-bold text-content">
              Counter
            </h2>
            <span className="text-xs font-mono text-muted tabular-nums">
              {products.length} items
            </span>
          </div>

          <div className="divide-y divide-line-soft border-t border-b border-line-soft">

            <div className="py-3.5 flex items-center justify-between gap-3">
              <span className="text-xs text-muted">
                {activeShift ? 'Opening floats' : 'Carry-over float'}
              </span>
              <span className="text-sm sm:text-base font-mono font-bold text-info tabular-nums">
                KES {carryOverFloat.toLocaleString()}
              </span>
            </div>

            {activeShift ? (
              <div className="py-3.5 flex items-center justify-between gap-3">
                <span className="text-xs text-muted">Expenses</span>
                <span className="text-sm sm:text-base font-mono font-bold text-warn tabular-nums">
                  KES {totalExpenses.toLocaleString()}
                </span>
              </div>
            ) : (
              <div className="py-3.5 flex items-center justify-between gap-3">
                <span className="text-xs text-muted">Last sales</span>
                <span className="text-sm sm:text-base font-mono font-bold text-success tabular-nums">
                  {lastShift
                    ? `KES ${(lastShift.expectedSalesRevenue || 0).toLocaleString()}`
                    : '—'}
                </span>
              </div>
            )}
          </div>

          <div className="text-xs text-muted font-mono tabular-nums">
            {lastShift
              ? `Last closed · ${lastShift.workerName} · ${new Date(
                  lastShift.closedAt || lastShift.openedAt
                ).toLocaleDateString([], { month: 'short', day: 'numeric' })}`
              : 'No previous shift'}
          </div>
        </section>

        {/* Recent Shifts */}
        <section className="lg:col-span-7 bg-surface border border-line rounded-[var(--radius-card)] p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-display font-bold text-content">
              Recent Shifts
            </h2>
            <span className="text-xs font-mono text-muted tabular-nums">
              {closedShifts.length}
            </span>
          </div>

          {closedShifts.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted border-t border-line-soft">
              No closed shifts yet
            </div>
          ) : (
            <div className="divide-y divide-line-soft border-t border-line-soft">
              {closedShifts.map((s) => {
                const v = s.financialVariance || 0;
                return (
                  <div
                    key={s.id}
                    className="py-3.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-content truncate">
                        {s.workerName}
                      </div>
                      <div className="text-xs text-muted font-mono tabular-nums truncate">
                        {new Date(s.closedAt || s.openedAt).toLocaleDateString(
                          [],
                          { month: 'short', day: 'numeric' }
                        )}{' '}
                        ·{' '}
                        {new Date(s.closedAt || s.openedAt).toLocaleTimeString(
                          [],
                          { hour: '2-digit', minute: '2-digit' }
                        )}
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-sm font-mono font-bold text-content tabular-nums">
                        KES {(s.expectedSalesRevenue || 0).toLocaleString()}
                      </div>
                      <div
                        className={`text-xs font-mono tabular-nums ${
                          v === 0
                            ? 'text-success'
                            : v < 0
                            ? 'text-danger'
                            : 'text-warn'
                        }`}
                      >
                        {v === 0
                          ? 'Balanced'
                          : v > 0
                          ? `+${v.toLocaleString()}`
                          : `-${Math.abs(v).toLocaleString()}`}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
