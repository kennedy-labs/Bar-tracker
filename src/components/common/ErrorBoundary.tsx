import React, { Component, ErrorInfo, ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught error trapped by ErrorBoundary:', error, errorInfo);
  }

  private handleSafeReset = () => {
    try {
      // Preserve credentials and business identity before clearing corrupted/over-quota cache
      const activeSession = localStorage.getItem('bartracker_active_session');
      const sessionUser = localStorage.getItem('bartracker_session_user');
      const activeBizId = localStorage.getItem('bar_track_current_biz_id');
      const offlineQueue = localStorage.getItem('bar_track_offline_queue');

      // Purge bloated and corrupted local keys
      localStorage.clear();
      sessionStorage.clear();

      // Restore credentials
      if (activeSession) localStorage.setItem('bartracker_active_session', activeSession);
      if (sessionUser) localStorage.setItem('bartracker_session_user', sessionUser);
      if (activeBizId) localStorage.setItem('bar_track_current_biz_id', activeBizId);
      if (offlineQueue) localStorage.setItem('bar_track_offline_queue', offlineQueue);

      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.getRegistrations().then((registrations) => {
          registrations.forEach((r) => r.unregister());
        });
      }
      if ('caches' in window) {
        caches.keys().then((names) => {
          names.forEach((name) => caches.delete(name));
        });
      }
    } catch (e) {
      console.warn('Storage cleanup note:', e);
    }
    window.location.reload();
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-ink text-content flex items-center justify-center p-4 font-sans">
          <div className="bg-surface border border-line rounded-[var(--radius-card)] p-6 sm:p-7 max-w-md w-full space-y-5 text-center shadow-2xl">
            <div className="w-12 h-12 rounded-[var(--radius-panel)] bg-danger-tint border border-danger-line flex items-center justify-center text-danger mx-auto text-xl font-bold">
              !
            </div>
            <h2 className="text-lg font-display font-bold text-content tracking-tight">Reload Needed</h2>
            {this.state.error && (
              <div className="text-[11px] font-mono text-danger bg-ink-soft border border-line rounded-[var(--radius-control)] p-3 text-left max-h-24 overflow-y-auto break-all">
                {this.state.error.message || 'Runtime error'}
              </div>
            )}
            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, error: null });
                  window.location.reload();
                }}
                className="w-full py-3 px-4 bg-brand hover:bg-brand-strong rounded-[var(--radius-control)] text-xs font-bold text-brand-ink transition-colors cursor-pointer"
              >
                Reload
              </button>
              <button
                type="button"
                onClick={this.handleSafeReset}
                className="w-full py-3 px-4 bg-surface-2 hover:bg-surface-3 border border-line-strong rounded-[var(--radius-control)] text-xs font-semibold text-content transition-colors cursor-pointer"
              >
                Clear Cache
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
