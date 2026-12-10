import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as createGroupPost } from '@/app/api/groups/route';
import { POST as addGuestPost } from '@/app/api/groups/[groupId]/guests/route';
import {
  GET as listExpensesGet,
  POST as createExpensePost,
} from '@/app/api/groups/[groupId]/expenses/route';
import { POST as createRefundPost } from '@/app/api/groups/[groupId]/refunds/route';
import { GET as balancesGet } from '@/app/api/groups/[groupId]/balances/route';
import { extractSessionCookie, isDatabaseAvailable, makeJsonRequest, resetDb } from '../helpers/db';

const dbUp = await isDatabaseAvailable();

describe.skipIf(!dbUp)('Phase 2: Expense, Refund & Balance Route Integration Security/Validation', () => {
  beforeEach(async () => {
    await resetDb();
  });

  async function setupTwoGroups() {
    const u1Reg = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'User One',
        email: 'u1-route@example.com',
        password: 'Password1234!',
      }),
    );
    const u1Cookie = extractSessionCookie(u1Reg);

    const u2Reg = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'User Two',
        email: 'u2-route@example.com',
        password: 'Password1234!',
      }),
    );
    const u2Cookie = extractSessionCookie(u2Reg);

    const g1Res = await createGroupPost(
      makeJsonRequest('http://localhost:3000/api/groups', 'POST', { name: 'Group One' }, { cookie: u1Cookie }),
    );
    const { group: g1, membership: m1 } = await g1Res.json();

    const guestRes = await addGuestPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${g1.id}/guests`,
        'POST',
        { displayName: 'G1 Guest' },
        { cookie: u1Cookie },
      ),
      { params: Promise.resolve({ groupId: g1.id }) },
    );
    const g1Guest = (await guestRes.json()).guest;

    const g2Res = await createGroupPost(
      makeJsonRequest('http://localhost:3000/api/groups', 'POST', { name: 'Group Two' }, { cookie: u2Cookie }),
    );
    const { group: g2, membership: m2 } = await g2Res.json();

    return { u1Cookie, u2Cookie, g1, m1, g1Guest, g2, m2 };
  }

  it('1. rejects payer or participant ID from another group on expense and refund endpoints with 0 DB writes', async () => {
    const { u1Cookie, u2Cookie, g1, m1, g1Guest, g2, m2 } = await setupTwoGroups();

    // Cross-group payer on expense
    const badPayerRes = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${g1.id}/expenses`,
        'POST',
        {
          title: 'Cross Group Payer',
          totalAmountPaise: 10_000,
          payers: [{ memberId: m2.id, amountPaise: 10_000 }],
          split: { splitType: 'EQUAL', participantIds: [m1.id] },
        },
        { cookie: u1Cookie },
      ),
      { params: Promise.resolve({ groupId: g1.id }) },
    );
    expect(badPayerRes.status).toBe(400);
    expect((await badPayerRes.json()).error.code).toBe('MEMBER_NOT_FOUND');

    // Cross-group participant on expense
    const badPartRes = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${g1.id}/expenses`,
        'POST',
        {
          title: 'Cross Group Participant',
          totalAmountPaise: 10_000,
          payers: [{ memberId: m1.id, amountPaise: 10_000 }],
          split: { splitType: 'EQUAL', participantIds: [m1.id, m2.id] },
        },
        { cookie: u1Cookie },
      ),
      { params: Promise.resolve({ groupId: g1.id }) },
    );
    expect(badPartRes.status).toBe(400);
    expect(await prisma.expense.count()).toBe(0);

    // Create valid expense in g1 and valid expense in g2 for refund checks
    const validG1ExpRes = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${g1.id}/expenses`,
        'POST',
        {
          title: 'Valid G1',
          totalAmountPaise: 20_000,
          payers: [{ memberId: m1.id, amountPaise: 20_000 }],
          split: { splitType: 'EQUAL', participantIds: [m1.id, g1Guest.id] },
        },
        { cookie: u1Cookie },
      ),
      { params: Promise.resolve({ groupId: g1.id }) },
    );
    const validG1Exp = (await validG1ExpRes.json()).expense;

    const validG2ExpRes = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${g2.id}/expenses`,
        'POST',
        {
          title: 'Valid G2',
          totalAmountPaise: 20_000,
          payers: [{ memberId: m2.id, amountPaise: 20_000 }],
          split: { splitType: 'EQUAL', participantIds: [m2.id] },
        },
        { cookie: u2Cookie },
      ),
      { params: Promise.resolve({ groupId: g2.id }) },
    );
    const validG2Exp = (await validG2ExpRes.json()).expense;

    const countBeforeRefundFailures = await prisma.expense.count();
    expect(countBeforeRefundFailures).toBe(2);

    // Refund targeting parentExpenseId from another group
    const crossParentRefund = await createRefundPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${g1.id}/refunds`,
        'POST',
        { parentExpenseId: validG2Exp.id, refundAmountPaise: 5_000 },
        { cookie: u1Cookie },
      ),
      { params: Promise.resolve({ groupId: g1.id }) },
    );
    expect(crossParentRefund.status).toBe(404);

    // Refund with customPayers/customSplits from another group
    const crossMemberRefund = await createRefundPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${g1.id}/refunds`,
        'POST',
        {
          parentExpenseId: validG1Exp.id,
          refundAmountPaise: 5_000,
          customPayers: [{ memberId: m2.id, amountPaise: 5_000 }],
          customSplits: [{ memberId: m2.id, amountPaise: 5_000 }],
        },
        { cookie: u1Cookie },
      ),
      { params: Promise.resolve({ groupId: g1.id }) },
    );
    expect(crossMemberRefund.status).toBe(400);
    expect(await prisma.expense.count()).toBe(countBeforeRefundFailures);
  });

  it('2. retry with the same idempotencyKey returns the existing expense and creates no duplicate row', async () => {
    const { u1Cookie, g1, m1, g1Guest } = await setupTwoGroups();
    const payload = {
      title: 'Hotel Deposit',
      totalAmountPaise: 50_000,
      payers: [{ memberId: m1.id, amountPaise: 50_000 }],
      split: { splitType: 'EQUAL', participantIds: [m1.id, g1Guest.id] },
      idempotencyKey: 'hotel-idem-xyz',
    };

    const first = await createExpensePost(
      makeJsonRequest(`http://localhost:3000/api/groups/${g1.id}/expenses`, 'POST', payload, {
        cookie: u1Cookie,
      }),
      { params: Promise.resolve({ groupId: g1.id }) },
    );
    expect(first.status).toBe(201);
    const firstBody = await first.json();

    const retry = await createExpensePost(
      makeJsonRequest(`http://localhost:3000/api/groups/${g1.id}/expenses`, 'POST', payload, {
        cookie: u1Cookie,
      }),
      { params: Promise.resolve({ groupId: g1.id }) },
    );
    expect(retry.status).toBe(200);
    const retryBody = await retry.json();
    expect(retryBody.deduplicated).toBe(true);
    expect(retryBody.expense.id).toBe(firstBody.expense.id);
    expect(await prisma.expense.count({ where: { groupId: g1.id } })).toBe(1);
  });

  it('3. unauthenticated gets 401 and non-member gets 403 on expense, refund, and balance routes', async () => {
    const { u2Cookie, g1, m1 } = await setupTwoGroups();
    const fakeParentId = '00000000-0000-4000-8000-000000000001';

    // Unauthenticated (401)
    expect(
      (
        await listExpensesGet(new Request(`http://localhost:3000/api/groups/${g1.id}/expenses`), {
          params: Promise.resolve({ groupId: g1.id }),
        })
      ).status,
    ).toBe(401);

    expect(
      (
        await createExpensePost(
          makeJsonRequest(`http://localhost:3000/api/groups/${g1.id}/expenses`, 'POST', {
            title: 'X',
            totalAmountPaise: 1000,
            payers: [{ memberId: m1.id, amountPaise: 1000 }],
            split: { splitType: 'EQUAL', participantIds: [m1.id] },
          }),
          { params: Promise.resolve({ groupId: g1.id }) },
        )
      ).status,
    ).toBe(401);

    expect(
      (
        await createRefundPost(
          makeJsonRequest(`http://localhost:3000/api/groups/${g1.id}/refunds`, 'POST', {
            parentExpenseId: fakeParentId,
            refundAmountPaise: 500,
          }),
          { params: Promise.resolve({ groupId: g1.id }) },
        )
      ).status,
    ).toBe(401);

    expect(
      (
        await balancesGet(new Request(`http://localhost:3000/api/groups/${g1.id}/balances`), {
          params: Promise.resolve({ groupId: g1.id }),
        })
      ).status,
    ).toBe(401);

    // Authenticated non-member u2 (403)
    expect(
      (
        await listExpensesGet(
          new Request(`http://localhost:3000/api/groups/${g1.id}/expenses`, {
            headers: { cookie: u2Cookie },
          }),
          { params: Promise.resolve({ groupId: g1.id }) },
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await createExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${g1.id}/expenses`,
            'POST',
            {
              title: 'X',
              totalAmountPaise: 1000,
              payers: [{ memberId: m1.id, amountPaise: 1000 }],
              split: { splitType: 'EQUAL', participantIds: [m1.id] },
            },
            { cookie: u2Cookie },
          ),
          { params: Promise.resolve({ groupId: g1.id }) },
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await createRefundPost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${g1.id}/refunds`,
            'POST',
            { parentExpenseId: fakeParentId, refundAmountPaise: 500 },
            { cookie: u2Cookie },
          ),
          { params: Promise.resolve({ groupId: g1.id }) },
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await balancesGet(
          new Request(`http://localhost:3000/api/groups/${g1.id}/balances`, {
            headers: { cookie: u2Cookie },
          }),
          { params: Promise.resolve({ groupId: g1.id }) },
        )
      ).status,
    ).toBe(403);
  });

  it('4. blocks cross-origin POST on expense route and enforces 429 rate limit on repeated writes', async () => {
    const { u1Cookie, g1, m1 } = await setupTwoGroups();

    const csrfRes = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${g1.id}/expenses`,
        'POST',
        {
          title: 'CSRF Expense',
          totalAmountPaise: 1000,
          payers: [{ memberId: m1.id, amountPaise: 1000 }],
          split: { splitType: 'EQUAL', participantIds: [m1.id] },
        },
        { cookie: u1Cookie, Origin: 'https://evil.example.com' },
      ),
      { params: Promise.resolve({ groupId: g1.id }) },
    );
    expect(csrfRes.status).toBe(403);

    // Rate limit on /api/groups/[groupId]/expenses is 30 writes / 60s per user
    let lastStatus = 0;
    let retryAfter: string | null = null;
    for (let i = 0; i < 31; i++) {
      const res = await createExpensePost(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${g1.id}/expenses`,
          'POST',
          {
            title: `Write ${i}`,
            totalAmountPaise: 1000,
            payers: [{ memberId: m1.id, amountPaise: 1000 }],
            split: { splitType: 'EQUAL', participantIds: [m1.id] },
          },
          { cookie: u1Cookie },
        ),
        { params: Promise.resolve({ groupId: g1.id }) },
      );
      lastStatus = res.status;
      retryAfter = res.headers.get('Retry-After');
    }
    expect(lastStatus).toBe(429);
    expect(retryAfter).toBeTruthy();
  });

  it('5. rejects a refund above the remaining refundable amount through the API', async () => {
    const { u1Cookie, g1, m1, g1Guest } = await setupTwoGroups();

    const expRes = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${g1.id}/expenses`,
        'POST',
        {
          title: 'Tickets',
          totalAmountPaise: 40_000,
          payers: [{ memberId: m1.id, amountPaise: 40_000 }],
          split: { splitType: 'EQUAL', participantIds: [m1.id, g1Guest.id] },
        },
        { cookie: u1Cookie },
      ),
      { params: Promise.resolve({ groupId: g1.id }) },
    );
    const parentId = (await expRes.json()).expense.id;

    // Refund 25,000 -> succeeds (remaining = 15,000)
    const r1 = await createRefundPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${g1.id}/refunds`,
        'POST',
        { parentExpenseId: parentId, refundAmountPaise: 25_000 },
        { cookie: u1Cookie },
      ),
      { params: Promise.resolve({ groupId: g1.id }) },
    );
    expect(r1.status).toBe(201);

    // Refund 20,000 (> 15,000 remaining) -> rejected 400
    const r2 = await createRefundPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${g1.id}/refunds`,
        'POST',
        { parentExpenseId: parentId, refundAmountPaise: 20_000 },
        { cookie: u1Cookie },
      ),
      { params: Promise.resolve({ groupId: g1.id }) },
    );
    expect(r2.status).toBe(400);
    expect((await r2.json()).error.code).toBe('REFUND_EXCEEDS_ORIGINAL');
    expect(await prisma.expense.count({ where: { groupId: g1.id } })).toBe(2);
  });

  it('6. rejects non-integer, zero, negative, NaN amounts and mismatched payer total', async () => {
    const { u1Cookie, g1, m1 } = await setupTwoGroups();

    const invalidAmounts: unknown[] = [100.5, 0, -500, null];
    for (const totalAmountPaise of invalidAmounts) {
      const res = await createExpensePost(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${g1.id}/expenses`,
          'POST',
          {
            title: 'Invalid Amt',
            totalAmountPaise,
            payers: [{ memberId: m1.id, amountPaise: 1000 }],
            split: { splitType: 'EQUAL', participantIds: [m1.id] },
          },
          { cookie: u1Cookie },
        ),
        { params: Promise.resolve({ groupId: g1.id }) },
      );
      expect(res.status).toBe(400);
    }

    // Literal NaN in raw JSON body
    const nanRawReq = new Request(`http://localhost:3000/api/groups/${g1.id}/expenses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:3000',
        cookie: u1Cookie,
      },
      body: `{"title":"NaN Amt","totalAmountPaise":NaN,"payers":[{"memberId":"${m1.id}","amountPaise":1000}],"split":{"splitType":"EQUAL","participantIds":["${m1.id}"]}}`,
    });
    const nanRes = await createExpensePost(nanRawReq, {
      params: Promise.resolve({ groupId: g1.id }),
    });
    expect(nanRes.status).toBe(400);

    // Payer sum mismatch
    const mismatchRes = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${g1.id}/expenses`,
        'POST',
        {
          title: 'Payer Mismatch',
          totalAmountPaise: 10_000,
          payers: [{ memberId: m1.id, amountPaise: 8_000 }],
          split: { splitType: 'EQUAL', participantIds: [m1.id] },
        },
        { cookie: u1Cookie },
      ),
      { params: Promise.resolve({ groupId: g1.id }) },
    );
    expect(mismatchRes.status).toBe(400);
    expect((await mismatchRes.json()).error.code).toBe('PAYER_SUM_MISMATCH');
    expect(await prisma.expense.count({ where: { groupId: g1.id } })).toBe(0);
  });
});
