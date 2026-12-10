'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';

interface InvitePreview {
  id: string;
  status: string;
  expiresAt: string;
  groupName: string;
  guestDisplayName: string | null;
}

export default function AcceptInvitePage() {
  const params = useParams<{ token: string }>();
  const router = useRouter();
  const [invite, setInvite] = useState<InvitePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch(`/api/invitations/${params.token}`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) {
          setError(data?.error?.message ?? 'Invalid invitation');
        } else {
          setInvite(data.invitation);
        }
      })
      .catch(() => setError('Failed to load invitation'))
      .finally(() => setLoading(false));
  }, [params.token]);

  async function handleAccept() {
    setError(null);
    const res = await fetch(`/api/invitations/${params.token}/accept`, {
      method: 'POST',
    });
    if (res.status === 401) {
      router.push('/');
      return;
    }
    const data = await res.json();
    if (!res.ok) {
      setError(data?.error?.message ?? 'Could not accept invitation');
      return;
    }
    router.push(`/groups/${data.groupId}`);
  }

  if (loading) return <p className="text-sm text-slate-500">Checking invitation...</p>;

  return (
    <div className="mx-auto max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
      <h1 className="text-xl font-bold text-slate-900">Group Invitation</h1>
      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {invite && (
        <>
          <p className="text-sm text-slate-700">
            You have been invited to join <strong>{invite.groupName}</strong>
            {invite.guestDisplayName ? ` and claim guest slot "${invite.guestDisplayName}"` : ''}.
          </p>
          <p className="text-xs text-slate-500">
            Status: {invite.status} · Expires {new Date(invite.expiresAt).toLocaleString()}
          </p>
          {invite.status === 'PENDING' ? (
            <button
              onClick={handleAccept}
              className="w-full rounded-lg bg-indigo-600 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Accept Invitation
            </button>
          ) : (
            <Link href="/groups" className="block text-center text-sm text-indigo-600 hover:underline">
              Go to Groups
            </Link>
          )}
        </>
      )}
    </div>
  );
}
