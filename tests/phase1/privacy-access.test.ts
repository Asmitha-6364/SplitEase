import { beforeEach, describe, expect, it } from 'vitest';
import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as loginPost } from '@/app/api/auth/login/route';
import { GET as listGroupsGet, POST as createGroupPost } from '@/app/api/groups/route';
import { GET as getGroupGet } from '@/app/api/groups/[groupId]/route';
import { POST as addGuestPost } from '@/app/api/groups/[groupId]/guests/route';
import { POST as createInvitePost } from '@/app/api/groups/[groupId]/invitations/route';
import { GET as auditLogsGet } from '@/app/api/groups/[groupId]/audit-logs/route';
import { extractSessionCookie, isDatabaseAvailable, makeJsonRequest, resetDb } from '../helpers/db';

const dbUp = await isDatabaseAvailable();

describe.skipIf(!dbUp)('Phase 1: Case #35 Privacy & Per-Group Access Control', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('blocks unauthenticated callers, cross-group IDOR, and invalid UUIDs', async () => {
    const u1Reg = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'User One',
        email: 'u1@example.com',
        password: 'Password1234!',
      }),
    );
    const u1Cookie = extractSessionCookie(u1Reg);

    const u2Reg = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'User Two',
        email: 'u2@example.com',
        password: 'Password1234!',
      }),
    );
    const u2Cookie = extractSessionCookie(u2Reg);

    const groupRes = await createGroupPost(
      makeJsonRequest(
        'http://localhost:3000/api/groups',
        'POST',
        { name: 'Private Group' },
        { cookie: u1Cookie },
      ),
    );
    const { group } = await groupRes.json();

    // Unauthenticated
    const unauth = await listGroupsGet(new Request('http://localhost:3000/api/groups'));
    expect(unauth.status).toBe(401);

    // Cross-group IDOR by User Two
    const idorRead = await getGroupGet(
      new Request(`http://localhost:3000/api/groups/${group.id}`, { headers: { cookie: u2Cookie } }),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(idorRead.status).toBe(403);

    const idorAudit = await auditLogsGet(
      new Request(`http://localhost:3000/api/groups/${group.id}/audit-logs`, {
        headers: { cookie: u2Cookie },
      }),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(idorAudit.status).toBe(403);

    const idorGuest = await addGuestPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/guests`,
        'POST',
        { displayName: 'Intruder Guest' },
        { cookie: u2Cookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(idorGuest.status).toBe(403);

    const idorInvite = await createInvitePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/invitations`,
        'POST',
        {},
        { cookie: u2Cookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(idorInvite.status).toBe(403);

    // Invalid UUID returns 400 validation error, never 500
    const badId = await getGroupGet(
      new Request('http://localhost:3000/api/groups/not-a-uuid', { headers: { cookie: u1Cookie } }),
      { params: Promise.resolve({ groupId: 'not-a-uuid' }) },
    );
    expect(badId.status).toBe(400);

    // Cross-origin CSRF blocked
    const csrfRes = await createGroupPost(
      makeJsonRequest(
        'http://localhost:3000/api/groups',
        'POST',
        { name: 'CSRF Group' },
        { cookie: u1Cookie, Origin: 'https://attacker.example.com' },
      ),
    );
    expect(csrfRes.status).toBe(403);
  });

  it('enforces 429 rate limiting on /api/auth/login route handler', async () => {
    let lastStatus = 0;
    let retryAfter: string | null = null;
    for (let i = 0; i < 11; i++) {
      const res = await loginPost(
        makeJsonRequest(
          'http://localhost:3000/api/auth/login',
          'POST',
          { email: 'nobody@example.com', password: 'WrongPassword123!' },
          { 'x-forwarded-for': '203.0.113.42' },
        ),
      );
      lastStatus = res.status;
      retryAfter = res.headers.get('Retry-After');
    }
    expect(lastStatus).toBe(429);
    expect(retryAfter).toBeTruthy();
  });
});
