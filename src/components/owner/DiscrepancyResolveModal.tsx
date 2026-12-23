import React, { useState } from 'react';
import { Discrepancy } from '../../types';
import { X, ShieldAlert, CheckCircle, Clock } from 'lucide-react';
import { useBackHandler } from '../../services/navigationHistory';

interface DiscrepancyResolveModalProps {
 discrepancy: Discrepancy;
 onClose: () => void;
 onResolve: (id: string, notes: string, status: 'INVESTIGATING' | 'RESOLVED') => void;
}

export const DiscrepancyResolveModal: React.FC<DiscrepancyResolveModalProps> = ({
 discrepancy,
 onClose,
 onResolve,
}) => {
 useBackHandler(true, onClose, 'discrepancy-resolve-modal');
 const [notes, setNotes] = useState<string>(discrepancy.ownerNotes || '');
 const [status, setStatus] = useState<'INVESTIGATING' | 'RESOLVED'>('RESOLVED');

 const handleSubmit = (e: React.FormEvent) => {
 e.preventDefault();
 onResolve(discrepancy.id, notes, status);
 onClose();
 };

 return (
 <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-black/80 backdrop-blur-sm">
 <div className="w-full max-w-md max-h-[92dvh] overflow-y-auto bg-surface border-t sm:border border-line rounded-t-3xl sm:rounded-3xl p-4 sm:p-6 shadow-2xl pb-safe">
 <div className="w-10 h-1 rounded-full bg-slate-700 mx-auto mb-3 sm:hidden" />
 <div className="flex items-center justify-between pb-3 border-b border-line-soft">
 <div className="flex items-center gap-2">
 <ShieldAlert className="w-5 h-5 text-danger" />
 <h3 className="text-base font-display font-bold text-content tracking-tight">Fix Alert</h3>
 </div>
 <button
 onClick={onClose}
 className="min-w-[44px] min-h-[44px] flex items-center justify-center text-muted hover:text-content rounded-[var(--radius-control)] hover:bg-surface-2 cursor-pointer"
 aria-label="Close"
 >
 <X className="w-5 h-5" />
 </button>
 </div>

 <form onSubmit={handleSubmit} className="mt-4 space-y-4">
 <div className="p-3 rounded-[var(--radius-panel)] bg-danger-tint border border-danger-line text-xs space-y-1">
 <div className="font-bold text-content text-sm">{discrepancy.itemName}</div>
 <div className="text-muted">
 <span className="font-mono text-content">{new Date(discrepancy.timestamp).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span> · <span className="text-content">{discrepancy.workerName}</span>
 </div>
 <div className="flex items-center justify-between pt-1 border-t border-danger-line/60 font-mono">
 <span className="text-muted">Diff</span>
 <span className="font-bold text-danger">
 {discrepancy.variance} (KES {discrepancy.monetaryValue.toLocaleString()})
 </span>
 </div>
 </div>

 <div>
 <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
 Status
 </label>
 <div className="grid grid-cols-2 gap-2">
 <button
 type="button"
 onClick={() => setStatus('INVESTIGATING')}
 className={`min-h-[44px] p-2.5 rounded-[var(--radius-control)] border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
 status === 'INVESTIGATING'
 ? 'border-warn-line bg-warn-tint text-warn'
 : 'border-line bg-ink-soft text-muted'
 }`}
 >
 <Clock className="w-3.5 h-3.5" />
 <span>Checking</span>
 </button>

 <button
 type="button"
 onClick={() => setStatus('RESOLVED')}
 className={`min-h-[44px] p-2.5 rounded-[var(--radius-control)] border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
 status === 'RESOLVED'
 ? 'border-success-line bg-success-tint text-success'
 : 'border-line bg-ink-soft text-muted'
 }`}
 >
 <CheckCircle className="w-3.5 h-3.5" />
 <span>Done</span>
 </button>
 </div>
 </div>

 <div>
 <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
 Note
 </label>
 <textarea
 rows={3}
 required
 value={notes}
 onChange={(e) => setNotes(e.target.value)}
 className="w-full bg-ink-soft border border-line-strong rounded-[var(--radius-control)] p-3 text-base sm:text-xs text-content focus:outline-none focus:border-brand"
 />
 </div>

 <button
 type="submit"
 className="w-full h-12 rounded-[var(--radius-control)] bg-brand hover:bg-brand-strong active:scale-[0.99] text-brand-ink font-bold text-sm transition-colors flex items-center justify-center gap-2 cursor-pointer"
 >
 <CheckCircle className="w-4 h-4" />
 <span>Save</span>
 </button>
 </form>
 </div>
 </div>
 );
};
