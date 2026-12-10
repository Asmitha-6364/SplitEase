'use client';

import { useState } from 'react';
import { formatPaiseToINR } from '@/lib/formatMoney';

export interface PlanTransferItem {
  fromMemberId: string;
  toMemberId: string;
  amountPaise: number;
}

export interface SettlementRecordItem {
  id: string;
  fromMemberId: string;
  toMemberId: string;
  amountPaise: number;
  paymentNote: string | null;
  status: 'PENDING_CONFIRMATION' | 'CONFIRMED' | 'DISPUTED';
  disputeReason: string | null;
  version: number;
  createdAt: string;
  fromMember?: { id: string; displayName: string; status: string; isGuest?: boolean } | null;
  toMember?: { id: string; displayName: string; status: string; isGuest?: boolean } | null;
}

export interface DisputedExpenseSummary {
  id: string;
  title: string;
  totalAmountPaise: number;
  expenseDate: string;
}

interface MemberItem {
  id: string;
  displayName: string;
  status: string;
}

interface BalanceItem {
  memberId: string;
  displayName: string;
  status: string;
  netBalancePaise: number;
}

interface SettlementsPanelProps {
  groupId: string;
  myMemberId: string;
  myRole: string;
  myStatus: string;
  members: MemberItem[];
  balances: BalanceItem[];
  plan: PlanTransferItem[];
  settlements: SettlementRecordItem[];
  disputedExpenses: DisputedExpenseSummary[];
  disputedSettlements: SettlementRecordItem[];
  onRefresh: () => Promise<void> | void;
  onLeftGroup: (status: string) => void;
}

const SETTLEMENT_BADGE: Record<SettlementRecordItem['status'], string> = {
  PENDING_CONFIRMATION: 'bg-amber-100 text-amber-800',
  CONFIRMED: 'bg-emerald-100 text-emerald-800',
  DISPUTED: 'bg-rose-100 text-rose-800',
};

export function SettlementsPanel({
  groupId,
  myMemberId,
  myRole,
  myStatus,
  members,
  balances,
  plan,
  settlements,
  disputedExpenses,
  disputedSettlements,
  onRefresh,
  onLeftGroup,
}: SettlementsPanelProps) {
  const memberName = (id: string) =>
    members.find((m) => m.id === id)?.displayName ??
    balances.find((b) => b.memberId === id)?.displayName ??
    'Member';

  const payTargets = members.filter((m) => m.id !== myMemberId && m.status !== 'REMOVED');

  const [toMemberId, setToMemberId] = useState('');
  const [rupees, setRupees] = useState('');
  const [paymentNote, setPaymentNote] = useState('');
  const [disputingId, setDisputingId] = useState<string | null>(null);
  const [disputeReason, setDisputeReason] = useState('');
  const [reminderText, setReminderText] = useState<string | null>(null);
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submitPayment(targetId: string, amountPaise: number, note?: string) {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/groups/${groupId}/settlements`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          toMemberId: targetId,
          amountPaise,
          paymentNote: note?.trim() || undefined,
          idempotencyKey: `ui-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? 'Failed to record payment');
        return;
      }
      setRupees('');
      setPaymentNote('');
      await onRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleCustomPayment(e: React.FormEvent) {
    e.preventDefault();
    const targetId = toMemberId || payTargets[0]?.id;
    const paise = Math.round(Number(rupees) * 100);
    if (!targetId) {
      setError('Select a member to pay');
      return;
    }
    if (!Number.isSafeInteger(paise) || paise <= 0) {
      setError('Enter a valid positive payment amount');
      return;
    }
    await submitPayment(targetId, paise, paymentNote);
  }

  async function handleConfirm(settlementId: string, version: number) {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/groups/${groupId}/settlements/${settlementId}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? 'Failed to confirm settlement');
        return;
      }
      await onRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleDispute(settlementId: string, version: number) {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/groups/${groupId}/settlements/${settlementId}/dispute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version, reason: disputeReason }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? 'Failed to dispute settlement');
        return;
      }
      setDisputingId(null);
      setDisputeReason('');
      await onRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleReminder(debtorId: string) {
    setError(null);
    setCopiedNotice(false);
    setBusy(true);
    try {
      const res = await fetch(`/api/groups/${groupId}/reminders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ debtorMemberId: debtorId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? 'Failed to send reminder');
        return;
      }
      setReminderText(data.copyableText);
      await onRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleLeaveGroup() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/groups/${groupId}/leave`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? 'Unable to leave group');
        return;
      }
      onLeftGroup(data.member.status);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Settlements, Minimal Plan &amp; Export
          </h2>
          <p className="text-xs text-slate-500">
            SplitEase suggests and tracks settlements for convenience only; it does not process payments.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <a
            href={`/api/groups/${groupId}/export`}
            download
            className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
          >
            Export PDF
          </a>
          {myStatus === 'ACTIVE' && (
            <button
              type="button"
              disabled={busy}
              onClick={handleLeaveGroup}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Leave Group
            </button>
          )}
        </div>
      </div>

      {myStatus === 'LEFT_WITH_DUES' && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          You left this group with unpaid dues (status: LEFT_WITH_DUES). You are excluded from new expenses, and your remaining balance stays open here until settled.
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* Minimal Plan */}
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-slate-800">Minimal Settlement Plan</h3>
        {plan.length === 0 ? (
          <p className="text-xs text-slate-500">Everyone is settled up (no active transfers due).</p>
        ) : (
          <ul className="space-y-2 text-xs">
            {plan.map((t) => {
              const canMarkPaid = t.fromMemberId === myMemberId;
              const canRemind = t.toMemberId === myMemberId && myStatus === 'ACTIVE';
              return (
                <li
                  key={`${t.fromMemberId}-${t.toMemberId}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
                >
                  <span className="text-slate-800">
                    <strong>{memberName(t.fromMemberId)}</strong> pays{' '}
                    <strong>{memberName(t.toMemberId)}</strong>:{' '}
                    <span className="font-bold">{formatPaiseToINR(t.amountPaise)}</span>
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {canMarkPaid && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => submitPayment(t.toMemberId, t.amountPaise, 'Full settlement')}
                        className="rounded bg-indigo-600 px-2.5 py-1 font-medium text-white hover:bg-indigo-700"
                      >
                        I paid {formatPaiseToINR(t.amountPaise)}
                      </button>
                    )}
                    {canRemind && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleReminder(t.fromMemberId)}
                        className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100"
                      >
                        Send Reminder
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {reminderText && (
        <div className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-xs space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-sky-900">Copyable Reminder Message</span>
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard?.writeText(reminderText);
                setCopiedNotice(true);
              }}
              className="rounded bg-sky-600 px-2 py-0.5 font-medium text-white"
            >
              {copiedNotice ? 'Copied' : 'Copy Text'}
            </button>
          </div>
          <pre className="whitespace-pre-wrap rounded border border-sky-100 bg-white p-2 text-slate-800">
            {reminderText}
          </pre>
        </div>
      )}

      {/* Custom Partial / Overpayment Form */}
      {payTargets.length > 0 && (
        <form onSubmit={handleCustomPayment} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2">
          <p className="text-xs font-semibold text-slate-800">
            Record Custom / Partial Settlement (&quot;I paid&quot;)
          </p>
          <div className="grid gap-2 sm:grid-cols-4 text-xs">
            <select
              value={toMemberId || payTargets[0]?.id || ''}
              onChange={(e) => setToMemberId(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1.5"
            >
              {payTargets.map((m) => (
                <option key={m.id} value={m.id}>
                  To: {m.displayName}
                </option>
              ))}
            </select>
            <input
              type="number"
              step="0.01"
              min="0.01"
              value={rupees}
              onChange={(e) => setRupees(e.target.value)}
              placeholder="Amount (₹)"
              className="rounded border border-slate-300 bg-white px-2 py-1.5"
            />
            <input
              type="text"
              value={paymentNote}
              onChange={(e) => setPaymentNote(e.target.value)}
              placeholder="Note / UPI ref (optional)"
              className="rounded border border-slate-300 bg-white px-2 py-1.5"
            />
            <button
              type="submit"
              disabled={busy}
              className="rounded bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-700"
            >
              I paid
            </button>
          </div>
        </form>
      )}

      {/* Recorded Settlements History */}
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-slate-800">Recorded Settlements</h3>
        {settlements.length === 0 ? (
          <p className="text-xs text-slate-500">No settlement payments recorded yet.</p>
        ) : (
          <ul className="space-y-2 text-xs">
            {settlements.map((s) => {
              const isReceiver = s.toMemberId === myMemberId;
              const isGuestAdminResponder =
                Boolean(s.toMember?.isGuest) &&
                myRole === 'ADMIN' &&
                myStatus === 'ACTIVE' &&
                s.fromMemberId !== myMemberId;
              const canConfirmOrDispute = isReceiver || isGuestAdminResponder;
              const isPending = s.status === 'PENDING_CONFIRMATION';
              return (
                <li key={s.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900">
                        {s.fromMember?.displayName ?? memberName(s.fromMemberId)} →{' '}
                        {s.toMember?.displayName ?? memberName(s.toMemberId)}
                      </span>
                      <span className="font-bold text-slate-900">
                        {formatPaiseToINR(s.amountPaise)}
                      </span>
                      <span className={`rounded px-2 py-0.5 font-medium ${SETTLEMENT_BADGE[s.status]}`}>
                        {s.status}
                      </span>
                    </div>
                    <span className="text-slate-400">v{s.version}</span>
                  </div>

                  {s.paymentNote && <p className="text-slate-600">Note: {s.paymentNote}</p>}
                  {s.disputeReason && (
                    <p className="text-rose-700">Dispute reason: {s.disputeReason}</p>
                  )}

                  {canConfirmOrDispute && isPending && (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleConfirm(s.id, s.version)}
                        className="rounded bg-emerald-600 px-2.5 py-1 font-medium text-white hover:bg-emerald-700"
                      >
                        {isGuestAdminResponder ? 'I received (for Guest)' : 'I received'}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setDisputingId(disputingId === s.id ? null : s.id);
                          setDisputeReason('');
                        }}
                        className="rounded border border-rose-300 bg-white px-2.5 py-1 font-medium text-rose-700 hover:bg-rose-50"
                      >
                        Dispute
                      </button>
                    </div>
                  )}

                  {disputingId === s.id && (
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={disputeReason}
                        onChange={(e) => setDisputeReason(e.target.value)}
                        placeholder="Why do you dispute this payment?"
                        className="flex-1 rounded border border-slate-300 bg-white px-2 py-1"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleDispute(s.id, s.version)}
                        className="rounded bg-rose-600 px-3 py-1 font-medium text-white"
                      >
                        Submit Dispute
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Disputed Items Listed Separately */}
      {(disputedExpenses.length > 0 || disputedSettlements.length > 0) && (
        <div className="rounded-lg border border-rose-200 bg-rose-50/70 p-3 space-y-2 text-xs">
          <h3 className="font-semibold text-rose-900">
            Disputed Items (Excluded from Active Balances &amp; Minimal Plan)
          </h3>
          <ul className="space-y-1 text-rose-800">
            {disputedExpenses.map((e) => (
              <li key={e.id}>
                Expense: {e.title} — {formatPaiseToINR(e.totalAmountPaise)}
              </li>
            ))}
            {disputedSettlements.map((s) => (
              <li key={s.id}>
                Settlement: {memberName(s.fromMemberId)} → {memberName(s.toMemberId)}{' '}
                {formatPaiseToINR(s.amountPaise)}
                {s.disputeReason ? ` (${s.disputeReason})` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
