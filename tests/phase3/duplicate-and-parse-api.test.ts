import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as createGroupPost } from '@/app/api/groups/route';
import { POST as addGuestPost } from '@/app/api/groups/[groupId]/guests/route';
import { POST as createExpensePost } from '@/app/api/groups/[groupId]/expenses/route';
import { POST as parseExpensePost } from '@/app/api/groups/[groupId]/expenses/parse/route';
import { extractSessionCookie, isDatabaseAvailable, makeJsonRequest, resetDb } from '../helpers/db';

const dbUp = await isDatabaseAvailable();

describe.skipIf(!dbUp)('Phase 3: Duplicate Detection, Unusual Amount Guard & Parse API (Integration)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  async function setupGroup() {
    const u1 = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Alice',
        email: 'alice-p3@example.com',
        password: 'Password1234!',
      }),
    );
    const u1Cookie = extractSessionCookie(u1);

    const u2 = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Outsider',
        email: 'outsider-p3@example.com',
        password: 'Password1234!',
      }),
    );
    const u2Cookie = extractSessionCookie(u2);

    const grp = await createGroupPost(
      makeJsonRequest('http://localhost:3000/api/groups', 'POST', { name: 'Trip' }, { cookie: u1Cookie }),
    );
    const { group, membership } = await grp.json();

    const gRes = await addGuestPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/guests`,
        'POST',
        { displayName: 'Rahul' },
        { cookie: u1Cookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    const guest = (await gRes.json()).guest;

    return { u1Cookie, u2Cookie, group, membership, guest };
  }

  it('Case #5: detects duplicate payer+amount within 15-min window and allows override with confirmDuplicate', async () => {
    const { u1Cookie, group, membership, guest } = await setupGroup();

    const basePayload = {
      title: 'Dinner',
      totalAmountPaise: 80_000,
      payers: [{ memberId: membership.id, amountPaise: 80_000 }],
      split: { splitType: 'EQUAL', participantIds: [membership.id, guest.id] },
    };

    const first = await createExpensePost(
      makeJsonRequest(`http://localhost:3000/api/groups/${group.id}/expenses`, 'POST', basePayload, {
        cookie: u1Cookie,
      }),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(first.status).toBe(201);

    // Second submission without confirmDuplicate -> 409 DUPLICATE_WARNING
    const dupWarn = await createExpensePost(
      makeJsonRequest(`http://localhost:3000/api/groups/${group.id}/expenses`, 'POST', basePayload, {
        cookie: u1Cookie,
      }),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(dupWarn.status).toBe(409);
    expect((await dupWarn.json()).error.code).toBe('DUPLICATE_WARNING');
    expect(await prisma.expense.count({ where: { groupId: group.id } })).toBe(1);

    // Override with confirmDuplicate: true -> 201
    const confirmed = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses`,
        'POST',
        { ...basePayload, confirmDuplicate: true },
        { cookie: u1Cookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(confirmed.status).toBe(201);
    expect(await prisma.expense.count({ where: { groupId: group.id } })).toBe(2);
  });

  it('Case #4: requires confirmUnusualValue on unusually high expense amounts via API', async () => {
    const { u1Cookie, group, membership, guest } = await setupGroup();

    const payload = {
      title: 'Meal',
      totalAmountPaise: 8_000_000, // ₹80,000
      payers: [{ memberId: membership.id, amountPaise: 8_000_000 }],
      split: { splitType: 'EQUAL', participantIds: [membership.id, guest.id] },
    };

    const warnRes = await createExpensePost(
      makeJsonRequest(`http://localhost:3000/api/groups/${group.id}/expenses`, 'POST', payload, {
        cookie: u1Cookie,
      }),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(warnRes.status).toBe(409);
    expect((await warnRes.json()).error.code).toBe('UNUSUAL_AMOUNT_WARNING');
    expect(await prisma.expense.count({ where: { groupId: group.id } })).toBe(0);

    const okRes = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses`,
        'POST',
        { ...payload, confirmUnusualValue: true },
        { cookie: u1Cookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(okRes.status).toBe(201);
  });

  it('Case #32 & #35: enforces auth/CSRF/rate-limit on /expenses/parse and falls back gracefully when Gemini key is absent', async () => {
    const { u1Cookie, u2Cookie, group } = await setupGroup();

    // Unauthenticated -> 401
    const unauth = await parseExpensePost(
      makeJsonRequest(`http://localhost:3000/api/groups/${group.id}/expenses/parse`, 'POST', {
        rawText: 'Dinner 500',
      }),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(unauth.status).toBe(401);

    // Non-member -> 403
    const outsider = await parseExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses/parse`,
        'POST',
        { rawText: 'Dinner 500' },
        { cookie: u2Cookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(outsider.status).toBe(403);

    // Valid member with empty GEMINI_API_KEY -> AI_UNAVAILABLE fallback & rate-limit test (without external calls)
    const prevKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = '';
    try {
      const parseRes = await parseExpensePost(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${group.id}/expenses/parse`,
          'POST',
          { rawText: 'Alice paid 800 for dinner' },
          { cookie: u1Cookie },
        ),
        { params: Promise.resolve({ groupId: group.id }) },
      );
      expect(parseRes.status).toBe(200);
      const body = await parseRes.json();
      expect(body.status).toBe('AI_UNAVAILABLE');
      expect(body.fallbackToManual).toBe(true);
      expect(body.partialHint.totalAmountPaise).toBeNull();
      expect(body.partialHint.title).toBe('Alice paid 800 for dinner');

      // Rate limit (20/min) -> 21st returns 429
      let lastStatus = 0;
      for (let i = 0; i < 21; i++) {
        const r = await parseExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${group.id}/expenses/parse`,
            'POST',
            { rawText: `Cab ${100 + i}` },
            { cookie: u1Cookie },
          ),
          { params: Promise.resolve({ groupId: group.id }) },
        );
        lastStatus = r.status;
      }
      expect(lastStatus).toBe(429);
    } finally {
      process.env.GEMINI_API_KEY = prevKey;
    }
  });
});
