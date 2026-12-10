'use client';

import { useState } from 'react';

interface NotificationRow {
  id: string;
  title: string;
  body: string;
  readAt: string | null;
  createdAt: string;
}

interface ConsentRequestRow {
  id: string;
  actionType: 'REMOVE_MEMBER' | 'CHANGE_AUTO_ACCEPT';
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED';
  requiredApprovals: number;
  approvedByMemberIds: string[];
  requestedByMemberId: string;
  targetMemberId: string | null;
  payload: Record<string, unknown>;
  requestedBy?: { displayName: string } | null;
  targetMember?: { displayName: string } | null;
}

interface MemberOption {
  id: string;
  displayName: string;
  status: string;
}

interface ConsentAndNotificationsPanelProps {
  groupId: string;
  myMemberId: string;
  myRole: string;
  members: MemberOption[];
  notifications: NotificationRow[];
  consentRequests: ConsentRequestRow[];
  onRefresh: () => Promise<void> | void;
}

export function ConsentAndNotificationsPanel({
  groupId,
  myMemberId,
  myRole,
  members,
  notifications,
  consentRequests,
  onRefresh,
}: ConsentAndNotificationsPanelProps) {
  const [autoHours, setAutoHours] = useState('24');
  const [removeTargetId, setRemoveTargetId] = useState('');
  const [error, setError] = useState<string | null>(null);

  const activeOthers = members.filter((m) => m.status === 'ACTIVE' && m.id !== myMemberId);

  async function handleCreateAutoAccept(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const res = await fetch(`/api/groups/${groupId}/consent-requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actionType: 'CHANGE_AUTO_ACCEPT',
        autoAcceptHours: Number(autoHours),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? 'Failed to request auto-accept change');
      return;
    }
    await onRefresh();
  }

  async function handleCreateRemoveMember(e: React.FormEvent) {
    e.preventDefault();
    if (!removeTargetId) return;
    setError(null);
    const res = await fetch(`/api/groups/${groupId}/consent-requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actionType: 'REMOVE_MEMBER',
        targetMemberId: removeTargetId,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? 'Failed to request member removal');
      return;
    }
    setRemoveTargetId('');
    await onRefresh();
  }

  async function respondConsent(requestId: string, decision: 'APPROVE' | 'REJECT') {
    setError(null);
    const res = await fetch(`/api/groups/${groupId}/consent-requests/${requestId}/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? 'Failed to record decision');
      return;
    }
    await onRefresh();
  }

  async function markAllRead() {
    await fetch(`/api/groups/${groupId}/notifications`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    await onRefresh();
  }

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-slate-900">Notifications</h2>
          {notifications.some((n) => !n.readAt) && (
            <button
              type="button"
              onClick={markAllRead}
              className="text-xs font-medium text-indigo-600 hover:underline"
            >
              Mark all read
            </button>
          )}
        </div>
        {notifications.length === 0 ? (
          <p className="text-xs text-slate-500">No notifications yet.</p>
        ) : (
          <ul className="space-y-2 text-xs">
            {notifications.slice(0, 10).map((n) => (
              <li
                key={n.id}
                className={`rounded border p-2.5 ${
                  n.readAt ? 'border-slate-100 bg-slate-50 text-slate-600' : 'border-indigo-200 bg-indigo-50/50 text-slate-900'
                }`}
              >
                <p className="font-semibold">{n.title}</p>
                <p className="mt-0.5">{n.body}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">Admin Consent Governance</h2>
        {error && <p className="text-xs text-red-600">{error}</p>}

        {myRole === 'ADMIN' && (
          <div className="space-y-2 text-xs">
            <form onSubmit={handleCreateAutoAccept} className="flex gap-2">
              <input
                type="number"
                min={1}
                max={720}
                value={autoHours}
                onChange={(e) => setAutoHours(e.target.value)}
                className="w-24 rounded border border-slate-300 px-2 py-1"
              />
              <button
                type="submit"
                className="rounded bg-slate-800 px-3 py-1 font-medium text-white"
              >
                Request Auto-Accept Hours Change
              </button>
            </form>

            {activeOthers.length > 0 && (
              <form onSubmit={handleCreateRemoveMember} className="flex gap-2">
                <select
                  value={removeTargetId}
                  onChange={(e) => setRemoveTargetId(e.target.value)}
                  className="flex-1 rounded border border-slate-300 px-2 py-1"
                >
                  <option value="">Select member to remove...</option>
                  {activeOthers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  className="rounded border border-rose-300 px-3 py-1 font-medium text-rose-700"
                >
                  Request Remove
                </button>
              </form>
            )}
          </div>
        )}

        <ul className="space-y-2 text-xs">
          {consentRequests.map((req) => {
            const canVote =
              req.status === 'PENDING' &&
              req.requestedByMemberId !== myMemberId &&
              req.targetMemberId !== myMemberId &&
              !req.approvedByMemberIds.includes(myMemberId);

            return (
              <li key={req.id} className="rounded border border-slate-200 bg-slate-50 p-2.5 space-y-1">
                <div className="flex justify-between font-medium">
                  <span>
                    {req.actionType}{' '}
                    {req.targetMember ? `(${req.targetMember.displayName})` : `(${String(req.payload?.autoAcceptHours ?? '')}h)`}
                  </span>
                  <span>{req.status}</span>
                </div>
                <p className="text-slate-500">
                  Requested by {req.requestedBy?.displayName ?? 'Admin'} · Approvals:{' '}
                  {req.approvedByMemberIds.length}/{req.requiredApprovals}
                </p>
                {canVote && (
                  <div className="flex gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => respondConsent(req.id, 'APPROVE')}
                      className="rounded bg-emerald-600 px-2 py-0.5 text-white"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => respondConsent(req.id, 'REJECT')}
                      className="rounded bg-rose-600 px-2 py-0.5 text-white"
                    >
                      Reject
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
