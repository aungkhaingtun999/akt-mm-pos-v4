import React, { useState } from 'react';
import { Check, Copy, Eye, EyeOff, KeyRound, Lock, Shield, Sparkles, Store } from 'lucide-react';
import type { AuthStatus, AuthUser } from '../types/pos';

interface LoginScreenProps {
  authStatus: AuthStatus;
  urlStoreId?: string;
  onAuthenticated: (token: string, user: AuthUser) => void;
}

function generateStrongPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%&*';
  const all = upper + lower + digits + symbols;
  const pick = (pool: string) => pool[Math.floor(Math.random() * pool.length)];
  const chars = [
    pick(upper),
    pick(lower),
    pick(digits),
    pick(symbols),
    ...Array.from({ length: 8 }, () => pick(all)),
  ];
  return chars.sort(() => Math.random() - 0.5).join('');
}

export const LoginScreen: React.FC<LoginScreenProps> = ({
  authStatus,
  urlStoreId,
  onAuthenticated,
}) => {
  const needsSetup = !authStatus.superAdminConfigured;

  // First-Run Super Admin claim state
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');
  const [showSetupPass, setShowSetupPass] = useState(false);
  const [copiedSetup, setCopiedSetup] = useState(false);

  // Standard Sign-In state
  const [mode, setMode] = useState<'staff' | 'super_admin'>(
    authStatus.storePreview ? 'staff' : 'staff'
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFirstRunSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (setupPassword !== setupConfirm) {
      setError('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/setup-super-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: setupPassword }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Unable to set up Super Admin password.');
        return;
      }
      onAuthenticated(json.token as string, json.user as AuthUser);
    } catch {
      setError('Unable to reach authentication server.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          email: mode === 'staff' ? email.trim() : undefined,
          password,
          storeId: mode === 'staff' && urlStoreId ? urlStoreId : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Invalid credentials.');
        return;
      }
      onAuthenticated(json.token as string, json.user as AuthUser);
    } catch {
      setError('Unable to reach authentication server.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-md space-y-5">
        <div className="text-center">
          <div className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-xl bg-slate-900 text-white">
            <Lock className="h-5 w-5" />
          </div>
          <h1 className="mt-3 font-display text-xl font-bold tracking-tight text-slate-900">
            {authStatus.appName || 'Kala POS'}
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            {needsSetup
              ? 'Initial Security Setup — Claim Super Admin Master Password'
              : 'Password-protected POS & SaaS Rental Platform'}
          </p>
        </div>

        {authStatus.storePreview && !needsSetup && (
          <div className="flex items-center gap-2.5 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-blue-950">
            <Store className="h-4 w-4 shrink-0 text-blue-700" />
            <div>
              <div className="font-semibold">{authStatus.storePreview.name}</div>
              <div className="text-[11px] text-blue-800">
                {authStatus.storePreview.city} · {authStatus.storePreview.businessMode} mode
              </div>
            </div>
          </div>
        )}

        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          {needsSetup ? (
            <form onSubmit={handleFirstRunSetup} className="space-y-4 text-xs">
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-950">
                <div className="font-semibold">First-Time Platform Protection</div>
                <p className="mt-1 leading-relaxed text-[11px] text-amber-900">
                  No default passwords exist. Create a strong Super Admin master password (8+ characters with letters and numbers/symbols) to lock your platform and provision store owner passwords.
                </p>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="font-medium text-slate-700">Master Password</label>
                  <button
                    type="button"
                    onClick={() => {
                      const generated = generateStrongPassword();
                      setSetupPassword(generated);
                      setSetupConfirm(generated);
                      setShowSetupPass(true);
                      setCopiedSetup(false);
                    }}
                    className="inline-flex items-center gap-1 font-medium text-blue-700 hover:text-blue-800"
                  >
                    <Sparkles className="h-3 w-3" />
                    <span>Generate Strong</span>
                  </button>
                </div>
                <div className="relative">
                  <input
                    required
                    minLength={8}
                    type={showSetupPass ? 'text' : 'password'}
                    value={setupPassword}
                    onChange={(e) => setSetupPassword(e.target.value)}
                    placeholder="Minimum 8 chars (e.g. Kala#2026Secure)"
                    className="w-full rounded-lg border border-slate-200 py-2.5 pl-3 pr-20 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                  <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
                    {setupPassword && (
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(setupPassword);
                          setCopiedSetup(true);
                          setTimeout(() => setCopiedSetup(false), 2000);
                        }}
                        className="rounded p-1 text-slate-500 hover:bg-slate-100"
                        title="Copy password"
                      >
                        {copiedSetup ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowSetupPass((v) => !v)}
                      className="rounded p-1 text-slate-500 hover:bg-slate-100"
                      aria-label={showSetupPass ? 'Hide password' : 'Show password'}
                    >
                      {showSetupPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
              </div>

              <div>
                <label className="mb-1 block font-medium text-slate-700">Confirm Master Password</label>
                <input
                  required
                  minLength={8}
                  type={showSetupPass ? 'text' : 'password'}
                  value={setupConfirm}
                  onChange={(e) => setSetupConfirm(e.target.value)}
                  placeholder="Re-enter master password"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2.5 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              {error && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:bg-slate-300"
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span>{submitting ? 'Securing Platform...' : 'Set Master Password & Enter'}</span>
              </button>
            </form>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setMode('staff');
                    setError(null);
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-md py-2 font-medium transition-colors ${
                    mode === 'staff' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  <Store className="h-3.5 w-3.5" />
                  <span>Shop Staff / Owner</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('super_admin');
                    setError(null);
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-md py-2 font-medium transition-colors ${
                    mode === 'super_admin' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  <Shield className="h-3.5 w-3.5" />
                  <span>Super Admin</span>
                </button>
              </div>

              <form onSubmit={handleLogin} className="space-y-3.5 text-xs">
                {mode === 'staff' && (
                  <div>
                    <label className="mb-1 block font-medium text-slate-700">Staff or Owner Email</label>
                    <input
                      autoFocus
                      required
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="owner@store.mm"
                      className="w-full rounded-lg border border-slate-200 px-3 py-2.5 text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                )}

                <div>
                  <label className="mb-1 block font-medium text-slate-700">
                    {mode === 'super_admin' ? 'Super Admin Master Password' : 'Account Password'}
                  </label>
                  <div className="relative">
                    <input
                      autoFocus={mode === 'super_admin'}
                      required
                      type={showPass ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full rounded-lg border border-slate-200 py-2.5 pl-3 pr-10 text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPass((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-500 hover:bg-slate-100"
                      aria-label={showPass ? 'Hide password' : 'Show password'}
                    >
                      {showPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>

                {error && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-700 py-2.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:bg-slate-300"
                >
                  <Lock className="h-3.5 w-3.5" />
                  <span>{submitting ? 'Signing In...' : 'Sign In'}</span>
                </button>
              </form>

              <p className="border-t border-slate-100 pt-3 text-[11px] leading-relaxed text-slate-500">
                Protected with scrypt password hashing, HMAC session tokens, and automatic 5-minute lockout after repeated failed attempts.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
