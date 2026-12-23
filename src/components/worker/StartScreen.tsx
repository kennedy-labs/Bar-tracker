import React from 'react';
import { User } from '../../types';
import { store } from '../../services/store';
import {
  PlayCircle,
  Wine,
  ArrowRight,
  LogOut,
} from 'lucide-react';

interface StartScreenProps {
  currentUser: User;
  onStartShift: () => void;
  onGoToCounter: () => void;
  onGoToEndShift: () => void;
}

export const StartScreen: React.FC<StartScreenProps> = ({
  currentUser,
  onStartShift,
  onGoToCounter,
  onGoToEndShift,
}) => {
  const currentBiz = store.getCurrentBusiness();
  const activeShift = store.getActiveShift();
  const lastShift = store.getLastClosedShift();
  const products = store.getProducts();
  const inventory = store.getCanonicalInventory();
  const expenses = activeShift ? store.getExpenses(activeShift.id) : [];

  const totalExpenses = expenses.reduce((sum, e) => sum + e.amount, 0);
  const totalStockOnHand = inventory.reduce((sum, i) => sum + Number(i.quantityOnHand || 0), 0);

  const dateFormatted = new Date().toLocaleDateString('en-KE', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });

  const firstName = currentUser.name.split(' ')[0] || currentUser.name;

  return (
    <div className="max-w-xl mx-auto pb-12 space-y-4">
      <div className="bg-surface border border-line rounded-[var(--radius-card)] p-4 sm:p-5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-muted truncate">
            {currentBiz.name} · {dateFormatted}
          </p>
          <h1 className="text-xl font-display font-bold text-content tracking-tight mt-0.5 truncate">
            {firstName}
          </h1>
        </div>

        <div className="text-right shrink-0">
          <div className="text-[11px] font-medium text-muted">Items</div>
          <div className="text-sm font-mono font-bold text-content tabular-nums">
            {products.length} · {totalStockOnHand.toLocaleString()}
          </div>
        </div>
      </div>

      {activeShift ? (
        <div className="bg-surface border border-brand-line rounded-[var(--radius-card)] p-5 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-line-soft">
            <h2 className="text-lg font-display font-bold text-content truncate">
              {activeShift.workerName}
            </h2>
            <span className="text-xs font-mono font-semibold text-muted tabular-nums">
              <span className="text-warn">Draft</span> ·{' '}
              {new Date(activeShift.openedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
          </div>

          <div className="grid grid-cols-3 divide-x divide-line-soft bg-ink-soft rounded-[var(--radius-panel)] border border-line py-3 text-center">
            <div className="px-2">
              <span className="text-[11px] text-muted block">Coins</span>
              <span className="text-xs sm:text-sm font-mono font-bold text-content mt-0.5 block tabular-nums">
                {(activeShift.openingCoinsFloat || activeShift.openingCashFloat || 0).toLocaleString()}
              </span>
            </div>
            <div className="px-2">
              <span className="text-[11px] text-muted block">M-Pesa</span>
              <span className="text-xs sm:text-sm font-mono font-bold text-info mt-0.5 block tabular-nums">
                {(activeShift.openingMpesaBalance || 0).toLocaleString()}
              </span>
            </div>
            <div className="px-2">
              <span className="text-[11px] text-muted block">Expenses</span>
              <span className="text-xs sm:text-sm font-mono font-bold text-warn mt-0.5 block tabular-nums">
                {totalExpenses.toLocaleString()}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={onGoToCounter}
              className="min-h-[48px] py-3 px-4 rounded-[var(--radius-control)] bg-brand hover:bg-brand-strong text-brand-ink font-bold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Wine className="w-4 h-4 shrink-0" />
              <span>Counter</span>
            </button>

            <button
              type="button"
              onClick={onGoToEndShift}
              className="min-h-[48px] py-3 px-4 rounded-[var(--radius-control)] bg-surface-2 hover:bg-surface-3 border border-line text-content font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4 text-brand shrink-0" />
              <span>Count</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="bg-surface border border-line rounded-[var(--radius-card)] p-5 sm:p-6 space-y-4">
          <h2 className="text-lg font-display font-bold text-content">
            New Shift
          </h2>

          <button
            type="button"
            onClick={onStartShift}
            className="w-full min-h-[50px] py-3.5 px-4 rounded-[var(--radius-control)] bg-brand hover:bg-brand-strong text-brand-ink font-bold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <PlayCircle className="w-5 h-5" />
            <span>Start Shift</span>
            <ArrowRight className="w-4 h-4 ml-1" />
          </button>

          {lastShift && (
            <div className="pt-3 border-t border-line-soft flex items-center justify-between gap-2 text-xs">
              <div className="text-muted">
                Last: <span className="text-content font-semibold">{lastShift.workerName}</span> ·{' '}
                {new Date(lastShift.closedAt || lastShift.openedAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}
              </div>
              <div className="font-mono font-semibold text-success tabular-nums">
                KES {(lastShift.closingCoinsActual ?? lastShift.closingCashActual ?? 0).toLocaleString()}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
