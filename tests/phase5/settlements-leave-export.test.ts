import { MemberStatus, SettlementStatus } from '@prisma/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as createGroupPost } from '@/app/api/groups/route';
import { POST as createInvitePost } from '@/app/api/groups/[groupId]/invitations/route';
import { POST as acceptInvitePost } from '@/app/api/invitations/[token]/accept/route';
import { POST as createExpensePost } from '@/app/api/groups/[groupId]/expenses/route';
import { PATCH as editExpensePatch } from '@/app/api/groups/[groupId]/expenses/[expenseId]/route';
import { POST as acceptExpensePost } from '@/app/api/groups/[groupId]/expenses/[expenseId]/accept/route';
import { GET as balancesGet } from '@/app/api/groups/[groupId]/balances/route';
import {
  GET as settlementsGet,
  POST as settlementsPost,
} from '@/app/api/groups/[groupId]/settlements/route';
import { POST as confirmSettlementPost } from '@/app/api/groups/[groupId]/settlements/[settlementId]/confirm/route';
import { POST as disputeSettlementPost } from '@/app/api/groups/[groupId]/settlements/[settlementId]/dispute/route';
import { POST as leaveGroupPost } from '@/app/api/groups/[groupId]/leave/route';
import { POST as remindersPost } from '@/app/api/groups/[groupId]/reminders/route';
import { GET as exportPdfGet } from '@/app/api/groups/[groupId]/export/route';
import { POST as createConsentPost } from '@/app/api/groups/[groupId]/consent-requests/route';
import { POST as respondConsentPost } from '@/app/api/groups/[groupId]/consent-requests/[requestId]/respond/route';
import { extractSessionCookie, isDatabaseAvailable, makeJsonRequest, resetDb } from '../helpers/db';

const dbUp = await isDatabaseAvailable();

describe.skipIf(!dbUp)('Phase 5: Settlements, Leaving With Dues, Reminders & PDF Export', () => {
  beforeEach(async () => {
    await resetDb();
  });

  async function createUserAndGroup(name: string, email: string, groupName: string) {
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

  async function inviteMember(groupId: string, adminCookie: string, name: string, email: string) {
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
        makeJsonRequest(
          `http://localhost:3000/api/groups/${groupId}/invitations`,
          'POST',
          {},
          { cookie: adminCookie },
        ),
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

  it('Cases #24, #25, #26: partial settlement, overpayment reversal, unconfirmed/disputed have 0 effect', async () => {
    const alice = await createUserAndGroup('Alice', 'a-settle@example.com', 'Trip Settle');
    const bob = await inviteMember(alice.group.id, alice.cookie, 'Bob', 'b-settle@example.com');

    // Alice pays 200_000 (₹2,000), split equally -> Bob owes 100_000 (₹1,000)
    const exp = (
      await (
        await createExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/expenses`,
            'POST',
            {
              title: 'Hotel Stay',
              totalAmountPaise: 200_000,
              payers: [{ memberId: alice.member.id, amountPaise: 200_000 }],
              split: { splitType: 'EQUAL', participantIds: [alice.member.id, bob.member.id] },
            },
            { cookie: alice.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id }) },
        )
      ).json()
    ).expense;
    await acceptExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}/accept`,
        'POST',
        {},
        { cookie: bob.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
    );

    // Bob records partial payment 40_000 (₹400) with idempotencyKey -> PENDING_CONFIRMATION (0 effect!)
    const partialRes = await settlementsPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/settlements`,
        'POST',
        {
          toMemberId: alice.member.id,
          amountPaise: 40_000,
          paymentNote: 'UPI part 1',
          idempotencyKey: 'settle-part-1',
        },
        { cookie: bob.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(partialRes.status).toBe(201);
    const partial = (await partialRes.json()).settlement;
    expect(partial.status).toBe(SettlementStatus.PENDING_CONFIRMATION);

    // Idempotency replay returns same settlement (200) without duplicate row
    const replay = await settlementsPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/settlements`,
        'POST',
        {
          toMemberId: alice.member.id,
          amountPaise: 40_000,
          idempotencyKey: 'settle-part-1',
        },
        { cookie: bob.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(replay.status).toBe(200);
    expect((await replay.json()).settlement.id).toBe(partial.id);

    // Balances BEFORE confirmation are still 100_000 / -100_000
    const beforeConf = await (
      await settlementsGet(
        new Request(`http://localhost:3000/api/groups/${alice.group.id}/settlements`, {
          headers: { cookie: alice.cookie },
        }),
        { params: Promise.resolve({ groupId: alice.group.id }) },
      )
    ).json();
    expect(beforeConf.plan).toEqual([
      { fromMemberId: bob.member.id, toMemberId: alice.member.id, amountPaise: 100_000 },
    ]);

    // Alice confirms "I received" -> remaining debt drops to 60_000 (₹600)
    const conf1 = await confirmSettlementPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/settlements/${partial.id}/confirm`,
        'POST',
        { version: partial.version },
        { cookie: alice.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id, settlementId: partial.id }) },
    );
    expect(conf1.status).toBe(200);

    const afterPartial = await (
      await settlementsGet(
        new Request(`http://localhost:3000/api/groups/${alice.group.id}/settlements`, {
          headers: { cookie: bob.cookie },
        }),
        { params: Promise.resolve({ groupId: alice.group.id }) },
      )
    ).json();
    expect(afterPartial.plan).toEqual([
      { fromMemberId: bob.member.id, toMemberId: alice.member.id, amountPaise: 60_000 },
    ]);

    // Disputed payment (Case #25): Bob records 10_000, Alice disputes -> 0 balance effect, listed separately
    const sBad = (
      await (
        await settlementsPost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/settlements`,
            'POST',
            { toMemberId: alice.member.id, amountPaise: 10_000 },
            { cookie: bob.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id }) },
        )
      ).json()
    ).settlement;

    const dispRes = await disputeSettlementPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/settlements/${sBad.id}/dispute`,
        'POST',
        { version: sBad.version, reason: 'Payment never credited to my bank' },
        { cookie: alice.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id, settlementId: sBad.id }) },
    );
    expect(dispRes.status).toBe(200);
    expect((await dispRes.json()).settlement.status).toBe(SettlementStatus.DISPUTED);

    const afterDispute = await (
      await settlementsGet(
        new Request(`http://localhost:3000/api/groups/${alice.group.id}/settlements`, {
          headers: { cookie: alice.cookie },
        }),
        { params: Promise.resolve({ groupId: alice.group.id }) },
      )
    ).json();
    expect(afterDispute.plan).toEqual([
      { fromMemberId: bob.member.id, toMemberId: alice.member.id, amountPaise: 60_000 },
    ]);
    expect(afterDispute.disputedSettlements).toHaveLength(1);

    // Overpayment (Case #26): Bob owes 60_000 (600), pays & Alice confirms 80_000 (800) -> Bob has +20_000 credit, plan reverses!
    const over = (
      await (
        await settlementsPost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/settlements`,
            'POST',
            { toMemberId: alice.member.id, amountPaise: 80_000 },
            { cookie: bob.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id }) },
        )
      ).json()
    ).settlement;
    await confirmSettlementPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/settlements/${over.id}/confirm`,
        'POST',
        { version: over.version },
        { cookie: alice.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id, settlementId: over.id }) },
    );

    const afterOverpay = await (
      await settlementsGet(
        new Request(`http://localhost:3000/api/groups/${alice.group.id}/settlements`, {
          headers: { cookie: bob.cookie },
        }),
        { params: Promise.resolve({ groupId: alice.group.id }) },
      )
    ).json();
    const bobBal = afterOverpay.balances.find((b: { memberId: string }) => b.memberId === bob.member.id);
    expect(bobBal.netBalancePaise).toBe(20_000);
    expect(afterOverpay.plan).toEqual([
      { fromMemberId: alice.member.id, toMemberId: bob.member.id, amountPaise: 20_000 },
    ]);
  });

  it('enforces settlement authorization, cross-group isolation, CAS versioning, and input validation', async () => {
    const alice = await createUserAndGroup('Alice', 'a-auth5@example.com', 'Group A');
    const bob = await inviteMember(alice.group.id, alice.cookie, 'Bob', 'b-auth5@example.com');
    const carol = await inviteMember(alice.group.id, alice.cookie, 'Carol', 'c-auth5@example.com');
    const outsider = await createUserAndGroup('Eve', 'eve-auth5@example.com', 'Group B');

    // Cross-group member ID rejected (400) with 0 DB writes
    const crossMember = await settlementsPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/settlements`,
        'POST',
        { toMemberId: outsider.member.id, amountPaise: 10_000 },
        { cookie: bob.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(crossMember.status).toBe(400);
    expect(await prisma.settlement.count()).toBe(0);

    // Spoofing fromMemberId as another member rejected (403)
    const spoofFrom = await settlementsPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/settlements`,
        'POST',
        { fromMemberId: carol.member.id, toMemberId: alice.member.id, amountPaise: 10_000 },
        { cookie: bob.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(spoofFrom.status).toBe(403);

    // Invalid amounts rejected (400)
    for (const badAmount of [0, -100, 12.5]) {
      const bad = await settlementsPost(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${alice.group.id}/settlements`,
          'POST',
          { toMemberId: alice.member.id, amountPaise: badAmount },
          { cookie: bob.cookie },
        ),
        { params: Promise.resolve({ groupId: alice.group.id }) },
      );
      expect(bad.status).toBe(400);
    }

    // Valid settlement from Bob -> Alice
    const s = (
      await (
        await settlementsPost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/settlements`,
            'POST',
            { toMemberId: alice.member.id, amountPaise: 25_000 },
            { cookie: bob.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id }) },
        )
      ).json()
    ).settlement;

    // Payer (Bob) cannot confirm own payment (403); third member (Carol) cannot confirm or dispute (403)
    expect(
      (
        await confirmSettlementPost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/settlements/${s.id}/confirm`,
            'POST',
            { version: s.version },
            { cookie: bob.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id, settlementId: s.id }) },
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await confirmSettlementPost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/settlements/${s.id}/confirm`,
            'POST',
            { version: s.version },
            { cookie: carol.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id, settlementId: s.id }) },
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await disputeSettlementPost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/settlements/${s.id}/dispute`,
            'POST',
            { version: s.version, reason: 'Third party trying' },
            { cookie: carol.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id, settlementId: s.id }) },
        )
      ).status,
    ).toBe(403);

    // Outsider gets 403/404 across Phase 5 routes
    expect(
      [403, 404].includes(
        (
          await settlementsGet(
            new Request(`http://localhost:3000/api/groups/${alice.group.id}/settlements`, {
              headers: { cookie: outsider.cookie },
            }),
            { params: Promise.resolve({ groupId: alice.group.id }) },
          )
        ).status,
      ),
    ).toBe(true);
    expect(
      [403, 404].includes(
        (
          await confirmSettlementPost(
            makeJsonRequest(
              `http://localhost:3000/api/groups/${alice.group.id}/settlements/${s.id}/confirm`,
              'POST',
              { version: s.version },
              { cookie: outsider.cookie },
            ),
            { params: Promise.resolve({ groupId: alice.group.id, settlementId: s.id }) },
          )
        ).status,
      ),
    ).toBe(true);
    expect(
      [403, 404].includes(
        (
          await leaveGroupPost(
            makeJsonRequest(
              `http://localhost:3000/api/groups/${alice.group.id}/leave`,
              'POST',
              {},
              { cookie: outsider.cookie },
            ),
            { params: Promise.resolve({ groupId: alice.group.id }) },
          )
        ).status,
      ),
    ).toBe(true);

    // Parallel confirm with same version -> one 200, one 409
    const [c1, c2] = await Promise.all([
      confirmSettlementPost(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${alice.group.id}/settlements/${s.id}/confirm`,
          'POST',
          { version: s.version },
          { cookie: alice.cookie },
        ),
        { params: Promise.resolve({ groupId: alice.group.id, settlementId: s.id }) },
      ),
      confirmSettlementPost(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${alice.group.id}/settlements/${s.id}/confirm`,
          'POST',
          { version: s.version },
          { cookie: alice.cookie },
        ),
        { params: Promise.resolve({ groupId: alice.group.id, settlementId: s.id }) },
      ),
    ]);
    expect([c1.status, c2.status].sort()).toEqual([200, 409]);
  });

  it('Case #27: editing an accepted expense after a partial settlement recomputes exact remaining balance', async () => {
    const alice = await createUserAndGroup('Alice', 'a-c27@example.com', 'Recompute Group');
    const bob = await inviteMember(alice.group.id, alice.cookie, 'Bob', 'b-c27@example.com');

    // Expense 100_000 (Bob owes 50_000), Bob pays & Alice confirms 40_000 -> 10_000 left
    const exp = (
      await (
        await createExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/expenses`,
            'POST',
            {
              title: 'Dinner',
              totalAmountPaise: 100_000,
              payers: [{ memberId: alice.member.id, amountPaise: 100_000 }],
              split: { splitType: 'EQUAL', participantIds: [alice.member.id, bob.member.id] },
            },
            { cookie: alice.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id }) },
        )
      ).json()
    ).expense;
    const acc = (
      await (
        await acceptExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}/accept`,
            'POST',
            {},
            { cookie: bob.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
        )
      ).json()
    ).expense;

    const s = (
      await (
        await settlementsPost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/settlements`,
            'POST',
            { toMemberId: alice.member.id, amountPaise: 40_000 },
            { cookie: bob.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id }) },
        )
      ).json()
    ).settlement;
    await confirmSettlementPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/settlements/${s.id}/confirm`,
        'POST',
        { version: s.version },
        { cookie: alice.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id, settlementId: s.id }) },
    );

    // Edit accepted expense from 100_000 -> 120_000 and re-accept -> Bob's share 60_000 - 40_000 settled = 20_000 due!
    await editExpensePatch(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}`,
        'PATCH',
        {
          version: acc.version,
          title: 'Dinner + Drinks',
          totalAmountPaise: 120_000,
          payers: [{ memberId: alice.member.id, amountPaise: 120_000 }],
          split: { splitType: 'EQUAL', participantIds: [alice.member.id, bob.member.id] },
        },
        { cookie: alice.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
    );
    await acceptExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}/accept`,
        'POST',
        {},
        { cookie: bob.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
    );

    const summary = await (
      await settlementsGet(
        new Request(`http://localhost:3000/api/groups/${alice.group.id}/settlements`, {
          headers: { cookie: alice.cookie },
        }),
        { params: Promise.resolve({ groupId: alice.group.id }) },
      )
    ).json();
    expect(summary.plan).toEqual([
      { fromMemberId: bob.member.id, toMemberId: alice.member.id, amountPaise: 20_000 },
    ]);
  });

  it('Case #29: leaving with dues sets LEFT_WITH_DUES, preserves balance/plan, rejects new expenses after leftAt; leaving at 0 sets REMOVED', async () => {
    const alice = await createUserAndGroup('Alice', 'a-c29@example.com', 'Leave Group');
    const bob = await inviteMember(alice.group.id, alice.cookie, 'Bob', 'b-c29@example.com');
    const carol = await inviteMember(alice.group.id, alice.cookie, 'Carol', 'c-c29@example.com');
    const dave = await inviteMember(alice.group.id, alice.cookie, 'Dave', 'd-c29@example.com');

    // Expense between Alice, Bob, Dave (Carol has 0 balance)
    await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/expenses`,
        'POST',
        {
          title: 'Cab',
          totalAmountPaise: 30_000,
          payers: [{ memberId: alice.member.id, amountPaise: 30_000 }],
          split: {
            splitType: 'EQUAL',
            participantIds: [alice.member.id, bob.member.id, dave.member.id],
          },
        },
        { cookie: alice.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );

    // Add Eve (0 balance) to test self-leave at 0 -> REMOVED while keeping Carol ACTIVE for 3-active-member consent test
    const eve = await inviteMember(alice.group.id, alice.cookie, 'Eve', 'e-c29@example.com');
    const eveLeave = await leaveGroupPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/leave`,
        'POST',
        {},
        { cookie: eve.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(eveLeave.status).toBe(200);
    expect((await eveLeave.json()).member.status).toBe(MemberStatus.REMOVED);

    // Bob leaves with -10_000 dues -> LEFT_WITH_DUES (no hard block) + leftAt set
    const bobLeave = await leaveGroupPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/leave`,
        'POST',
        {},
        { cookie: bob.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(bobLeave.status).toBe(200);
    const bobLeaveBody = await bobLeave.json();
    expect(bobLeaveBody.member.status).toBe(MemberStatus.LEFT_WITH_DUES);
    expect(bobLeaveBody.member.leftAt).toBeTruthy();

    // Bob's balance stays visible in /balances and /settlements plan
    const summary = await (
      await settlementsGet(
        new Request(`http://localhost:3000/api/groups/${alice.group.id}/settlements`, {
          headers: { cookie: bob.cookie },
        }),
        { params: Promise.resolve({ groupId: alice.group.id }) },
      )
    ).json();
    expect(
      summary.balances.find((b: { memberId: string }) => b.memberId === bob.member.id)
        .netBalancePaise,
    ).toBe(-10_000);
    expect(
      summary.plan.some(
        (t: { fromMemberId: string; amountPaise: number }) =>
          t.fromMemberId === bob.member.id && t.amountPaise === 10_000,
      ),
    ).toBe(true);

    // New expense dated AFTER Bob's leftAt rejects Bob (400 MEMBER_NOT_IN_GROUP_AT_DATE)
    const futureDate = new Date(new Date(bobLeaveBody.member.leftAt).getTime() + 60_000).toISOString();
    const afterLeftExp = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/expenses`,
        'POST',
        {
          title: 'Lunch after Bob left',
          totalAmountPaise: 20_000,
          expenseDate: futureDate,
          payers: [{ memberId: alice.member.id, amountPaise: 20_000 }],
          split: { splitType: 'EQUAL', participantIds: [alice.member.id, bob.member.id] },
        },
        { cookie: alice.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(afterLeftExp.status).toBe(400);
    expect((await afterLeftExp.json()).error.code).toBe('MEMBER_NOT_IN_GROUP_AT_DATE');

    // Consent removal of Dave (who owes 10_000, with 3 active members Alice, Carol, Dave):
    // Carol approves -> sets Dave to LEFT_WITH_DUES instead of REMOVED
    const consentRes = await createConsentPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/consent-requests`,
        'POST',
        { actionType: 'REMOVE_MEMBER', targetMemberId: dave.member.id },
        { cookie: alice.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(consentRes.status).toBe(201);
    const consentReq = (await consentRes.json()).request;
    expect(consentReq.status).toBe('PENDING');

    const carolVote = await respondConsentPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/consent-requests/${consentReq.id}/respond`,
        'POST',
        { decision: 'APPROVE' },
        { cookie: carol.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id, requestId: consentReq.id }) },
    );
    expect(carolVote.status).toBe(200);
    expect((await carolVote.json()).request.status).toBe('APPROVED');

    const daveRow = await prisma.groupMember.findUniqueOrThrow({ where: { id: dave.member.id } });
    expect(daveRow.status).toBe(MemberStatus.LEFT_WITH_DUES);
    expect(daveRow.leftAt).toBeTruthy();
  });

  it('Case #23: enforces reminder authorization & 24h rate limit, and exports isolated group PDF', async () => {
    const alice = await createUserAndGroup('Alice', 'a-c23@example.com', 'Goa Escape');
    const bob = await inviteMember(alice.group.id, alice.cookie, 'Bob', 'b-c23@example.com');
    const other = await createUserAndGroup('Eve', 'eve-c23@example.com', 'Secret Other Group');

    // Secret expense in Group B must NEVER appear in Group A's PDF
    await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${other.group.id}/expenses`,
        'POST',
        {
          title: 'CONFIDENTIAL_OTHER_GROUP_SECRET',
          totalAmountPaise: 99_900,
          payers: [{ memberId: other.member.id, amountPaise: 99_900 }],
          split: { splitType: 'EQUAL', participantIds: [other.member.id] },
        },
        { cookie: other.cookie },
      ),
      { params: Promise.resolve({ groupId: other.group.id }) },
    );

    const exp = (
      await (
        await createExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/expenses`,
            'POST',
            {
              title: 'Beach Shack Lunch',
              totalAmountPaise: 120_000,
              payers: [{ memberId: alice.member.id, amountPaise: 120_000 }],
              split: { splitType: 'EQUAL', participantIds: [alice.member.id, bob.member.id] },
            },
            { cookie: alice.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id }) },
        )
      ).json()
    ).expense;

    await acceptExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}/accept`,
        'POST',
        {},
        { cookie: bob.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
    );

    // Partial confirmed settlement
    const s = (
      await (
        await settlementsPost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/settlements`,
            'POST',
            { toMemberId: alice.member.id, amountPaise: 20_000, paymentNote: 'UPI token' },
            { cookie: bob.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id }) },
        )
      ).json()
    ).settlement;
    await confirmSettlementPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/settlements/${s.id}/confirm`,
        'POST',
        { version: s.version },
        { cookie: alice.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id, settlementId: s.id }) },
    );

    // Debtor (Bob) cannot send reminder (403)
    const debtorRemind = await remindersPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/reminders`,
        'POST',
        { debtorMemberId: alice.member.id },
        { cookie: bob.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(debtorRemind.status).toBe(403);

    // Creditor (Alice) sends reminder -> 201 with copyable text & accepted expense; second within 24h -> 429
    const r1 = await remindersPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/reminders`,
        'POST',
        { debtorMemberId: bob.member.id },
        { cookie: alice.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(r1.status).toBe(201);
    const r1Body = await r1.json();
    expect(r1Body.amountPaise).toBe(40_000);
    expect(r1Body.copyableText).toContain('Beach Shack Lunch');
    expect(r1Body.acceptedExpenses).toHaveLength(1);

    const r2 = await remindersPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/reminders`,
        'POST',
        { debtorMemberId: bob.member.id },
        { cookie: alice.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(r2.status).toBe(429);

    // PDF export: 401 unauthenticated, 403 outsider, 200 valid PDF for group member
    const unauthPdf = await exportPdfGet(
      new Request(`http://localhost:3000/api/groups/${alice.group.id}/export`),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(unauthPdf.status).toBe(401);

    const outsiderPdf = await exportPdfGet(
      new Request(`http://localhost:3000/api/groups/${alice.group.id}/export`, {
        headers: { cookie: other.cookie },
      }),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(outsiderPdf.status).toBe(403);

    const okPdf = await exportPdfGet(
      new Request(`http://localhost:3000/api/groups/${alice.group.id}/export`, {
        headers: { cookie: alice.cookie },
      }),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(okPdf.status).toBe(200);
    expect(okPdf.headers.get('content-type')).toBe('application/pdf');
    expect(okPdf.headers.get('content-disposition')).toMatch(/^attachment; filename="splitease-goa-escape-/);

    const pdfBytes = Buffer.from(await okPdf.arrayBuffer());
    const rawPdf = pdfBytes.toString('latin1');
    expect(rawPdf.startsWith('%PDF-')).toBe(true);

    // Decode PDFKit TJ hex strings to inspect rendered text
    const decodedPdfText = Array.from(rawPdf.matchAll(/<([0-9a-fA-F]+)>/g))
      .map((m) => Buffer.from(m[1]!, 'hex').toString('latin1'))
      .join('');
    expect(decodedPdfText).toContain('Goa Escape');
    expect(decodedPdfText).toContain('Beach Shack Lunch');
    expect(decodedPdfText).toContain('does not process payments');
    expect(decodedPdfText).toContain('SETTLEMENT_CONFIRMED');
    expect(decodedPdfText).not.toContain('CONFIDENTIAL_OTHER_GROUP_SECRET');
    expect(rawPdf).not.toContain('CONFIDENTIAL_OTHER_GROUP_SECRET');
    expect(balancesGet).toBeTypeOf('function');
  });
});
