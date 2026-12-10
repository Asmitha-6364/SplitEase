import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as createGroupPost } from '@/app/api/groups/route';
import { GET as getGroupGet } from '@/app/api/groups/[groupId]/route';
import { POST as addGuestPost } from '@/app/api/groups/[groupId]/guests/route';
import { POST as createInvitePost } from '@/app/api/groups/[groupId]/invitations/route';
import { POST as acceptInvitePost } from '@/app/api/invitations/[token]/accept/route';
import { extractSessionCookie, isDatabaseAvailable, makeJsonRequest, resetDb } from '../helpers/db';

const dbUp = await isDatabaseAvailable();

describe.skipIf(!dbUp)('Phase 1: Case #30 Guest without account & Expiring Invitations', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('creates guest placeholder, generates expiring invite, and claims guest preserving memberId', async () => {
    const adminReg = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Admin User',
        email: 'admin@example.com',
        password: 'Password1234!',
      }),
    );
    const adminCookie = extractSessionCookie(adminReg);

    const groupRes = await createGroupPost(
      makeJsonRequest(
        'http://localhost:3000/api/groups',
        'POST',
        { name: 'Goa Trip' },
        { cookie: adminCookie },
      ),
    );
    expect(groupRes.status).toBe(201);
    const { group } = await groupRes.json();

    const guestRes = await addGuestPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/guests`,
        'POST',
        { displayName: 'Karan Guest' },
        { cookie: adminCookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(guestRes.status).toBe(201);
    const { guest } = await guestRes.json();
    expect(guest.isGuest).toBe(true);
    expect(guest.userId).toBeNull();

    const invRes = await createInvitePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/invitations`,
        'POST',
        { guestMemberId: guest.id, expiresInHours: 24 },
        { cookie: adminCookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(invRes.status).toBe(201);
    const { invitation } = await invRes.json();

    const karanReg = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Karan Real',
        email: 'karan@example.com',
        password: 'Password1234!',
      }),
    );
    const karanCookie = extractSessionCookie(karanReg);
    const karanUser = (await karanReg.json()).user;

    const acceptRes = await acceptInvitePost(
      makeJsonRequest(
        `http://localhost:3000/api/invitations/${invitation.rawToken}/accept`,
        'POST',
        {},
        { cookie: karanCookie },
      ),
      { params: Promise.resolve({ token: invitation.rawToken }) },
    );
    expect(acceptRes.status).toBe(200);
    const acceptBody = await acceptRes.json();
    expect(acceptBody.member.id).toBe(guest.id);
    expect(acceptBody.member.isGuest).toBe(false);
    expect(acceptBody.member.userId).toBe(karanUser.id);
    expect(acceptBody.member.claimedAt).toBeTruthy();

    // Re-accepting used invite is rejected
    const secondAccept = await acceptInvitePost(
      makeJsonRequest(
        `http://localhost:3000/api/invitations/${invitation.rawToken}/accept`,
        'POST',
        {},
        { cookie: karanCookie },
      ),
      { params: Promise.resolve({ token: invitation.rawToken }) },
    );
    expect(secondAccept.status).toBe(409);

    const detailRes = await getGroupGet(
      new Request(`http://localhost:3000/api/groups/${group.id}`, {
        headers: { cookie: karanCookie },
      }),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(detailRes.status).toBe(200);
  });

  it('rejects expired invitations', async () => {
    const adminReg = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Host',
        email: 'host@example.com',
        password: 'Password1234!',
      }),
    );
    const adminCookie = extractSessionCookie(adminReg);

    const groupRes = await createGroupPost(
      makeJsonRequest(
        'http://localhost:3000/api/groups',
        'POST',
        { name: 'Flatmates' },
        { cookie: adminCookie },
      ),
    );
    const { group } = await groupRes.json();

    const invRes = await createInvitePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/invitations`,
        'POST',
        { expiresInHours: 1 },
        { cookie: adminCookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    const { invitation } = await invRes.json();

    await prisma.invitation.update({
      where: { id: invitation.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const user2Reg = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Late Joiner',
        email: 'late@example.com',
        password: 'Password1234!',
      }),
    );
    const user2Cookie = extractSessionCookie(user2Reg);

    const acceptRes = await acceptInvitePost(
      makeJsonRequest(
        `http://localhost:3000/api/invitations/${invitation.rawToken}/accept`,
        'POST',
        {},
        { cookie: user2Cookie },
      ),
      { params: Promise.resolve({ token: invitation.rawToken }) },
    );
    expect(acceptRes.status).toBe(400);
    expect((await acceptRes.json()).error.code).toBe('INVITE_EXPIRED');
  });
});
