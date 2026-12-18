import React, { useState } from 'react';
import { Check, Copy, Eye, EyeOff, KeyRound, Lock, Shield, ShieldCheck, Sparkles, Store } from 'lucide-react';
import type { AuthStatus, AuthUser } from '../types/pos';

interface LoginScreenProps {
  authStatus: AuthStatus;
  urlStoreId?: string;
  onAuthenticated: (token: string, user: AuthUser) => void;
}

type SuperAdminStep = 'credentials' | 'enroll' | 'recovery' | 'verify';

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

  const [setupName, setSetupName] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');
  const [showSetupPass, setShowSetupPass] = useState(false);
  const [copiedSetup, setCopiedSetup] = useState(false);

  const [mode, setMode] = useState<'staff' | 'super_admin'>('staff');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [superAdminName, setSuperAdminName] = useState('');
  const [showPass, setShowPass] = useState(false);

  const [step, setStep] = useState<SuperAdminStep>('credentials');
  const [challengeId, setChallengeId] = useState('');
  const [enrollmentSecret, setEnrollmentSecret] = useState('');
  const [provisioningUri, setProvisioningUri] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [receiptId, setReceiptId] = useState('');
  const [recoverySaved, setRecoverySaved] = useState(false);
  const [copiedMfaValue, setCopiedMfaValue] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const enterEnrollment = (json: Record<string, unknown>) => {
    setChallengeId(String(json.challengeId || ''));
    setEnrollmentSecret(String(json.secret || ''));
    setProvisioningUri(String(json.provisioningUri || ''));
    setMfaCode('');
    setRecoveryCode('');
    setError(null);
    setStep('enroll');
  };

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
        body: JSON.stringify({
          name: setupName.trim(),
          password: setupPassword,
          setupToken: setupToken.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Unable to set up Super Admin credentials.');
        return;
      }
      setSetupToken('');
      enterEnrollment(json);
    } catch {
      setError('Unable to reach authentication server.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogin = async (e: React.FormEvent, takeoverExpectedSessionJti?: string) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          name: mode === 'super_admin' ? superAdminName.trim() : undefined,
          email: mode === 'staff' ? email.trim() : undefined,
          password,
          storeId: mode === 'staff' && urlStoreId ? urlStoreId : undefined,
          takeoverConfirmed: mode === 'staff' && takeoverExpectedSessionJti ? true : undefined,
          takeoverExpectedSessionJti: mode === 'staff' ? takeoverExpectedSessionJti : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        if (mode === 'staff' && res.status === 409 && json.code === 'STAFF_ALREADY_SIGNED_IN' && !takeoverExpectedSessionJti) {
          const confirmed = window.confirm('ဒီ Account ကို အခြား Device တစ်ခုမှာ အသုံးပြုနေပါတယ်။\nဆက်ဝင်ရင် အရင် Device ကို Logout လုပ်ပါမယ်။\n\nလက်ရှိ Device မှ ဆက်ဝင်မလား?');
          if (confirmed && typeof json.activeSessionJti === 'string') await handleLogin(e, json.activeSessionJti);
          else if (confirmed) setError('လက်ရှိ Device Session ကို အတည်မပြုနိုင်ပါ။ လုံခြုံရေးအတွက် Login ကို ရပ်ထားပါတယ်။');
          else setError('အခြား Device တွင် Login အခြေအနေကို မပြောင်းလဲထားပါ။');
          return;
        }
        setError(json.error || 'Invalid credentials.');
        return;
      }
      if (mode === 'staff') {
        if (json.token && json.user) {
          onAuthenticated(json.token as string, json.user as AuthUser);
          return;
        }
        setError('The server returned an invalid staff sign-in response.');
        return;
      }
      if (json.requiresEnrollment) {
        enterEnrollment(json);
        return;
      }
      if (json.requiresTwoFactor) {
        setChallengeId(String(json.challengeId || ''));
        setMfaCode('');
        setRecoveryCode('');
        setUseRecoveryCode(false);
        setError(null);
        setStep('verify');
        return;
      }
      setError('The server did not complete the required Super Admin two-factor challenge.');
    } catch {
      setError('Unable to reach authentication server.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEnrollmentConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/super-admin/2fa/enroll/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeId, code: mfaCode.trim() }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Unable to verify authenticator setup.');
        return;
      }
      setRecoveryCodes(Array.isArray(json.recoveryCodes) ? json.recoveryCodes : []);
      setReceiptId(String(json.receiptId || ''));
      setRecoverySaved(false);
      setStep('recovery');
    } catch {
      setError('Unable to reach authentication server.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEnrollmentComplete = async () => {
    if (!recoverySaved || !receiptId) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/super-admin/2fa/enroll/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ receiptId }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Enrollment confirmation expired. Sign in again with your authenticator.');
        return;
      }
      onAuthenticated(json.token as string, json.user as AuthUser);
    } catch {
      setError('Unable to reach authentication server.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSecondFactor = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/super-admin/2fa/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeId,
          code: useRecoveryCode ? undefined : mfaCode.trim(),
          recoveryCode: useRecoveryCode ? recoveryCode.trim() : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Two-factor verification failed.');
        return;
      }
      if (!json.token || !json.user) {
        setError('The server did not return a verified Super Admin session.');
        return;
      }
      onAuthenticated(json.token as string, json.user as AuthUser);
    } catch {
      setError('Unable to reach authentication server.');
    } finally {
      setSubmitting(false);
    }
  };

  const copyText = async (value: string, target: 'password' | 'mfa') => {
    try {
      await navigator.clipboard.writeText(value);
      if (target === 'password') {
        setCopiedSetup(true);
        window.setTimeout(() => setCopiedSetup(false), 1800);
      } else {
        setCopiedMfaValue(true);
        window.setTimeout(() => setCopiedMfaValue(false), 1800);
      }
    } catch {
      setError('Clipboard access is unavailable. Please copy the value manually.');
    }
  };

  const renderError = error ? (
    <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700" role="alert">
      {error}
    </div>
  ) : null;

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-md space-y-5">
        <div className="text-center">
          <div className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-xl bg-slate-900 text-white">
            {step === 'verify' || step === 'enroll' || step === 'recovery'
              ? <ShieldCheck className="h-5 w-5" />
              : <Lock className="h-5 w-5" />}
          </div>
          <h1 className="mt-3 font-display text-xl font-bold tracking-tight text-slate-900">
            {authStatus.appName || 'Akt_MM_+959267772367'}
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            {needsSetup
              ? 'Initial Security Setup — Super Admin Name, Password & 2FA'
              : 'Password and two-factor protected POS & SaaS Platform'}
          </p>
        </div>

        {authStatus.storePreview && !needsSetup && step === 'credentials' && (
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
          {needsSetup && step === 'credentials' ? (
            <form onSubmit={handleFirstRunSetup} className="space-y-4 text-xs">
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-950">
                <div className="font-semibold">First-Time Platform Protection</div>
                <p className="mt-1 leading-relaxed text-[11px] text-amber-900">
                  Create a Super Admin name and a strong master password. You must then register an authenticator app and save the one-time recovery codes before entering the platform.
                </p>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Super Admin Name</label>
                <input
                  required
                  minLength={3}
                  maxLength={48}
                  value={setupName}
                  onChange={(e) => setSetupName(e.target.value)}
                  placeholder="Enter your administrator name"
                  autoComplete="name"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2.5 text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">One-Time Setup Authorization Token</label>
                <input
                  required
                  minLength={32}
                  maxLength={256}
                  type="password"
                  value={setupToken}
                  onChange={(e) => setSetupToken(e.target.value)}
                  placeholder="Enter the one-time setup token"
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2.5 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-slate-500">Obtain this one-time authorization from the platform operator.</p>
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
                    placeholder="Enter a strong master password"
                    autoComplete="new-password"
                    className="w-full rounded-lg border border-slate-200 py-2.5 pl-3 pr-20 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                  <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
                    {setupPassword && (
                      <button type="button" onClick={() => void copyText(setupPassword, 'password')}
                        className="rounded p-1 text-slate-500 hover:bg-slate-100" title="Copy password">
                        {copiedSetup ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
                      </button>
                    )}
                    <button type="button" onClick={() => setShowSetupPass((v) => !v)}
                      className="rounded p-1 text-slate-500 hover:bg-slate-100"
                      aria-label={showSetupPass ? 'Hide password' : 'Show password'}>
                      {showSetupPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
              </div>
              <div>
                <label className="mb-1 block font-medium text-slate-700">Confirm Master Password</label>
                <input required minLength={8} type={showSetupPass ? 'text' : 'password'}
                  value={setupConfirm} onChange={(e) => setSetupConfirm(e.target.value)}
                  placeholder="Re-enter master password" autoComplete="new-password"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2.5 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none" />
              </div>
              {renderError}
              <button type="submit" disabled={submitting}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:bg-slate-300">
                <KeyRound className="h-3.5 w-3.5" />
                <span>{submitting ? 'Preparing 2FA...' : 'Create Super Admin & Set Up 2FA'}</span>
              </button>
            </form>
          ) : step === 'enroll' ? (
            <div className="space-y-4 text-xs">
              <div>
                <h2 className="font-semibold text-slate-900">Register an Authenticator App</h2>
                <p className="mt-1 leading-relaxed text-slate-600">
                  In Google Authenticator, Microsoft Authenticator, or another TOTP app, add an account manually. Use this account name and secret. The six-digit code changes every 30 seconds.
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="text-[11px] font-medium text-slate-500">Account</div>
                <div className="mt-1 font-semibold text-slate-900">{superAdminName || setupName || authStatus.appName}</div>
                <div className="mt-3 flex items-center justify-between gap-2">
                  <div className="text-[11px] font-medium text-slate-500">Authenticator Secret (Base32)</div>
                  <button type="button" onClick={() => void copyText(enrollmentSecret, 'mfa')}
                    className="inline-flex items-center gap-1 text-blue-700 hover:text-blue-800">
                    {copiedMfaValue ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    Copy
                  </button>
                </div>
                <code className="mt-1 block break-all rounded bg-white p-2 font-mono text-sm font-semibold tracking-wider text-slate-900">
                  {enrollmentSecret}
                </code>
              </div>
              <form onSubmit={handleEnrollmentConfirm} className="space-y-3">
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Authenticator Code</label>
                  <input required inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
                    value={mfaCode} onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Enter 6-digit code" autoComplete="one-time-code"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2.5 text-center font-mono text-lg tracking-[0.35em] text-slate-900 focus:border-blue-600 focus:outline-none" />
                </div>
                {renderError}
                <button type="submit" disabled={submitting || mfaCode.length !== 6}
                  className="w-full rounded-lg bg-blue-700 py-2.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:bg-slate-300">
                  {submitting ? 'Verifying...' : 'Verify & Enable 2FA'}
                </button>
              </form>
              <p className="text-[11px] leading-relaxed text-slate-500">Keep the secret private. Do not send it to anyone. It is encrypted on the server after verification.</p>
            </div>
          ) : step === 'recovery' ? (
            <div className="space-y-4 text-xs">
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-950">
                <h2 className="font-semibold">Save Your One-Time Recovery Codes</h2>
                <p className="mt-1 leading-relaxed text-[11px]">
                  Each code can be used once if your authenticator is unavailable. They are shown only now. Store them somewhere private and offline.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                {recoveryCodes.map((code) => (
                  <code key={code} className="rounded bg-white px-2 py-1.5 text-center font-mono font-semibold text-slate-900">
                    {code}
                  </code>
                ))}
              </div>
              <button type="button" onClick={() => void copyText(recoveryCodes.join('\n'), 'mfa')}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 py-2 font-semibold text-slate-700">
                {copiedMfaValue ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                Copy Recovery Codes
              </button>
              <label className="flex items-start gap-2 leading-relaxed text-slate-700">
                <input type="checkbox" checked={recoverySaved} onChange={(e) => setRecoverySaved(e.target.checked)} />
                <span>I have saved these recovery codes in a secure place.</span>
              </label>
              {renderError}
              <button type="button" onClick={() => void handleEnrollmentComplete()}
                disabled={!recoverySaved || submitting}
                className="w-full rounded-lg bg-slate-900 py-2.5 font-semibold text-white disabled:bg-slate-300">
                {submitting ? 'Completing Setup...' : 'Confirm & Enter Super Admin'}
              </button>
            </div>
          ) : step === 'verify' ? (
            <form onSubmit={handleSecondFactor} className="space-y-4 text-xs">
              <div>
                <h2 className="font-semibold text-slate-900">Super Admin Two-Factor Verification</h2>
                <p className="mt-1 leading-relaxed text-slate-600">
                  Enter the current six-digit code from your authenticator app. Your password has been accepted, but sign-in is not complete until this step succeeds.
                </p>
              </div>
              {useRecoveryCode ? (
                <div>
                  <label className="mb-1 block font-medium text-slate-700">One-Time Recovery Code</label>
                  <input required value={recoveryCode} onChange={(e) => setRecoveryCode(e.target.value)}
                    placeholder="Enter one unused recovery code" autoComplete="off"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2.5 font-mono text-sm text-slate-900 focus:border-blue-600 focus:outline-none" />
                </div>
              ) : (
                <div>
                  <label className="mb-1 block font-medium text-slate-700">Authenticator Code</label>
                  <input required inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
                    value={mfaCode} onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Enter 6-digit code" autoComplete="one-time-code"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2.5 text-center font-mono text-lg tracking-[0.35em] text-slate-900 focus:border-blue-600 focus:outline-none" />
                </div>
              )}
              {renderError}
              <button type="submit" disabled={submitting || (useRecoveryCode ? !recoveryCode.trim() : mfaCode.length !== 6)}
                className="w-full rounded-lg bg-blue-700 py-2.5 font-semibold text-white disabled:bg-slate-300">
                {submitting ? 'Verifying...' : 'Verify & Sign In'}
              </button>
              <button type="button" onClick={() => {
                setUseRecoveryCode((v) => !v);
                setError(null);
                setMfaCode('');
                setRecoveryCode('');
              }} className="w-full text-center font-medium text-blue-700 hover:text-blue-800">
                {useRecoveryCode ? 'Use authenticator app instead' : 'Use a recovery code instead'}
              </button>
            </form>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 text-xs">
                <button type="button" onClick={() => { setMode('staff'); setError(null); }}
                  className={`flex items-center justify-center gap-1.5 rounded-md py-2 font-medium transition-colors ${mode === 'staff' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}>
                  <Store className="h-3.5 w-3.5" /><span>Shop Staff / Owner</span>
                </button>
                <button type="button" onClick={() => { setMode('super_admin'); setError(null); }}
                  className={`flex items-center justify-center gap-1.5 rounded-md py-2 font-medium transition-colors ${mode === 'super_admin' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}>
                  <Shield className="h-3.5 w-3.5" /><span>Super Admin</span>
                </button>
              </div>
              <form onSubmit={handleLogin} className="space-y-3.5 text-xs">
                {mode === 'staff' ? (
                  <div>
                    <label className="mb-1 block font-medium text-slate-700">Staff or Owner Email</label>
                    <input autoFocus required type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                      placeholder="owner@store.mm"
                      className="w-full rounded-lg border border-slate-200 px-3 py-2.5 text-slate-900 focus:border-blue-600 focus:outline-none" />
                  </div>
                ) : (
                  <div>
                    <label className="mb-1 block font-medium text-slate-700">Super Admin Name</label>
                    <input autoFocus required minLength={3} maxLength={48} value={superAdminName}
                      onChange={(e) => setSuperAdminName(e.target.value)}
                      placeholder="Enter your Super Admin name" autoComplete="username"
                      className="w-full rounded-lg border border-slate-200 px-3 py-2.5 text-slate-900 focus:border-blue-600 focus:outline-none" />
                  </div>
                )}
                <div>
                  <label className="mb-1 block font-medium text-slate-700">
                    {mode === 'super_admin' ? 'Super Admin Master Password' : 'Account Password'}
                  </label>
                  <div className="relative">
                    <input required type={showPass ? 'text' : 'password'} value={password}
                      onChange={(e) => setPassword(e.target.value)} placeholder="Enter your password"
                      autoComplete="current-password"
                      className="w-full rounded-lg border border-slate-200 py-2.5 pl-3 pr-10 text-slate-900 focus:border-blue-600 focus:outline-none" />
                    <button type="button" onClick={() => setShowPass((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-500 hover:bg-slate-100"
                      aria-label={showPass ? 'Hide password' : 'Show password'}>
                      {showPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
                {renderError}
                <button type="submit" disabled={submitting}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-700 py-2.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:bg-slate-300">
                  <Lock className="h-3.5 w-3.5" />
                  <span>{submitting ? 'Checking...' : 'Continue'}</span>
                </button>
              </form>
              <p className="border-t border-slate-100 pt-3 text-[11px] leading-relaxed text-slate-500">
                Staff sign-in uses account email and password. Super Admin sign-in requires the administrator name, master password, and authenticator code or an unused recovery code.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
