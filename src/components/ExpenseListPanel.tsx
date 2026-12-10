'use client';

import { useState } from 'react';
import { formatPaiseToINR } from '@/lib/formatMoney';

export interface ExpenseSplitRow {
  id: string;
  memberId: string;
  owedAmountPaise: number;
  percentageBps: number | null;
  approvalStatus: 'PENDING' | 'ACCEPTED' | 'DISPUTED';
  disputeReason: string | null;
}

export interface ExpensePayerRow {
  id: string;
  memberId: string;
  paidAmountPaise: number;
}

export interface ExpenseItem {
  id: string;
  createdByMemberId: string;
  title: string;
  notes: string | null;
  totalAmountPaise: number;
  entryType: 'EXPENSE' | 'REFUND';
  splitType: string;
  status: 'PENDING' | 'ACCEPTED' | 'DISPUTED' | 'RESOLVED';
  expenseDate: string;
  autoAcceptAt: string;
  version: number;
  deletedAt: string | null;
  deleteReason: string | null;
  payers: ExpensePayerRow[];
  splits: ExpenseSplitRow[];
}

interface MemberInfo {
  id: string;
  displayName: string;
}

export interface AuditTimelineEntry {
  id: string;
  entityId: string;
  action: string;
  entityType: string;
  beforeState?: Record<string, unknown> | null;
  afterState?: Record<string, unknown> | null;
  createdAt: string;
  actorMember?: { id?: string; displayName: string } | null;
}

interface ExpenseListPanelProps {
  groupId: string;
  myMemberId: string;
  members: MemberInfo[];
  expenses: ExpenseItem[];
  auditLogs?: AuditTimelineEntry[];
  includeDeleted: boolean;
  onToggleDeleted: (next: boolean) => Promise<void> | void;
  onUpdated: () => Promise<void> | void;
}

const STATUS_BADGE: Record<ExpenseItem['status'], string> = {
  PENDING: 'bg-amber-100 text-amber-800',
  ACCEPTED: 'bg-emerald-100 text-emerald-800',
  DISPUTED: 'bg-rose-100 text-rose-800',
  RESOLVED: 'bg-sky-100 text-sky-800',
};

export function ExpenseListPanel({
  groupId,
  myMemberId,
  members,
  expenses,
  auditLogs = [],
  includeDeleted,
  onToggleDeleted,
  onUpdated,
}: ExpenseListPanelProps) {
  const memberName = (id: string) => members.find((m) => m.id === id)?.displayName ?? 'Member';

  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailLogs, setDetailLogs] = useState<Record<string, AuditTimelineEntry[]>>({});
  const [detailLoading, setDetailLoading] = useState(false);
  const [disputingId, setDisputingId] = useState<string | null>(null);
  const [disputeReason, setDisputeReason] = useState('');
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolutionNote, setResolutionNote] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editRupees, setEditRupees] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function callEndpoint(url: string, method: string, body?: unknown) {
    setActionError(null);
    setBusy(true);
    try {
      const res = await fetch(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json();
      if (!res.ok) {
        setActionError(data?.error?.message ?? 'Action failed');
        return false;
      }
      await onUpdated();
      return true;
    } catch {
      setActionError('Network error');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function toggleDetailView(expenseId: string) {
    if (detailId === expenseId) {
      setDetailId(null);
      return;
    }
    setDetailId(expenseId);
    setDetailLoading(true);
    try {
      const res = await fetch(
        `/api/groups/${groupId}/audit-logs?entityId=${encodeURIComponent(expenseId)}`,
      );
      if (res.ok) {
        const data = await res.json();
        setDetailLogs((prev) => ({ ...prev, [expenseId]: data.auditLogs ?? [] }));
      }
    } finally {
      setDetailLoading(false);
    }
  }

  function formatAuditSummary(log: AuditTimelineEntry): string {
    const after = log.afterState ?? {};
    const parts: string[] = [];
    if (typeof after.status === 'string') parts.push(`status -> ${after.status}`);
    if (typeof after.disputeReason === 'string') parts.push(`reason: ${after.disputeReason}`);
    if (typeof after.resolutionNote === 'string') parts.push(`note: ${after.resolutionNote}`);
    if (typeof after.deleteReason === 'string') parts.push(`deleteReason: ${after.deleteReason}`);
    return parts.join(' | ');
  }

  function startEdit(exp: ExpenseItem) {
    setEditingId(exp.id);
    setEditTitle(exp.title);
    setEditNotes(exp.notes ?? '');
    setEditRupees(String(exp.totalAmountPaise / 100));
    setActionError(null);
  }

  async function submitEdit(exp: ExpenseItem) {
    const newTotalPaise = Math.round(Number(editRupees) * 100);
    if (!Number.isSafeInteger(newTotalPaise) || newTotalPaise <= 0) {
      setActionError('Amount must be positive');
      return;
    }
    const ok = await callEndpoint(`/api/groups/${groupId}/expenses/${exp.id}`, 'PATCH', {
      version: exp.version,
      title: editTitle,
      notes: editNotes || undefined,
      totalAmountPaise: newTotalPaise,
      payers: [{ memberId: exp.payers[0]?.memberId ?? myMemberId, amountPaise: newTotalPaise }],
      split: {
        splitType: 'EQUAL',
        participantIds: exp.splits.map((s) => s.memberId),
      },
      confirmUnusualValue: newTotalPaise > 5_000_000,
    });
    if (ok) setEditingId(null);
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-slate-900">Expenses &amp; Dispute Workflow</h2>
        <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
          <input
            type="checkbox"
            checked={includeDeleted}
            onChange={(e) => onToggleDeleted(e.target.checked)}
          />
          Show Soft-Deleted History
        </label>
      </div>

      {actionError && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {actionError}
        </div>
      )}

      {expenses.length === 0 ? (
        <p className="text-sm text-slate-500">No expenses logged yet.</p>
      ) : (
        <ul className="space-y-3">
          {expenses.map((exp) => {
            const isCreator = exp.createdByMemberId === myMemberId;
            const mySplit = exp.splits.find((s) => s.memberId === myMemberId);
            const isPayer = exp.payers.some((p) => p.memberId === myMemberId);
            const canRespond = !exp.deletedAt && Boolean(mySplit || isPayer);

            return (
              <li
                key={exp.id}
                className={`rounded-lg border p-4 space-y-2 ${
                  exp.deletedAt ? 'border-slate-200 bg-slate-100 opacity-75' : 'border-slate-200 bg-slate-50/60'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900">{exp.title}</span>
                    <span className="rounded bg-slate-200 px-1.5 py-0.5 text-xs text-slate-700">
                      {exp.entryType === 'REFUND' ? 'REFUND' : exp.splitType}
                    </span>
                    <span className={`rounded px-2 py-0.5 text-xs font-medium ${STATUS_BADGE[exp.status]}`}>
                      {exp.status}
                    </span>
                    <span className="text-xs text-slate-400">v{exp.version}</span>
                    {exp.deletedAt && (
                      <span className="rounded bg-slate-800 px-2 py-0.5 text-xs text-white">
                        SOFT DELETED
                      </span>
                    )}
                  </div>
                  <span className="text-base font-bold text-slate-900">
                    {formatPaiseToINR(exp.totalAmountPaise)}
                  </span>
                </div>

                {exp.notes && (
                  <p className="text-xs text-slate-600">
                    <strong>Proof / Note:</strong> {exp.notes}
                  </p>
                )}

                {exp.deletedAt && (
                  <p className="text-xs text-rose-700">
                    Deleted on {new Date(exp.deletedAt).toLocaleString()} — Reason: {exp.deleteReason}
                  </p>
                )}

                <div className="flex flex-wrap gap-2 text-xs text-slate-600">
                  {exp.splits.map((s) => (
                    <span
                      key={s.id}
                      className="rounded border border-slate-200 bg-white px-2 py-1"
                    >
                      {memberName(s.memberId)}: {formatPaiseToINR(s.owedAmountPaise)} ({s.approvalStatus})
                      {s.disputeReason ? ` — "${s.disputeReason}"` : ''}
                    </span>
                  ))}
                </div>

                {!exp.deletedAt && (
                  <div className="flex flex-wrap gap-2 pt-1 text-xs">
                    {canRespond && mySplit?.approvalStatus !== 'ACCEPTED' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          callEndpoint(`/api/groups/${groupId}/expenses/${exp.id}/accept`, 'POST')
                        }
                        className="rounded bg-emerald-600 px-2.5 py-1 font-medium text-white hover:bg-emerald-700"
                      >
                        Accept
                      </button>
                    )}

                    {canRespond && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setDisputingId(disputingId === exp.id ? null : exp.id);
                          setDisputeReason('');
                        }}
                        className="rounded border border-rose-300 bg-white px-2.5 py-1 font-medium text-rose-700 hover:bg-rose-50"
                      >
                        Dispute
                      </button>
                    )}

                    {isCreator && exp.status === 'DISPUTED' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setResolvingId(resolvingId === exp.id ? null : exp.id);
                          setResolutionNote('');
                        }}
                        className="rounded bg-sky-600 px-2.5 py-1 font-medium text-white hover:bg-sky-700"
                      >
                        Resolve Dispute
                      </button>
                    )}

                    {isCreator && exp.entryType === 'EXPENSE' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => startEdit(exp)}
                        className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700"
                      >
                        Edit
                      </button>
                    )}

                    {isCreator && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setDeletingId(deletingId === exp.id ? null : exp.id);
                          setDeleteReason('');
                        }}
                        className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:text-rose-700"
                      >
                        Delete
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => toggleDetailView(exp.id)}
                      className="rounded border border-indigo-200 bg-white px-2.5 py-1 font-medium text-indigo-700 hover:bg-indigo-50"
                    >
                      {detailId === exp.id ? 'Hide Detail & Timeline' : 'View Detail & Timeline'}
                    </button>
                  </div>
                )}

                {exp.deletedAt && (
                  <div className="pt-1 text-xs">
                    <button
                      type="button"
                      onClick={() => toggleDetailView(exp.id)}
                      className="rounded border border-indigo-200 bg-white px-2.5 py-1 font-medium text-indigo-700 hover:bg-indigo-50"
                    >
                      {detailId === exp.id ? 'Hide Detail & Timeline' : 'View Detail & Timeline'}
                    </button>
                  </div>
                )}

                {detailId === exp.id && (
                  <div
                    data-testid={`expense-detail-${exp.id}`}
                    className="mt-2 rounded-lg border border-slate-200 bg-white p-3 text-xs space-y-3"
                  >
                    <div className="flex flex-wrap justify-between gap-2 border-b border-slate-100 pb-2">
                      <div>
                        <p className="font-semibold text-slate-900">Expense Detail: {exp.title}</p>
                        <p className="text-slate-500">
                          Created by {memberName(exp.createdByMemberId)} · Expense date:{' '}
                          {new Date(exp.expenseDate).toLocaleString()} · Auto-accept:{' '}
                          {new Date(exp.autoAcceptAt).toLocaleString()}
                        </p>
                      </div>
                      <span className="text-slate-500">Version v{exp.version}</span>
                    </div>

                    <div>
                      <p className="font-semibold text-slate-800 mb-1">Payers</p>
                      <ul className="flex flex-wrap gap-2">
                        {exp.payers.map((p) => (
                          <li key={p.id} className="rounded bg-slate-50 px-2 py-1 text-slate-700">
                            {memberName(p.memberId)} paid {formatPaiseToINR(p.paidAmountPaise)}
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div>
                      <p className="font-semibold text-slate-800 mb-1">Participant Approval States</p>
                      <ul className="space-y-1">
                        {exp.splits.map((s) => (
                          <li
                            key={s.id}
                            className="flex flex-wrap items-center justify-between rounded border border-slate-100 bg-slate-50 px-2.5 py-1"
                          >
                            <span className="font-medium text-slate-800">
                              {memberName(s.memberId)} — {formatPaiseToINR(s.owedAmountPaise)}
                            </span>
                            <span className="text-slate-600">
                              {s.approvalStatus}
                              {s.disputeReason ? ` (${s.disputeReason})` : ''}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    {!exp.deletedAt && canRespond && (
                      <div className="flex flex-wrap gap-2">
                        {mySplit?.approvalStatus !== 'ACCEPTED' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              callEndpoint(`/api/groups/${groupId}/expenses/${exp.id}/accept`, 'POST')
                            }
                            className="rounded bg-emerald-600 px-2.5 py-1 font-medium text-white hover:bg-emerald-700"
                          >
                            Accept Expense
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setDisputingId(exp.id);
                            setDisputeReason('');
                          }}
                          className="rounded border border-rose-300 bg-white px-2.5 py-1 font-medium text-rose-700 hover:bg-rose-50"
                        >
                          Dispute Expense
                        </button>
                      </div>
                    )}

                    <div>
                      <p className="font-semibold text-slate-800 mb-1">Audit Timeline</p>
                      {detailLoading && !detailLogs[exp.id] ? (
                        <p className="text-slate-400">Loading timeline...</p>
                      ) : (
                        (() => {
                          const timeline =
                            detailLogs[exp.id] ?? auditLogs.filter((l) => l.entityId === exp.id);
                          if (timeline.length === 0) {
                            return <p className="text-slate-400">No audit entries for this expense.</p>;
                          }
                          return (
                            <ul className="space-y-1 border-l-2 border-indigo-200 pl-3">
                              {timeline.map((log) => {
                                const summary = formatAuditSummary(log);
                                return (
                                  <li key={log.id} className="text-slate-700">
                                    <span className="font-semibold">{log.action}</span> by{' '}
                                    {log.actorMember?.displayName ?? 'System'} ·{' '}
                                    <span className="text-slate-400">
                                      {new Date(log.createdAt).toLocaleString()}
                                    </span>
                                    {summary ? ` — ${summary}` : ''}
                                  </li>
                                );
                              })}
                            </ul>
                          );
                        })()
                      )}
                    </div>
                  </div>
                )}

                {disputingId === exp.id && (
                  <div className="flex gap-2 pt-2">
                    <input
                      type="text"
                      value={disputeReason}
                      onChange={(e) => setDisputeReason(e.target.value)}
                      placeholder="Why do you disagree? (min 3 chars)"
                      className="flex-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        const ok = await callEndpoint(
                          `/api/groups/${groupId}/expenses/${exp.id}/dispute`,
                          'POST',
                          { reason: disputeReason },
                        );
                        if (ok) setDisputingId(null);
                      }}
                      className="rounded bg-rose-600 px-3 py-1 text-xs font-medium text-white"
                    >
                      Submit Dispute
                    </button>
                  </div>
                )}

                {resolvingId === exp.id && (
                  <div className="flex gap-2 pt-2">
                    <input
                      type="text"
                      value={resolutionNote}
                      onChange={(e) => setResolutionNote(e.target.value)}
                      placeholder="Resolution explanation"
                      className="flex-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        const ok = await callEndpoint(
                          `/api/groups/${groupId}/expenses/${exp.id}/resolve`,
                          'POST',
                          { version: exp.version, resolutionNote },
                        );
                        if (ok) setResolvingId(null);
                      }}
                      className="rounded bg-sky-600 px-3 py-1 text-xs font-medium text-white"
                    >
                      Mark Resolved
                    </button>
                  </div>
                )}

                {deletingId === exp.id && (
                  <div className="flex gap-2 pt-2">
                    <input
                      type="text"
                      value={deleteReason}
                      onChange={(e) => setDeleteReason(e.target.value)}
                      placeholder="Reason for soft delete"
                      className="flex-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        const ok = await callEndpoint(
                          `/api/groups/${groupId}/expenses/${exp.id}`,
                          'DELETE',
                          { version: exp.version, reason: deleteReason },
                        );
                        if (ok) setDeletingId(null);
                      }}
                      className="rounded bg-slate-800 px-3 py-1 text-xs font-medium text-white"
                    >
                      Confirm Soft Delete
                    </button>
                  </div>
                )}

                {editingId === exp.id && (
                  <div className="grid gap-2 rounded border border-indigo-200 bg-white p-3 sm:grid-cols-3 text-xs">
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      placeholder="Title"
                      className="rounded border border-slate-300 px-2 py-1"
                    />
                    <input
                      type="number"
                      step="0.01"
                      value={editRupees}
                      onChange={(e) => setEditRupees(e.target.value)}
                      placeholder="Amount (₹)"
                      className="rounded border border-slate-300 px-2 py-1"
                    />
                    <input
                      type="text"
                      value={editNotes}
                      onChange={(e) => setEditNotes(e.target.value)}
                      placeholder="Proof note"
                      className="rounded border border-slate-300 px-2 py-1"
                    />
                    <div className="flex gap-2 sm:col-span-3">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => submitEdit(exp)}
                        className="rounded bg-indigo-600 px-3 py-1 font-medium text-white"
                      >
                        Save Edit (Resets Approvals)
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded border border-slate-300 px-3 py-1"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
