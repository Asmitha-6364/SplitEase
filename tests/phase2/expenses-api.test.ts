import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as createGroupPost } from '@/app/api/groups/route';
import { POST as addGuestPost } from '@/app/api/groups/[groupId]/guests/route';
import { GET as listExpensesGet, POST as createExpensePost } from '@/app/api/groups/[groupId]/expenses/route';
import { POST as createRefundPost } from '@/app/api/groups/[groupId]/refunds/route';
import { GET as balancesGet } from '@/app/api/groups/[groupId]/balances/route';
import { extractSessionCookie, isDatabaseAvailable, makeJsonRequest, resetDb } from '../helpers/db';

const dbUp = await isDatabaseAvailable();

describe.skipIf(!dbUp)('Phase 2: Expenses, Refunds, Eligibility & Idempotency (Integration)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('creates expenses across split modes, applies linked refund, and computes zero-sum balances', async () => {
    const reg = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Alice',
        email: 'alice-p2@example.com',
        password: 'Password1234!',
      }),
    );
    const cookie = extractSessionCookie(reg);

    const grpRes = await createGroupPost(
      makeJsonRequest(
        'http://localhost:3000/api/groups',
        'POST',
        { name: 'Cab Pool' },
        { cookie },
      ),
    );
    const { group, membership: aliceMember } = await grpRes.json();

    const g1Res = await addGuestPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/guests`,
        'POST',
        { displayName: 'Bob' },
        { cookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    const bobMember = (await g1Res.json()).guest;

    const g2Res = await addGuestPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/guests`,
        'POST',
        { displayName: 'Carol' },
        { cookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    const carolMember = (await g2Res.json()).guest;

    // 1. Equal split ₹100 among 3 (10000 paise -> deterministic rounding) + idempotencyKey
    const exp1Payload = {
      title: 'Airport Cab',
      totalAmountPaise: 10_000,
      payers: [{ memberId: aliceMember.id, amountPaise: 10_000 }],
      split: {
        splitType: 'EQUAL',
        participantIds: [aliceMember.id, bobMember.id, carolMember.id],
      },
      idempotencyKey: 'cab-001',
    };

    const exp1Res = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses`,
        'POST',
        exp1Payload,
        { cookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(exp1Res.status).toBe(201);
    const { expense: exp1 } = await exp1Res.json();

    // Case #34 partial mitigation: duplicate idempotencyKey does not create a second expense
    const dupIdemRes = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses`,
        'POST',
        exp1Payload,
        { cookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(dupIdemRes.status).toBe(200);
    expect((await dupIdemRes.json()).deduplicated).toBe(true);

    // 2. Multi-payer + Exclusion (Alice 600, Bob 400, everyone except Carol) -> ₹1000
    const exp2Res = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses`,
        'POST',
        {
          title: 'Lunch',
          totalAmountPaise: 100_000,
          payers: [
            { memberId: aliceMember.id, amountPaise: 60_000 },
            { memberId: bobMember.id, amountPaise: 40_000 },
          ],
          split: {
            splitType: 'EXCLUSION',
            excludedMemberIds: [carolMember.id],
          },
        },
        { cookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(exp2Res.status).toBe(201);

    // 3. Linked Refund on Lunch: ₹200 refunded
    const exp2Id = (await exp2Res.json()).expense.id;
    const refRes = await createRefundPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/refunds`,
        'POST',
        {
          parentExpenseId: exp2Id,
          refundAmountPaise: 20_000,
        },
        { cookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(refRes.status).toBe(201);

    // Verify list expenses count = 3 (not 4)
    const listRes = await listExpensesGet(
      new Request(`http://localhost:3000/api/groups/${group.id}/expenses`, { headers: { cookie } }),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect((await listRes.json()).expenses).toHaveLength(3);

    // Verify balances sum to exactly 0
    const balRes = await balancesGet(
      new Request(`http://localhost:3000/api/groups/${group.id}/balances`, { headers: { cookie } }),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(balRes.status).toBe(200);
    const { balances } = await balRes.json();
    const sumNet = balances.reduce(
      (acc: number, b: { netBalancePaise: number }) => acc + b.netBalancePaise,
      0,
    );
    expect(sumNet).toBe(0);
    expect(exp1.id).toBeTruthy();
  });

  it('Case #28: rejects expenses dated before member.joinedAt or after member.leftAt', async () => {
    const reg = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Host',
        email: 'host-p2@example.com',
        password: 'Password1234!',
      }),
    );
    const cookie = extractSessionCookie(reg);

    const grpRes = await createGroupPost(
      makeJsonRequest('http://localhost:3000/api/groups', 'POST', { name: 'Flat' }, { cookie }),
    );
    const { group, membership: hostMember } = await grpRes.json();

    const guestRes = await addGuestPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/guests`,
        'POST',
        { displayName: 'NewFlatmate' },
        { cookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    const lateMember = (await guestRes.json()).guest;

    // Set host joinedAt earlier, lateMember joined Jan 10 and left Jan 20
    await prisma.groupMember.update({
      where: { id: hostMember.id },
      data: { joinedAt: new Date('2026-01-01T00:00:00Z') },
    });
    await prisma.groupMember.update({
      where: { id: lateMember.id },
      data: {
        joinedAt: new Date('2026-01-10T00:00:00Z'),
        leftAt: new Date('2026-01-20T00:00:00Z'),
      },
    });

    // Before joinedAt -> rejected
    const beforeRes = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses`,
        'POST',
        {
          title: 'Jan 5 Electricity',
          totalAmountPaise: 50_000,
          expenseDate: '2026-01-05T12:00:00.000Z',
          payers: [{ memberId: hostMember.id, amountPaise: 50_000 }],
          split: { splitType: 'EQUAL', participantIds: [hostMember.id, lateMember.id] },
        },
        { cookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(beforeRes.status).toBe(400);
    expect((await beforeRes.json()).error.code).toBe('MEMBER_NOT_IN_GROUP_AT_DATE');

    // After leftAt -> rejected
    const afterRes = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses`,
        'POST',
        {
          title: 'Jan 25 Water',
          totalAmountPaise: 50_000,
          expenseDate: '2026-01-25T12:00:00.000Z',
          payers: [{ memberId: hostMember.id, amountPaise: 50_000 }],
          split: { splitType: 'EQUAL', participantIds: [hostMember.id, lateMember.id] },
        },
        { cookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(afterRes.status).toBe(400);
    expect((await afterRes.json()).error.code).toBe('MEMBER_NOT_IN_GROUP_AT_DATE');

    // Within [joinedAt, leftAt] -> accepted
    const validRes = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses`,
        'POST',
        {
          title: 'Jan 15 Groceries',
          totalAmountPaise: 50_000,
          expenseDate: '2026-01-15T12:00:00.000Z',
          payers: [{ memberId: hostMember.id, amountPaise: 50_000 }],
          split: { splitType: 'EQUAL', participantIds: [hostMember.id, lateMember.id] },
        },
        { cookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(validRes.status).toBe(201);
  });
});
