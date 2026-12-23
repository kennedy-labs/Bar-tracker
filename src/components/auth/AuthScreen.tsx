import React, { useState, useEffect } from 'react';
import { User } from '../../types';
import { store } from '../../services/store';
import { authService } from '../../services/auth';
import {
  Wine,
  Lock,
  User as UserIcon,
  Eye,
  EyeOff,
  ArrowRight,
  AlertCircle,
  Store,
  Clock,
  Wrench,
} from 'lucide-react';
import { PWAInstallCard } from '../common/PWAInstallCard';

const DeveloperSetupConsole = React.lazy(() =>
  import('../developer/DeveloperSetupConsole').then((m) => ({
    default: m.DeveloperSetupConsole,
  }))
);

interface AuthScreenProps {
  onLogin: (user: User) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onLogin }) => {
  const [, setHasExistingBusiness] = useState<boolean>(() => store.hasAnyBusiness());

  useEffect(() => {
    return store.subscribe(() => {
      const anyBiz = store.hasAnyBusiness();
      setHasExistingBusiness(anyBiz);
      if (!anyBiz) {
        setViewMode('REGISTER');
      }
    });
  }, []);

  const [isDeveloperMode, setIsDeveloperMode] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return window.location.hash.toLowerCase().includes('dev-setup');
    }
    return false;
  });

  const [viewMode, setViewMode] = useState<'SIGN_IN' | 'REGISTER'>(() => {
    if (typeof window !== 'undefined') {
      const hash = window.location.hash.toLowerCase();
      if (hash.includes('signup') || hash.includes('register')) {
        return 'REGISTER';
      }
    }
    return store.hasAnyBusiness() ? 'SIGN_IN' : 'REGISTER';
  });

  // Sign In: The 3 Simple Inputs (Bar Name + Username + Password)
  const [businessName, setBusinessName] = useState<string>(() => {
    const biz = store.getCurrentBusiness();
    return biz && biz.name && biz.name !== 'My Bar Establishment' ? biz.name : '';
  });
  const [username, setUsername] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [shake, setShake] = useState<boolean>(false);
  const [isAuthenticating, setIsAuthenticating] = useState<boolean>(false);
  const [lockoutSeconds, setLockoutSeconds] = useState<number>(0);

  // Register New Bar State (Simple & direct)
  const [regBusinessName, setRegBusinessName] = useState<string>('');
  const [regOwnerName, setRegOwnerName] = useState<string>('');
  const [regPhone, setRegPhone] = useState<string>('');
  const [regUsername, setRegUsername] = useState<string>('');
  const [regPassword, setRegPassword] = useState<string>('');
  const [regConfirmPassword, setRegConfirmPassword] = useState<string>('');
  const [isSubmittingReg, setIsSubmittingReg] = useState<boolean>(false);

  // Lockout countdown timer
  useEffect(() => {
    if (lockoutSeconds <= 0) return;
    const timer = setInterval(() => {
      setLockoutSeconds((prev) => {
        if (prev <= 1) {
          setErrorMsg('');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [lockoutSeconds]);

  const switchMode = (mode: 'SIGN_IN' | 'REGISTER') => {
    setViewMode(mode);
    setErrorMsg('');
    if (typeof window !== 'undefined') {
      try {
        window.location.hash = mode === 'REGISTER' ? 'signup' : 'signin';
      } catch {
        // ignore
      }
    }
  };

  const triggerError = (msg: string) => {
    setShake(true);
    setErrorMsg(msg);
    setTimeout(() => {
      setShake(false);
    }, 600);
  };

  const handleSignInSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (lockoutSeconds > 0) {
      triggerError(`Wait ${lockoutSeconds}s`);
      return;
    }

    const cleanBiz = businessName.trim();
    const cleanUsername = username.trim();
    const cleanPassword = password.trim();

    if (!cleanBiz || !cleanUsername || !cleanPassword) {
      triggerError('Fill all fields');
      return;
    }

    setIsAuthenticating(true);
    try {
      const authenticatedUser = await store.authenticateUser(cleanUsername, cleanPassword, cleanBiz);
      if (authenticatedUser) {
        if (authenticatedUser.businessId) {
          store.setCurrentBusiness(authenticatedUser.businessId);
        }
        onLogin(authenticatedUser);
      } else {
        const lockout = authService.getLockoutStatus(cleanUsername);
        if (lockout.isLocked) {
          setLockoutSeconds(lockout.secondsRemaining);
          triggerError(`Locked ${lockout.secondsRemaining}s`);
        } else {
          triggerError(`Wrong login · ${lockout.attemptsLeft} left`);
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      triggerError(msg);
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    const cleanBiz = regBusinessName.trim();
    const cleanUsername = regUsername.trim().toLowerCase();
    const cleanPassword = regPassword.trim();

    if (!cleanBiz) {
      triggerError('Enter Bar Name');
      return;
    }

    if (!cleanUsername) {
      triggerError('Enter Username');
      return;
    }

    if (cleanPassword.length < 4) {
      triggerError('Min 4 characters');
      return;
    }

    if (cleanPassword !== regConfirmPassword.trim()) {
      triggerError('Passwords do not match');
      return;
    }

    try {
      setIsSubmittingReg(true);
      const { user } = await store.registerNewBusiness({
        businessName: cleanBiz,
        phone: regPhone.trim() || '0700000000',
        ownerName: regOwnerName.trim() || cleanUsername,
        ownerUsername: cleanUsername,
        ownerPassword: cleanPassword,
      });

      onLogin(user);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      triggerError(message);
    } finally {
      setIsSubmittingReg(false);
    }
  };

  if (isDeveloperMode) {
    return (
      <React.Suspense
        fallback={
          <div className="min-h-[100dvh] bg-ink flex items-center justify-center">
            <div className="w-7 h-7 rounded-full border-2 border-brand/30 border-t-brand animate-spin" />
          </div>
        }
      >
        <DeveloperSetupConsole
          onClose={() => {
            setIsDeveloperMode(false);
            if (typeof window !== 'undefined' && window.location.hash.includes('dev-setup')) {
              try {
                window.location.hash = 'signin';
              } catch {
                // ignore
              }
            }
          }}
        />
      </React.Suspense>
    );
  }

  return (
    <div className="min-h-[100dvh] bg-ink flex flex-col items-center justify-center p-4 selection:bg-brand/25">
      <div className="w-full max-w-sm my-4">
        {/* Clean Brand Mark */}
        <div className="text-center mb-6">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-[var(--radius-panel)] bg-brand-tint border border-brand-line mb-3">
            <Wine className="w-6 h-6 text-brand" />
          </div>
          <h1 className="text-2xl font-display font-bold text-content tracking-tight">
            Bar Track
          </h1>
        </div>

        {/* Mode Switch */}
        <div className="grid grid-cols-2 bg-ink-soft p-1 rounded-[var(--radius-panel)] border border-line mb-4">
          <button
            type="button"
            onClick={() => switchMode('SIGN_IN')}
            className={`min-h-[44px] py-2 rounded-[var(--radius-control)] text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
              viewMode === 'SIGN_IN'
                ? 'bg-brand text-brand-ink'
                : 'text-muted hover:text-content'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => switchMode('REGISTER')}
            className={`min-h-[44px] py-2 rounded-[var(--radius-control)] text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
              viewMode === 'REGISTER'
                ? 'bg-brand text-brand-ink'
                : 'text-muted hover:text-content'
            }`}
          >
            New Bar
          </button>
        </div>

        {/* Error / Lockout Banner */}
        {errorMsg && (
          <div
            className={`p-3 rounded-[var(--radius-panel)] mb-4 flex items-center gap-2.5 text-xs border transition-colors ${
              shake ? 'animate-pulse' : ''
            } ${
              lockoutSeconds > 0
                ? 'bg-warn-tint border-warn-line text-warn'
                : 'bg-danger-tint border-danger-line text-danger'
            }`}
          >
            {lockoutSeconds > 0 ? (
              <Clock className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <div className="flex-1 font-semibold">{errorMsg}</div>
          </div>
        )}

        {/* SIGN IN */}
        {viewMode === 'SIGN_IN' && (
          <div className="bg-surface border border-line rounded-[var(--radius-card)] p-5 sm:p-6">
            <form onSubmit={handleSignInSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                  Bar Name
                </label>
                <div className="relative">
                  <Store className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-faint" />
                  <input
                    type="text"
                    required
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                    disabled={isAuthenticating || lockoutSeconds > 0}
                    className="w-full min-h-[46px] pl-10 pr-4 py-2.5 rounded-[var(--radius-control)] bg-ink-soft border border-line text-content focus:outline-none focus:border-brand text-base sm:text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                  Username
                </label>
                <div className="relative">
                  <UserIcon className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-faint" />
                  <input
                    type="text"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    disabled={isAuthenticating || lockoutSeconds > 0}
                    className="w-full min-h-[46px] pl-10 pr-4 py-2.5 rounded-[var(--radius-control)] bg-ink-soft border border-line text-content focus:outline-none focus:border-brand text-base sm:text-sm"
                    autoFocus
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                  Password
                </label>
                <div className="relative">
                  <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-faint" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={isAuthenticating || lockoutSeconds > 0}
                    className="w-full min-h-[46px] pl-10 pr-12 py-2.5 rounded-[var(--radius-control)] bg-ink-soft border border-line text-content focus:outline-none focus:border-brand text-base sm:text-sm font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted hover:text-content cursor-pointer min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg"
                    aria-label={showPassword ? 'Hide' : 'Show'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={isAuthenticating || lockoutSeconds > 0}
                className="w-full min-h-[48px] py-3 rounded-[var(--radius-control)] bg-brand hover:bg-brand-strong text-brand-ink font-bold text-sm transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed mt-1"
              >
                {isAuthenticating ? (
                  <span>Signing In...</span>
                ) : (
                  <>
                    <span>Sign In</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </form>
          </div>
        )}

        {/* NEW BAR */}
        {viewMode === 'REGISTER' && (
          <div className="bg-surface border border-line rounded-[var(--radius-card)] p-5 sm:p-6 space-y-4">
            <h2 className="text-base font-display font-bold text-content pb-3 border-b border-line-soft flex items-center gap-2">
              <Store className="w-4 h-4 text-brand" />
              <span>New Bar</span>
            </h2>

            <form onSubmit={handleRegisterSubmit} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                  Bar Name
                </label>
                <input
                  type="text"
                  required
                  value={regBusinessName}
                  onChange={(e) => setRegBusinessName(e.target.value)}
                  className="w-full min-h-[46px] px-3.5 py-2.5 rounded-[var(--radius-control)] bg-ink-soft border border-line text-content text-base sm:text-sm focus:outline-none focus:border-brand"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                  Username
                </label>
                <input
                  type="text"
                  required
                  value={regUsername}
                  onChange={(e) => setRegUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                  className="w-full min-h-[46px] px-3.5 py-2.5 rounded-[var(--radius-control)] bg-ink-soft border border-line text-content text-base sm:text-sm font-mono focus:outline-none focus:border-brand"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                    Password
                  </label>
                  <input
                    type="password"
                    required
                    minLength={4}
                    value={regPassword}
                    onChange={(e) => setRegPassword(e.target.value)}
                    className="w-full min-h-[46px] px-3.5 py-2.5 rounded-[var(--radius-control)] bg-ink-soft border border-line text-content text-base sm:text-sm font-mono focus:outline-none focus:border-brand"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">
                    Repeat
                  </label>
                  <input
                    type="password"
                    required
                    minLength={4}
                    value={regConfirmPassword}
                    onChange={(e) => setRegConfirmPassword(e.target.value)}
                    className="w-full min-h-[46px] px-3.5 py-2.5 rounded-[var(--radius-control)] bg-ink-soft border border-line text-content text-base sm:text-sm font-mono focus:outline-none focus:border-brand"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={isSubmittingReg}
                className="w-full min-h-[48px] py-3 rounded-[var(--radius-control)] bg-brand hover:bg-brand-strong text-brand-ink font-bold text-sm transition-colors flex items-center justify-center gap-2 cursor-pointer mt-1"
              >
                {isSubmittingReg ? (
                  <span>Creating...</span>
                ) : (
                  <>
                    <span>Create</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </form>
          </div>
        )}

        <PWAInstallCard className="mt-3 sm:mt-4" />

        <div className="mt-4 text-center">
          <button
            type="button"
            onClick={() => {
              setIsDeveloperMode(true);
              if (typeof window !== 'undefined') {
                try {
                  window.location.hash = 'dev-setup';
                } catch {
                  // ignore
                }
              }
            }}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-3 text-xs font-medium text-faint hover:text-brand-strong transition-colors cursor-pointer"
          >
            <Wrench className="w-3.5 h-3.5" />
            <span>Setup</span>
          </button>
        </div>
      </div>
    </div>
  );
};
