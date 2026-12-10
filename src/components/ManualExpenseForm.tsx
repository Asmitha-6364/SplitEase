'use client';

import { useEffect, useState } from 'react';

interface MemberOption {
  id: string;
  displayName: string;
  status: string;
}

interface ManualExpenseFormProps {
  groupId: string;
  members: MemberOption[];
  initialTitle?: string;
  initialAmountRupees?: string;
  initialRawInput?: string;
  onCreated: () => Promise<void> | void;
}

export function ManualExpenseForm({
  groupId,
  members,
  initialTitle = '',
  initialAmountRupees = '',
  initialRawInput,
  onCreated,
}: ManualExpenseFormProps) {
  const activeMembers = members.filter((m) => m.status === 'ACTIVE');
  const [title, setTitle] = useState(initialTitle);
  const [notes, setNotes] = useState('');
  const [totalRupees, setTotalRupees] = useState(initialAmountRupees);
  const [splitType, setSplitType] = useState<'EQUAL' | 'EXCLUSION' | 'EXACT' | 'PERCENTAGE'>('EQUAL');
  const [payerId, setPayerId] = useState(activeMembers[0]?.id ?? '');
  const [selectedIds, setSelectedIds] = useState<string[]>(activeMembers.map((m) => m.id));
  const [excludedIds, setExcludedIds] = useState<string[]>([]);
  const [exactRupees, setExactRupees] = useState<Record<string, string>>({});
  const [percentValues, setPercentValues] = useState<Record<string, string>>({});
  const [pendingWarnCode, setPendingWarnCode] = useState<'DUPLICATE_WARNING' | 'UNUSUAL_AMOUNT_WARNING' | null>(null);
  const [warnMessage, setWarnMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (initialTitle) setTitle(initialTitle);
  }, [initialTitle]);

  useEffect(() => {
    if (initialAmountRupees) setTotalRupees(initialAmountRupees);
  }, [initialAmountRupees]);

  useEffect(() => {
    const activeIds = members.filter((m) => m.status === 'ACTIVE').map((m) => m.id);
    setSelectedIds((prev) => {
      const nextSet = new Set(prev);
      for (const id of activeIds) nextSet.add(id);
      return [...nextSet].filter((id) => activeIds.includes(id));
    });
    if (!payerId && activeIds[0]) {
      setPayerId(activeIds[0]);
    }
  }, [members, payerId]);

  function toggleId(list: string[], setList: (next: string[]) => void, id: string) {
    setList(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  }

  async function submitPayload(flags: { confirmDuplicate?: boolean; confirmUnusualValue?: boolean } = {}) {
    setError(null);
    const totalPaise = Math.round(Number(totalRupees) * 100);
    if (!Number.isFinite(totalPaise) || totalPaise <= 0) {
      setError('Enter a valid positive amount in rupees');
      return;
    }
    const chosenPayer = payerId || activeMembers[0]?.id;
    if (!chosenPayer) {
      setError('Select a payer');
      return;
    }

    let splitPayload: Record<string, unknown>;
    if (splitType === 'EQUAL') {
      splitPayload = { splitType: 'EQUAL', participantIds: selectedIds };
    } else if (splitType === 'EXCLUSION') {
      splitPayload = { splitType: 'EXCLUSION', excludedMemberIds: excludedIds };
    } else if (splitType === 'EXACT') {
      splitPayload = {
        splitType: 'EXACT',
        shares: activeMembers
          .filter((m) => Number(exactRupees[m.id] || 0) > 0)
          .map((m) => ({
            memberId: m.id,
            amountPaise: Math.round(Number(exactRupees[m.id]) * 100),
          })),
      };
    } else {
      splitPayload = {
        splitType: 'PERCENTAGE',
        shares: activeMembers
          .filter((m) => Number(percentValues[m.id] || 0) > 0)
          .map((m) => ({
            memberId: m.id,
            percentageBps: Math.round(Number(percentValues[m.id]) * 100),
          })),
      };
    }

    setSubmitting(true);
    try {
      const res = await fetch(`/api/groups/${groupId}/expenses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          notes: notes.trim() || undefined,
          rawInput: initialRawInput,
          totalAmountPaise: totalPaise,
          payers: [{ memberId: chosenPayer, amountPaise: totalPaise }],
          split: splitPayload,
          confirmDuplicate: flags.confirmDuplicate ?? false,
          confirmUnusualValue: flags.confirmUnusualValue ?? false,
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      const data = await res.json();
      if (res.status === 409 && (data?.error?.code === 'DUPLICATE_WARNING' || data?.error?.code === 'UNUSUAL_AMOUNT_WARNING')) {
        setPendingWarnCode(data.error.code);
        setWarnMessage(data.error.message);
        return;
      }
      if (!res.ok) {
        setError(data?.error?.message ?? 'Failed to add expense');
        return;
      }
      setPendingWarnCode(null);
      setWarnMessage(null);
      setTitle('');
      setNotes('');
      setTotalRupees('');
      await onCreated();
    } catch {
      setError('Network error while creating expense');
    } finally {
      setSubmitting(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    submitPayload();
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-lg font-semibold text-slate-900">Add Manual Expense</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <input
          type="text"
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Description (e.g., Dinner)"
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
        />
        <input
          type="number"
          step="0.01"
          min="0.01"
          required
          value={totalRupees}
          onChange={(e) => setTotalRupees(e.target.value)}
          placeholder="Amount (₹)"
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
        />
        <select
          value={payerId || activeMembers[0]?.id || ''}
          onChange={(e) => setPayerId(e.target.value)}
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
        >
          {activeMembers.map((m) => (
            <option key={m.id} value={m.id}>
              Paid by {m.displayName}
            </option>
          ))}
        </select>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <input
          type="text"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Proof note / UPI ref / receipt note (optional)"
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none sm:col-span-2"
        />
      </div>

      <div className="flex flex-wrap gap-2 text-xs font-medium">
        {(['EQUAL', 'EXCLUSION', 'EXACT', 'PERCENTAGE'] as const).map((type) => (
          <button
            key={type}
            type="button"
            onClick={() => setSplitType(type)}
            className={`rounded-md px-3 py-1.5 ${
              splitType === type
                ? 'bg-indigo-600 text-white'
                : 'border border-slate-300 bg-white text-slate-700'
            }`}
          >
            {type}
          </button>
        ))}
      </div>

      {splitType === 'EQUAL' && (
        <div className="flex flex-wrap gap-3 text-sm">
          {activeMembers.map((m) => (
            <label key={m.id} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={selectedIds.includes(m.id)}
                onChange={() => toggleId(selectedIds, setSelectedIds, m.id)}
              />
              {m.displayName}
            </label>
          ))}
        </div>
      )}

      {splitType === 'EXCLUSION' && (
        <div className="space-y-1">
          <p className="text-xs text-slate-500">Select members to EXCLUDE:</p>
          <div className="flex flex-wrap gap-3 text-sm">
            {activeMembers.map((m) => (
              <label key={m.id} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={excludedIds.includes(m.id)}
                  onChange={() => toggleId(excludedIds, setExcludedIds, m.id)}
                />
                Exclude {m.displayName}
              </label>
            ))}
          </div>
        </div>
      )}

      {splitType === 'EXACT' && (
        <div className="grid gap-2 sm:grid-cols-3">
          {activeMembers.map((m) => (
            <div key={m.id} className="flex items-center gap-2 text-sm">
              <span className="w-24 truncate">{m.displayName}</span>
              <input
                type="number"
                step="0.01"
                min="0"
                value={exactRupees[m.id] ?? ''}
                onChange={(e) => setExactRupees({ ...exactRupees, [m.id]: e.target.value })}
                placeholder="₹0"
                className="w-full rounded border border-slate-300 px-2 py-1 text-sm"
              />
            </div>
          ))}
        </div>
      )}

      {splitType === 'PERCENTAGE' && (
        <div className="grid gap-2 sm:grid-cols-3">
          {activeMembers.map((m) => (
            <div key={m.id} className="flex items-center gap-2 text-sm">
              <span className="w-24 truncate">{m.displayName}</span>
              <input
                type="number"
                step="0.01"
                min="0"
                max="100"
                value={percentValues[m.id] ?? ''}
                onChange={(e) => setPercentValues({ ...percentValues, [m.id]: e.target.value })}
                placeholder="0%"
                className="w-full rounded border border-slate-300 px-2 py-1 text-sm"
              />
            </div>
          ))}
        </div>
      )}

      {pendingWarnCode && warnMessage && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 space-y-2">
          <p>{warnMessage}</p>
          <button
            type="button"
            disabled={submitting}
            onClick={() =>
              submitPayload({
                confirmDuplicate: pendingWarnCode === 'DUPLICATE_WARNING',
                confirmUnusualValue: true,
              })
            }
            className="rounded bg-amber-700 px-3 py-1 text-xs font-semibold text-white"
          >
            Confirm & Save Anyway
          </button>
        </div>
      )}

      {error && <p className="text-sm text-red-600">{error}</p>}

      <button
        type="submit"
        disabled={submitting}
        className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
      >
        {submitting ? 'Saving...' : 'Save Expense'}
      </button>
    </form>
  );
}
