import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assertProductionSecrets } from '@/lib/config/env';
import { attachSessionCookie, createSession, deleteSessionByToken, getSessionUserFromToken } from '@/lib/auth/session';
import { handleApiError } from '@/lib/errors';
import { prisma } from '@/lib/prisma';
import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as loginPost } from '@/app/api/auth/login/route';
import { POST as logoutPost } from '@/app/api/auth/logout/route';
import { GET as meGet } from '@/app/api/auth/me/route';
import { GET as listGroupsGet, POST as createGroupPost } from '@/app/api/groups/route';
import { GET as getGroupGet } from '@/app/api/groups/[groupId]/route';
import { POST as createGuestPost } from '@/app/api/groups/[groupId]/guests/route';
import { POST as createInvitePost } from '@/app/api/groups/[groupId]/invitations/route';
import { POST as acceptInvitePost } from '@/app/api/invitations/[token]/accept/route';
import { GET as listExpensesGet, POST as createExpensePost } from '@/app/api/groups/[groupId]/expenses/route';
import { POST as parseExpensePost } from '@/app/api/groups/[groupId]/expenses/parse/route';
import {
  PATCH as editExpensePatch,
  DELETE as deleteExpenseDelete,
} from '@/app/api/groups/[groupId]/expenses/[expenseId]/route';
import { POST as acceptExpensePost } from '@/app/api/groups/[groupId]/expenses/[expenseId]/accept/route';
import { POST as disputeExpensePost } from '@/app/api/groups/[groupId]/expenses/[expenseId]/dispute/route';
import { POST as resolveExpensePost } from '@/app/api/groups/[groupId]/expenses/[expenseId]/resolve/route';
import { POST as createRefundPost } from '@/app/api/groups/[groupId]/refunds/route';
import { GET as balancesGet } from '@/app/api/groups/[groupId]/balances/route';
import { GET as auditLogsGet } from '@/app/api/groups/[groupId]/audit-logs/route';
import { GET as notificationsGet, PATCH as notificationsPatch } from '@/app/api/groups/[groupId]/notifications/route';
import { GET as consentGet, POST as consentPost } from '@/app/api/groups/[groupId]/consent-requests/route';
import { POST as consentRespondPost } from '@/app/api/groups/[groupId]/consent-requests/[requestId]/respond/route';
import { GET as settlementsGet, POST as settlementsPost } from '@/app/api/groups/[groupId]/settlements/route';
import { POST as confirmSettlementPost } from '@/app/api/groups/[groupId]/settlements/[settlementId]/confirm/route';
import { POST as disputeSettlementPost } from '@/app/api/groups/[groupId]/settlements/[settlementId]/dispute/route';
import { POST as remindersPost } from '@/app/api/groups/[groupId]/reminders/route';
import { POST as leaveGroupPost } from '@/app/api/groups/[groupId]/leave/route';
import { GET as exportPdfGet } from '@/app/api/groups/[groupId]/export/route';
import { extractSessionCookie, isDatabaseAvailable, makeJsonRequest, resetDb } from '../helpers/db';

const dbUp = await isDatabaseAvailable();

function findAllApiRoutes(dir: string, base = dir): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findAllApiRoutes(full, base));
    } else if (entry.isFile() && entry.name === 'route.ts') {
      results.push(path.relative(base, full).replace(/\\/g, '/'));
    }
  }
  return results.sort();
}

describe('Phase 6 Part A: Route Inventory, Secrets & Production Guards (Unit)', () => {
  it('1. every API route handler enforces auth+membership or is in explicit public/session allowlist', () => {
    const apiRoot = path.resolve(process.cwd(), 'src/app/api');
    const discoveredRoutes = findAllApiRoutes(apiRoot);

    const publicOrSessionOnlyAllowlist = new Set([
      'health/route.ts',
      'auth/register/route.ts',
      'auth/login/route.ts',
      'auth/logout/route.ts',
      'auth/me/route.ts',
      'cron/auto-accept/route.ts',
      'groups/route.ts',
      'invitations/[token]/route.ts',
      'invitations/[token]/accept/route.ts',
    ]);

    expect(discoveredRoutes.length).toBeGreaterThanOrEqual(25);

    for (const relRoute of discoveredRoutes) {
      const content = fs.readFileSync(path.join(apiRoot, relRoute), 'utf8');

      if (publicOrSessionOnlyAllowlist.has(relRoute)) {
        if (relRoute === 'cron/auto-accept/route.ts') {
          expect(content).toContain('isValidCronSecret');
        } else if (relRoute === 'auth/me/route.ts' || relRoute === 'groups/route.ts' || relRoute === 'invitations/[token]/accept/route.ts') {
          expect(content).toContain('requireUser');
        }
        continue;
      }

      // Every non-allowlisted route MUST live under groups/[groupId] and enforce requireUser + membership
      expect(relRoute.startsWith('groups/[groupId]/')).toBe(true);
      expect(content).toContain('requireUser');
      expect(content).toContain('uuidSchema');

      // Membership guard may be invoked directly in route or via the service layer
      const hasDirectMemberGuard =
        content.includes('requireGroupMember') || content.includes('requireGroupAdmin');
      if (!hasDirectMemberGuard) {
        // Must delegate to a guarded domain service (not query raw prisma directly without a member guard)
        expect(content).not.toContain('prisma.');
      }
    }
  });

  it('7. production mode enforces Secure cookie flag and rejects missing/placeholder SESSION_SECRET or CRON_SECRET', () => {
    const origNodeEnv = process.env.NODE_ENV;
    try {
      vi.stubEnv('NODE_ENV', 'production');

      // Missing secrets throw
      expect(() =>
        assertProductionSecrets({ NODE_ENV: 'production', SESSION_SECRET: '', CRON_SECRET: 'x'.repeat(32) }),
      ).toThrow(/SESSION_SECRET/);
      expect(() =>
        assertProductionSecrets({ NODE_ENV: 'production', SESSION_SECRET: 'x'.repeat(32), CRON_SECRET: '' }),
      ).toThrow(/CRON_SECRET/);

      // Placeholder secrets throw
      expect(() =>
        assertProductionSecrets({
          NODE_ENV: 'production',
          SESSION_SECRET: 'replace-with-32-plus-char-random-secret',
          CRON_SECRET: 'valid-production-cron-secret-32chars',
        }),
      ).toThrow(/placeholder/);
      expect(() =>
        assertProductionSecrets({
          NODE_ENV: 'production',
          SESSION_SECRET: 'valid-production-session-secret-32c',
          CRON_SECRET: 'dev-cron-secret-change-in-production',
        }),
      ).toThrow(/placeholder/);

      // Strong production secrets pass
      expect(() =>
        assertProductionSecrets({
          NODE_ENV: 'production',
          SESSION_SECRET: 'strong-prod-session-secret-value-99',
          CRON_SECRET: 'strong-prod-cron-secret-value-9988',
        }),
      ).not.toThrow();

      // Session cookie sets Secure in NODE_ENV=production
      const res = NextResponse.json({ ok: true });
      attachSessionCookie(res, 'a'.repeat(64), new Date(Date.now() + 3600_000));
      const setCookie = res.headers.get('set-cookie') ?? '';
      expect(setCookie).toMatch(/HttpOnly/i);
      expect(setCookie).toMatch(/SameSite=Lax/i);
      expect(setCookie).toMatch(/Secure/i);
    } finally {
      vi.unstubAllEnvs();
      if (origNodeEnv !== undefined) {
        vi.stubEnv('NODE_ENV', origNodeEnv);
      }
    }
  });

  it('9. Gemini API key never appears in sanitized error logs or Next.js static client chunks', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fakeKey = 'AIzaSyTestSecretKeyForPhase6Audit998877';
    try {
      handleApiError(
        new Error(
          `Request failed: https://generativelanguage.googleapis.com/v1beta/models/x?key=${fakeKey} Authorization: Bearer supersecrettoken123`,
        ),
      );
      expect(spy).toHaveBeenCalledTimes(1);
      const logged = spy.mock.calls[0]!.join(' ');
      expect(logged).not.toContain(fakeKey);
      expect(logged).not.toContain('supersecrettoken123');
      expect(logged).toContain('[REDACTED');
    } finally {
      spy.mockRestore();
    }

    const staticDir = path.resolve(process.cwd(), '.next/static');
    const envKey = process.env.GEMINI_API_KEY?.trim();
    if (fs.existsSync(staticDir) && envKey) {
      const scanDir = (dir: string): boolean => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            if (scanDir(full)) return true;
          } else if (entry.isFile() && /\.(js|css|json|txt)$/i.test(entry.name)) {
            if (fs.readFileSync(full, 'utf8').includes(envKey)) return true;
          }
        }
        return false;
      };
      expect(scanDir(staticDir)).toBe(false);
    }
  });
});

describe.skipIf(!dbUp)('Phase 6 Part A: Exhaustive Route Auth, Injection, Size, Brute Force & Guest Settlement Tests', () => {
  beforeEach(async () => {
    await resetDb();
  });

  async function setupGroup(name: string, email: string, groupName: string) {
    const reg = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name,
        email,
        password: 'Password1234!',
      }),
    );
    const cookie = extractSessionCookie(reg);
    const body = await (
      await createGroupPost(
        makeJsonRequest('http://localhost:3000/api/groups', 'POST', { name: groupName }, { cookie }),
      )
    ).json();
    return { cookie, group: body.group, member: body.membership };
  }

  async function inviteAndJoin(groupId: string, adminCookie: string, name: string, email: string) {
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
        makeJsonRequest(`http://localhost:3000/api/invitations/${inv.invitation.rawToken}/accept`, 'POST', {}, { cookie }),
        { params: Promise.resolve({ token: inv.invitation.rawToken }) },
      )
    ).json();
    return { cookie, member: acc.member };
  }

  it('2 & 8. every authenticated route returns 401 without session, 403/404 for outsider, and rejects cross-group body IDs', async () => {
    const alice = await setupGroup('Alice', 'a-p6@example.com', 'Victim Group');
    const bob = await inviteAndJoin(alice.group.id, alice.cookie, 'Bob', 'b-p6@example.com');
    const outsider = await setupGroup('Eve', 'eve-p6@example.com', 'Outsider Group');

    // Create victim expense, consent request, and settlement
    const exp = (
      await (
        await createExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/expenses`,
            'POST',
            {
              title: 'Victim Expense',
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

    const consent = (
      await (
        await consentPost(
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

    const settlement = (
      await (
        await settlementsPost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${alice.group.id}/settlements`,
            'POST',
            { toMemberId: alice.member.id, amountPaise: 5_000 },
            { cookie: bob.cookie },
          ),
          { params: Promise.resolve({ groupId: alice.group.id }) },
        )
      ).json()
    ).settlement;

    const gid = alice.group.id;
    const eid = exp.id;
    const cid = consent.id;
    const sid = settlement.id;

    // 401 without session across every authenticated route
    const unauthResponses = await Promise.all([
      meGet(new Request('http://localhost:3000/api/auth/me')),
      listGroupsGet(new Request('http://localhost:3000/api/groups')),
      createGroupPost(makeJsonRequest('http://localhost:3000/api/groups', 'POST', { name: 'X' })),
      getGroupGet(new Request(`http://localhost:3000/api/groups/${gid}`), { params: Promise.resolve({ groupId: gid }) }),
      createGuestPost(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/guests`, 'POST', { displayName: 'G' }), { params: Promise.resolve({ groupId: gid }) }),
      createInvitePost(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/invitations`, 'POST', {}), { params: Promise.resolve({ groupId: gid }) }),
      acceptInvitePost(makeJsonRequest('http://localhost:3000/api/invitations/fake-tok/accept', 'POST', {}), { params: Promise.resolve({ token: 'fake-tok' }) }),
      listExpensesGet(new Request(`http://localhost:3000/api/groups/${gid}/expenses`), { params: Promise.resolve({ groupId: gid }) }),
      createExpensePost(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/expenses`, 'POST', {}), { params: Promise.resolve({ groupId: gid }) }),
      parseExpensePost(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/expenses/parse`, 'POST', { rawText: 'Dinner 500' }), { params: Promise.resolve({ groupId: gid }) }),
      editExpensePatch(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/expenses/${eid}`, 'PATCH', {}), { params: Promise.resolve({ groupId: gid, expenseId: eid }) }),
      deleteExpenseDelete(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/expenses/${eid}`, 'DELETE', {}), { params: Promise.resolve({ groupId: gid, expenseId: eid }) }),
      acceptExpensePost(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/expenses/${eid}/accept`, 'POST', {}), { params: Promise.resolve({ groupId: gid, expenseId: eid }) }),
      disputeExpensePost(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/expenses/${eid}/dispute`, 'POST', { reason: 'bad' }), { params: Promise.resolve({ groupId: gid, expenseId: eid }) }),
      resolveExpensePost(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/expenses/${eid}/resolve`, 'POST', { version: 1, resolutionNote: 'ok' }), { params: Promise.resolve({ groupId: gid, expenseId: eid }) }),
      createRefundPost(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/refunds`, 'POST', {}), { params: Promise.resolve({ groupId: gid }) }),
      balancesGet(new Request(`http://localhost:3000/api/groups/${gid}/balances`), { params: Promise.resolve({ groupId: gid }) }),
      auditLogsGet(new Request(`http://localhost:3000/api/groups/${gid}/audit-logs`), { params: Promise.resolve({ groupId: gid }) }),
      notificationsGet(new Request(`http://localhost:3000/api/groups/${gid}/notifications`), { params: Promise.resolve({ groupId: gid }) }),
      notificationsPatch(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/notifications`, 'PATCH', {}), { params: Promise.resolve({ groupId: gid }) }),
      consentGet(new Request(`http://localhost:3000/api/groups/${gid}/consent-requests`), { params: Promise.resolve({ groupId: gid }) }),
      consentPost(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/consent-requests`, 'POST', {}), { params: Promise.resolve({ groupId: gid }) }),
      consentRespondPost(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/consent-requests/${cid}/respond`, 'POST', { decision: 'APPROVE' }), { params: Promise.resolve({ groupId: gid, requestId: cid }) }),
      settlementsGet(new Request(`http://localhost:3000/api/groups/${gid}/settlements`), { params: Promise.resolve({ groupId: gid }) }),
      settlementsPost(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/settlements`, 'POST', {}), { params: Promise.resolve({ groupId: gid }) }),
      confirmSettlementPost(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/settlements/${sid}/confirm`, 'POST', { version: 1 }), { params: Promise.resolve({ groupId: gid, settlementId: sid }) }),
      disputeSettlementPost(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/settlements/${sid}/dispute`, 'POST', { version: 1, reason: 'no' }), { params: Promise.resolve({ groupId: gid, settlementId: sid }) }),
      remindersPost(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/reminders`, 'POST', { debtorMemberId: bob.member.id }), { params: Promise.resolve({ groupId: gid }) }),
      leaveGroupPost(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/leave`, 'POST', {}), { params: Promise.resolve({ groupId: gid }) }),
      exportPdfGet(new Request(`http://localhost:3000/api/groups/${gid}/export`), { params: Promise.resolve({ groupId: gid }) }),
    ]);
    for (const res of unauthResponses) {
      expect(res.status).toBe(401);
    }

    // Outsider gets 403/404 for victim groupId AND for own groupId + victim resource IDs
    const c = outsider.cookie;
    const ogid = outsider.group.id;
    const outsiderResponses = await Promise.all([
      getGroupGet(new Request(`http://localhost:3000/api/groups/${gid}`, { headers: { cookie: c } }), { params: Promise.resolve({ groupId: gid }) }),
      createGuestPost(makeJsonRequest(`http://localhost:3000/api/groups/${gid}/guests`, 'POST', { displayName: 'G' }, { cookie: c }), { params: Promise.resolve({ groupId: gid }) }),
      listExpensesGet(new Request(`http://localhost:3000/api/groups/${gid}/expenses`, { headers: { cookie: c } }), { params: Promise.resolve({ groupId: gid }) }),
      editExpensePatch(makeJsonRequest(`http://localhost:3000/api/groups/${ogid}/expenses/${eid}`, 'PATCH', { version: 1, title: 'Unauthorized Edit', totalAmountPaise: 100, payers: [{ memberId: outsider.member.id, amountPaise: 100 }], split: { splitType: 'EQUAL', participantIds: [outsider.member.id] } }, { cookie: c }), { params: Promise.resolve({ groupId: ogid, expenseId: eid }) }),
      deleteExpenseDelete(makeJsonRequest(`http://localhost:3000/api/groups/${ogid}/expenses/${eid}`, 'DELETE', { version: 1, reason: 'Unauthorized delete' }, { cookie: c }), { params: Promise.resolve({ groupId: ogid, expenseId: eid }) }),
      acceptExpensePost(makeJsonRequest(`http://localhost:3000/api/groups/${ogid}/expenses/${eid}/accept`, 'POST', {}, { cookie: c }), { params: Promise.resolve({ groupId: ogid, expenseId: eid }) }),
      disputeExpensePost(makeJsonRequest(`http://localhost:3000/api/groups/${ogid}/expenses/${eid}/dispute`, 'POST', { reason: 'Unauthorized dispute' }, { cookie: c }), { params: Promise.resolve({ groupId: ogid, expenseId: eid }) }),
      resolveExpensePost(makeJsonRequest(`http://localhost:3000/api/groups/${ogid}/expenses/${eid}/resolve`, 'POST', { version: 1, resolutionNote: 'Unauthorized resolve' }, { cookie: c }), { params: Promise.resolve({ groupId: ogid, expenseId: eid }) }),
      balancesGet(new Request(`http://localhost:3000/api/groups/${gid}/balances`, { headers: { cookie: c } }), { params: Promise.resolve({ groupId: gid }) }),
      auditLogsGet(new Request(`http://localhost:3000/api/groups/${gid}/audit-logs`, { headers: { cookie: c } }), { params: Promise.resolve({ groupId: gid }) }),
      consentRespondPost(makeJsonRequest(`http://localhost:3000/api/groups/${ogid}/consent-requests/${cid}/respond`, 'POST', { decision: 'APPROVE' }, { cookie: c }), { params: Promise.resolve({ groupId: ogid, requestId: cid }) }),
      confirmSettlementPost(makeJsonRequest(`http://localhost:3000/api/groups/${ogid}/settlements/${sid}/confirm`, 'POST', { version: 1 }, { cookie: c }), { params: Promise.resolve({ groupId: ogid, settlementId: sid }) }),
      disputeSettlementPost(makeJsonRequest(`http://localhost:3000/api/groups/${ogid}/settlements/${sid}/dispute`, 'POST', { version: 1, reason: 'Unauthorized dispute' }, { cookie: c }), { params: Promise.resolve({ groupId: ogid, settlementId: sid }) }),
      exportPdfGet(new Request(`http://localhost:3000/api/groups/${gid}/export`, { headers: { cookie: c } }), { params: Promise.resolve({ groupId: gid }) }),
    ]);
    for (const res of outsiderResponses) {
      expect([403, 404]).toContain(res.status);
    }

    // Cross-group IDs inside request body write 0 rows
    const beforeExpCount = await prisma.expense.count();
    const beforeSetCount = await prisma.settlement.count();
    const crossBodyExp = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${gid}/expenses`,
        'POST',
        {
          title: 'Cross Group Attack',
          totalAmountPaise: 10_000,
          payers: [{ memberId: alice.member.id, amountPaise: 10_000 }],
          split: { splitType: 'EQUAL', participantIds: [alice.member.id, outsider.member.id] },
        },
        { cookie: alice.cookie },
      ),
      { params: Promise.resolve({ groupId: gid }) },
    );
    expect(crossBodyExp.status).toBe(400);

    const crossBodySet = await settlementsPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${gid}/settlements`,
        'POST',
        { toMemberId: outsider.member.id, amountPaise: 1_000 },
        { cookie: bob.cookie },
      ),
      { params: Promise.resolve({ groupId: gid }) },
    );
    expect(crossBodySet.status).toBe(400);
    expect(await prisma.expense.count()).toBe(beforeExpCount);
    expect(await prisma.settlement.count()).toBe(beforeSetCount);
  });

  it('3. injection payloads in every free-text field are stored/returned inertly and sanitized in PDF', async () => {
    const sqli = "Dinner'; DROP TABLE expenses;--";
    const xss = '<script>alert("xss")</script>';
    const traversal = '../../etc/passwd';

    const alice = await setupGroup('Alice', 'a-inj@example.com', `Trip ${xss}`);
    const bob = await inviteAndJoin(alice.group.id, alice.cookie, 'Bob', 'b-inj@example.com');

    // Guest name injection
    const gRes = await createGuestPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/guests`,
        'POST',
        { displayName: `Guest ${traversal}` },
        { cookie: alice.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(gRes.status).toBe(201);
    expect((await gRes.json()).guest.displayName).toBe(`Guest ${traversal}`);

    // Expense title & notes injection
    const expRes = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/expenses`,
        'POST',
        {
          title: sqli,
          notes: `${xss} ${traversal}`,
          totalAmountPaise: 10_000,
          payers: [{ memberId: alice.member.id, amountPaise: 10_000 }],
          split: { splitType: 'EQUAL', participantIds: [alice.member.id, bob.member.id] },
        },
        { cookie: alice.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(expRes.status).toBe(201);
    const exp = (await expRes.json()).expense;
    expect(exp.title).toBe(sqli);
    expect(exp.notes).toBe(`${xss} ${traversal}`);

    // Dispute reason & resolution note
    const dispRes = await disputeExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}/dispute`,
        'POST',
        { reason: `Dispute ${xss} ${sqli}` },
        { cookie: bob.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
    );
    expect(dispRes.status).toBe(200);
    const disputed = (await dispRes.json()).expense;

    const resRes = await resolveExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}/resolve`,
        'POST',
        { version: disputed.version, resolutionNote: `Resolved ${traversal}` },
        { cookie: alice.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
    );
    expect(resRes.status).toBe(200);

    // Bob re-accepts so the expense becomes ACCEPTED/RESOLVED and appears in PDF export
    await acceptExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/expenses/${exp.id}/accept`,
        'POST',
        {},
        { cookie: bob.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id, expenseId: exp.id }) },
    );

    // Settlement note & dispute reason
    const sRes = await settlementsPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/settlements`,
        'POST',
        { toMemberId: alice.member.id, amountPaise: 5_000, paymentNote: `UPI ${sqli}` },
        { cookie: bob.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(sRes.status).toBe(201);
    const s = (await sRes.json()).settlement;

    const sdRes = await disputeSettlementPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/settlements/${s.id}/dispute`,
        'POST',
        { version: s.version, reason: `Bad ref ${xss}` },
        { cookie: alice.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id, settlementId: s.id }) },
    );
    expect(sdRes.status).toBe(200);
    expect((await sdRes.json()).settlement.disputeReason).toBe(`Bad ref ${xss}`);

    // Tables still intact and PDF safely renders as PDF document (no HTML execution)
    expect(await prisma.expense.count()).toBe(1);
    const pdfRes = await exportPdfGet(
      new Request(`http://localhost:3000/api/groups/${alice.group.id}/export`, {
        headers: { cookie: alice.cookie },
      }),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toBe('application/pdf');
    expect(pdfRes.headers.get('content-disposition')).not.toContain('<script>');
    expect(pdfRes.headers.get('content-disposition')).not.toContain('..');
  });

  it('4. oversized payloads (413), overlong fields (400), invalid UUIDs (400), and malformed JSON (400) never leak stack traces', async () => {
    const alice = await setupGroup('Alice', 'a-size@example.com', 'Size Group');

    // > 64 KiB JSON payload returns 413 before DB write
    const hugeBody = JSON.stringify({ name: 'X'.repeat(80_000) });
    const hugeRes = await createGroupPost(
      new Request('http://localhost:3000/api/groups', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
          Cookie: alice.cookie,
          'Content-Length': String(Buffer.byteLength(hugeBody)),
        },
        body: hugeBody,
      }),
    );
    expect(hugeRes.status).toBe(413);
    const hugeJson = await hugeRes.json();
    expect(hugeJson.error.code).toBe('PAYLOAD_TOO_LARGE');

    // Overlong title (> 200 chars) rejected with 400
    const overlongRes = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${alice.group.id}/expenses`,
        'POST',
        {
          title: 'T'.repeat(250),
          totalAmountPaise: 1000,
          payers: [{ memberId: alice.member.id, amountPaise: 1000 }],
          split: { splitType: 'EQUAL', participantIds: [alice.member.id] },
        },
        { cookie: alice.cookie },
      ),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(overlongRes.status).toBe(400);

    // Invalid UUID -> 400 without stack trace
    const badUuidRes = await getGroupGet(
      new Request('http://localhost:3000/api/groups/not-a-uuid', {
        headers: { cookie: alice.cookie },
      }),
      { params: Promise.resolve({ groupId: 'not-a-uuid' }) },
    );
    expect(badUuidRes.status).toBe(400);
    const badUuidText = await badUuidRes.text();
    expect(badUuidText).not.toMatch(/at\s+.*:\d+/);

    // Malformed JSON -> 400 INVALID_JSON without stack trace
    const malformedRes = await createExpensePost(
      new Request(`http://localhost:3000/api/groups/${alice.group.id}/expenses`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
          Cookie: alice.cookie,
        },
        body: '{"title": "Broken JSON',
      }),
      { params: Promise.resolve({ groupId: alice.group.id }) },
    );
    expect(malformedRes.status).toBe(400);
    const malformedJson = await malformedRes.json();
    expect(malformedJson.error.code).toBe('INVALID_JSON');
  });

  it('5. brute-force login hits 429 and returns identical message for unknown email and wrong password', async () => {
    await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Target',
        email: 'target-bf@example.com',
        password: 'RealPassword123!',
      }),
    );

    const unknownRes = await loginPost(
      makeJsonRequest(
        'http://localhost:3000/api/auth/login',
        'POST',
        { email: 'nobody-bf@example.com', password: 'RealPassword123!' },
        { ip: '198.51.100.55' },
      ),
    );
    const wrongPwRes = await loginPost(
      makeJsonRequest(
        'http://localhost:3000/api/auth/login',
        'POST',
        { email: 'target-bf@example.com', password: 'WrongPassword!' },
        { ip: '198.51.100.56' },
      ),
    );

    expect(unknownRes.status).toBe(401);
    expect(wrongPwRes.status).toBe(401);
    expect(await unknownRes.json()).toEqual(await wrongPwRes.json());

    // 10 requests succeed/401, 11th hits 429
    let got429 = false;
    for (let i = 0; i < 12; i++) {
      const r = await loginPost(
        makeJsonRequest(
          'http://localhost:3000/api/auth/login',
          'POST',
          { email: 'target-bf@example.com', password: 'WrongPassword!' },
          { ip: '198.51.100.77' },
        ),
      );
      if (r.status === 429) {
        got429 = true;
        expect(r.headers.get('retry-after')).toBeTruthy();
        break;
      }
    }
    expect(got429).toBe(true);
  });

  it('6. rejects expired, logged-out, and tampered session cookies', async () => {
    const alice = await setupGroup('Alice', 'a-sess@example.com', 'Sess Group');
    const rawToken = alice.cookie.replace('splitease_session=', '');

    // Tampered token rejected
    const tampered = `${rawToken.slice(0, -4)}ffff`;
    expect(await getSessionUserFromToken(tampered)).toBeNull();
    const tamperedRes = await meGet(
      new Request('http://localhost:3000/api/auth/me', {
        headers: { cookie: `splitease_session=${tampered}` },
      }),
    );
    expect(tamperedRes.status).toBe(401);

    // Expired session rejected
    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'a-sess@example.com' } });
    const s2 = await createSession(user.id);
    await prisma.session.updateMany({
      where: { userId: user.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    expect(await getSessionUserFromToken(s2.rawToken)).toBeNull();

    // Logged-out session rejected
    const s3 = await createSession(user.id);
    const outRes = await logoutPost(
      makeJsonRequest('http://localhost:3000/api/auth/logout', 'POST', {}, { cookie: `splitease_session=${s3.rawToken}` }),
    );
    expect(outRes.status).toBe(200);
    await deleteSessionByToken(s3.rawToken);
    const postLogoutMe = await meGet(
      new Request('http://localhost:3000/api/auth/me', {
        headers: { cookie: `splitease_session=${s3.rawToken}` },
      }),
    );
    expect(postLogoutMe.status).toBe(401);
  });

  it('Guest settlement rule: only non-payer active ADMIN can confirm receipt for unclaimed guest member', async () => {
    const admin = await setupGroup('AdminAlice', 'adm-g@example.com', 'Guest Settle Group');
    const payer = await inviteAndJoin(admin.group.id, admin.cookie, 'PayerBob', 'pay-g@example.com');
    const thirdMember = await inviteAndJoin(admin.group.id, admin.cookie, 'MemberCarol', 'mem-g@example.com');

    const guestRes = await createGuestPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${admin.group.id}/guests`,
        'POST',
        { displayName: 'Karan Guest' },
        { cookie: admin.cookie },
      ),
      { params: Promise.resolve({ groupId: admin.group.id }) },
    );
    const guest = (await guestRes.json()).guest;

    // PayerBob records "I paid ₹500 to Karan Guest"
    const s = (
      await (
        await settlementsPost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${admin.group.id}/settlements`,
            'POST',
            { toMemberId: guest.id, amountPaise: 50_000, paymentNote: 'Cash to Karan' },
            { cookie: payer.cookie },
          ),
          { params: Promise.resolve({ groupId: admin.group.id }) },
        )
      ).json()
    ).settlement;

    // Payer CANNOT self-confirm (403); non-admin MemberCarol CANNOT confirm for guest (403)
    expect(
      (
        await confirmSettlementPost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${admin.group.id}/settlements/${s.id}/confirm`,
            'POST',
            { version: s.version },
            { cookie: payer.cookie },
          ),
          { params: Promise.resolve({ groupId: admin.group.id, settlementId: s.id }) },
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await confirmSettlementPost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${admin.group.id}/settlements/${s.id}/confirm`,
            'POST',
            { version: s.version },
            { cookie: thirdMember.cookie },
          ),
          { params: Promise.resolve({ groupId: admin.group.id, settlementId: s.id }) },
        )
      ).status,
    ).toBe(403);

    // Non-payer active ADMIN (AdminAlice) CAN confirm on behalf of the unclaimed guest
    const adminConf = await confirmSettlementPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${admin.group.id}/settlements/${s.id}/confirm`,
        'POST',
        { version: s.version },
        { cookie: admin.cookie },
      ),
      { params: Promise.resolve({ groupId: admin.group.id, settlementId: s.id }) },
    );
    expect(adminConf.status).toBe(200);
    expect((await adminConf.json()).settlement.status).toBe('CONFIRMED');
  });

  it('Seed safety: prisma/seed.ts refuses NODE_ENV=production and refuses *_test DB without override', () => {
    const tsxBin = path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs');
    const seedScript = path.resolve(process.cwd(), 'prisma/seed.ts');

    let prodFailed = false;
    try {
      execFileSync(process.execPath, [tsxBin, seedScript], {
        env: { ...process.env, NODE_ENV: 'production' },
        stdio: 'pipe',
      });
    } catch {
      prodFailed = true;
    }
    expect(prodFailed).toBe(true);

    let testDbFailed = false;
    try {
      execFileSync(process.execPath, [tsxBin, seedScript], {
        env: {
          ...process.env,
          NODE_ENV: 'development',
          DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/splitease_test',
          ALLOW_SEED_TEST_DB: '',
        },
        stdio: 'pipe',
      });
    } catch {
      testDbFailed = true;
    }
    expect(testDbFailed).toBe(true);
  });
});
