import { AuditEntityType, ExpenseStatus, ParticipantApproval } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { recordAuditLog } from './auditService';
import { createNotifications } from './notificationService';

/**
 * Case #17: Silence from participants.
 * Auto-accepts ONLY PENDING non-deleted expenses past `autoAcceptAt`.
 * Never touches DISPUTED expenses or settlements.
 * Executed both lazily on group reads and via CRON_SECRET-protected cron endpoint.
 */
export async function runAutoAccept(options: { groupId?: string; now?: Date } = {}): Promise<{
  autoAcceptedCount: number;
  expenseIds: string[];
}> {
  const now = options.now ?? new Date();

  const dueExpenses = await prisma.expense.findMany({
    where: {
      ...(options.groupId ? { groupId: options.groupId } : {}),
      status: ExpenseStatus.PENDING,
      deletedAt: null,
      autoAcceptAt: { lte: now },
    },
    include: {
      splits: {
        select: { memberId: true, approvalStatus: true },
      },
    },
    take: 200,
  });

  if (dueExpenses.length === 0) {
    return { autoAcceptedCount: 0, expenseIds: [] };
  }

  const acceptedIds: string[] = [];

  for (const exp of dueExpenses) {
    await prisma.$transaction(async (tx) => {
      // Conditional update ensures idempotency under concurrent cron + lazy read runs
      const updated = await tx.expense.updateMany({
        where: {
          id: exp.id,
          status: ExpenseStatus.PENDING,
          deletedAt: null,
          version: exp.version,
        },
        data: {
          status: ExpenseStatus.ACCEPTED,
          version: { increment: 1 },
        },
      });

      if (updated.count === 0) {
        return;
      }

      await tx.expenseSplit.updateMany({
        where: {
          expenseId: exp.id,
          approvalStatus: ParticipantApproval.PENDING,
        },
        data: {
          approvalStatus: ParticipantApproval.ACCEPTED,
          respondedAt: now,
        },
      });

      await recordAuditLog(tx, {
        groupId: exp.groupId,
        actorMemberId: null,
        actorUserId: null,
        entityType: AuditEntityType.EXPENSE,
        entityId: exp.id,
        action: 'EXPENSE_AUTO_ACCEPTED',
        beforeState: { status: ExpenseStatus.PENDING, version: exp.version },
        afterState: { status: ExpenseStatus.ACCEPTED, version: exp.version + 1 },
        metadata: { autoAcceptAt: exp.autoAcceptAt.toISOString(), evaluatedAt: now.toISOString() },
      });

      const recipientIds = [...new Set(exp.splits.map((s) => s.memberId))];
      await createNotifications(
        tx,
        recipientIds.map((memberId) => ({
          groupId: exp.groupId,
          recipientMemberId: memberId,
          type: 'EXPENSE_AUTO_ACCEPTED',
          title: `Expense auto-accepted: ${exp.title}`,
          body: `"${exp.title}" was automatically accepted after the group review window expired with no disputes.`,
          entityType: AuditEntityType.EXPENSE,
          entityId: exp.id,
        })),
      );

      acceptedIds.push(exp.id);
    });
  }

  return { autoAcceptedCount: acceptedIds.length, expenseIds: acceptedIds };
}
