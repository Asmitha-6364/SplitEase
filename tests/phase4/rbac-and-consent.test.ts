import { ConsentActionType, MemberRole, MemberStatus } from '@prisma/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { computeConsentRequirement } from '@/domain/auth/rbac';
import { prisma } from '@/lib/prisma';
import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as createGroupPost } from '@/app/api/groups/route';
import { POST as createInvitePost } from '@/app/api/groups/[groupId]/invitations/route';
import { POST as acceptInvitePost } from '@/app/api/invitations/[token]/accept/route';
import { POST as createExpensePost } from '@/app/api/groups/[groupId]/expenses/route';
import {
  PATCH as editExpensePatch,
  DELETE as deleteExpenseDelete,
} from '@/app/api/groups/[groupId]/expenses/[expenseId]/route';
import { POST as createConsentPost } from '@/app/api/groups/[groupId]/consent-requests/route';
import { POST as respondConsentPost } from '@/app/api/groups/[groupId]/consent-requests/[requestId]/respond/route';
import { extractSessionCookie, isDatabaseAvailable, makeJsonRequest, resetDb } from '../helpers/db';

const dbUp = await isDatabaseAvailable();

describe('Phase 4: Case #31 RBAC & Small-Group Consent Unit Rules', () => {
  it('computes small-group consent rules accurately', () => {
    // 1-member solo group: CHANGE_AUTO_ACCEPT needs 0 approvals
    const solo = computeConsentRequirement({
      actionType: ConsentActionType.CHANGE_AUTO_ACCEPT,
      activeMembers: [{ id: 'a', role: MemberRole.ADMIN, status: MemberStatus.ACTIVE }],
      requesterMemberId: 'a',
    });
    expect(solo.requiredApprovals).toBe(0);

    // 2-member group: CHANGE_AUTO_ACCEPT requires the 1 other member
    const twoAuto = computeConsentRequirement({
      actionType: ConsentActionType.CHANGE_AUTO_ACCEPT,
      activeMembers: [
        { id: 'a', role: MemberRole.ADMIN, status: MemberStatus.ACTIVE },
        { id: 'b', role: MemberRole.MEMBER, status: MemberStatus.ACTIVE },
      ],
      requesterMemberId: 'a',
    });
    expect(twoAuto.eligibleVoterIds).toEqual(['b']);
    expect(twoAuto.requiredApprovals).toBe(1);

    // 2-member group: REMOVE_MEMBER is blocked (0 non-target, non-requester voters)
    expect(() =>
      computeConsentRequirement({
        actionType: ConsentActionType.REMOVE_MEMBER,
        activeMembers: [
          { id: 'a', role: MemberRole.ADMIN, status: MemberStatus.ACTIVE },
          { id: 'b', role: MemberRole.MEMBER, status: MemberStatus.ACTIVE },
        ],
        requesterMemberId: 'a',
        targetMemberId: 'b',
      }),
    ).toThrow(/2-member group/);

    // 3-member group: CHANGE_AUTO_ACCEPT has 2 other voters -> floor(2/2)+1 = 2; REMOVE_MEMBER has 1 other -> 1
    const threeAuto = computeConsentRequirement({
      actionType: ConsentActionType.CHANGE_AUTO_ACCEPT,
      activeMembers: [
        { id: 'a', role: MemberRole.ADMIN, status: MemberStatus.ACTIVE },
        { id: 'b', role: MemberRole.MEMBER, status: MemberStatus.ACTIVE },
        { id: 'c', role: MemberRole.MEMBER, status: MemberStatus.ACTIVE },
      ],
      requesterMemberId: 'a',
    });
    expect(threeAuto.eligibleVoterIds).toEqual(['b', 'c']);
    expect(threeAuto.requiredApprovals).toBe(2);

    const threeRemove = computeConsentRequirement({
      actionType: ConsentActionType.REMOVE_MEMBER,
      activeMembers: [
        { id: 'a', role: MemberRole.ADMIN, status: MemberStatus.ACTIVE },
        { id: 'b', role: MemberRole.MEMBER, status: MemberStatus.ACTIVE },
        { id: 'c', role: MemberRole.MEMBER, status: MemberStatus.ACTIVE },
      ],
      requesterMemberId: 'a',
      targetMemberId: 'c',
    });
    expect(threeRemove.eligibleVoterIds).toEqual(['b']);
    expect(threeRemove.requiredApprovals).toBe(1);

    // 5-member group: CHANGE_AUTO_ACCEPT has 4 other voters -> floor(4/2)+1 = 3; REMOVE_MEMBER has 3 -> floor(3/2)+1 = 2
    const fiveAuto = computeConsentRequirement({
      actionType: ConsentActionType.CHANGE_AUTO_ACCEPT,
      activeMembers: [
        { id: 'a', role: MemberRole.ADMIN, status: MemberStatus.ACTIVE },
        { id: 'b', role: MemberRole.MEMBER, status: MemberStatus.ACTIVE },
        { id: 'c', role: MemberRole.MEMBER, status: MemberStatus.ACTIVE },
        { id: 'd', role: MemberRole.MEMBER, status: MemberStatus.ACTIVE },
        { id: 'e', role: MemberRole.MEMBER, status: MemberStatus.ACTIVE },
      ],
      requesterMemberId: 'a',
    });
    expect(fiveAuto.eligibleVoterIds).toEqual(['b', 'c', 'd', 'e']);
    expect(fiveAuto.requiredApprovals).toBe(3);

    const fiveRemove = computeConsentRequirement({
      actionType: ConsentActionType.REMOVE_MEMBER,
      activeMembers: [
        { id: 'a', role: MemberRole.ADMIN, status: MemberStatus.ACTIVE },
        { id: 'b', role: MemberRole.MEMBER, status: MemberStatus.ACTIVE },
        { id: 'c', role: MemberRole.MEMBER, status: MemberStatus.ACTIVE },
        { id: 'd', role: MemberRole.MEMBER, status: MemberStatus.ACTIVE },
        { id: 'e', role: MemberRole.MEMBER, status: MemberStatus.ACTIVE },
      ],
      requesterMemberId: 'a',
      targetMemberId: 'e',
    });
    expect(fiveRemove.eligibleVoterIds).toEqual(['b', 'c', 'd']);
    expect(fiveRemove.requiredApprovals).toBe(2);
  });
});

describe.skipIf(!dbUp)('Phase 4: Case #31 Creator-Only Edits & Admin Consent (Integration)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  async function setupGroupWithMembers(count: 2 | 3) {
    const cookies: string[] = [];
    const members: Array<{ id: string }> = [];

    const reg0 = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'AdminA',
        email: 'admin-c@example.com',
        password: 'Password1234!',
      }),
    );
    cookies.push(extractSessionCookie(reg0));

    const grp = await (
      await createGroupPost(
        makeJsonRequest('http://localhost:3000/api/groups', 'POST', { name: 'Gov Group' }, { cookie: cookies[0]! }),
      )
    ).json();
    members.push(grp.membership);

    for (let i = 1; i < count; i++) {
      const reg = await registerPost(
        makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
          name: `Member${i}`,
          email: `m${i}-c@example.com`,
          password: 'Password1234!',
        }),
      );
      const c = extractSessionCookie(reg);
      cookies.push(c);

      const inv = await (
        await createInvitePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${grp.group.id}/invitations`,
            'POST',
            {},
            { cookie: cookies[0]! },
          ),
          { params: Promise.resolve({ groupId: grp.group.id }) },
        )
      ).json();

      const acc = await (
        await acceptInvitePost(
          makeJsonRequest(
            `http://localhost:3000/api/invitations/${inv.invitation.rawToken}/accept`,
            'POST',
            {},
            { cookie: c },
          ),
          { params: Promise.resolve({ token: inv.invitation.rawToken }) },
        )
      ).json();
      members.push(acc.member);
    }

    return { group: grp.group, cookies, members };
  }

  it('blocks non-creator edits/deletes (403) and enforces 2-member consent rules', async () => {
    const { group, cookies, members } = await setupGroupWithMembers(2);
    const [adminCookie, memberCookie] = cookies as [string, string];
    const [adminM, memberM] = members as [{ id: string }, { id: string }];

    // Member creates an expense -> Admin CANNOT edit or soft-delete Member's expense
    const exp = (
      await (
        await createExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${group.id}/expenses`,
            'POST',
            {
              title: 'Member Expense',
              totalAmountPaise: 20_000,
              payers: [{ memberId: memberM.id, amountPaise: 20_000 }],
              split: { splitType: 'EQUAL', participantIds: [adminM.id, memberM.id] },
            },
            { cookie: memberCookie },
          ),
          { params: Promise.resolve({ groupId: group.id }) },
        )
      ).json()
    ).expense;

    const adminEditOther = await editExpensePatch(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses/${exp.id}`,
        'PATCH',
        {
          version: 1,
          title: 'Hijacked',
          totalAmountPaise: 20_000,
          payers: [{ memberId: memberM.id, amountPaise: 20_000 }],
          split: { splitType: 'EQUAL', participantIds: [adminM.id, memberM.id] },
        },
        { cookie: adminCookie },
      ),
      { params: Promise.resolve({ groupId: group.id, expenseId: exp.id }) },
    );
    expect(adminEditOther.status).toBe(403);

    const adminDeleteOther = await deleteExpenseDelete(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses/${exp.id}`,
        'DELETE',
        { version: 1, reason: 'Try delete' },
        { cookie: adminCookie },
      ),
      { params: Promise.resolve({ groupId: group.id, expenseId: exp.id }) },
    );
    expect(adminDeleteOther.status).toBe(403);

    // 2-member group: REMOVE_MEMBER is blocked (400)
    const kick2 = await createConsentPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/consent-requests`,
        'POST',
        { actionType: 'REMOVE_MEMBER', targetMemberId: memberM.id },
        { cookie: adminCookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(kick2.status).toBe(400);

    // 2-member group: CHANGE_AUTO_ACCEPT requires other member approval; requester cannot self-approve
    const changeReqRes = await createConsentPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/consent-requests`,
        'POST',
        { actionType: 'CHANGE_AUTO_ACCEPT', autoAcceptHours: 24 },
        { cookie: adminCookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(changeReqRes.status).toBe(201);
    const { request } = await changeReqRes.json();
    expect(request.status).toBe('PENDING');

    const selfVote = await respondConsentPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/consent-requests/${request.id}/respond`,
        'POST',
        { decision: 'APPROVE' },
        { cookie: adminCookie },
      ),
      { params: Promise.resolve({ groupId: group.id, requestId: request.id }) },
    );
    expect(selfVote.status).toBe(403);

    const memberVote = await respondConsentPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/consent-requests/${request.id}/respond`,
        'POST',
        { decision: 'APPROVE' },
        { cookie: memberCookie },
      ),
      { params: Promise.resolve({ groupId: group.id, requestId: request.id }) },
    );
    expect(memberVote.status).toBe(200);
    expect((await memberVote.json()).request.status).toBe('APPROVED');

    const updatedGroup = await prisma.group.findUniqueOrThrow({ where: { id: group.id } });
    expect(updatedGroup.autoAcceptHours).toBe(24);
  });

  it('executes REMOVE_MEMBER in a 3-member group after non-target non-requester majority approves', async () => {
    const { group, cookies, members } = await setupGroupWithMembers(3);
    const [adminCookie, member1Cookie, member2Cookie] = cookies as [string, string, string];
    const [, member1, member2] = members as [{ id: string }, { id: string }, { id: string }];

    const reqRes = await createConsentPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/consent-requests`,
        'POST',
        { actionType: 'REMOVE_MEMBER', targetMemberId: member2.id },
        { cookie: adminCookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(reqRes.status).toBe(201);
    const { request } = await reqRes.json();

    // Target member2 cannot vote on own removal
    const targetVote = await respondConsentPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/consent-requests/${request.id}/respond`,
        'POST',
        { decision: 'APPROVE' },
        { cookie: member2Cookie },
      ),
      { params: Promise.resolve({ groupId: group.id, requestId: request.id }) },
    );
    expect(targetVote.status).toBe(403);

    // Member1 approves -> member2 removed
    const m1Vote = await respondConsentPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/consent-requests/${request.id}/respond`,
        'POST',
        { decision: 'APPROVE' },
        { cookie: member1Cookie },
      ),
      { params: Promise.resolve({ groupId: group.id, requestId: request.id }) },
    );
    expect(m1Vote.status).toBe(200);
    expect((await m1Vote.json()).request.status).toBe('APPROVED');

    const m2Row = await prisma.groupMember.findUniqueOrThrow({ where: { id: member2.id } });
    expect(m2Row.status).toBe(MemberStatus.REMOVED);
    expect(m2Row.leftAt).toBeTruthy();
    expect(member1.id).toBeTruthy();
  });

  it('rejects double votes (409), executes concurrent votes exactly once, and blocks expired consent requests', async () => {
    const { group, cookies } = await setupGroupWithMembers(3);
    const [adminCookie, m1Cookie, m2Cookie] = cookies as [string, string, string];

    // 3-member group CHANGE_AUTO_ACCEPT requires 2 other approvals (m1 & m2)
    const req1Res = await createConsentPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/consent-requests`,
        'POST',
        { actionType: 'CHANGE_AUTO_ACCEPT', autoAcceptHours: 12 },
        { cookie: adminCookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(req1Res.status).toBe(201);
    const req1 = (await req1Res.json()).request;
    expect(req1.requiredApprovals).toBe(2);

    // Requester vote rejected (403)
    const requesterVote = await respondConsentPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/consent-requests/${req1.id}/respond`,
        'POST',
        { decision: 'APPROVE' },
        { cookie: adminCookie },
      ),
      { params: Promise.resolve({ groupId: group.id, requestId: req1.id }) },
    );
    expect(requesterVote.status).toBe(403);

    // m1 votes once -> succeeds, still PENDING (1/2)
    const m1First = await respondConsentPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/consent-requests/${req1.id}/respond`,
        'POST',
        { decision: 'APPROVE' },
        { cookie: m1Cookie },
      ),
      { params: Promise.resolve({ groupId: group.id, requestId: req1.id }) },
    );
    expect(m1First.status).toBe(200);
    expect((await m1First.json()).request.status).toBe('PENDING');

    // m1 tries to vote twice -> rejected (409 ALREADY_VOTED)
    const m1Double = await respondConsentPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/consent-requests/${req1.id}/respond`,
        'POST',
        { decision: 'APPROVE' },
        { cookie: m1Cookie },
      ),
      { params: Promise.resolve({ groupId: group.id, requestId: req1.id }) },
    );
    expect(m1Double.status).toBe(409);

    // Concurrent final votes from m2 twice -> one 200 APPROVED, one 409 CONSENT_NOT_PENDING, single execution log
    const [concA, concB] = await Promise.all([
      respondConsentPost(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${group.id}/consent-requests/${req1.id}/respond`,
          'POST',
          { decision: 'APPROVE' },
          { cookie: m2Cookie },
        ),
        { params: Promise.resolve({ groupId: group.id, requestId: req1.id }) },
      ),
      respondConsentPost(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${group.id}/consent-requests/${req1.id}/respond`,
          'POST',
          { decision: 'APPROVE' },
          { cookie: m2Cookie },
        ),
        { params: Promise.resolve({ groupId: group.id, requestId: req1.id }) },
      ),
    ]);
    expect([concA.status, concB.status].sort()).toEqual([200, 409]);

    const execLogs = await prisma.auditLog.findMany({
      where: { groupId: group.id, action: 'AUTO_ACCEPT_HOURS_CHANGED' },
    });
    expect(execLogs).toHaveLength(1);
    expect((await prisma.group.findUniqueOrThrow({ where: { id: group.id } })).autoAcceptHours).toBe(12);

    // Expired consent request does nothing (400 CONSENT_EXPIRED, DB status EXPIRED, group autoAcceptHours unchanged)
    const req2Res = await createConsentPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/consent-requests`,
        'POST',
        { actionType: 'CHANGE_AUTO_ACCEPT', autoAcceptHours: 96 },
        { cookie: adminCookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    const req2 = (await req2Res.json()).request;

    await prisma.adminConsentRequest.update({
      where: { id: req2.id },
      data: { expiresAt: new Date(Date.now() - 10_000) },
    });

    const expiredVote = await respondConsentPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/consent-requests/${req2.id}/respond`,
        'POST',
        { decision: 'APPROVE' },
        { cookie: m1Cookie },
      ),
      { params: Promise.resolve({ groupId: group.id, requestId: req2.id }) },
    );
    expect(expiredVote.status).toBe(400);
    expect((await expiredVote.json()).error.code).toBe('CONSENT_EXPIRED');

    const req2After = await prisma.adminConsentRequest.findUniqueOrThrow({ where: { id: req2.id } });
    expect(req2After.status).toBe('EXPIRED');
    expect((await prisma.group.findUniqueOrThrow({ where: { id: group.id } })).autoAcceptHours).toBe(12);
  });
});
