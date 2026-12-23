import React, { useState, useMemo } from 'react';
import { Shift } from '../../types';
import { store } from '../../services/store';
import { exportAllShiftsSummaryCsv } from '../../services/exportCsv';
import {
  Search,
  X,
  Calendar,
  User,
  ArrowRight,
  Download,
  Clock,
  CheckCircle2,
  RotateCcw,
} from 'lucide-react';

interface ShiftHistoryManagerProps {
  onSelectShift: (shift: Shift) => void;
  isSearchOnly?: boolean;
}

export const ShiftHistoryManager: React.FC<ShiftHistoryManagerProps> = ({ 
  onSelectShift,
  isSearchOnly = false,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [showAllLimit, setShowAllLimit] = useState(false);
  const currentBiz = store.getCurrentBusiness();
  const rawShifts = store.getShifts();

  // Purge/exclude shift #SH-261022-676
  const shifts = useMemo(() => {
    return rawShifts.filter(
      (s) => s.shiftNumber !== 'SH-261022-676' && !s.shiftNumber?.includes('261022-676')
    );
  }, [rawShifts]);

  // Sort newest shifts first
  const sortedShifts = useMemo(() => {
    return [...shifts].sort((a, b) => {
      const timeA = new Date(a.closedAt || a.openedAt).getTime();
      const timeB = new Date(b.closedAt || b.openedAt).getTime();
      return timeB - timeA;
    });
  }, [shifts]);

  // Unique attendant names for quick filters (excluding "lucy")
  const attendants = useMemo(() => {
    const set = new Set<string>();
    shifts.forEach((s) => {
      if (s.workerName && s.workerName.trim().toLowerCase() !== 'lucy') {
        set.add(s.workerName.trim());
      }
    });
    return Array.from(set).sort();
  }, [shifts]);

  // Search filter across attendant name, dates, and shift number
  const filteredShifts = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) {
      return showAllLimit ? sortedShifts : sortedShifts.slice(0, 15);
    }

    const tokens = query.split(/\s+/).filter(Boolean);

    return sortedShifts.filter((shift) => {
      const openDate = shift.openedAt ? new Date(shift.openedAt) : null;
      const closeDate = shift.closedAt ? new Date(shift.closedAt) : null;

      const dateStrings: string[] = [];
      [openDate, closeDate].forEach((d) => {
        if (!d || isNaN(d.getTime())) return;
        dateStrings.push(
          d.toISOString().toLowerCase(),
          d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).toLowerCase(), // "oct 22, 2026"
          d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }).toLowerCase(),  // "october 22, 2026"
          d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).toLowerCase(), // "22 oct 2026"
          d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }).toLowerCase(),  // "22 october 2026"
          d.toLocaleDateString('en-US', { weekday: 'short' }).toLowerCase(),                                 // "wed"
          d.toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase(),                                  // "wednesday"
          `${d.getDate()}`,
          `${d.getFullYear()}`,
          d.toLocaleDateString('en-GB'),                                                                    // "22/10/2026"
          d.toLocaleDateString('en-US')                                                                     // "10/22/2026"
        );
      });

      const shiftSearchText = [
        shift.workerName || '',
        shift.shiftNumber || '',
        shift.status || '',
        shift.closingNotes || '',
        shift.openingInconsistencyNote || '',
        ...dateStrings,
      ]
        .join(' ')
        .toLowerCase();

      // Every word in the query must match either the attendant name, date, or shift number
      return tokens.every((token) => shiftSearchText.includes(token));
    });
  }, [sortedShifts, searchQuery, showAllLimit]);

  const handleExportCsv = () => {
    exportAllShiftsSummaryCsv(sortedShifts, currentBiz.name || 'Bar');
  };

  const formatShiftDate = (openedAt: string, closedAt?: string) => {
    const o = new Date(openedAt);
    if (isNaN(o.getTime())) return 'Unknown Date';

    const dateStr = o.toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    const openTime = o.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
    });

    if (!closedAt) {
      return `${dateStr} · Started ${openTime} (Active)`;
    }

    const c = new Date(closedAt);
    const closeTime = c.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
    });

    return `${dateStr} · ${openTime} – ${closeTime}`;
  };

  return (
    <div className="space-y-4">
      {/* Header with Title and Export - Hidden in search-only mode */}
      {!isSearchOnly && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-surface border border-line p-4 sm:p-5 rounded-3xl shadow-lg">
          <div>
            <h2 className="text-lg sm:text-xl font-black text-white tracking-tight flex items-center gap-2">
              <Clock className="w-5 h-5 text-emerald-400" />
              <span>Shift History</span>
            </h2>
          </div>

          {shifts.length > 0 && (
            <button
              type="button"
              onClick={handleExportCsv}
              className="self-start sm:self-auto py-2 px-3.5 rounded-xl bg-ink-soft hover:bg-surface-2 border border-line-strong text-xs font-semibold text-content hover:text-white flex items-center gap-2 transition-all cursor-pointer shadow-sm"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              <span>Export Summary CSV</span>
            </button>
          )}
        </div>
      )}

      {/* Search Bar */}
      <div className="bg-surface border border-line p-3 sm:p-4 rounded-2xl shadow-md space-y-2.5">
        <div className="relative flex items-center">
          <Search className="w-4 h-4 text-muted absolute left-3.5 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setShowAllLimit(false);
            }}
            aria-label="Search shifts"
            className="w-full bg-ink-soft border border-line-strong focus:border-brand rounded-xl pl-10 pr-9 py-2.5 text-xs sm:text-sm text-white focus:outline-none transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-3 p-1 text-muted hover:text-white rounded-lg hover:bg-surface-2 transition-colors cursor-pointer"
              title="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Quick Suggestion Chips */}
        {attendants.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-[11px] text-muted scrollbar-none">
            <span className="font-semibold text-faint uppercase text-[10px] shrink-0 mr-1">
              Quick Filter:
            </span>
            {attendants.map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => setSearchQuery(name)}
                className={`px-2 py-0.5 rounded-lg border text-xs font-medium shrink-0 transition-colors cursor-pointer ${
                  searchQuery.toLowerCase().includes(name.toLowerCase())
                    ? 'bg-emerald-950 text-emerald-300 border-emerald-600'
                    : 'bg-ink-soft text-content border-line hover:border-line-strong hover:text-white'
                }`}
              >
                {name}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                const now = new Date();
                setSearchQuery(now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
              }}
              className="px-2 py-0.5 rounded-lg bg-ink-soft text-content border border-line hover:border-line-strong hover:text-white text-xs font-medium shrink-0 transition-colors cursor-pointer"
            >
              Today
            </button>
          </div>
        )}
      </div>

      {/* Shifts List Container (Scrollable) */}
      {(!isSearchOnly || searchQuery.trim()) && (
        <div className="space-y-3">
          {filteredShifts.length === 0 ? (
          <div className="p-8 sm:p-12 text-center bg-surface border border-line rounded-3xl space-y-3">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-ink-soft border border-line flex items-center justify-center text-faint">
              <Search className="w-6 h-6" />
            </div>
            <div className="text-sm font-bold text-white">
              {searchQuery ? 'No shifts' : 'No shifts yet'}
            </div>
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="inline-flex items-center gap-1.5 py-2 px-4 rounded-xl bg-surface-2 hover:bg-surface-3 text-xs font-semibold text-white transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Search</span>
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-3 max-h-[70vh] overflow-y-auto pr-1">
            {filteredShifts.map((shift) => {
              const variance = shift.financialVariance || 0;
              const isClosed = shift.status === 'CLOSED';
              const isActive = shift.status === 'ACTIVE' || shift.status === 'OPENING_VERIFICATION';

              return (
                <div
                  key={shift.id}
                  onClick={() => onSelectShift(shift)}
                  className="bg-surface hover:bg-surface-2 border border-line hover:border-line-strong p-4 rounded-2xl transition-all cursor-pointer shadow-sm group"
                >
                  {/* Top Bar: Status and Date */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 pb-2.5 border-b border-line-soft">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full uppercase tracking-wider ${
                          isActive
                            ? 'bg-warn-tint text-warn border border-warn-line'
                            : isClosed
                            ? 'bg-surface-2 text-content border border-line-strong'
                            : 'bg-surface-2 text-muted border border-line'
                        }`}
                      >
                        {isActive ? 'Draft' : isClosed ? 'Closed' : shift.status.replace(/_/g, ' ')}
                      </span>
                      {shift.isReviewedByOwner && (
                        <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-blue-950 text-blue-300 border border-blue-800/60 flex items-center gap-1">
                          <CheckCircle2 className="w-2.5 h-2.5 text-blue-400" />
                          <span>Reviewed</span>
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 text-xs text-muted">
                      <Calendar className="w-3.5 h-3.5 text-faint shrink-0" />
                      <span>{formatShiftDate(shift.openedAt, shift.closedAt)}</span>
                    </div>
                  </div>

                  {/* Attendant & Overview */}
                  <div className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="w-8 h-8 rounded-xl bg-ink-soft border border-line flex items-center justify-center text-content group-hover:text-emerald-400 group-hover:border-emerald-600 transition-colors">
                        <User className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-xs sm:text-sm font-bold text-white">
                          {shift.workerName}
                        </div>
                        <div className="text-[11px] text-muted">
                          {shift.recordedSalesCount || 0} drinks sold
                        </div>
                      </div>
                    </div>

                    {/* Financial Metrics Strip */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-right">
                      {/* 1. Total Amount */}
                      <div className="bg-ink-soft px-2.5 py-1.5 rounded-xl border border-line text-left sm:text-right">
                        <div className="text-[10px] text-muted uppercase font-sans">Total Amount</div>
                        <div className="text-xs font-mono font-bold text-white">
                          KES {(shift.expectedSalesRevenue || 0).toLocaleString()}
                        </div>
                      </div>

                      {/* 2. Cash Returned */}
                      <div className="bg-ink-soft px-2.5 py-1.5 rounded-xl border border-line text-left sm:text-right">
                        <div className="text-[10px] text-muted uppercase font-sans">Cash Returned</div>
                        <div className="text-xs font-mono font-bold text-emerald-400">
                          KES {(shift.calculatedCashIncome || 0).toLocaleString()}
                        </div>
                      </div>

                      {/* 3. M-Pesa Income */}
                      <div className="bg-ink-soft px-2.5 py-1.5 rounded-xl border border-line text-left sm:text-right">
                        <div className="text-[10px] text-muted uppercase font-sans">M-Pesa Income</div>
                        <div className="text-xs font-mono font-bold text-emerald-400">
                          KES {(shift.calculatedMpesaIncome || 0).toLocaleString()}
                        </div>
                      </div>

                      {/* 4. Variance renamed to Short / Tip / Balanced */}
                      <div className="bg-ink-soft px-2.5 py-1.5 rounded-xl border border-line text-left sm:text-right">
                        <div className="text-[10px] text-muted uppercase font-sans">
                          {variance < 0 ? 'Short' : variance > 0 ? 'Tip' : 'Balanced'}
                        </div>
                        <div
                          className={`text-xs font-mono font-bold ${
                            variance === 0
                              ? 'text-emerald-400'
                              : variance < 0
                              ? 'text-rose-400'
                              : 'text-amber-400'
                          }`}
                        >
                          {variance === 0
                            ? 'Balanced'
                            : variance < 0
                            ? `-KES ${Math.abs(variance).toLocaleString()}`
                            : `+KES ${variance.toLocaleString()}`}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Footer Action */}
                  <div className="pt-2 border-t border-line-soft flex items-center justify-end text-xs text-muted">
                    <button
                      type="button"
                      className="text-xs font-semibold text-emerald-400 group-hover:text-emerald-300 flex items-center gap-1 group-hover:translate-x-1 transition-all"
                    >
                      <span>Inspect Details</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Footer controls when not searching */}
        {!searchQuery && sortedShifts.length > 15 && (
          <div className="text-center pt-2">
            {!showAllLimit ? (
              <button
                type="button"
                onClick={() => setShowAllLimit(true)}
                className="py-2 px-4 rounded-xl bg-surface hover:bg-surface-2 border border-line text-xs font-bold text-content hover:text-white transition-colors cursor-pointer"
              >
                Load all {sortedShifts.length} historical shifts
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setShowAllLimit(false)}
                className="py-2 px-4 rounded-xl bg-surface hover:bg-surface-2 border border-line text-xs font-bold text-muted hover:text-white transition-colors cursor-pointer"
              >
                Show past 15 shifts only
              </button>
            )}
          </div>
        )}
        </div>
      )}
    </div>
  );
};
