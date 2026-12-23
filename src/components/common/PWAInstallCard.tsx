import React, { useState } from 'react';
import { usePWAInstall } from './usePWAInstall';
import { Download, Smartphone, X, ShieldCheck } from 'lucide-react';

export const PWAInstallCard: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { isInstallable, isInstalled, isIOS, isAndroid, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [isDismissed, setIsDismissed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem('bartrack_dismiss_install_card') === 'true';
    } catch {
      return false;
    }
  });

  // When app is installed, disappear completely
  if (isInstalled || isDismissed) {
    return null;
  }

  const handleDismiss = () => {
    setIsDismissed(true);
    try {
      sessionStorage.setItem('bartrack_dismiss_install_card', 'true');
    } catch {}
  };

  const handleAction = async () => {
    if (isInstallable) {
      const ok = await install();
      if (!ok) {
        setShowGuide(true);
      }
    } else {
      setShowGuide(true);
    }
  };

  return (
    <>
      <div
        className={`w-full bg-surface border border-line rounded-[var(--radius-card)] p-4 relative animate-in fade-in duration-200 ${className}`}
      >
        <button
          type="button"
          onClick={handleDismiss}
          className="absolute right-2.5 top-2.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-[var(--radius-control)] text-muted hover:text-content hover:bg-surface-2 transition-colors cursor-pointer"
          aria-label="Close"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-3 pr-8">
          <div className="w-10 h-10 rounded-[var(--radius-control)] bg-brand-tint border border-brand-line flex items-center justify-center text-brand shrink-0">
            <Smartphone className="w-5 h-5" />
          </div>

          <div className="flex-1 min-w-0 flex items-center justify-between gap-2 flex-wrap">
            <h3 className="text-sm font-display font-bold text-content">
              Install App
            </h3>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleAction}
                className="min-h-[38px] px-3.5 rounded-[var(--radius-control)] bg-brand hover:bg-brand-strong text-brand-ink font-bold text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Install</span>
              </button>
              <button
                type="button"
                onClick={() => setShowGuide(true)}
                className="min-h-[38px] px-3 rounded-[var(--radius-control)] bg-surface-2 hover:bg-surface-3 text-content font-semibold text-xs cursor-pointer"
              >
                Help
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Guide Dialog */}
      {showGuide && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-in fade-in duration-150"
        >
          <div className="w-full max-w-sm rounded-[var(--radius-card)] bg-surface border border-line p-5 shadow-2xl text-left space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-display font-bold text-content flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-brand" />
                <span>Install App</span>
              </h3>
              <button
                onClick={() => setShowGuide(false)}
                className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-[var(--radius-control)] text-muted hover:text-content hover:bg-surface-2 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isAndroid || !isIOS ? (
              <div className="space-y-2 bg-ink-soft p-3.5 rounded-[var(--radius-panel)] border border-line-soft text-xs text-content">
                <div className="font-semibold text-brand-strong flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4" />
                  <span>Android</span>
                </div>
                <ol className="list-decimal list-inside space-y-1.5 text-muted text-xs">
                  <li>Tap <strong>⋮</strong> menu</li>
                  <li>Tap <strong className="text-content">Install app</strong></li>
                  <li>Confirm <strong className="text-brand-strong">Install</strong></li>
                </ol>
              </div>
            ) : (
              <div className="space-y-2 bg-ink-soft p-3.5 rounded-[var(--radius-panel)] border border-line-soft text-xs text-content">
                <div className="font-semibold text-info flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4" />
                  <span>iPhone</span>
                </div>
                <ol className="list-decimal list-inside space-y-1.5 text-muted text-xs">
                  <li>Tap <strong>Share</strong></li>
                  <li>Tap <strong className="text-content">Add to Home Screen</strong></li>
                  <li>Tap <strong className="text-info">Add</strong></li>
                </ol>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full min-h-[44px] rounded-[var(--radius-control)] bg-brand hover:bg-brand-strong text-brand-ink text-xs font-bold cursor-pointer"
            >
              OK
            </button>
          </div>
        </div>
      )}
    </>
  );
};
