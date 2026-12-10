import { beforeEach, describe, expect, it } from 'vitest';
import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as createGroupPost } from '@/app/api/groups/route';
import { POST as createInvitePost } from '@/app/api/groups/[groupId]/invitations/route';
import { POST as acceptInvitePost } from '@/app/api/invitations/[token]/accept/route';
import { POST as createExpensePost } from '@/app/api/groups/[groupId]/expenses/route';
import {
  PATCH as editExpensePatch,
  DELETE as deleteExpenseDelete,
} from '@/app/api/groups/[groupId]/expenses/[expenseId]/route';
import { POST as acceptExpensePost } from '@/app/api/groups/[groupId]/expenses/[expenseId]/accept/route';
import { POST as disputeExpensePost } from '@/app/api/groups/[groupId]/expenses/[expenseId]/dispute/route';
import { POST as resolveExpensePost } from '@/app/api/groups/[groupId]/expenses/[expenseId]/resolve/route';
import {
  GET as listConsentGet,
  POST as createConsentPost,
} from '@/app/api/groups/[groupId]/consent-requests/route';
import { POST as respondConsentPost } from '@/app/api/groups/[groupId]/consent-requests/[requestId]/respond/route';
import {
  GET as notificationsGet,
  PATCH as notificationsPatch,
} from '@/app/api/groups/[groupId]/notifications/route';
import { extractSessionCookie, isDatabaseAvailable, makeJsonRequest, resetDb } from '../helpers/db';
import { prisma } from '@/lib/prisma';

const dbUp = await isDatabaseAvailable();

describe.skipIf(!dbUp)('Phase 4: Authorization Boundaries & Group-Scoped Notifications', () => {
  beforeEach(async () => {
    await resetDb();
  });

  async function registerAndCreateGroup(name: string, email: string, groupName: string) {
    const reg = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name,
        email,
        password: 'Password1234!',
      }),
    );
    const cookie = extractSessionCookie(reg);
    const grp = await (
      await createGroupPost(
        makeJsonRequest('http://localhost:3000/api/groups', 'POST', { name: groupName }, { cookie }),
      )
    ).json();
    return { cookie, group: grp.group, member: grp.membership };
  }

  async function addMember(
    groupId: string,
    adminCookie: string,
    name: string,
    email: string,
  ) {
    const reg = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name,
        email,
        password: 'Password1234!',
      }),
    );
    const cookie = extractSessionCookie(reg);
    const inv = await (
      await createInvitePost(
        makeJsonRequest(`http://localhost:3000/api/groups/${groupId}/invitations`, 'POST', {}, { cookie: adminCookie }),
        { params: Promise.resolve({ groupId }) },
      )
    ).json();
    const acc = await (
      await acceptInvitePost(
        makeJsonRequest(
          `http://localhost:3000/api/invitations/${inv.invitation.rawToken}/accept`,
          'POST',
          {},
          { cookie },
        ),
        { params: Promise.resolve({ token: inv.invitation.rawToken }) },
      )
    ).json();
    return { cookie, member: acc.member };
  }

  it('blocks accepting or disputing on behalf of another member (403)', async () => {
    const alice = await registerAndCreateGroup('Alice', 'a-behalf@example.com', 'Behalf Group');
    const bob = await addMember(alice.group.id, alice.cookie, 'Bob', 'b-behalf@example.com');
    const carol = await addMember(alice.group.id, alice.cookie, 'Carol', 'c-behalf@example.com');

    const exp = (
      await (
        await createExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/expenses`,
            'POST',
            {
              title: 'Museum Tickets',
              totalAmountPaise: 30_000,
              payers: [{ memberId: alice.member.id, amountPaise: 30_000 }],
              split: {
                splitType: 'EQUAL',
                participantIds: [alice.member.id, bob.member.id, carol.member.id],
              },
            },
            { cookie: alice.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id }) },
        )
      ).json()
    ).expense;

    const acceptBehalf = await acceptExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}/accept`,
        'POST',
        { memberId: carol.member.id },
        { cookie: bob.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
    );
    expect(acceptBehalf.status).toBe(403);

    const disputeBehalf = await disputeExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}/dispute`,
        'POST',
        { reason: 'Forged dispute', onBehalfOfMemberId: carol.member.id },
        { cookie: bob.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
    );
    expect(disputeBehalf.status).toBe(403);

    // Carol's split remains untouched (PENDING) and expense remains PENDING
    const carolSplit = await prisma.expenseSplit.findUniqueOrThrow({
      where: { expenseId_memberId: { expenseId: exp.id, memberId: carol.member.id } },
    });
    expect(carolSplit.approvalStatus).toBe('PENDING');
  });

  it('rejects non-participant member (403) and other-group outsider (403/404) on all Phase 4 routes', async () => {
    const alice = await registerAndCreateGroup('Alice', 'a-rbac4@example.com', 'Group One');
    const bob = await addMember(alice.group.id, alice.cookie, 'Bob', 'b-rbac4@example.com');
    const nonParticipant = await addMember(alice.group.id, alice.cookie, 'Nina', 'n-rbac4@example.com');
    const outsider = await registerAndCreateGroup('Eve', 'eve-rbac4@example.com', 'Group Two');

    const exp = (
      await (
        await createExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/expenses`,
            'POST',
            {
              title: 'Private Two-Person Cab',
              totalAmountPaise: 20_000,
              payers: [{ memberId: alice.member.id, amountPaise: 20_000 }],
              split: { splitType: 'EQUAL', participantIds: [alice.member.id, bob.member.id] },
            },
            { cookie: alice.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id }) },
        )
      ).json()
    ).expense;

    // Non-participant same-group member gets 403 on accept, dispute, resolve, edit, delete, and admin consent create
    expect(
      (
        await acceptExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}/accept`,
            'POST',
            {},
            { cookie: nonParticipant.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await disputeExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}/dispute`,
            'POST',
            { reason: 'Not my ride' },
            { cookie: nonParticipant.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await resolveExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}/resolve`,
            'POST',
            { version: 1, resolutionNote: 'Try resolve' },
            { cookie: nonParticipant.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await editExpensePatch(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}`,
            'PATCH',
            {
              version: 1,
              title: 'Hijack',
              totalAmountPaise: 20_000,
              payers: [{ memberId: alice.member.id, amountPaise: 20_000 }],
              split: { splitType: 'EQUAL', participantIds: [alice.member.id, bob.member.id] },
            },
            { cookie: nonParticipant.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await deleteExpenseDelete(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}`,
            'DELETE',
            { version: 1, reason: 'Try delete' },
            { cookie: nonParticipant.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await createConsentPost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/consent-requests`,
            'POST',
            { actionType: 'CHANGE_AUTO_ACCEPT', autoAcceptHours: 24 },
            { cookie: nonParticipant.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id }) },
        )
      ).status,
    ).toBe(403);

    // Create a consent request as Alice so outsider can also be tested against respond
    const consentReq = (
      await (
        await createConsentPost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/consent-requests`,
            'POST',
            { actionType: 'CHANGE_AUTO_ACCEPT', autoAcceptHours: 24 },
            { cookie: alice.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id }) },
        )
      ).json()
    ).request;

    // Outsider (other group) gets 403 against victim groupId, and 404 against own groupId + victim resource IDs
    const outsiderChecks = await Promise.all([
      acceptExpensePost(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}/accept`,
          'POST',
          {},
          { cookie: outsider.cookie },
        ),
        { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
      ),
      acceptExpensePost(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${outsider.group.id}/expenses/${exp.id}/accept`,
          'POST',
          {},
          { cookie: outsider.cookie },
        ),
        { params: Promise.resolve({ groupId: outsider.group.id, expenseId: exp.id }) },
      ),
      disputeExpensePost(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}/dispute`,
          'POST',
          { reason: 'Outside' },
          { cookie: outsider.cookie },
        ),
        { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
      ),
      resolveExpensePost(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}/resolve`,
          'POST',
          { version: 1, resolutionNote: 'Outside' },
          { cookie: outsider.cookie },
        ),
        { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
      ),
      editExpensePatch(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}`,
          'PATCH',
          {
            version: 1,
            title: 'Outside',
            totalAmountPaise: 20_000,
            payers: [{ memberId: alice.member.id, amountPaise: 20_000 }],
            split: { splitType: 'EQUAL', participantIds: [alice.member.id, bob.member.id] },
          },
          { cookie: outsider.cookie },
        ),
        { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
      ),
      deleteExpenseDelete(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}`,
          'DELETE',
          { version: 1, reason: 'Outside' },
          { cookie: outsider.cookie },
        ),
        { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
      ),
      listConsentGet(
        new Request(`http://localhost:3000/api/groups/${alice.group.id}/consent-requests`, {
          headers: { cookie: outsider.cookie },
        }),
        { params: Promise.resolve({ groupId: alice.group.id }) },
      ),
      createConsentPost(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${alice.group.id}/consent-requests`,
          'POST',
          { actionType: 'CHANGE_AUTO_ACCEPT', autoAcceptHours: 10 },
          { cookie: outsider.cookie },
        ),
        { params: Promise.resolve({ groupId: alice.group.id }) },
      ),
      respondConsentPost(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${alice.group.id}/consent-requests/${consentReq.id}/respond`,
          'POST',
          { decision: 'APPROVE' },
          { cookie: outsider.cookie },
        ),
        { params: Promise.resolve({ groupId: alice.group.id, requestId: consentReq.id }) },
      ),
      respondConsentPost(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${outsider.group.id}/consent-requests/${consentReq.id}/respond`,
          'POST',
          { decision: 'APPROVE' },
          { cookie: outsider.cookie },
        ),
        { params: Promise.resolve({ groupId: outsider.group.id, requestId: consentReq.id }) },
      ),
      notificationsGet(
        new Request(`http://localhost:3000/api/groups/${alice.group.id}/notifications`, {
          headers: { cookie: outsider.cookie },
        }),
        { params: Promise.resolve({ groupId: alice.group.id }) },
      ),
      notificationsPatch(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${alice.group.id}/notifications`,
          'PATCH',
          {},
          { cookie: outsider.cookie },
        ),
        { params: Promise.resolve({ groupId: alice.group.id }) },
      ),
    ]);

    for (const res of outsiderChecks) {
      expect([403, 404]).toContain(res.status);
    }
  });

  it('scopes notifications to involved group members and isolates per-user reads/mark-read', async () => {
    const alice = await registerAndCreateGroup('Alice', 'a-notif@example.com', 'Notif Group A');
    const bob = await addMember(alice.group.id, alice.cookie, 'Bob', 'b-notif@example.com');
    const carolNonParticipant = await addMember(
      alice.group.id,
      alice.cookie,
      'Carol',
      'c-notif@example.com',
    );
    const outsider = await registerAndCreateGroup('Dan', 'd-notif@example.com', 'Notif Group B');

    // Alice logs expense ONLY with Bob -> Bob notified; Alice, Carol, Dan NOT notified
    const exp = (
      await (
        await createExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/expenses`,
            'POST',
            {
              title: 'Coffee',
              totalAmountPaise: 10_000,
              payers: [{ memberId: alice.member.id, amountPaise: 10_000 }],
              split: { splitType: 'EQUAL', participantIds: [alice.member.id, bob.member.id] },
            },
            { cookie: alice.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id }) },
        )
      ).json()
    ).expense;

    // Bob disputes -> Alice notified
    await disputeExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}/dispute`,
        'POST',
        { reason: 'Wrong amount' },
        { cookie: bob.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
    );

    const bobNotifs = (
      await (
        await notificationsGet(
          new Request(`http://localhost:3000/api/groups/${alice.group.id}/notifications`, {
            headers: { cookie: bob.cookie },
          }),
          { params: Promise.resolve({ groupId: alice.group.id }) },
        )
      ).json()
    ).notifications;
    const aliceNotifs = (
      await (
        await notificationsGet(
          new Request(`http://localhost:3000/api/groups/${alice.group.id}/notifications`, {
            headers: { cookie: alice.cookie },
          }),
          { params: Promise.resolve({ groupId: alice.group.id }) },
        )
      ).json()
    ).notifications;
    const carolNotifs = (
      await (
        await notificationsGet(
          new Request(`http://localhost:3000/api/groups/${alice.group.id}/notifications`, {
            headers: { cookie: carolNonParticipant.cookie },
          }),
          { params: Promise.resolve({ groupId: alice.group.id }) },
        )
      ).json()
    ).notifications;
    const outsiderNotifs = (
      await (
        await notificationsGet(
          new Request(`http://localhost:3000/api/groups/${outsider.group.id}/notifications`, {
            headers: { cookie: outsider.cookie },
          }),
          { params: Promise.resolve({ groupId: outsider.group.id }) },
        )
      ).json()
    ).notifications;

    expect(bobNotifs).toHaveLength(1);
    expect(bobNotifs[0].type).toBe('EXPENSE_ADDED');
    expect(bobNotifs[0].recipientMemberId).toBe(bob.member.id);

    expect(aliceNotifs).toHaveLength(1);
    expect(aliceNotifs[0].type).toBe('EXPENSE_DISPUTED');
    expect(aliceNotifs[0].recipientMemberId).toBe(alice.member.id);

    expect(carolNotifs).toHaveLength(0);
    expect(outsiderNotifs).toHaveLength(0);

    // Bob passing Alice's notification ID to PATCH cannot mark Alice's notification read
    await notificationsPatch(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/notifications`,
        'PATCH',
        { notificationIds: [aliceNotifs[0].id] },
        { cookie: bob.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    const aliceNotifRow = await prisma.notification.findUniqueOrThrow({
      where: { id: aliceNotifs[0].id },
    });
    expect(aliceNotifRow.readAt).toBeNull();
  });
});
