import { AuditEntityType, MemberRole, MemberStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { NotFoundError } from '@/lib/errors';
import { requireGroupMember } from '@/lib/auth/guards';
import { recordAuditLog } from './auditService';

export async function createGroup(
  user: { id: string; name: string },
  input: { name: string; description?: string; autoAcceptHours?: number },
) {
  return prisma.$transaction(async (tx) => {
    const group = await tx.group.create({
      data: {
        name: input.name.trim(),
        description: input.description?.trim() || null,
        autoAcceptHours: input.autoAcceptHours ?? 48,
        createdByUserId: user.id,
      },
    });

    const creatorMember = await tx.groupMember.create({
      data: {
        groupId: group.id,
        userId: user.id,
        displayName: user.name,
        isGuest: false,
        role: MemberRole.ADMIN,
        status: MemberStatus.ACTIVE,
        joinedAt: new Date(),
      },
    });

    await recordAuditLog(tx, {
      groupId: group.id,
      actorMemberId: creatorMember.id,
      actorUserId: user.id,
      entityType: AuditEntityType.GROUP,
      entityId: group.id,
      action: 'GROUP_CREATED',
      afterState: {
        name: group.name,
        autoAcceptHours: group.autoAcceptHours,
      },
    });

    return { group, membership: creatorMember };
  });
}

export async function listUserGroups(userId: string) {
  const memberships = await prisma.groupMember.findMany({
    where: {
      userId,
      status: { in: [MemberStatus.ACTIVE, MemberStatus.LEFT_WITH_DUES] },
    },
    include: {
      group: {
        include: {
          _count: {
            select: {
              members: {
                where: { status: { in: [MemberStatus.ACTIVE, MemberStatus.LEFT_WITH_DUES] } },
              },
            },
          },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  return memberships.map((m) => ({
    id: m.group.id,
    name: m.group.name,
    description: m.group.description,
    currency: m.group.currency,
    autoAcceptHours: m.group.autoAcceptHours,
    myMemberId: m.id,
    myRole: m.role,
    myStatus: m.status,
    memberCount: m.group._count.members,
    createdAt: m.group.createdAt,
  }));
}

export async function getGroupDetails(userId: string, groupId: string) {
  const myMembership = await requireGroupMember(userId, groupId, { allowLeftWithDues: true });

  const group = await prisma.group.findUnique({
    where: { id: groupId },
    include: {
      members: {
        where: { status: { not: MemberStatus.REMOVED } },
        orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          userId: true,
          displayName: true,
          isGuest: true,
          role: true,
          status: true,
          joinedAt: true,
          leftAt: true,
          claimedAt: true,
        },
      },
    },
  });

  if (!group) {
    throw new NotFoundError('Group not found');
  }

  return { group, myMembership };
}
