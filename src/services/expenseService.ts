import {
  AuditEntityType,
  ExpenseEntryType,
  ExpenseStatus,
  MemberStatus,
  ParticipantApproval,
  SettlementStatus,
  SplitType,
} from '@prisma/client';
import { prisma } from '@/lib/prisma';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '@/lib/errors';
import { requireGroupMember } from '@/lib/auth/guards';
import { assertIsExpenseCreator } from '@/domain/auth/rbac';
import {
  calculateExpenseSplits,
  SplitInput,
  validateAndComputePayers,
} from '@/domain/money/splitCalculator';
import { calculateRefundAllocation } from '@/domain/money/refundCalculator';
import { computeGroupBalances, LedgerExpenseStatus } from '@/domain/money/balanceEngine';
import {
  getEligibleMembersAtDate,
  validateMembersAtExpenseDate,
} from '@/domain/membership/eligibility';
import { evaluateExpenseAmountGuards } from '@/domain/validation/expenseGuards';
import { findPotentialDuplicateExpense } from './expenseDuplicateDetector';
import { recordAuditLog } from './auditService';
import { createNotifications } from './notificationService';
import { runAutoAccept } from './autoAcceptService';
import type { z } from 'zod';
import type { createExpenseSchema, createRefundSchema } from '@/lib/validation/phase2Schemas';
import type {
  resolveExpenseSchema,
  softDeleteExpenseSchema,
  updateExpenseSchema,
} from '@/lib/validation/phase4Schemas';

export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;
export type CreateRefundInput = z.infer<typeof createRefundSchema>;
export type UpdateExpenseInput = z.infer<typeof updateExpenseSchema>;
export type ResolveExpenseInput = z.infer<typeof resolveExpenseSchema>;
export type SoftDeleteExpenseInput = z.infer<typeof softDeleteExpenseSchema>;

function serializeExpense(expense: {
  id: string;
  groupId: string;
  createdByMemberId: string;
  title: string;
  notes: string | null;
  rawInput: string | null;
  totalAmountPaise: bigint;
  entryType: ExpenseEntryType;
  parentExpenseId: string | null;
  splitType: SplitType;
  status: ExpenseStatus;
  expenseDate: Date;
  autoAcceptAt: Date;
  version: number;
  deletedAt: Date | null;
  deletedByMemberId: string | null;
  deleteReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  payers: Array<{ id: string; memberId: string; paidAmountPaise: bigint }>;
  splits: Array<{
    id: string;
    memberId: string;
    owedAmountPaise: bigint;
    percentageBps: number | null;
    approvalStatus: ParticipantApproval;
    disputeReason: string | null;
  }>;
}) {
  return {
    id: expense.id,
    groupId: expense.groupId,
    createdByMemberId: expense.createdByMemberId,
    title: expense.title,
    notes: expense.notes,
    rawInput: expense.rawInput,
    totalAmountPaise: Number(expense.totalAmountPaise),
    entryType: expense.entryType,
    parentExpenseId: expense.parentExpenseId,
    splitType: expense.splitType,
    status: expense.status,
    expenseDate: expense.expenseDate.toISOString(),
    autoAcceptAt: expense.autoAcceptAt.toISOString(),
    version: expense.version,
    deletedAt: expense.deletedAt?.toISOString() ?? null,
    deletedByMemberId: expense.deletedByMemberId,
    deleteReason: expense.deleteReason,
    createdAt: expense.createdAt.toISOString(),
    updatedAt: expense.updatedAt.toISOString(),
    payers: expense.payers.map((p) => ({
      id: p.id,
      memberId: p.memberId,
      paidAmountPaise: Number(p.paidAmountPaise),
    })),
    splits: expense.splits.map((s) => ({
      id: s.id,
      memberId: s.memberId,
      owedAmountPaise: Number(s.owedAmountPaise),
      percentageBps: s.percentageBps,
      approvalStatus: s.approvalStatus,
      disputeReason: s.disputeReason,
    })),
  };
}

function buildSplitAndValidate(
  members: Array<{
    id: string;
    displayName: string;
    status: MemberStatus;
    joinedAt: Date;
    leftAt: Date | null;
  }>,
  totalAmountPaise: number,
  payersInput: Array<{ memberId: string; amountPaise: number }>,
  splitReq: CreateExpenseInput['split'],
  expenseDate: Date,
  title: string,
  confirmUnusualValue?: boolean,
) {
  const payers = validateAndComputePayers(totalAmountPaise, payersInput);

  let splitInput: SplitInput;
  let involvedMemberIds: string[];

  if (splitReq.splitType === 'EQUAL') {
    splitInput = splitReq;
    involvedMemberIds = [...new Set([...payers.map((p) => p.memberId), ...splitReq.participantIds])];
  } else if (splitReq.splitType === 'EXCLUSION') {
    const memberIdsSet = new Set(members.map((m) => m.id));
    for (const exId of splitReq.excludedMemberIds) {
      if (!memberIdsSet.has(exId)) {
        throw new BadRequestError('MEMBER_NOT_FOUND', `Excluded member ${exId} is not in this group`);
      }
    }
    const eligibleAtDate = getEligibleMembersAtDate(members, expenseDate);
    splitInput = {
      splitType: 'EXCLUSION',
      eligibleMemberIds: eligibleAtDate.map((m) => m.id),
      excludedMemberIds: splitReq.excludedMemberIds,
    };
    const excludedSet = new Set(splitReq.excludedMemberIds);
    const remainingIds = eligibleAtDate.map((m) => m.id).filter((id) => !excludedSet.has(id));
    involvedMemberIds = [...new Set([...payers.map((p) => p.memberId), ...remainingIds])];
  } else {
    splitInput = splitReq;
    involvedMemberIds = [
      ...new Set([...payers.map((p) => p.memberId), ...splitReq.shares.map((s) => s.memberId)]),
    ];
  }

  validateMembersAtExpenseDate(members, involvedMemberIds, expenseDate);
  const computedSplits = calculateExpenseSplits(totalAmountPaise, splitInput);

  const guardCheck = evaluateExpenseAmountGuards(totalAmountPaise, computedSplits.length, title);
  if (guardCheck.requiresWarningAck && !confirmUnusualValue) {
    throw new ConflictError(
      'UNUSUAL_AMOUNT_WARNING',
      guardCheck.warnings[0]?.message ?? 'Unusual expense amount detected; confirm to proceed.',
      { warnings: guardCheck.warnings },
    );
  }

  return { payers, computedSplits, involvedMemberIds };
}

export async function createExpense(
  userId: string,
  groupId: string,
  input: CreateExpenseInput,
) {
  const actor = await requireGroupMember(userId, groupId);

  if (input.idempotencyKey) {
    const existing = await prisma.expense.findFirst({
      where: {
        groupId,
        createdByMemberId: actor.id,
        idempotencyKey: input.idempotencyKey,
      },
      include: { payers: true, splits: true },
    });
    if (existing) {
      return { expense: serializeExpense(existing), deduplicated: true };
    }
  }

  const group = await prisma.group.findUnique({
    where: { id: groupId },
    include: {
      members: {
        where: { status: { not: MemberStatus.REMOVED } },
      },
    },
  });

  if (!group) {
    throw new NotFoundError('Group not found');
  }

  const expenseDate = input.expenseDate ? new Date(input.expenseDate) : new Date();
  const { payers, computedSplits, involvedMemberIds } = buildSplitAndValidate(
    group.members,
    input.totalAmountPaise,
    input.payers,
    input.split,
    expenseDate,
    input.title,
    input.confirmUnusualValue,
  );

  // Case #5: Duplicate entry detection (same payer, amount, 15-minute window)
  if (!input.confirmDuplicate) {
    const duplicate = await findPotentialDuplicateExpense({
      groupId,
      payerMemberIds: payers.map((p) => p.memberId),
      totalAmountPaise: input.totalAmountPaise,
    });
    if (duplicate) {
      throw new ConflictError(
        'DUPLICATE_WARNING',
        `A similar expense "${duplicate.title}" for the same amount was just logged.`,
        { existingExpense: duplicate },
      );
    }
  }

  const now = new Date();
  const autoAcceptAt = new Date(now.getTime() + group.autoAcceptHours * 60 * 60 * 1000);
  const allSelfOnly = computedSplits.every((s) => s.memberId === actor.id);
  const initialStatus = allSelfOnly ? ExpenseStatus.ACCEPTED : ExpenseStatus.PENDING;

  const created = await prisma.$transaction(async (tx) => {
    const exp = await tx.expense.create({
      data: {
        groupId,
        createdByMemberId: actor.id,
        title: input.title.trim(),
        notes: input.notes?.trim() || null,
        rawInput: input.rawInput?.trim() || null,
        totalAmountPaise: BigInt(input.totalAmountPaise),
        entryType: ExpenseEntryType.EXPENSE,
        splitType: input.split.splitType as SplitType,
        status: initialStatus,
        expenseDate,
        autoAcceptAt,
        idempotencyKey: input.idempotencyKey ?? null,
        payers: {
          create: payers.map((p) => ({
            memberId: p.memberId,
            paidAmountPaise: BigInt(p.paidAmountPaise),
          })),
        },
        splits: {
          create: computedSplits.map((s) => ({
            memberId: s.memberId,
            owedAmountPaise: BigInt(s.owedAmountPaise),
            percentageBps: s.percentageBps,
            approvalStatus:
              s.memberId === actor.id
                ? ParticipantApproval.ACCEPTED
                : ParticipantApproval.PENDING,
            respondedAt: s.memberId === actor.id ? now : null,
          })),
        },
      },
      include: { payers: true, splits: true },
    });

    await recordAuditLog(tx, {
      groupId,
      actorMemberId: actor.id,
      actorUserId: userId,
      entityType: AuditEntityType.EXPENSE,
      entityId: exp.id,
      action: 'EXPENSE_CREATED',
      afterState: {
        title: exp.title,
        notes: exp.notes,
        totalAmountPaise: exp.totalAmountPaise.toString(),
        splitType: exp.splitType,
        payers: exp.payers.map((p) => ({
          memberId: p.memberId,
          paidAmountPaise: p.paidAmountPaise.toString(),
        })),
        splits: exp.splits.map((s) => ({
          memberId: s.memberId,
          owedAmountPaise: s.owedAmountPaise.toString(),
        })),
      },
    });

    // Case #15: Notify non-creator participants/payers so they can Accept or Dispute
    const recipients = involvedMemberIds.filter((id) => id !== actor.id);
    await createNotifications(
      tx,
      recipients.map((memberId) => ({
        groupId,
        recipientMemberId: memberId,
        type: 'EXPENSE_ADDED',
        title: `New expense: ${exp.title}`,
        body: `${actor.displayName} added "${exp.title}" (₹${(input.totalAmountPaise / 100).toFixed(2)}). Review and accept or dispute.`,
        entityType: AuditEntityType.EXPENSE,
        entityId: exp.id,
      })),
    );

    return exp;
  });

  return { expense: serializeExpense(created), deduplicated: false };
}

export async function createRefund(
  userId: string,
  groupId: string,
  input: CreateRefundInput,
) {
  const actor = await requireGroupMember(userId, groupId);

  if (input.idempotencyKey) {
    const existing = await prisma.expense.findFirst({
      where: {
        groupId,
        createdByMemberId: actor.id,
        idempotencyKey: input.idempotencyKey,
      },
      include: { payers: true, splits: true },
    });
    if (existing) {
      return { expense: serializeExpense(existing), deduplicated: true };
    }
  }

  const group = await prisma.group.findUnique({
    where: { id: groupId },
    include: {
      members: { where: { status: { not: MemberStatus.REMOVED } } },
    },
  });
  if (!group) {
    throw new NotFoundError('Group not found');
  }

  const parent = await prisma.expense.findFirst({
    where: {
      id: input.parentExpenseId,
      groupId,
      entryType: ExpenseEntryType.EXPENSE,
      deletedAt: null,
    },
    include: {
      payers: true,
      splits: true,
      refunds: {
        where: { deletedAt: null },
        select: { totalAmountPaise: true },
      },
    },
  });

  if (!parent) {
    throw new NotFoundError('Original expense not found');
  }

  const expenseDate = input.expenseDate ? new Date(input.expenseDate) : new Date();
  if (expenseDate.getTime() < parent.expenseDate.getTime()) {
    throw new BadRequestError(
      'INVALID_REFUND_DATE',
      'Refund date cannot be earlier than the original expense date',
    );
  }

  const existingRefundedPaise = parent.refunds.reduce(
    (sum, r) => sum + Math.abs(Number(r.totalAmountPaise)),
    0,
  );

  const allocation = calculateRefundAllocation(
    {
      totalAmountPaise: Number(parent.totalAmountPaise),
      existingRefundedPaise,
      payers: parent.payers.map((p) => ({
        memberId: p.memberId,
        paidAmountPaise: Number(p.paidAmountPaise),
      })),
      splits: parent.splits.map((s) => ({
        memberId: s.memberId,
        owedAmountPaise: Number(s.owedAmountPaise),
      })),
    },
    {
      refundAmountPaise: input.refundAmountPaise,
      customPayers: input.customPayers,
      customSplits: input.customSplits,
    },
  );

  const involvedIds = [
    ...new Set([
      ...allocation.payers.map((p) => p.memberId),
      ...allocation.splits.map((s) => s.memberId),
    ]),
  ];
  validateMembersAtExpenseDate(group.members, involvedIds, expenseDate);

  const now = new Date();
  const autoAcceptAt = new Date(now.getTime() + group.autoAcceptHours * 60 * 60 * 1000);
  const allSelfOnly = allocation.splits.every((s) => s.memberId === actor.id);

  const created = await prisma.$transaction(async (tx) => {
    const exp = await tx.expense.create({
      data: {
        groupId,
        createdByMemberId: actor.id,
        title: input.title?.trim() || `Refund: ${parent.title}`,
        notes: input.notes?.trim() || null,
        totalAmountPaise: BigInt(allocation.signedTotalPaise),
        entryType: ExpenseEntryType.REFUND,
        parentExpenseId: parent.id,
        splitType: parent.splitType,
        status: allSelfOnly ? ExpenseStatus.ACCEPTED : ExpenseStatus.PENDING,
        expenseDate,
        autoAcceptAt,
        idempotencyKey: input.idempotencyKey ?? null,
        payers: {
          create: allocation.payers.map((p) => ({
            memberId: p.memberId,
            paidAmountPaise: BigInt(p.paidAmountPaise),
          })),
        },
        splits: {
          create: allocation.splits.map((s) => ({
            memberId: s.memberId,
            owedAmountPaise: BigInt(s.owedAmountPaise),
            percentageBps: null,
            approvalStatus:
              s.memberId === actor.id
                ? ParticipantApproval.ACCEPTED
                : ParticipantApproval.PENDING,
            respondedAt: s.memberId === actor.id ? now : null,
          })),
        },
      },
      include: { payers: true, splits: true },
    });

    await recordAuditLog(tx, {
      groupId,
      actorMemberId: actor.id,
      actorUserId: userId,
      entityType: AuditEntityType.EXPENSE,
      entityId: exp.id,
      action: 'REFUND_CREATED',
      afterState: {
        parentExpenseId: parent.id,
        totalAmountPaise: exp.totalAmountPaise.toString(),
      },
    });

    const recipients = involvedIds.filter((id) => id !== actor.id);
    await createNotifications(
      tx,
      recipients.map((memberId) => ({
        groupId,
        recipientMemberId: memberId,
        type: 'REFUND_ADDED',
        title: `Refund logged: ${exp.title}`,
        body: `${actor.displayName} logged a refund of ₹${(input.refundAmountPaise / 100).toFixed(2)}.`,
        entityType: AuditEntityType.EXPENSE,
        entityId: exp.id,
      })),
    );

    return exp;
  });

  return { expense: serializeExpense(created), deduplicated: false };
}

/**
 * Case #15, #16, #18: Participant accepts their split.
 * Transitions expense ONLY once every participant has accepted:
 * - Fresh PENDING expense -> ACCEPTED
 * - Edited or previously DISPUTED expense -> RESOLVED
 */
export async function acceptExpense(
  userId: string,
  groupId: string,
  expenseId: string,
  onBehalfOfMemberId?: string,
) {
  const actor = await requireGroupMember(userId, groupId);
  if (onBehalfOfMemberId && onBehalfOfMemberId !== actor.id) {
    throw new ForbiddenError('Cannot accept an expense on behalf of another member');
  }

  return prisma.$transaction(async (tx) => {
    const expense = await tx.expense.findFirst({
      where: { id: expenseId, groupId, deletedAt: null },
      include: { payers: true, splits: true },
    });
    if (!expense) {
      throw new NotFoundError('Expense not found');
    }

    const mySplit = expense.splits.find((s) => s.memberId === actor.id);
    const isPayer = expense.payers.some((p) => p.memberId === actor.id);
    if (!mySplit && !isPayer) {
      throw new ForbiddenError('Only participants or payers of this expense can accept it');
    }

    const now = new Date();
    if (mySplit) {
      await tx.expenseSplit.update({
        where: { id: mySplit.id },
        data: {
          approvalStatus: ParticipantApproval.ACCEPTED,
          disputeReason: null,
          respondedAt: now,
        },
      });
    }

    const updatedSplits = await tx.expenseSplit.findMany({
      where: { expenseId: expense.id },
    });
    const everyoneAccepted = updatedSplits.every(
      (s) => s.approvalStatus === ParticipantApproval.ACCEPTED,
    );

    let finalExpense = expense;
    let resolvedTransition = false;
    if (everyoneAccepted) {
      const priorEditOrDispute = await tx.auditLog.findFirst({
        where: {
          groupId,
          entityType: AuditEntityType.EXPENSE,
          entityId: expense.id,
          action: { in: ['EXPENSE_EDITED', 'EXPENSE_DISPUTED', 'EXPENSE_RESOLUTION_PROPOSED'] },
        },
        select: { id: true },
      });
      const targetStatus =
        expense.status === ExpenseStatus.DISPUTED || priorEditOrDispute
          ? ExpenseStatus.RESOLVED
          : ExpenseStatus.ACCEPTED;

      if (expense.status !== targetStatus) {
        resolvedTransition = targetStatus === ExpenseStatus.RESOLVED;
        finalExpense = await tx.expense.update({
          where: { id: expense.id },
          data: {
            status: targetStatus,
            version: { increment: 1 },
          },
          include: { payers: true, splits: true },
        });
      } else {
        finalExpense = await tx.expense.findUniqueOrThrow({
          where: { id: expense.id },
          include: { payers: true, splits: true },
        });
      }
    } else {
      finalExpense = await tx.expense.findUniqueOrThrow({
        where: { id: expense.id },
        include: { payers: true, splits: true },
      });
    }

    await recordAuditLog(tx, {
      groupId,
      actorMemberId: actor.id,
      actorUserId: userId,
      entityType: AuditEntityType.EXPENSE,
      entityId: expense.id,
      action: everyoneAccepted
        ? resolvedTransition
          ? 'EXPENSE_RESOLVED'
          : 'EXPENSE_ACCEPTED'
        : 'EXPENSE_PARTICIPANT_ACCEPTED',
      beforeState: { status: expense.status },
      afterState: { status: finalExpense.status },
    });

    return serializeExpense(finalExpense);
  });
}

/**
 * Case #16: Participant disagrees -> marks expense DISPUTED (excluded from balances)
 * and stores stated dispute reason.
 */
export async function disputeExpense(
  userId: string,
  groupId: string,
  expenseId: string,
  reason: string,
  onBehalfOfMemberId?: string,
) {
  const actor = await requireGroupMember(userId, groupId);
  if (onBehalfOfMemberId && onBehalfOfMemberId !== actor.id) {
    throw new ForbiddenError('Cannot dispute an expense on behalf of another member');
  }

  return prisma.$transaction(async (tx) => {
    const expense = await tx.expense.findFirst({
      where: { id: expenseId, groupId, deletedAt: null },
      include: { payers: true, splits: true },
    });
    if (!expense) {
      throw new NotFoundError('Expense not found');
    }

    const mySplit = expense.splits.find((s) => s.memberId === actor.id);
    const isPayer = expense.payers.some((p) => p.memberId === actor.id);
    if (!mySplit && !isPayer) {
      throw new ForbiddenError('Only participants or payers can dispute this expense');
    }

    const now = new Date();
    if (mySplit) {
      await tx.expenseSplit.update({
        where: { id: mySplit.id },
        data: {
          approvalStatus: ParticipantApproval.DISPUTED,
          disputeReason: reason.trim(),
          respondedAt: now,
        },
      });
    }

    const updated = await tx.expense.update({
      where: { id: expense.id },
      data: {
        status: ExpenseStatus.DISPUTED,
        version: { increment: 1 },
      },
      include: { payers: true, splits: true },
    });

    await recordAuditLog(tx, {
      groupId,
      actorMemberId: actor.id,
      actorUserId: userId,
      entityType: AuditEntityType.EXPENSE,
      entityId: expense.id,
      action: 'EXPENSE_DISPUTED',
      beforeState: { status: expense.status },
      afterState: { status: ExpenseStatus.DISPUTED, disputeReason: reason.trim() },
    });

    const recipients = [
      ...new Set([
        expense.createdByMemberId,
        ...expense.payers.map((p) => p.memberId),
        ...expense.splits.map((s) => s.memberId),
      ]),
    ].filter((id) => id !== actor.id);

    await createNotifications(
      tx,
      recipients.map((memberId) => ({
        groupId,
        recipientMemberId: memberId,
        type: 'EXPENSE_DISPUTED',
        title: `Expense disputed: ${expense.title}`,
        body: `${actor.displayName} disputed "${expense.title}": ${reason.trim()}`,
        entityType: AuditEntityType.EXPENSE,
        entityId: expense.id,
      })),
    );

    return serializeExpense(updated);
  });
}

/**
 * Cases #18, #21, #31, #33:
 * Creator edits expense with optimistic version lock (`expectedVersion`),
 * resets approvals to PENDING so affected members re-approve, and records full audit diff.
 */
export async function updateExpense(
  userId: string,
  groupId: string,
  expenseId: string,
  input: UpdateExpenseInput,
) {
  const actor = await requireGroupMember(userId, groupId);

  const existing = await prisma.expense.findFirst({
    where: { id: expenseId, groupId, deletedAt: null },
    include: { payers: true, splits: true },
  });
  if (!existing) {
    throw new NotFoundError('Expense not found');
  }
  if (existing.entryType === ExpenseEntryType.REFUND) {
    throw new BadRequestError('CANNOT_EDIT_REFUND', 'Refund entries cannot be edited directly');
  }

  assertIsExpenseCreator(existing.createdByMemberId, actor.id);

  if (existing.version !== input.version) {
    throw new ConflictError(
      'VERSION_CONFLICT',
      'This expense was updated by someone else. Refresh and try again.',
    );
  }

  const group = await prisma.group.findUnique({
    where: { id: groupId },
    include: {
      members: { where: { status: { not: MemberStatus.REMOVED } } },
    },
  });
  if (!group) {
    throw new NotFoundError('Group not found');
  }

  const expenseDate = input.expenseDate ? new Date(input.expenseDate) : existing.expenseDate;
  const { payers, computedSplits, involvedMemberIds } = buildSplitAndValidate(
    group.members,
    input.totalAmountPaise,
    input.payers,
    input.split,
    expenseDate,
    input.title,
    input.confirmUnusualValue,
  );

  const now = new Date();
  const autoAcceptAt = new Date(now.getTime() + group.autoAcceptHours * 60 * 60 * 1000);
  const allSelfOnly = computedSplits.every((s) => s.memberId === actor.id);
  if (existing.status === ExpenseStatus.DISPUTED && allSelfOnly) {
    throw new BadRequestError(
      'CANNOT_SELF_CLEAR_DISPUTE',
      'Cannot remove other participants from a disputed expense',
    );
  }
  // Creator alone can never move a DISPUTED expense into a balance-counting status;
  // otherwise an edit returns the expense to PENDING with non-creator participants PENDING.
  const nextStatus =
    existing.status === ExpenseStatus.DISPUTED
      ? ExpenseStatus.DISPUTED
      : allSelfOnly
        ? ExpenseStatus.ACCEPTED
        : ExpenseStatus.PENDING;

  return prisma.$transaction(async (tx) => {
    const cas = await tx.expense.updateMany({
      where: {
        id: existing.id,
        groupId,
        version: input.version,
        deletedAt: null,
      },
      data: {
        title: input.title.trim(),
        notes: input.notes?.trim() || null,
        totalAmountPaise: BigInt(input.totalAmountPaise),
        splitType: input.split.splitType as SplitType,
        status: nextStatus,
        expenseDate,
        autoAcceptAt,
        version: { increment: 1 },
      },
    });

    if (cas.count === 0) {
      throw new ConflictError(
        'VERSION_CONFLICT',
        'Concurrent modification detected. Refresh and try again.',
      );
    }

    await tx.expensePayer.deleteMany({ where: { expenseId: existing.id } });
    await tx.expenseSplit.deleteMany({ where: { expenseId: existing.id } });

    await tx.expensePayer.createMany({
      data: payers.map((p) => ({
        expenseId: existing.id,
        memberId: p.memberId,
        paidAmountPaise: BigInt(p.paidAmountPaise),
      })),
    });

    await tx.expenseSplit.createMany({
      data: computedSplits.map((s) => ({
        expenseId: existing.id,
        memberId: s.memberId,
        owedAmountPaise: BigInt(s.owedAmountPaise),
        percentageBps: s.percentageBps,
        approvalStatus:
          s.memberId === actor.id
            ? ParticipantApproval.ACCEPTED
            : ParticipantApproval.PENDING,
        disputeReason: null,
        respondedAt: s.memberId === actor.id ? now : null,
      })),
    });

    const updated = await tx.expense.findUniqueOrThrow({
      where: { id: existing.id },
      include: { payers: true, splits: true },
    });

    await recordAuditLog(tx, {
      groupId,
      actorMemberId: actor.id,
      actorUserId: userId,
      entityType: AuditEntityType.EXPENSE,
      entityId: existing.id,
      action: 'EXPENSE_EDITED',
      beforeState: {
        title: existing.title,
        notes: existing.notes,
        totalAmountPaise: existing.totalAmountPaise.toString(),
        status: existing.status,
        version: existing.version,
      },
      afterState: {
        title: updated.title,
        notes: updated.notes,
        totalAmountPaise: updated.totalAmountPaise.toString(),
        status: updated.status,
        version: updated.version,
      },
    });

    const recipients = involvedMemberIds.filter((id) => id !== actor.id);
    await createNotifications(
      tx,
      recipients.map((memberId) => ({
        groupId,
        recipientMemberId: memberId,
        type: 'EXPENSE_EDITED',
        title: `Expense edited (re-approval needed): ${updated.title}`,
        body: `${actor.displayName} updated "${updated.title}". Please review and re-accept.`,
        entityType: AuditEntityType.EXPENSE,
        entityId: updated.id,
      })),
    );

    return serializeExpense(updated);
  });
}

/**
 * Proposes a resolution on a DISPUTED expense.
 * IMPORTANT: The creator alone cannot move a DISPUTED expense into a balance-counting status.
 * The expense stays DISPUTED until the disputer (and all participants) re-accept,
 * at which point acceptExpense transitions it to RESOLVED.
 */
export async function resolveExpense(
  userId: string,
  groupId: string,
  expenseId: string,
  input: ResolveExpenseInput,
) {
  const actor = await requireGroupMember(userId, groupId);

  const existing = await prisma.expense.findFirst({
    where: { id: expenseId, groupId, deletedAt: null },
    include: { payers: true, splits: true },
  });
  if (!existing) {
    throw new NotFoundError('Expense not found');
  }

  assertIsExpenseCreator(existing.createdByMemberId, actor.id);

  if (existing.status !== ExpenseStatus.DISPUTED) {
    throw new ConflictError('NOT_DISPUTED', 'Only disputed expenses can be resolved');
  }

  const nextNotes = existing.notes
    ? `${existing.notes}\n[Resolution]: ${input.resolutionNote.trim()}`
    : `[Resolution]: ${input.resolutionNote.trim()}`;

  return prisma.$transaction(async (tx) => {
    const cas = await tx.expense.updateMany({
      where: {
        id: existing.id,
        groupId,
        version: input.version,
        status: ExpenseStatus.DISPUTED,
        deletedAt: null,
      },
      data: {
        notes: nextNotes,
        version: { increment: 1 },
      },
    });
    if (cas.count === 0) {
      throw new ConflictError('VERSION_CONFLICT', 'Concurrent update detected. Refresh and try again.');
    }

    await tx.expenseSplit.updateMany({
      where: {
        expenseId: existing.id,
        memberId: { not: actor.id },
        approvalStatus: ParticipantApproval.DISPUTED,
      },
      data: {
        approvalStatus: ParticipantApproval.PENDING,
        disputeReason: null,
        respondedAt: null,
      },
    });

    const updated = await tx.expense.findUniqueOrThrow({
      where: { id: existing.id },
      include: { payers: true, splits: true },
    });

    await recordAuditLog(tx, {
      groupId,
      actorMemberId: actor.id,
      actorUserId: userId,
      entityType: AuditEntityType.EXPENSE,
      entityId: existing.id,
      action: 'EXPENSE_RESOLUTION_PROPOSED',
      beforeState: { status: existing.status, version: existing.version },
      afterState: { status: ExpenseStatus.DISPUTED, resolutionNote: input.resolutionNote.trim(), version: updated.version },
    });

    const recipients = existing.splits
      .map((s) => s.memberId)
      .filter((id) => id !== actor.id);

    await createNotifications(
      tx,
      recipients.map((memberId) => ({
        groupId,
        recipientMemberId: memberId,
        type: 'EXPENSE_RESOLUTION_PROPOSED',
        title: `Dispute response posted (re-approve): ${existing.title}`,
        body: `${actor.displayName} posted a resolution note on "${existing.title}": ${input.resolutionNote.trim()}`,
        entityType: AuditEntityType.EXPENSE,
        entityId: existing.id,
      })),
    );

    return serializeExpense(updated);
  });
}

/**
 * Case #19: Soft-delete only (records deletedAt, deletedByMemberId, deleteReason + audit log).
 */
export async function softDeleteExpense(
  userId: string,
  groupId: string,
  expenseId: string,
  input: SoftDeleteExpenseInput,
) {
  const actor = await requireGroupMember(userId, groupId);

  const existing = await prisma.expense.findFirst({
    where: { id: expenseId, groupId, deletedAt: null },
    include: { splits: true },
  });
  if (!existing) {
    throw new NotFoundError('Expense not found');
  }

  assertIsExpenseCreator(existing.createdByMemberId, actor.id);

  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const cas = await tx.expense.updateMany({
      where: {
        id: existing.id,
        groupId,
        version: input.version,
        deletedAt: null,
      },
      data: {
        deletedAt: now,
        deletedByMemberId: actor.id,
        deleteReason: input.reason.trim(),
        version: { increment: 1 },
      },
    });
    if (cas.count === 0) {
      throw new ConflictError('VERSION_CONFLICT', 'Concurrent update detected. Refresh and try again.');
    }

    const updated = await tx.expense.findUniqueOrThrow({
      where: { id: existing.id },
      include: { payers: true, splits: true },
    });

    await recordAuditLog(tx, {
      groupId,
      actorMemberId: actor.id,
      actorUserId: userId,
      entityType: AuditEntityType.EXPENSE,
      entityId: existing.id,
      action: 'EXPENSE_SOFT_DELETED',
      beforeState: { deletedAt: null, status: existing.status, version: existing.version },
      afterState: {
        deletedAt: now.toISOString(),
        deleteReason: input.reason.trim(),
        version: updated.version,
      },
    });

    return serializeExpense(updated);
  });
}

export async function listGroupExpenses(
  userId: string,
  groupId: string,
  options: { includeDeleted?: boolean } = {},
) {
  await requireGroupMember(userId, groupId, { allowLeftWithDues: true });

  // Case #17: Lazy auto-accept evaluation on reads
  await runAutoAccept({ groupId });

  const expenses = await prisma.expense.findMany({
    where: {
      groupId,
      ...(options.includeDeleted ? {} : { deletedAt: null }),
    },
    orderBy: [{ expenseDate: 'desc' }, { createdAt: 'desc' }],
    include: { payers: true, splits: true },
  });

  return expenses.map(serializeExpense);
}

export async function getGroupBalances(userId: string, groupId: string) {
  await requireGroupMember(userId, groupId, { allowLeftWithDues: true });

  // Case #17: Lazy auto-accept evaluation before balance calculation
  await runAutoAccept({ groupId });

  const [members, expenses, confirmedSettlements] = await Promise.all([
    prisma.groupMember.findMany({
      where: { groupId, status: { not: MemberStatus.REMOVED } },
      select: { id: true, displayName: true, status: true, isGuest: true },
    }),
    prisma.expense.findMany({
      where: { groupId, deletedAt: null },
      include: { payers: true, splits: true },
    }),
    prisma.settlement.findMany({
      where: { groupId, status: SettlementStatus.CONFIRMED },
      select: { fromMemberId: true, toMemberId: true, amountPaise: true },
    }),
  ]);

  const computed = computeGroupBalances(
    members.map((m) => m.id),
    expenses.map((e) => ({
      id: e.id,
      status: e.status as LedgerExpenseStatus,
      deletedAt: e.deletedAt,
      payers: e.payers.map((p) => ({
        memberId: p.memberId,
        paidAmountPaise: Number(p.paidAmountPaise),
      })),
      splits: e.splits.map((s) => ({
        memberId: s.memberId,
        owedAmountPaise: Number(s.owedAmountPaise),
      })),
    })),
    confirmedSettlements.map((s) => ({
      fromMemberId: s.fromMemberId,
      toMemberId: s.toMemberId,
      amountPaise: Number(s.amountPaise),
    })),
  );

  const memberMap = new Map(members.map((m) => [m.id, m]));
  return computed.map((b) => ({
    ...b,
    displayName: memberMap.get(b.memberId)?.displayName ?? 'Unknown',
    status: memberMap.get(b.memberId)?.status ?? MemberStatus.ACTIVE,
    isGuest: memberMap.get(b.memberId)?.isGuest ?? false,
  }));
}
