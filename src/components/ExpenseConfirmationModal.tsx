'use client';

import { useState } from 'react';
import { formatPaiseToINR } from '@/lib/formatMoney';
import type { ParsedExpenseDraft } from '@/ai/postProcessor';
import type { AmountGuardWarning } from '@/domain/validation/expenseGuards';

interface ExpenseConfirmationModalProps {
  groupId: string;
  draft: ParsedExpenseDraft;
  warnings: AmountGuardWarning[];
  requiresWarningAck: boolean;
  onSaved: () => Promise<void> | void;
  onCancel: () => void;
  onSwitchToManual: (title: string, amountRupees: string) => void;
}

export function ExpenseConfirmationModal({
  groupId,
  draft,
  warnings,
  requiresWarningAck,
  onSaved,
  onCancel,
  onSwitchToManual,
}: ExpenseConfirmationModalProps) {
  const [title, setTitle] = useState(draft.title);
  const [ackUnusual, setAckUnusual] = useState(!requiresWarningAck);
  const [duplicateInfo, setDuplicateInfo] = useState<{ title: string; createdAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submitExpense(confirmDuplicate = false) {
    setError(null);
    if (requiresWarningAck && !ackUnusual) {
      setError('Please acknowledge the unusual-amount warning before saving.');
      return;
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/groups/${groupId}/expenses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          rawInput: draft.rawInput,
          totalAmountPaise: draft.totalAmountPaise,
          payers: draft.payers.map((p) => ({
            memberId: p.memberId,
            amountPaise: p.amountPaise,
          })),
          split: draft.splitPayload,
          confirmDuplicate,
          confirmUnusualValue: ackUnusual,
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      const data = await res.json();
      if (res.status === 409 && data?.error?.code === 'DUPLICATE_WARNING') {
        setDuplicateInfo(data.error.details?.existingExpense ?? { title, createdAt: new Date().toISOString() });
        return;
      }
      if (!res.ok) {
        setError(data?.error?.message ?? 'Could not save expense');
        return;
      }
      await onSaved();
    } catch {
      setError('Network error while saving expense');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="rounded-xl border-2 border-indigo-300 bg-indigo-50/40 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-slate-900">Confirm Parsed Expense</h3>
        <button
          type="button"
          onClick={() => onSwitchToManual(title, String(draft.totalAmountPaise / 100))}
          className="text-xs font-medium text-indigo-700 hover:underline"
        >
          Edit in Manual Form
        </button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="block text-xs font-medium text-slate-600">Title</label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600">Total Amount</label>
          <p className="mt-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold">
            {formatPaiseToINR(draft.totalAmountPaise)} ({draft.splitType})
          </p>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 text-sm">
        <div className="rounded-lg border border-slate-200 bg-white p-3">
          <p className="text-xs font-semibold uppercase text-slate-500">Paid By</p>
          <ul className="mt-1 space-y-1">
            {draft.payers.map((p) => (
              <li key={p.memberId} className="flex justify-between">
                <span>{p.displayName}</span>
                <span className="font-medium">{formatPaiseToINR(p.amountPaise)}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-3">
          <p className="text-xs font-semibold uppercase text-slate-500">Shares</p>
          <ul className="mt-1 space-y-1">
            {draft.splits.map((s) => (
              <li key={s.memberId} className="flex justify-between">
                <span>{s.displayName}</span>
                <span className="font-medium">{formatPaiseToINR(s.owedAmountPaise)}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {warnings.length > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 space-y-2">
          {warnings.map((w) => (
            <p key={w.code}>{w.message}</p>
          ))}
          <label className="flex items-center gap-2 text-xs font-medium">
            <input
              type="checkbox"
              checked={ackUnusual}
              onChange={(e) => setAckUnusual(e.target.checked)}
            />
            I confirm this unusual amount is intentional
          </label>
        </div>
      )}

      {duplicateInfo && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 space-y-2">
          <p>
            Possible duplicate: &ldquo;{duplicateInfo.title}&rdquo; was logged recently. Save anyway?
          </p>
          <button
            type="button"
            disabled={saving}
            onClick={() => submitExpense(true)}
            className="rounded bg-amber-700 px-3 py-1 text-xs font-semibold text-white hover:bg-amber-800"
          >
            Yes, Save Anyway
          </button>
        </div>
      )}

      {error && <p className="text-sm text-red-600">{error}</p>}

      <div className="flex gap-2">
        <button
          type="button"
          disabled={saving}
          onClick={() => submitExpense(false)}
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
        >
          {saving ? 'Saving...' : 'Confirm & Save Expense'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
