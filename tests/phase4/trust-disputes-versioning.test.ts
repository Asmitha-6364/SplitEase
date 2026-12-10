import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as createGroupPost } from '@/app/api/groups/route';
import { POST as createInvitePost } from '@/app/api/groups/[groupId]/invitations/route';
import { POST as acceptInvitePost } from '@/app/api/invitations/[token]/accept/route';
import {
  GET as listExpensesGet,
  POST as createExpensePost,
} from '@/app/api/groups/[groupId]/expenses/route';
import {
  PATCH as editExpensePatch,
  DELETE as deleteExpenseDelete,
} from '@/app/api/groups/[groupId]/expenses/[expenseId]/route';
import { POST as acceptExpensePost } from '@/app/api/groups/[groupId]/expenses/[expenseId]/accept/route';
import { POST as disputeExpensePost } from '@/app/api/groups/[groupId]/expenses/[expenseId]/dispute/route';
import { POST as resolveExpensePost } from '@/app/api/groups/[groupId]/expenses/[expenseId]/resolve/route';
import { GET as balancesGet } from '@/app/api/groups/[groupId]/balances/route';
import { GET as notificationsGet } from '@/app/api/groups/[groupId]/notifications/route';
import { GET as auditLogsGet } from '@/app/api/groups/[groupId]/audit-logs/route';
import { POST as cronAutoAcceptPost } from '@/app/api/cron/auto-accept/route';
import { extractSessionCookie, isDatabaseAvailable, makeJsonRequest, resetDb } from '../helpers/db';

const dbUp = await isDatabaseAvailable();

describe.skipIf(!dbUp)('Phase 4: Trust, Disputes, Auto-Accept, Soft-Delete & Versioning (Cases #15-#19, #21, #33)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  async function setupTwoUserGroup() {
    const aReg = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Alice',
        email: 'alice-p4@example.com',
        password: 'Password1234!',
      }),
    );
    const aliceCookie = extractSessionCookie(aReg);

    const bReg = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Bob',
        email: 'bob-p4@example.com',
        password: 'Password1234!',
      }),
    );
    const bobCookie = extractSessionCookie(bReg);

    const grpRes = await createGroupPost(
      makeJsonRequest('http://localhost:3000/api/groups', 'POST', { name: 'Trust Group' }, { cookie: aliceCookie }),
    );
    const { group, membership: aliceMember } = await grpRes.json();

    const invRes = await createInvitePost(
      makeJsonRequest(`http://localhost:3000/api/groups/${group.id}/invitations`, 'POST', {}, { cookie: aliceCookie }),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    const { invitation } = await invRes.json();

    const accRes = await acceptInvitePost(
      makeJsonRequest(
        `http://localhost:3000/api/invitations/${invitation.rawToken}/accept`,
        'POST',
        {},
        { cookie: bobCookie },
      ),
      { params: Promise.resolve({ token: invitation.rawToken }) },
    );
    const { member: bobMember } = await accRes.json();

    return { aliceCookie, bobCookie, group, aliceMember, bobMember };
  }

  it('Cases #15, #16, #18, #21: full dispute, resolve, re-approval, edit-after-acceptance, and proof note flow', async () => {
    const { aliceCookie, bobCookie, group, aliceMember, bobMember } = await setupTwoUserGroup();

    // Create PENDING expense with proof note
    const expRes = await createExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses`,
        'POST',
        {
          title: 'Dinner',
          notes: 'UPI Ref #998877',
          totalAmountPaise: 100_000,
          payers: [{ memberId: aliceMember.id, amountPaise: 100_000 }],
          split: { splitType: 'EQUAL', participantIds: [aliceMember.id, bobMember.id] },
        },
        { cookie: aliceCookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(expRes.status).toBe(201);
    const { expense } = await expRes.json();
    expect(expense.status).toBe('PENDING');
    expect(expense.notes).toBe('UPI Ref #998877');

    // Bob received notification
    const bobNotifs = await notificationsGet(
      new Request(`http://localhost:3000/api/groups/${group.id}/notifications`, {
        headers: { cookie: bobCookie },
      }),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect((await bobNotifs.json()).notifications.length).toBeGreaterThanOrEqual(1);

    // Bob disputes (#16) -> excluded from active balances
    const dispRes = await disputeExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses/${expense.id}/dispute`,
        'POST',
        { reason: 'I was not at dinner' },
        { cookie: bobCookie },
      ),
      { params: Promise.resolve({ groupId: group.id, expenseId: expense.id }) },
    );
    expect(dispRes.status).toBe(200);
    const disputed = (await dispRes.json()).expense;
    expect(disputed.status).toBe('DISPUTED');

    const balDuringDispute = await (
      await balancesGet(
        new Request(`http://localhost:3000/api/groups/${group.id}/balances`, {
          headers: { cookie: aliceCookie },
        }),
        { params: Promise.resolve({ groupId: group.id }) },
      )
    ).json();
    expect(balDuringDispute.balances.every((b: { netBalancePaise: number }) => b.netBalancePaise === 0)).toBe(true);

    // Alice resolves dispute -> stays DISPUTED and STILL excluded from balances until disputer accepts
    const resRes = await resolveExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses/${expense.id}/resolve`,
        'POST',
        { version: disputed.version, resolutionNote: 'Confirmed with bill copy' },
        { cookie: aliceCookie },
      ),
      { params: Promise.resolve({ groupId: group.id, expenseId: expense.id }) },
    );
    expect(resRes.status).toBe(200);
    const afterResolve = (await resRes.json()).expense;
    expect(afterResolve.status).toBe('DISPUTED');
    expect(afterResolve.notes).toContain('Confirmed with bill copy');

    const balAfterResolveBeforeDisputerAccept = await (
      await balancesGet(
        new Request(`http://localhost:3000/api/groups/${group.id}/balances`, {
          headers: { cookie: aliceCookie },
        }),
        { params: Promise.resolve({ groupId: group.id }) },
      )
    ).json();
    expect(
      balAfterResolveBeforeDisputerAccept.balances.every(
        (b: { netBalancePaise: number }) => b.netBalancePaise === 0,
      ),
    ).toBe(true);

    // Creator editing a DISPUTED expense also cannot turn it into a balance-counting status
    const editDisputedRes = await editExpensePatch(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses/${expense.id}`,
        'PATCH',
        {
          version: afterResolve.version,
          title: 'Dinner Adjusted',
          notes: afterResolve.notes ?? undefined,
          totalAmountPaise: 90_000,
          payers: [{ memberId: aliceMember.id, amountPaise: 90_000 }],
          split: { splitType: 'EQUAL', participantIds: [aliceMember.id, bobMember.id] },
        },
        { cookie: aliceCookie },
      ),
      { params: Promise.resolve({ groupId: group.id, expenseId: expense.id }) },
    );
    expect(editDisputedRes.status).toBe(200);
    const editedDisputed = (await editDisputedRes.json()).expense;
    expect(editedDisputed.status).toBe('DISPUTED');

    // Disputer Bob re-accepts -> now transitions to RESOLVED and counts in balances
    const accRes = await acceptExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses/${expense.id}/accept`,
        'POST',
        {},
        { cookie: bobCookie },
      ),
      { params: Promise.resolve({ groupId: group.id, expenseId: expense.id }) },
    );
    expect(accRes.status).toBe(200);
    const resolvedFinal = (await accRes.json()).expense;
    expect(resolvedFinal.status).toBe('RESOLVED');

    const balAfterDisputerAccept = await (
      await balancesGet(
        new Request(`http://localhost:3000/api/groups/${group.id}/balances`, {
          headers: { cookie: aliceCookie },
        }),
        { params: Promise.resolve({ groupId: group.id }) },
      )
    ).json();
    const aliceBal = balAfterDisputerAccept.balances.find(
      (b: { memberId: string }) => b.memberId === aliceMember.id,
    );
    expect(aliceBal.netBalancePaise).toBe(45_000);

    // Case #18: Edit after acceptance/resolution resets status back to PENDING; becomes RESOLVED only after all re-accept
    const editRes = await editExpensePatch(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses/${expense.id}`,
        'PATCH',
        {
          version: resolvedFinal.version,
          title: 'Dinner Updated',
          notes: 'UPI Ref #998877 (corrected)',
          totalAmountPaise: 80_000,
          payers: [{ memberId: aliceMember.id, amountPaise: 80_000 }],
          split: { splitType: 'EQUAL', participantIds: [aliceMember.id, bobMember.id] },
        },
        { cookie: aliceCookie },
      ),
      { params: Promise.resolve({ groupId: group.id, expenseId: expense.id }) },
    );
    expect(editRes.status).toBe(200);
    const edited = (await editRes.json()).expense;
    expect(edited.status).toBe('PENDING');
    expect(edited.version).toBe(resolvedFinal.version + 1);
    const bobSplitAfterEdit = edited.splits.find((s: { memberId: string }) => s.memberId === bobMember.id);
    expect(bobSplitAfterEdit.approvalStatus).toBe('PENDING');

    const reAcceptAfterEdit = await acceptExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses/${expense.id}/accept`,
        'POST',
        {},
        { cookie: bobCookie },
      ),
      { params: Promise.resolve({ groupId: group.id, expenseId: expense.id }) },
    );
    expect(reAcceptAfterEdit.status).toBe(200);
    expect((await reAcceptAfterEdit.json()).expense.status).toBe('RESOLVED');
  });

  it('Case #17: CRON_SECRET-protected cron & lazy read auto-accept ONLY PENDING expenses past autoAcceptAt', async () => {
    const { aliceCookie, bobCookie, group, aliceMember, bobMember } = await setupTwoUserGroup();

    const ePending = (
      await (
        await createExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${group.id}/expenses`,
            'POST',
            {
              title: 'Silent Pending',
              totalAmountPaise: 20_000,
              payers: [{ memberId: aliceMember.id, amountPaise: 20_000 }],
              split: { splitType: 'EQUAL', participantIds: [aliceMember.id, bobMember.id] },
            },
            { cookie: aliceCookie },
          ),
          { params: Promise.resolve({ groupId: group.id }) },
        )
      ).json()
    ).expense;

    const eDisputed = (
      await (
        await createExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${group.id}/expenses`,
            'POST',
            {
              title: 'Should Stay Disputed',
              totalAmountPaise: 30_000,
              payers: [{ memberId: aliceMember.id, amountPaise: 30_000 }],
              split: { splitType: 'EQUAL', participantIds: [aliceMember.id, bobMember.id] },
            },
            { cookie: aliceCookie },
          ),
          { params: Promise.resolve({ groupId: group.id }) },
        )
      ).json()
    ).expense;

    await disputeExpensePost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses/${eDisputed.id}/dispute`,
        'POST',
        { reason: 'Incorrect' },
        { cookie: bobCookie },
      ),
      { params: Promise.resolve({ groupId: group.id, expenseId: eDisputed.id }) },
    );

    // Backdate autoAcceptAt on both
    const past = new Date(Date.now() - 60_000);
    await prisma.expense.updateMany({
      where: { id: { in: [ePending.id, eDisputed.id] } },
      data: { autoAcceptAt: past },
    });

    // Cron rejects no Authorization header, wrong secret, and CRON_SECRET unset (401)
    const savedCronSecret = process.env.CRON_SECRET;
    try {
      const noHeaderCron = await cronAutoAcceptPost(
        new Request('http://localhost:3000/api/cron/auto-accept', {
          method: 'POST',
        }),
      );
      expect(noHeaderCron.status).toBe(401);

      const badCron = await cronAutoAcceptPost(
        new Request('http://localhost:3000/api/cron/auto-accept', {
          method: 'POST',
          headers: { Authorization: 'Bearer wrong-secret' },
        }),
      );
      expect(badCron.status).toBe(401);

      delete process.env.CRON_SECRET;
      const unsetSecretCron = await cronAutoAcceptPost(
        new Request('http://localhost:3000/api/cron/auto-accept', {
          method: 'POST',
          headers: { Authorization: 'Bearer dev-cron-secret-change-in-production' },
        }),
      );
      expect(unsetSecretCron.status).toBe(401);

      // Valid CRON_SECRET auto-accepts ONLY ePending
      const secret = savedCronSecret || 'dev-cron-secret-change-in-production';
      process.env.CRON_SECRET = secret;
      const okCron = await cronAutoAcceptPost(
        new Request('http://localhost:3000/api/cron/auto-accept', {
          method: 'POST',
          headers: { Authorization: `Bearer ${secret}` },
        }),
      );
      expect(okCron.status).toBe(200);
      const cronBody = await okCron.json();
      expect(cronBody.autoAcceptedCount).toBe(1);
      expect(cronBody.expenseIds).toEqual([ePending.id]);
    } finally {
      if (savedCronSecret !== undefined) {
        process.env.CRON_SECRET = savedCronSecret;
      } else {
        delete process.env.CRON_SECRET;
      }
    }

    const disputedAfterCron = await prisma.expense.findUniqueOrThrow({ where: { id: eDisputed.id } });
    expect(disputedAfterCron.status).toBe('DISPUTED');

    // Lazy evaluation on read (expenses GET and balances GET) auto-accepts PENDING but never touches DISPUTED
    const eLazy = (
      await (
        await createExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${group.id}/expenses`,
            'POST',
            {
              title: 'Lazy AutoAccept',
              totalAmountPaise: 10_000,
              payers: [{ memberId: aliceMember.id, amountPaise: 10_000 }],
              split: { splitType: 'EQUAL', participantIds: [aliceMember.id, bobMember.id] },
            },
            { cookie: aliceCookie },
          ),
          { params: Promise.resolve({ groupId: group.id }) },
        )
      ).json()
    ).expense;

    await prisma.expense.update({
      where: { id: eLazy.id },
      data: { autoAcceptAt: past },
    });

    const listRes = await listExpensesGet(
      new Request(`http://localhost:3000/api/groups/${group.id}/expenses`, {
        headers: { cookie: bobCookie },
      }),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    const listBody = await listRes.json();
    const lazyFound = listBody.expenses.find((x: { id: string }) => x.id === eLazy.id);
    expect(lazyFound.status).toBe('ACCEPTED');

    // Balances read also triggers lazy auto-accept and leaves eDisputed untouched as DISPUTED
    await balancesGet(
      new Request(`http://localhost:3000/api/groups/${group.id}/balances`, {
        headers: { cookie: bobCookie },
      }),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    const disputedAfterLazy = await prisma.expense.findUniqueOrThrow({ where: { id: eDisputed.id } });
    expect(disputedAfterLazy.status).toBe('DISPUTED');
  });

  it('Case #19 & #33: soft-deletes expense preserving history and blocks concurrent updates via version CAS', async () => {
    const { aliceCookie, group, aliceMember, bobMember } = await setupTwoUserGroup();

    const exp = (
      await (
        await createExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${group.id}/expenses`,
            'POST',
            {
              title: 'Concurrent Target',
              totalAmountPaise: 40_000,
              payers: [{ memberId: aliceMember.id, amountPaise: 40_000 }],
              split: { splitType: 'EQUAL', participantIds: [aliceMember.id, bobMember.id] },
            },
            { cookie: aliceCookie },
          ),
          { params: Promise.resolve({ groupId: group.id }) },
        )
      ).json()
    ).expense;

    // Case #33: Two concurrent PATCH requests with version=1 -> one 200, one 409 VERSION_CONFLICT
    const [r1, r2] = await Promise.all([
      editExpensePatch(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${group.id}/expenses/${exp.id}`,
          'PATCH',
          {
            version: 1,
            title: 'Edit A',
            totalAmountPaise: 42_000,
            payers: [{ memberId: aliceMember.id, amountPaise: 42_000 }],
            split: { splitType: 'EQUAL', participantIds: [aliceMember.id, bobMember.id] },
          },
          { cookie: aliceCookie },
        ),
        { params: Promise.resolve({ groupId: group.id, expenseId: exp.id }) },
      ),
      editExpensePatch(
        makeJsonRequest(
          `http://localhost:3000/api/groups/${group.id}/expenses/${exp.id}`,
          'PATCH',
          {
            version: 1,
            title: 'Edit B',
            totalAmountPaise: 44_000,
            payers: [{ memberId: aliceMember.id, amountPaise: 44_000 }],
            split: { splitType: 'EQUAL', participantIds: [aliceMember.id, bobMember.id] },
          },
          { cookie: aliceCookie },
        ),
        { params: Promise.resolve({ groupId: group.id, expenseId: exp.id }) },
      ),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 409]);
    const conflictBody = await (r1.status === 409 ? r1 : r2).json();
    expect(conflictBody.error.code).toBe('VERSION_CONFLICT');

    // Verify balances count the active expense (version=2, 420_00 or 44_000) before soft-delete
    const activeBalances = await (
      await balancesGet(
        new Request(`http://localhost:3000/api/groups/${group.id}/balances`, {
          headers: { cookie: aliceCookie },
        }),
        { params: Promise.resolve({ groupId: group.id }) },
      )
    ).json();
    expect(
      activeBalances.balances.some((b: { netBalancePaise: number }) => b.netBalancePaise !== 0),
    ).toBe(true);

    // Case #19: Soft-delete with current version=2
    const delRes = await deleteExpenseDelete(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/expenses/${exp.id}`,
        'DELETE',
        { version: 2, reason: 'Duplicate bill entered by mistake' },
        { cookie: aliceCookie },
      ),
      { params: Promise.resolve({ groupId: group.id, expenseId: exp.id }) },
    );
    expect(delRes.status).toBe(200);

    // Soft-deleted expense is excluded from active list & balances, visible in ?includeDeleted=true & audit_logs
    const balancesAfterDelete = await (
      await balancesGet(
        new Request(`http://localhost:3000/api/groups/${group.id}/balances`, {
          headers: { cookie: aliceCookie },
        }),
        { params: Promise.resolve({ groupId: group.id }) },
      )
    ).json();
    expect(
      balancesAfterDelete.balances.every((b: { netBalancePaise: number }) => b.netBalancePaise === 0),
    ).toBe(true);
    const activeList = await (
      await listExpensesGet(
        new Request(`http://localhost:3000/api/groups/${group.id}/expenses`, {
          headers: { cookie: aliceCookie },
        }),
        { params: Promise.resolve({ groupId: group.id }) },
      )
    ).json();
    expect(activeList.expenses).toHaveLength(0);

    const historyList = await (
      await listExpensesGet(
        new Request(`http://localhost:3000/api/groups/${group.id}/expenses?includeDeleted=true`, {
          headers: { cookie: aliceCookie },
        }),
        { params: Promise.resolve({ groupId: group.id }) },
      )
    ).json();
    expect(historyList.expenses).toHaveLength(1);
    expect(historyList.expenses[0].deleteReason).toBe('Duplicate bill entered by mistake');

    const auditList = await (
      await auditLogsGet(
        new Request(`http://localhost:3000/api/groups/${group.id}/audit-logs`, {
          headers: { cookie: aliceCookie },
        }),
        { params: Promise.resolve({ groupId: group.id }) },
      )
    ).json();
    expect(auditList.auditLogs.some((l: { action: string }) => l.action === 'EXPENSE_SOFT_DELETED')).toBe(
      true,
    );
  });

  it('requires ALL affected participants to re-accept after a creator edit before becoming RESOLVED', async () => {
    const { aliceCookie, bobCookie, group, aliceMember, bobMember } = await setupTwoUserGroup();

    const carolReg = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Carol',
        email: 'carol-p4@example.com',
        password: 'Password1234!',
      }),
    );
    const carolCookie = extractSessionCookie(carolReg);
    const inv2 = await (
      await createInvitePost(
        makeJsonRequest(`http://localhost:3000/api/groups/${group.id}/invitations`, 'POST', {}, { cookie: aliceCookie }),
        { params: Promise.resolve({ groupId: group.id }) },
      )
    ).json();
    const { member: carolMember } = await (
      await acceptInvitePost(
        makeJsonRequest(
          `http://localhost:3000/api/invitations/${inv2.invitation.rawToken}/accept`,
          'POST',
          {},
          { cookie: carolCookie },
        ),
        { params: Promise.resolve({ token: inv2.invitation.rawToken }) },
      )
    ).json();

    const created = (
      await (
        await createExpensePost(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${group.id}/expenses`,
            'POST',
            {
              title: 'Trip Taxi',
              totalAmountPaise: 30_000,
              payers: [{ memberId: aliceMember.id, amountPaise: 30_000 }],
              split: {
                splitType: 'EQUAL',
                participantIds: [aliceMember.id, bobMember.id, carolMember.id],
              },
            },
            { cookie: aliceCookie },
          ),
          { params: Promise.resolve({ groupId: group.id }) },
        )
      ).json()
    ).expense;

    await acceptExpensePost(
      makeJsonRequest(`http://localhost:3000/api/groups/${group.id}/expenses/${created.id}/accept`, 'POST', {}, { cookie: bobCookie }),
      { params: Promise.resolve({ groupId: group.id, expenseId: created.id }) },
    );
    const allAccepted = (
      await (
        await acceptExpensePost(
          makeJsonRequest(`http://localhost:3000/api/groups/${group.id}/expenses/${created.id}/accept`, 'POST', {}, { cookie: carolCookie }),
          { params: Promise.resolve({ groupId: group.id, expenseId: created.id }) },
        )
      ).json()
    ).expense;
    expect(allAccepted.status).toBe('ACCEPTED');

    // Creator edits -> returns to PENDING, both Bob & Carol are PENDING
    const edited = (
      await (
        await editExpensePatch(
          makeJsonRequest(
            `http://localhost:3000/api/groups/${group.id}/expenses/${created.id}`,
            'PATCH',
            {
              version: allAccepted.version,
              title: 'Trip Taxi + Toll',
              totalAmountPaise: 36_000,
              payers: [{ memberId: aliceMember.id, amountPaise: 36_000 }],
              split: {
                splitType: 'EQUAL',
                participantIds: [aliceMember.id, bobMember.id, carolMember.id],
              },
            },
            { cookie: aliceCookie },
          ),
          { params: Promise.resolve({ groupId: group.id, expenseId: created.id }) },
        )
      ).json()
    ).expense;
    expect(edited.status).toBe('PENDING');

    // Only Bob re-accepts -> still PENDING (not RESOLVED yet)
    const bobOnly = (
      await (
        await acceptExpensePost(
          makeJsonRequest(`http://localhost:3000/api/groups/${group.id}/expenses/${created.id}/accept`, 'POST', {}, { cookie: bobCookie }),
          { params: Promise.resolve({ groupId: group.id, expenseId: created.id }) },
        )
      ).json()
    ).expense;
    expect(bobOnly.status).toBe('PENDING');

    // Carol also re-accepts -> NOW becomes RESOLVED
    const carolAlso = (
      await (
        await acceptExpensePost(
          makeJsonRequest(`http://localhost:3000/api/groups/${group.id}/expenses/${created.id}/accept`, 'POST', {}, { cookie: carolCookie }),
          { params: Promise.resolve({ groupId: group.id, expenseId: created.id }) },
        )
      ).json()
    ).expense;
    expect(carolAlso.status).toBe('RESOLVED');
  });
});
