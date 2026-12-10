import {
  AuditEntityType,
  ExpenseStatus,
  MemberRole,
  MemberStatus,
  SettlementStatus,
} from '@prisma/client';
import { prisma } from '@/lib/prisma';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '@/lib/errors';
import { requireGroupMember } from '@/lib/auth/guards';
import { computeMinimalSettlements } from '@/domain/settlement/minCashFlow';
import { getGroupBalances } from './expenseService';
import { recordAuditLog } from './auditService';
import { createNotifications } from './notificationService';
import type { z } from 'zod';
import type {
  confirmSettlementSchema,
  createSettlementSchema,
  disputeSettlementSchema,
} from '@/lib/validation/phase5Schemas';

export type CreateSettlementInput = z.infer<typeof createSettlementSchema>;
export type ConfirmSettlementInput = z.infer<typeof confirmSettlementSchema>;
export type DisputeSettlementInput = z.infer<typeof disputeSettlementSchema>;

function serializeSettlement<
  T extends {
    id: string;
    groupId: string;
    fromMemberId: string;
    toMemberId: string;
    amountPaise: bigint;
    paymentNote: string | null;
    payerConfirmed: boolean;
    payerConfirmedAt: Date | null;
    receiverConfirmed: boolean;
    receiverConfirmedAt: Date | null;
    status: SettlementStatus;
    disputeReason: string | null;
    createdByMemberId: string;
    idempotencyKey: string | null;
    version: number;
    createdAt: Date;
    updatedAt: Date;
    fromMember?: { id: string; displayName: string; status: MemberStatus; isGuest?: boolean } | null;
    toMember?: { id: string; displayName: string; status: MemberStatus; isGuest?: boolean } | null;
  },
>(s: T) {
  return {
    id: s.id,
    groupId: s.groupId,
    fromMemberId: s.fromMemberId,
    toMemberId: s.toMemberId,
    amountPaise: Number(s.amountPaise),
    paymentNote: s.paymentNote,
    payerConfirmed: s.payerConfirmed,
    payerConfirmedAt: s.payerConfirmedAt,
    receiverConfirmed: s.receiverConfirmed,
    receiverConfirmedAt: s.receiverConfirmedAt,
    status: s.status,
    disputeReason: s.disputeReason,
    createdByMemberId: s.createdByMemberId,
    idempotencyKey: s.idempotencyKey,
    version: s.version,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    ...(s.fromMember ? { fromMember: s.fromMember } : {}),
    ...(s.toMember ? { toMember: s.toMember } : {}),
  };
}

/**
 * Cases #22, #24, #25, #26, #27:
 * Returns net balances (recomputed from full ledger excluding DISPUTED & deleted),
 * minimal settlement plan (<= n-1 transfers), all recorded settlements, and disputed items separately.
 */
export async function getGroupSettlementSummary(userId: string, groupId: string) {
  await requireGroupMember(userId, groupId, { allowLeftWithDues: true });

  // Always recompute net balances from full expense + confirmed settlement log
  const balances = await getGroupBalances(userId, groupId);
  const plan = computeMinimalSettlements(
    balances.map((b) => ({
      memberId: b.memberId,
      netBalancePaise: b.netBalancePaise,
    })),
  );

  const [settlements, disputedExpenses] = await Promise.all([
    prisma.settlement.findMany({
      where: { groupId },
      orderBy: { createdAt: 'desc' },
      include: {
        fromMember: { select: { id: true, displayName: true, status: true, isGuest: true } },
        toMember: { select: { id: true, displayName: true, status: true, isGuest: true } },
      },
    }),
    prisma.expense.findMany({
      where: { groupId, status: ExpenseStatus.DISPUTED, deletedAt: null },
      orderBy: { expenseDate: 'desc' },
      select: {
        id: true,
        title: true,
        totalAmountPaise: true,
        expenseDate: true,
        notes: true,
        splits: {
          where: { disputeReason: { not: null } },
          select: { memberId: true, disputeReason: true },
        },
      },
    }),
  ]);

  const serializedSettlements = settlements.map(serializeSettlement);
  const disputedSettlements = serializedSettlements.filter(
    (s) => s.status === SettlementStatus.DISPUTED,
  );

  return {
    balances,
    plan,
    settlements: serializedSettlements,
    disputedExpenses: disputedExpenses.map((e) => ({
      ...e,
      totalAmountPaise: Number(e.totalAmountPaise),
    })),
    disputedSettlements,
  };
}

/**
 * Case #24, #25, #26:
 * Only the payer may create a settlement as "I paid".
 * Starts as PENDING_CONFIRMATION (0 effect on balances until receiver confirms).
 */
export async function createSettlement(
  userId: string,
  groupId: string,
  input: CreateSettlementInput,
) {
  const actor = await requireGroupMember(userId, groupId, { allowLeftWithDues: true });

  if (input.fromMemberId && input.fromMemberId !== actor.id) {
    throw new ForbiddenError('Only the payer may record a settlement as "I paid"');
  }

  const fromMemberId = actor.id;
  const toMemberId = input.toMemberId;
  if (fromMemberId === toMemberId) {
    throw new BadRequestError('INVALID_SETTLEMENT_PAIR', 'Cannot record a settlement to yourself');
  }

  const recipient = await prisma.groupMember.findFirst({
    where: {
      id: toMemberId,
      groupId,
      status: { in: [MemberStatus.ACTIVE, MemberStatus.LEFT_WITH_DUES] },
    },
  });
  if (!recipient) {
    throw new BadRequestError(
      'INVALID_SETTLEMENT_MEMBER',
      'Recipient member does not belong to this group',
    );
  }

  return prisma.$transaction(async (tx) => {
    if (input.idempotencyKey) {
      const existing = await tx.settlement.findFirst({
        where: { groupId, idempotencyKey: input.idempotencyKey },
        include: {
          fromMember: { select: { id: true, displayName: true, status: true, isGuest: true } },
          toMember: { select: { id: true, displayName: true, status: true, isGuest: true } },
        },
      });
      if (existing) {
        return { settlement: serializeSettlement(existing), deduplicated: true };
      }
    }

    const now = new Date();
    const created = await tx.settlement.create({
      data: {
        groupId,
        fromMemberId,
        toMemberId,
        amountPaise: BigInt(input.amountPaise),
        paymentNote: input.paymentNote?.trim() || null,
        payerConfirmed: true,
        payerConfirmedAt: now,
        receiverConfirmed: false,
        status: SettlementStatus.PENDING_CONFIRMATION,
        createdByMemberId: actor.id,
        idempotencyKey: input.idempotencyKey ?? null,
      },
      include: {
        fromMember: { select: { id: true, displayName: true, status: true, isGuest: true } },
        toMember: { select: { id: true, displayName: true, status: true, isGuest: true } },
      },
    });

    await recordAuditLog(tx, {
      groupId,
      actorMemberId: actor.id,
      actorUserId: userId,
      entityType: AuditEntityType.SETTLEMENT,
      entityId: created.id,
      action: 'SETTLEMENT_CREATED',
      afterState: {
        fromMemberId,
        toMemberId,
        amountPaise: created.amountPaise.toString(),
        status: created.status,
        version: created.version,
      },
    });

    await createNotifications(tx, [
      {
        groupId,
        recipientMemberId: toMemberId,
        type: 'SETTLEMENT_PENDING_CONFIRMATION',
        title: `Settlement payment recorded by ${actor.displayName}`,
        body: `${actor.displayName} marked ₹${(input.amountPaise / 100).toFixed(2)} as paid to you. Confirm once received.`,
        entityType: AuditEntityType.SETTLEMENT,
        entityId: created.id,
      },
    ]);

    return { settlement: serializeSettlement(created), deduplicated: false };
  });
}

/**
 * Enforces receiver-only confirmation/dispute for settlements, with the simplest
 * safe rule for login-less guest members:
 * - Registered receiver: ONLY `toMember` may confirm or dispute.
 * - Unclaimed guest receiver (`isGuest && userId === null`): an active group ADMIN
 *   who is NOT the payer (`actor.id !== fromMemberId`) may act on behalf of the guest.
 */
function assertReceiverOrGuestAdmin(
  actor: { id: string; role: MemberRole; status: MemberStatus },
  existing: {
    fromMemberId: string;
    toMemberId: string;
    toMember: { isGuest: boolean; userId: string | null };
  },
  actionLabel: string,
): { onBehalfOfGuest: boolean } {
  if (actor.id === existing.fromMemberId) {
    throw new ForbiddenError(
      `The payer cannot ${actionLabel} their own payment; only the receiver can ${actionLabel}`,
    );
  }
  if (actor.id === existing.toMemberId) {
    return { onBehalfOfGuest: false };
  }
  if (
    existing.toMember.isGuest &&
    existing.toMember.userId === null &&
    actor.role === MemberRole.ADMIN &&
    actor.status === MemberStatus.ACTIVE
  ) {
    return { onBehalfOfGuest: true };
  }
  throw new ForbiddenError(`Only the receiver of this settlement can ${actionLabel} it`);
}

/**
 * Case #24, #25, #26:
 * Only the RECEIVER (or an active non-payer ADMIN for an unclaimed guest) may confirm "I received".
 * Payer and non-admin third parties are rejected (403).
 * Uses optimistic concurrency CAS (`version`). Only CONFIRMED settlements affect balances.
 */
export async function confirmSettlement(
  userId: string,
  groupId: string,
  settlementId: string,
  input: ConfirmSettlementInput,
) {
  const actor = await requireGroupMember(userId, groupId, { allowLeftWithDues: true });

  const existing = await prisma.settlement.findFirst({
    where: { id: settlementId, groupId },
    include: {
      toMember: { select: { isGuest: true, userId: true } },
    },
  });
  if (!existing) {
    throw new NotFoundError('Settlement not found');
  }

  const { onBehalfOfGuest } = assertReceiverOrGuestAdmin(actor, existing, 'confirm');
  if (existing.status !== SettlementStatus.PENDING_CONFIRMATION) {
    throw new ConflictError(
      'SETTLEMENT_NOT_PENDING',
      `Settlement is already ${existing.status}`,
    );
  }

  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const cas = await tx.settlement.updateMany({
      where: {
        id: existing.id,
        groupId,
        version: input.version,
        status: SettlementStatus.PENDING_CONFIRMATION,
      },
      data: {
        receiverConfirmed: true,
        receiverConfirmedAt: now,
        status: SettlementStatus.CONFIRMED,
        version: { increment: 1 },
      },
    });
    if (cas.count === 0) {
      throw new ConflictError(
        'VERSION_CONFLICT',
        'Concurrent settlement modification detected. Refresh and try again.',
      );
    }

    const updated = await tx.settlement.findUniqueOrThrow({
      where: { id: existing.id },
      include: {
        fromMember: { select: { id: true, displayName: true, status: true, isGuest: true } },
        toMember: { select: { id: true, displayName: true, status: true, isGuest: true } },
      },
    });

    await recordAuditLog(tx, {
      groupId,
      actorMemberId: actor.id,
      actorUserId: userId,
      entityType: AuditEntityType.SETTLEMENT,
      entityId: existing.id,
      action: 'SETTLEMENT_CONFIRMED',
      beforeState: { status: existing.status, version: existing.version },
      afterState: { status: updated.status, version: updated.version },
      metadata: onBehalfOfGuest ? { onBehalfOfGuestMemberId: existing.toMemberId } : undefined,
    });

    await createNotifications(tx, [
      {
        groupId,
        recipientMemberId: existing.fromMemberId,
        type: 'SETTLEMENT_CONFIRMED',
        title: `Settlement confirmed by ${actor.displayName}`,
        body: `${actor.displayName} confirmed receipt of ₹${(Number(existing.amountPaise) / 100).toFixed(2)}.`,
        entityType: AuditEntityType.SETTLEMENT,
        entityId: existing.id,
      },
    ]);

    return serializeSettlement(updated);
  });
}

/**
 * Case #25:
 * Receiver (or active non-payer ADMIN for an unclaimed guest) disputes a recorded settlement -> status = DISPUTED.
 */
export async function disputeSettlement(
  userId: string,
  groupId: string,
  settlementId: string,
  input: DisputeSettlementInput,
) {
  const actor = await requireGroupMember(userId, groupId, { allowLeftWithDues: true });

  const existing = await prisma.settlement.findFirst({
    where: { id: settlementId, groupId },
    include: {
      toMember: { select: { isGuest: true, userId: true } },
    },
  });
  if (!existing) {
    throw new NotFoundError('Settlement not found');
  }

  const { onBehalfOfGuest } = assertReceiverOrGuestAdmin(actor, existing, 'dispute');
  if (existing.status !== SettlementStatus.PENDING_CONFIRMATION) {
    throw new ConflictError(
      'SETTLEMENT_NOT_PENDING',
      `Settlement is already ${existing.status}`,
    );
  }

  const reason = input.reason.trim();
  return prisma.$transaction(async (tx) => {
    const cas = await tx.settlement.updateMany({
      where: {
        id: existing.id,
        groupId,
        version: input.version,
        status: SettlementStatus.PENDING_CONFIRMATION,
      },
      data: {
        status: SettlementStatus.DISPUTED,
        disputeReason: reason,
        version: { increment: 1 },
      },
    });
    if (cas.count === 0) {
      throw new ConflictError(
        'VERSION_CONFLICT',
        'Concurrent settlement modification detected. Refresh and try again.',
      );
    }

    const updated = await tx.settlement.findUniqueOrThrow({
      where: { id: existing.id },
      include: {
        fromMember: { select: { id: true, displayName: true, status: true, isGuest: true } },
        toMember: { select: { id: true, displayName: true, status: true, isGuest: true } },
      },
    });

    await recordAuditLog(tx, {
      groupId,
      actorMemberId: actor.id,
      actorUserId: userId,
      entityType: AuditEntityType.SETTLEMENT,
      entityId: existing.id,
      action: 'SETTLEMENT_DISPUTED',
      beforeState: { status: existing.status, version: existing.version },
      afterState: { status: updated.status, disputeReason: reason, version: updated.version },
      metadata: onBehalfOfGuest ? { onBehalfOfGuestMemberId: existing.toMemberId } : undefined,
    });

    await createNotifications(tx, [
      {
        groupId,
        recipientMemberId: existing.fromMemberId,
        type: 'SETTLEMENT_DISPUTED',
        title: `Settlement disputed by ${actor.displayName}`,
        body: `${actor.displayName} disputed the ₹${(Number(existing.amountPaise) / 100).toFixed(2)} settlement: ${reason}`,
        entityType: AuditEntityType.SETTLEMENT,
        entityId: existing.id,
      },
    ]);

    return serializeSettlement(updated);
  });
}
