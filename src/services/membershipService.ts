import {
  AuditEntityType,
  MemberRole,
  MemberStatus,
  Prisma,
  SettlementStatus,
} from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { ConflictError } from '@/lib/errors';
import { requireGroupMember } from '@/lib/auth/guards';
import { computeGroupBalances, LedgerExpenseStatus } from '@/domain/money/balanceEngine';
import { recordAuditLog } from './auditService';

/**
 * Case #29: Determines departure status based on exact ledger balance.
 * Non-zero balance -> LEFT_WITH_DUES; zero balance -> REMOVED.
 */
export async function computeDepartureStatusInTx(
  tx: Prisma.TransactionClient,
  groupId: string,
  memberId: string,
): Promise<{ nextStatus: MemberStatus; netBalancePaise: number }> {
  const [members, expenses, confirmedSettlements] = await Promise.all([
    tx.groupMember.findMany({
      where: { groupId, status: { not: MemberStatus.REMOVED } },
      select: { id: true },
    }),
    tx.expense.findMany({
      where: { groupId, deletedAt: null },
      include: { payers: true, splits: true },
    }),
    tx.settlement.findMany({
      where: { groupId, status: SettlementStatus.CONFIRMED },
      select: { fromMemberId: true, toMemberId: true, amountPaise: true },
    }),
  ]);

  const balances = computeGroupBalances(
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

  const netBalancePaise = balances.find((b) => b.memberId === memberId)?.netBalancePaise ?? 0;
  const nextStatus = netBalancePaise !== 0 ? MemberStatus.LEFT_WITH_DUES : MemberStatus.REMOVED;
  return { nextStatus, netBalancePaise };
}

/**
 * Case #29: Self leave-group action (no hard block on unpaid dues).
 */
export async function leaveGroup(userId: string, groupId: string) {
  const actor = await requireGroupMember(userId, groupId, { allowLeftWithDues: false });
  const now = new Date();

  return prisma.$transaction(async (tx) => {
    const { nextStatus, netBalancePaise } = await computeDepartureStatusInTx(tx, groupId, actor.id);

    const updated = await tx.groupMember.update({
      where: { id: actor.id },
      data: {
        status: nextStatus,
        leftAt: now,
      },
    });

    await recordAuditLog(tx, {
      groupId,
      actorMemberId: actor.id,
      actorUserId: userId,
      entityType: AuditEntityType.MEMBER,
      entityId: actor.id,
      action: nextStatus === MemberStatus.LEFT_WITH_DUES ? 'MEMBER_LEFT_WITH_DUES' : 'MEMBER_LEFT_GROUP',
      beforeState: { status: actor.status, leftAt: null },
      afterState: {
        status: nextStatus,
        leftAt: now.toISOString(),
        netBalancePaise,
      },
    });

    return { member: updated, netBalancePaise };
  });
}

export async function addGuestMember(
  userId: string,
  groupId: string,
  input: { displayName: string },
) {
  const actor = await requireGroupMember(userId, groupId);
  const displayName = input.displayName.trim();

  const existingName = await prisma.groupMember.findFirst({
    where: {
      groupId,
      status: MemberStatus.ACTIVE,
      displayName: { equals: displayName, mode: 'insensitive' },
    },
  });

  if (existingName) {
    throw new ConflictError(
      'DUPLICATE_MEMBER_NAME',
      `An active member named "${displayName}" already exists in this group`,
    );
  }

  return prisma.$transaction(async (tx) => {
    const guest = await tx.groupMember.create({
      data: {
        groupId,
        userId: null,
        displayName,
        isGuest: true,
        role: MemberRole.MEMBER,
        status: MemberStatus.ACTIVE,
        joinedAt: new Date(),
      },
    });

    await recordAuditLog(tx, {
      groupId,
      actorMemberId: actor.id,
      actorUserId: userId,
      entityType: AuditEntityType.MEMBER,
      entityId: guest.id,
      action: 'GUEST_ADDED',
      afterState: {
        memberId: guest.id,
        displayName: guest.displayName,
        isGuest: true,
      },
    });

    return guest;
  });
}
