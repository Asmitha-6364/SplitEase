import {
  AuditEntityType,
  ConsentActionType,
  ConsentStatus,
  MemberStatus,
  Prisma,
} from '@prisma/client';
import { prisma } from '@/lib/prisma';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '@/lib/errors';
import { requireGroupAdmin, requireGroupMember } from '@/lib/auth/guards';
import { computeConsentRequirement } from '@/domain/auth/rbac';
import { recordAuditLog } from './auditService';
import { computeDepartureStatusInTx } from './membershipService';
import { createNotifications } from './notificationService';
import type { z } from 'zod';
import type { createConsentRequestSchema } from '@/lib/validation/phase4Schemas';

export type CreateConsentInput = z.infer<typeof createConsentRequestSchema>;

const CONSENT_TTL_MS = 72 * 60 * 60 * 1000;

async function executeApprovedConsentAction(
  tx: Prisma.TransactionClient,
  params: {
    groupId: string;
    actionType: ConsentActionType;
    targetMemberId: string | null;
    payload: Record<string, unknown>;
    actorMemberId: string;
    actorUserId: string;
    requestId: string;
  },
) {
  const now = new Date();
  if (params.actionType === ConsentActionType.REMOVE_MEMBER) {
    if (!params.targetMemberId) {
      throw new BadRequestError('MISSING_TARGET_MEMBER', 'Missing target member');
    }
    const { nextStatus, netBalancePaise } = await computeDepartureStatusInTx(
      tx,
      params.groupId,
      params.targetMemberId,
    );
    const updated = await tx.groupMember.update({
      where: { id: params.targetMemberId },
      data: {
        status: nextStatus,
        leftAt: now,
      },
    });
    await recordAuditLog(tx, {
      groupId: params.groupId,
      actorMemberId: params.actorMemberId,
      actorUserId: params.actorUserId,
      entityType: AuditEntityType.MEMBER,
      entityId: updated.id,
      action: 'MEMBER_REMOVED_WITH_CONSENT',
      afterState: {
        status: nextStatus,
        leftAt: now.toISOString(),
        netBalancePaise,
        consentRequestId: params.requestId,
      },
    });
  } else if (params.actionType === ConsentActionType.CHANGE_AUTO_ACCEPT) {
    const hours = Number(params.payload.autoAcceptHours);
    if (!Number.isInteger(hours) || hours < 1 || hours > 720) {
      throw new BadRequestError('INVALID_AUTO_ACCEPT_HOURS', 'Invalid autoAcceptHours value');
    }
    const before = await tx.group.findUnique({ where: { id: params.groupId } });
    await tx.group.update({
      where: { id: params.groupId },
      data: { autoAcceptHours: hours },
    });
    await recordAuditLog(tx, {
      groupId: params.groupId,
      actorMemberId: params.actorMemberId,
      actorUserId: params.actorUserId,
      entityType: AuditEntityType.GROUP,
      entityId: params.groupId,
      action: 'AUTO_ACCEPT_HOURS_CHANGED',
      beforeState: { autoAcceptHours: before?.autoAcceptHours },
      afterState: { autoAcceptHours: hours, consentRequestId: params.requestId },
    });
  }
}

export async function createConsentRequest(
  userId: string,
  groupId: string,
  input: CreateConsentInput,
) {
  const admin = await requireGroupAdmin(userId, groupId);

  const activeMembers = await prisma.groupMember.findMany({
    where: { groupId, status: MemberStatus.ACTIVE },
    select: { id: true, role: true, status: true, displayName: true },
  });

  const targetMemberId = input.actionType === 'REMOVE_MEMBER' ? input.targetMemberId : null;
  const { eligibleVoterIds, requiredApprovals } = computeConsentRequirement({
    actionType: input.actionType as ConsentActionType,
    activeMembers,
    requesterMemberId: admin.id,
    targetMemberId,
  });

  const payload =
    input.actionType === 'REMOVE_MEMBER'
      ? { targetMemberId: input.targetMemberId }
      : { autoAcceptHours: input.autoAcceptHours };

  const expiresAt = new Date(Date.now() + CONSENT_TTL_MS);

  return prisma.$transaction(async (tx) => {
    const initialStatus = requiredApprovals === 0 ? ConsentStatus.APPROVED : ConsentStatus.PENDING;

    const request = await tx.adminConsentRequest.create({
      data: {
        groupId,
        requestedByMemberId: admin.id,
        targetMemberId,
        actionType: input.actionType as ConsentActionType,
        payload,
        requiredApprovals,
        approvedByMemberIds: [],
        status: initialStatus,
        expiresAt,
      },
    });

    await recordAuditLog(tx, {
      groupId,
      actorMemberId: admin.id,
      actorUserId: userId,
      entityType: AuditEntityType.CONSENT,
      entityId: request.id,
      action: 'CONSENT_REQUEST_CREATED',
      afterState: {
        actionType: request.actionType,
        requiredApprovals,
        status: initialStatus,
        payload,
      },
    });

    if (initialStatus === ConsentStatus.APPROVED) {
      await executeApprovedConsentAction(tx, {
        groupId,
        actionType: request.actionType,
        targetMemberId,
        payload,
        actorMemberId: admin.id,
        actorUserId: userId,
        requestId: request.id,
      });
    } else {
      await createNotifications(
        tx,
        eligibleVoterIds.map((voterId) => ({
          groupId,
          recipientMemberId: voterId,
          type: 'CONSENT_REQUIRED',
          title: `Admin action needs consent: ${request.actionType}`,
          body: `${admin.displayName} requested ${request.actionType}. ${requiredApprovals} approval(s) required.`,
          entityType: AuditEntityType.CONSENT,
          entityId: request.id,
        })),
      );
    }

    return request;
  });
}

export async function respondToConsentRequest(
  userId: string,
  groupId: string,
  requestId: string,
  decision: 'APPROVE' | 'REJECT',
) {
  const voter = await requireGroupMember(userId, groupId);

  const preCheck = await prisma.adminConsentRequest.findFirst({
    where: { id: requestId, groupId },
  });
  if (!preCheck) {
    throw new NotFoundError('Consent request not found');
  }
  if (preCheck.status === ConsentStatus.PENDING && preCheck.expiresAt.getTime() <= Date.now()) {
    await prisma.adminConsentRequest.updateMany({
      where: { id: preCheck.id, status: ConsentStatus.PENDING },
      data: { status: ConsentStatus.EXPIRED },
    });
    throw new BadRequestError('CONSENT_EXPIRED', 'Consent request has expired');
  }

  return prisma.$transaction(async (tx) => {
    // Serialize concurrent votes on the same request row so execution happens at most once
    await tx.$queryRaw`
      SELECT id FROM admin_consent_requests
      WHERE id = ${requestId}::uuid AND group_id = ${groupId}::uuid
      FOR UPDATE
    `;

    const reqRow = await tx.adminConsentRequest.findFirst({
      where: { id: requestId, groupId },
    });

    if (!reqRow) {
      throw new NotFoundError('Consent request not found');
    }
    if (reqRow.status !== ConsentStatus.PENDING) {
      throw new ConflictError('CONSENT_NOT_PENDING', `Consent request is already ${reqRow.status}`);
    }
    if (reqRow.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestError('CONSENT_EXPIRED', 'Consent request has expired');
    }

    if (voter.id === reqRow.requestedByMemberId) {
      throw new ForbiddenError('The requester cannot vote on their own consent request');
    }
    if (reqRow.targetMemberId && voter.id === reqRow.targetMemberId) {
      throw new ForbiddenError('The target member cannot vote on this consent request');
    }

    if (decision === 'REJECT') {
      const rejected = await tx.adminConsentRequest.update({
        where: { id: reqRow.id },
        data: { status: ConsentStatus.REJECTED },
      });
      await recordAuditLog(tx, {
        groupId,
        actorMemberId: voter.id,
        actorUserId: userId,
        entityType: AuditEntityType.CONSENT,
        entityId: reqRow.id,
        action: 'CONSENT_REQUEST_REJECTED',
      });
      return rejected;
    }

    if (reqRow.approvedByMemberIds.includes(voter.id)) {
      throw new ConflictError('ALREADY_VOTED', 'You have already approved this request');
    }

    const updatedApprovers = [...reqRow.approvedByMemberIds, voter.id];
    const reachedThreshold = updatedApprovers.length >= reqRow.requiredApprovals;

    const updated = await tx.adminConsentRequest.update({
      where: { id: reqRow.id },
      data: {
        approvedByMemberIds: updatedApprovers,
        status: reachedThreshold ? ConsentStatus.APPROVED : ConsentStatus.PENDING,
      },
    });

    await recordAuditLog(tx, {
      groupId,
      actorMemberId: voter.id,
      actorUserId: userId,
      entityType: AuditEntityType.CONSENT,
      entityId: reqRow.id,
      action: reachedThreshold ? 'CONSENT_REQUEST_APPROVED' : 'CONSENT_VOTE_RECORDED',
      afterState: { approvals: updatedApprovers.length, required: reqRow.requiredApprovals },
    });

    if (reachedThreshold) {
      await executeApprovedConsentAction(tx, {
        groupId,
        actionType: reqRow.actionType,
        targetMemberId: reqRow.targetMemberId,
        payload: (reqRow.payload ?? {}) as Record<string, unknown>,
        actorMemberId: voter.id,
        actorUserId: userId,
        requestId: reqRow.id,
      });
    }

    return updated;
  });
}

export async function listGroupConsentRequests(userId: string, groupId: string) {
  await requireGroupMember(userId, groupId);
  return prisma.adminConsentRequest.findMany({
    where: { groupId },
    orderBy: { createdAt: 'desc' },
    include: {
      requestedBy: { select: { id: true, displayName: true } },
      targetMember: { select: { id: true, displayName: true } },
    },
  });
}
