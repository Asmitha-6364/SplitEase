'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

interface GroupSummary {
  id: string;
  name: string;
  description: string | null;
  myRole: string;
  myStatus: string;
  memberCount: number;
  autoAcceptHours: number;
}

export default function GroupsPage() {
  const router = useRouter();
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [user, setUser] = useState<{ name: string; email: string } | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  async function loadData() {
    setLoading(true);
    try {
      const meRes = await fetch('/api/auth/me');
      if (meRes.status === 401) {
        router.replace('/');
        return;
      }
      const meData = await meRes.json();
      setUser(meData.user);

      const grpRes = await fetch('/api/groups');
      if (grpRes.ok) {
        const grpData = await grpRes.json();
        setGroups(grpData.groups ?? []);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleCreateGroup(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const res = await fetch('/api/groups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, description: description || undefined }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? 'Could not create group');
      return;
    }
    setName('');
    setDescription('');
    await loadData();
  }

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    router.replace('/');
  }

  if (loading) {
    return <p className="text-sm text-slate-500">Loading your groups...</p>;
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Your Groups</h1>
          {user && <p className="text-sm text-slate-500">Signed in as {user.name} ({user.email})</p>}
        </div>
        <button
          onClick={handleLogout}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Sign Out
        </button>
      </div>

      <form
        onSubmit={handleCreateGroup}
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3"
      >
        <h2 className="text-base font-semibold text-slate-900">Create a New Group</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g., Goa Trip 2026"
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
          />
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Description (optional)"
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
          />
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <button
          type="submit"
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
        >
          Create Group
        </button>
      </form>

      <div className="grid gap-4 sm:grid-cols-2">
        {groups.length === 0 ? (
          <p className="text-sm text-slate-500">No groups yet. Create one above or open an invite link.</p>
        ) : (
          groups.map((g) => (
            <Link
              key={g.id}
              href={`/groups/${g.id}`}
              className="block rounded-xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-indigo-300"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-semibold text-slate-900">{g.name}</h3>
                <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700">
                  {g.myRole}
                </span>
              </div>
              {g.description && <p className="mt-1 text-sm text-slate-600">{g.description}</p>}
              <p className="mt-3 text-xs text-slate-500">
                {g.memberCount} member(s) · Auto-accept window: {g.autoAcceptHours}h
              </p>
            </Link>
          ))
        )}
      </div>
    </div>
  );
}
