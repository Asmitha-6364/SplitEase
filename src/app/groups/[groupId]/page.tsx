'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { ExpenseComposer } from '@/components/ExpenseComposer';
import {
  AuditTimelineEntry,
  ExpenseItem,
  ExpenseListPanel,
} from '@/components/ExpenseListPanel';
import { ConsentAndNotificationsPanel } from '@/components/ConsentAndNotificationsPanel';
import {
  DisputedExpenseSummary,
  PlanTransferItem,
  SettlementRecordItem,
  SettlementsPanel,
} from '@/components/SettlementsPanel';
import { formatPaiseToINR } from '@/lib/formatMoney';

interface Member {
  id: string;
  displayName: string;
  isGuest: boolean;
  role: string;
  status: string;
  joinedAt: string;
}

interface BalanceRow {
  memberId: string;
  displayName: string;
  status: string;
  paidPaise: number;
  owedPaise: number;
  netBalancePaise: number;
}

export default function GroupDetailPage() {
  const params = useParams<{ groupId: string }>();
  const router = useRouter();
  const groupId = params.groupId;

  const [group, setGroup] = useState<{
    id: string;
    name: string;
    description: string | null;
    autoAcceptHours: number;
    members: Member[];
  } | null>(null);
  const [myMembership, setMyMembership] = useState<{
    id: string;
    role: string;
    status: string;
  } | null>(null);
  const [balances, setBalances] = useState<BalanceRow[]>([]);
  const [settlementPlan, setSettlementPlan] = useState<PlanTransferItem[]>([]);
  const [settlements, setSettlements] = useState<SettlementRecordItem[]>([]);
  const [disputedExpenses, setDisputedExpenses] = useState<DisputedExpenseSummary[]>([]);
  const [disputedSettlements, setDisputedSettlements] = useState<SettlementRecordItem[]>([]);
  const [expenses, setExpenses] = useState<ExpenseItem[]>([]);
  const [includeDeleted, setIncludeDeleted] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [consentRequests, setConsentRequests] = useState([]);
  const [auditLogs, setAuditLogs] = useState<AuditTimelineEntry[]>([]);
  const [guestName, setGuestName] = useState('');
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadGroup(showDeleted = includeDeleted) {
    const res = await fetch(`/api/groups/${groupId}`);
    if (res.status === 401) {
      router.replace('/');
      return;
    }
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? 'Unable to load group');
      return;
    }
    setGroup(data.group);
    setMyMembership(data.myMembership);

    const [balRes, expRes, setRes, notifRes, consentRes, auditRes] = await Promise.all([
      fetch(`/api/groups/${groupId}/balances`),
      fetch(`/api/groups/${groupId}/expenses?includeDeleted=${showDeleted ? 'true' : 'false'}`),
      fetch(`/api/groups/${groupId}/settlements`),
      fetch(`/api/groups/${groupId}/notifications`),
      fetch(`/api/groups/${groupId}/consent-requests`),
      fetch(`/api/groups/${groupId}/audit-logs`),
    ]);

    if (balRes.ok) setBalances((await balRes.json()).balances ?? []);
    if (expRes.ok) setExpenses((await expRes.json()).expenses ?? []);
    if (setRes.ok) {
      const sData = await setRes.json();
      setSettlementPlan(sData.plan ?? []);
      setSettlements(sData.settlements ?? []);
      setDisputedExpenses(sData.disputedExpenses ?? []);
      setDisputedSettlements(sData.disputedSettlements ?? []);
    }
    if (notifRes.ok) setNotifications((await notifRes.json()).notifications ?? []);
    if (consentRes.ok) setConsentRequests((await consentRes.json()).requests ?? []);
    if (auditRes.ok) setAuditLogs((await auditRes.json()).auditLogs ?? []);
  }

  useEffect(() => {
    loadGroup(includeDeleted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId]);

  async function handleAddGuest(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const res = await fetch(`/api/groups/${groupId}/guests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: guestName }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? 'Failed to add guest');
      return;
    }
    setGuestName('');
    await loadGroup();
  }

  async function handleCreateInvite(guestMemberId?: string) {
    setError(null);
    const res = await fetch(`/api/groups/${groupId}/invitations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ guestMemberId }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? 'Failed to create invite');
      return;
    }
    setInviteLink(`${window.location.origin}/invite/${data.invitation.rawToken}`);
    await loadGroup();
  }

  if (error && !group) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
        {error}
      </div>
    );
  }

  if (!group || !myMembership) {
    return <p className="text-sm text-slate-500">Loading group...</p>;
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">{group.name}</h1>
        <p className="mt-1 text-xs text-slate-500">
          {group.description ? `${group.description} · ` : ''}
          Auto-accept window: {group.autoAcceptHours}h
        </p>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {inviteLink && (
        <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-4 text-sm text-indigo-900">
          <p className="font-semibold">Shareable Invite Link (expires in 72h):</p>
          <code className="mt-1 block break-all rounded bg-white px-2 py-1 text-xs">{inviteLink}</code>
        </div>
      )}

      <ExpenseComposer groupId={group.id} members={group.members} onSaved={() => loadGroup()} />

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <h2 className="text-lg font-semibold text-slate-900">Net Balances (Disputed Excluded)</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {balances.map((b) => (
            <div key={b.memberId} className="rounded-lg border border-slate-100 bg-slate-50 p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-medium text-slate-900">{b.displayName}</p>
                {b.status === 'LEFT_WITH_DUES' && (
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                    LEFT WITH DUES
                  </span>
                )}
              </div>
              <p
                className={`mt-1 text-lg font-bold ${
                  b.netBalancePaise > 0
                    ? 'text-emerald-700'
                    : b.netBalancePaise < 0
                      ? 'text-rose-700'
                      : 'text-slate-600'
                }`}
              >
                {b.netBalancePaise > 0 ? '+' : ''}
                {formatPaiseToINR(b.netBalancePaise)}
              </p>
              <p className="text-xs text-slate-500">
                {b.netBalancePaise > 0 ? 'Credit · ' : b.netBalancePaise < 0 ? 'Owes · ' : ''}
                Paid {formatPaiseToINR(b.paidPaise)} · Share {formatPaiseToINR(b.owedPaise)}
              </p>
            </div>
          ))}
        </div>
      </section>

      <SettlementsPanel
        groupId={group.id}
        myMemberId={myMembership.id}
        myRole={myMembership.role}
        myStatus={myMembership.status}
        members={group.members}
        balances={balances}
        plan={settlementPlan}
        settlements={settlements}
        disputedExpenses={disputedExpenses}
        disputedSettlements={disputedSettlements}
        onRefresh={() => loadGroup()}
        onLeftGroup={(status) => {
          if (status === 'REMOVED') {
            router.replace('/groups');
          } else {
            loadGroup();
          }
        }}
      />

      <ExpenseListPanel
        groupId={group.id}
        myMemberId={myMembership.id}
        members={group.members}
        expenses={expenses}
        auditLogs={auditLogs}
        includeDeleted={includeDeleted}
        onToggleDeleted={async (next) => {
          setIncludeDeleted(next);
          await loadGroup(next);
        }}
        onUpdated={() => loadGroup()}
      />

      <ConsentAndNotificationsPanel
        groupId={group.id}
        myMemberId={myMembership.id}
        myRole={myMembership.role}
        members={group.members}
        notifications={notifications}
        consentRequests={consentRequests}
        onRefresh={() => loadGroup()}
      />

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-slate-900">Members</h2>
          <button
            type="button"
            onClick={() => handleCreateInvite(undefined)}
            className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            Create Group Invite
          </button>
        </div>

        <ul className="divide-y divide-slate-100">
          {group.members.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
              <div>
                <span className="font-medium text-slate-900">{m.displayName}</span>{' '}
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">{m.role}</span>{' '}
                {m.isGuest && (
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800">Guest</span>
                )}
              </div>
              <div className="flex items-center gap-3">
                <span className="text-xs text-slate-500">
                  Joined {new Date(m.joinedAt).toLocaleDateString()}
                </span>
                {m.isGuest && (
                  <button
                    type="button"
                    onClick={() => handleCreateInvite(m.id)}
                    className="rounded border border-indigo-300 px-2 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-50"
                  >
                    Invite to Claim
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>

        <form onSubmit={handleAddGuest} className="flex gap-2 pt-2">
          <input
            type="text"
            required
            value={guestName}
            onChange={(e) => setGuestName(e.target.value)}
            placeholder="Add unregistered guest name (e.g., Karan)"
            className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm focus:border-indigo-500 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-lg bg-slate-800 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-900"
          >
            Add Guest
          </button>
        </form>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <h2 className="text-lg font-semibold text-slate-900">Immutable Audit Log</h2>
        <ul className="space-y-2 text-xs text-slate-600">
          {auditLogs.map((log) => (
            <li key={log.id} className="flex justify-between rounded bg-slate-50 px-3 py-2">
              <span>
                <strong>{log.action}</strong> ({log.entityType}) by{' '}
                {log.actorMember?.displayName ?? 'System'}
              </span>
              <span>{new Date(log.createdAt).toLocaleString()}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
