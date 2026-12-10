import { AuditEntityType, InviteStatus, MemberRole, MemberStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { BadRequestError, ConflictError, NotFoundError } from '@/lib/errors';
import { requireGroupMember } from '@/lib/auth/guards';
import { generateOpaqueToken, hashToken } from '@/lib/auth/session';
import { recordAuditLog } from './auditService';

export async function createInvitation(
  userId: string,
  groupId: string,
  input: { guestMemberId?: string; invitedEmail?: string; expiresInHours?: number },
) {
  const actor = await requireGroupMember(userId, groupId);
  const expiresInHours = input.expiresInHours ?? 72;

  if (input.guestMemberId) {
    const guest = await prisma.groupMember.findFirst({
      where: {
        id: input.guestMemberId,
        groupId,
        status: MemberStatus.ACTIVE,
      },
    });
    if (!guest) {
      throw new NotFoundError('Guest member not found in this group');
    }
    if (!guest.isGuest || guest.userId !== null) {
      throw new ConflictError('GUEST_ALREADY_CLAIMED', 'This member has already been claimed by an account');
    }
  }

  const rawToken = generateOpaqueToken(24);
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + expiresInHours * 60 * 60 * 1000);

  const invitation = await prisma.$transaction(async (tx) => {
    const created = await tx.invitation.create({
      data: {
        groupId,
        guestMemberId: input.guestMemberId ?? null,
        invitedEmail: input.invitedEmail?.trim().toLowerCase() || null,
        tokenHash,
        invitedByMemberId: actor.id,
        status: InviteStatus.PENDING,
        expiresAt,
      },
      include: {
        guestMember: {
          select: { id: true, displayName: true },
        },
      },
    });

    await recordAuditLog(tx, {
      groupId,
      actorMemberId: actor.id,
      actorUserId: userId,
      entityType: AuditEntityType.INVITATION,
      entityId: created.id,
      action: 'INVITATION_CREATED',
      afterState: {
        invitationId: created.id,
        guestMemberId: created.guestMemberId,
        expiresAt: created.expiresAt,
      },
    });

    return created;
  });

  return {
    id: invitation.id,
    groupId: invitation.groupId,
    guestMember: invitation.guestMember,
    invitedEmail: invitation.invitedEmail,
    status: invitation.status,
    expiresAt: invitation.expiresAt,
    rawToken,
  };
}

export async function listGroupInvitations(userId: string, groupId: string) {
  await requireGroupMember(userId, groupId);
  return prisma.invitation.findMany({
    where: { groupId },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      guestMemberId: true,
      invitedEmail: true,
      status: true,
      expiresAt: true,
      acceptedAt: true,
      createdAt: true,
      guestMember: {
        select: { id: true, displayName: true },
      },
    },
  });
}

export async function getInvitationPreview(rawToken: string) {
  const tokenHash = hashToken(rawToken);
  const invite = await prisma.invitation.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      status: true,
      expiresAt: true,
      group: {
        select: { id: true, name: true },
      },
      guestMember: {
        select: { id: true, displayName: true },
      },
    },
  });

  if (!invite) {
    throw new NotFoundError('Invitation not found');
  }

  const isExpired = invite.expiresAt.getTime() <= Date.now();
  return {
    id: invite.id,
    status: isExpired && invite.status === InviteStatus.PENDING ? InviteStatus.EXPIRED : invite.status,
    expiresAt: invite.expiresAt,
    groupName: invite.group.name,
    guestDisplayName: invite.guestMember?.displayName ?? null,
  };
}

export async function acceptInvitation(user: { id: string; name: string }, rawToken: string) {
  const tokenHash = hashToken(rawToken);

  return prisma.$transaction(async (tx) => {
    const invite = await tx.invitation.findUnique({
      where: { tokenHash },
      include: {
        guestMember: true,
      },
    });

    if (!invite) {
      throw new NotFoundError('Invitation not found');
    }

    if (invite.status !== InviteStatus.PENDING) {
      throw new ConflictError('INVITE_NOT_PENDING', `Invitation is already ${invite.status.toLowerCase()}`);
    }

    if (invite.expiresAt.getTime() <= Date.now()) {
      await tx.invitation.update({
        where: { id: invite.id },
        data: { status: InviteStatus.EXPIRED },
      });
      throw new BadRequestError('INVITE_EXPIRED', 'This invitation link has expired');
    }

    const existingMembership = await tx.groupMember.findFirst({
      where: {
        groupId: invite.groupId,
        userId: user.id,
        status: { in: [MemberStatus.ACTIVE, MemberStatus.LEFT_WITH_DUES] },
      },
    });

    if (existingMembership) {
      throw new ConflictError('ALREADY_GROUP_MEMBER', 'You are already a member of this group');
    }

    let member;
    let auditAction: string;

    if (invite.guestMemberId) {
      const guest = await tx.groupMember.findUnique({
        where: { id: invite.guestMemberId },
      });
      if (!guest || !guest.isGuest || guest.userId !== null) {
        throw new ConflictError('GUEST_ALREADY_CLAIMED', 'This guest slot has already been claimed');
      }

      member = await tx.groupMember.update({
        where: { id: guest.id },
        data: {
          userId: user.id,
          isGuest: false,
          claimedAt: new Date(),
        },
      });
      auditAction = 'GUEST_CLAIMED';
    } else {
      member = await tx.groupMember.create({
        data: {
          groupId: invite.groupId,
          userId: user.id,
          displayName: user.name,
          isGuest: false,
          role: MemberRole.MEMBER,
          status: MemberStatus.ACTIVE,
          joinedAt: new Date(),
        },
      });
      auditAction = 'MEMBER_JOINED';
    }

    await tx.invitation.update({
      where: { id: invite.id },
      data: {
        status: InviteStatus.ACCEPTED,
        acceptedByUserId: user.id,
        acceptedAt: new Date(),
      },
    });

    await recordAuditLog(tx, {
      groupId: invite.groupId,
      actorMemberId: member.id,
      actorUserId: user.id,
      entityType: AuditEntityType.MEMBER,
      entityId: member.id,
      action: auditAction,
      afterState: {
        memberId: member.id,
        displayName: member.displayName,
        claimedFromGuest: Boolean(invite.guestMemberId),
      },
    });

    return { groupId: invite.groupId, member };
  });
}
