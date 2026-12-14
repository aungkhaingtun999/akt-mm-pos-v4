import React, { useState } from 'react';
import { AlertTriangle, LockKeyhole, X } from 'lucide-react';
import {
  getTenantConfirmationPhrase,
  isTenantConfirmationValid,
  type TenantConfirmationAction,
} from '../lib/tenant-confirmation';

interface TenantChangeConfirmDialogProps {
  open: boolean;
  tenantName: string;
  action: TenantConfirmationAction;
  summary: string[];
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: (confirmationText: string, reason: string) => Promise<void> | void;
}

export const TenantChangeConfirmDialog: React.FC<TenantChangeConfirmDialogProps> = ({
  open,
  tenantName,
  action,
  summary,
  busy = false,
  error,
  onCancel,
  onConfirm,
}) => {
  const [typedText, setTypedText] = useState('');
  const [reason, setReason] = useState('');
  const phrase = getTenantConfirmationPhrase(action, tenantName);
  const valid = isTenantConfirmationValid(phrase, typedText);
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true" aria-labelledby="tenant-confirm-title">
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
          <div className="flex items-center gap-2">
            <span className={`rounded-lg p-2 ${action === 'DELETE' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700'}`}>
              {action === 'DELETE' ? <AlertTriangle className="h-5 w-5" /> : <LockKeyhole className="h-5 w-5" />}
            </span>
            <div>
              <h3 id="tenant-confirm-title" className="text-sm font-semibold text-slate-900">
                {action === 'DELETE' ? 'Confirm Tenant Deletion' : 'Confirm Tenant Changes'}
              </h3>
              <p className="text-xs text-slate-500">{tenantName}</p>
            </div>
          </div>
          <button type="button" onClick={onCancel} disabled={busy} className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-50" aria-label="Close confirmation">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="text-xs font-semibold text-slate-700">Review before saving</div>
          {action === 'DELETE' ? (
            <p className="mt-2 text-xs leading-5 text-red-700">
              This permanently removes the tenant and its associated products, orders, stock records, staff, customers, invoices, and other tenant records. This action cannot be undone.
            </p>
          ) : (
            <ul className="mt-2 space-y-1.5 text-xs text-slate-700">
              {summary.map((item, index) => <li key={index}>• {item}</li>)}
            </ul>
          )}
        </div>

        <div className="mt-4 space-y-2">
          <label className="block text-xs font-semibold text-slate-800">
            Mandatory reason for this cross-tenant action (10–500 characters)
          </label>
          <textarea
            required
            minLength={10}
            maxLength={500}
            rows={3}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Explain why you need to change this tenant's account..."
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-blue-600 focus:outline-none"
          />
        </div>

        <div className="mt-4 space-y-2">
          <label className="block text-xs font-semibold text-slate-800">
            To {action === 'DELETE' ? 'delete this tenant' : 'save these changes'}, type the exact confirmation text:
          </label>
          <div className="rounded-md border border-slate-200 bg-white px-3 py-2 font-mono text-sm font-semibold text-slate-900 select-all">
            {phrase}
          </div>
          <input
            autoFocus
            type="text"
            autoComplete="off"
            spellCheck={false}
            value={typedText}
            onChange={(event) => setTypedText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && valid && !busy) void onConfirm(phrase, reason.trim());
            }}
            placeholder={phrase}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-blue-600 focus:outline-none"
          />
          {error && <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}
        </div>

        <div className="mt-5 flex justify-end gap-2 border-t border-slate-200 pt-3">
          <button type="button" onClick={onCancel} disabled={busy} className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void onConfirm(phrase, reason.trim())}
            disabled={!valid || reason.trim().length < 10 || busy}
            className={`rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:bg-slate-300 ${action === 'DELETE' ? 'bg-red-700 hover:bg-red-800' : 'bg-slate-900 hover:bg-slate-800'}`}
          >
            {busy ? 'Processing...' : action === 'DELETE' ? 'Confirm Delete Tenant' : 'Confirm & Save Changes'}
          </button>
        </div>
      </div>
    </div>
  );
};
