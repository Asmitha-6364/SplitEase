import {
  AuditEntityType,
  ExpenseEntryType,
  ExpenseStatus,
  MemberStatus,
} from '@prisma/client';
import { prisma } from '@/lib/prisma';
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  RateLimitError,
} from '@/lib/errors';
import { requireGroupMember } from '@/lib/auth/guards';
import { computeMinimalSettlements } from '@/domain/settlement/minCashFlow';
import { formatPaiseToINR } from '@/lib/formatMoney';
import { getGroupBalances } from './expenseService';
import { recordAuditLog } from './auditService';
import { createNotifications } from './notificationService';

const REMINDER_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/**
 * Case #23: Creditor sends a polite settlement reminder to a debtor within the same group.
 * - Only a creditor (netBalance > 0) can send it, only to someone who owes money (netBalance < 0).
 * - Rate limited to once per 24h per (creditor, debtor) pair via audit_logs.
 * - Includes copyable text with exact owed amount and the ACCEPTED expenses behind it.
 */
export async function sendPaymentReminder(
  userId: string,
  groupId: string,
  debtorMemberId: string,
) {
  const creditor = await requireGroupMember(userId, groupId, { allowLeftWithDues: false });

  if (creditor.id === debtorMemberId) {
    throw new BadRequestError('INVALID_REMINDER_TARGET', 'You cannot send a reminder to yourself');
  }

  const [group, debtor] = await Promise.all([
    prisma.group.findUnique({ where: { id: groupId }, select: { id: true, name: true } }),
    prisma.groupMember.findFirst({
      where: {
        id: debtorMemberId,
        groupId,
        status: { in: [MemberStatus.ACTIVE, MemberStatus.LEFT_WITH_DUES] },
      },
    }),
  ]);
  if (!group) {
    throw new NotFoundError('Group not found');
  }
  if (!debtor) {
    throw new BadRequestError('INVALID_REMINDER_TARGET', 'Debtor member does not belong to this group');
  }

  const balances = await getGroupBalances(userId, groupId);
  const creditorBal = balances.find((b) => b.memberId === creditor.id);
  const debtorBal = balances.find((b) => b.memberId === debtor.id);

  if (!creditorBal || creditorBal.netBalancePaise <= 0) {
    throw new ForbiddenError('Only a creditor owed money can send a payment reminder');
  }
  if (!debtorBal || debtorBal.netBalancePaise >= 0) {
    throw new BadRequestError('NO_DEBT_OWED', `${debtor.displayName} does not currently owe money`);
  }

  const plan = computeMinimalSettlements(
    balances.map((b) => ({ memberId: b.memberId, netBalancePaise: b.netBalancePaise })),
  );
  const planTransfer = plan.find(
    (t) => t.fromMemberId === debtor.id && t.toMemberId === creditor.id,
  );
  const amountPaise =
    planTransfer?.amountPaise ??
    Math.min(creditorBal.netBalancePaise, -debtorBal.netBalancePaise);

  if (amountPaise <= 0) {
    throw new BadRequestError('NO_DEBT_OWED', 'No positive balance due for this pair');
  }

  // Per-pair 24-hour DB rate limit check
  const recentReminder = await prisma.auditLog.findFirst({
    where: {
      groupId,
      actorMemberId: creditor.id,
      entityType: AuditEntityType.MEMBER,
      entityId: debtor.id,
      action: 'PAYMENT_REMINDER_SENT',
      createdAt: { gte: new Date(Date.now() - REMINDER_COOLDOWN_MS) },
    },
    select: { id: true, createdAt: true },
  });
  if (recentReminder) {
    throw new RateLimitError(24 * 60 * 60);
  }

  const acceptedExpenses = await prisma.expense.findMany({
    where: {
      groupId,
      status: ExpenseStatus.ACCEPTED,
      entryType: ExpenseEntryType.EXPENSE,
      deletedAt: null,
      AND: [
        { payers: { some: { memberId: creditor.id } } },
        { splits: { some: { memberId: debtor.id } } },
      ],
    },
    orderBy: { expenseDate: 'desc' },
    take: 25,
    select: {
      id: true,
      title: true,
      totalAmountPaise: true,
      expenseDate: true,
    },
  });

  const formattedExpenses = acceptedExpenses.map((e) => ({
    id: e.id,
    title: e.title,
    totalAmountPaise: Number(e.totalAmountPaise),
    expenseDate: e.expenseDate.toISOString().slice(0, 10),
  }));

  const lines = [
    `Hi ${debtor.displayName}, friendly reminder to settle ${formatPaiseToINR(amountPaise)} to ${creditor.displayName} for "${group.name}".`,
  ];
  if (formattedExpenses.length > 0) {
    lines.push('Accepted expenses behind this balance:');
    for (const e of formattedExpenses) {
      lines.push(`- ${e.title} (${formatPaiseToINR(e.totalAmountPaise)}, ${e.expenseDate})`);
    }
  }
  const copyableText = lines.join('\n');

  const notification = await prisma.$transaction(async (tx) => {
    await createNotifications(tx, [
      {
        groupId,
        recipientMemberId: debtor.id,
        type: 'SETTLEMENT_REMINDER',
        title: `Payment reminder from ${creditor.displayName}: ${formatPaiseToINR(amountPaise)}`,
        body: copyableText,
        entityType: AuditEntityType.MEMBER,
        entityId: creditor.id,
      },
    ]);

    await recordAuditLog(tx, {
      groupId,
      actorMemberId: creditor.id,
      actorUserId: userId,
      entityType: AuditEntityType.MEMBER,
      entityId: debtor.id,
      action: 'PAYMENT_REMINDER_SENT',
      afterState: {
        debtorMemberId: debtor.id,
        amountPaise,
        acceptedExpenseCount: formattedExpenses.length,
      },
    });

    return tx.notification.findFirstOrThrow({
      where: {
        groupId,
        recipientMemberId: debtor.id,
        type: 'SETTLEMENT_REMINDER',
      },
      orderBy: { createdAt: 'desc' },
    });
  });

  return {
    notification,
    amountPaise,
    copyableText,
    acceptedExpenses: formattedExpenses,
  };
}
