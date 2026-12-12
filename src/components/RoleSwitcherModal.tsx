import React, { useState } from 'react';
import { Eye, EyeOff, Lock, LogOut, Shield, Store, X } from 'lucide-react';
import type { AuthUser, Tenant } from '../types/pos';

interface RoleSwitcherModalProps {
  open: boolean;
  tenant: Tenant;
  currentUser: AuthUser;
  onSwitched: (token: string, user: AuthUser) => void;
  onSignOut: () => void;
  onClose: () => void;
}

export const RoleSwitcherModal: React.FC<RoleSwitcherModalProps> = ({
  open,
  tenant,
  currentUser,
  onSwitched,
  onSignOut,
  onClose,
}) => {
  const [mode, setMode] = useState<'staff' | 'super_admin'>('staff');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  if (!open) return null;

  const handleSwitch = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setVerifying(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          email: mode === 'staff' ? email.trim() : undefined,
          password,
          storeId: mode === 'staff' && currentUser.role !== 'super_admin' ? tenant.id : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Authentication failed.');
        return;
      }
      setEmail('');
      setPassword('');
      onSwitched(json.token as string, json.user as AuthUser);
      onClose();
    } catch {
      setError('Unable to verify credentials.');
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Switch Signed-In Account</h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Current: {currentUser.name} ({currentUser.role.replace('_', ' ')})
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setError(null);
              onClose();
            }}
            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4 text-xs">
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => {
                setMode('staff');
                setError(null);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 font-medium ${
                mode === 'staff' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              <Store className="h-3.5 w-3.5" />
              <span>Staff / Owner</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('super_admin');
                setError(null);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 font-medium ${
                mode === 'super_admin' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              <Shield className="h-3.5 w-3.5" />
              <span>Super Admin</span>
            </button>
          </div>

          <form onSubmit={handleSwitch} className="space-y-3">
            {mode === 'staff' && (
              <div>
                <label className="mb-1 block font-medium text-slate-700">Staff Email</label>
                <input
                  autoFocus
                  required
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="cashier@store.mm"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
            )}

            <div>
              <label className="mb-1 block font-medium text-slate-700">
                {mode === 'super_admin' ? 'Super Admin Password' : 'Staff Password'}
              </label>
              <div className="relative">
                <input
                  autoFocus={mode === 'super_admin'}
                  required
                  type={showPass ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                  className="w-full rounded-lg border border-slate-200 py-2 pl-3 pr-9 text-slate-900 focus:border-blue-600 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPass((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-700"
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

            <div className="flex items-center justify-between border-t border-slate-200 pt-3">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onSignOut();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-2 font-semibold text-red-700 hover:bg-red-100"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Sign Out</span>
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border border-slate-200 px-3 py-2 font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={verifying}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white hover:bg-blue-800 disabled:bg-slate-300"
                >
                  <Lock className="h-3.5 w-3.5" />
                  <span>{verifying ? 'Checking...' : 'Switch Account'}</span>
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
