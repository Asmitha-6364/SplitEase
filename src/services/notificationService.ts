import { AuditEntityType, Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { requireGroupMember } from '@/lib/auth/guards';

type DbClient = Prisma.TransactionClient | PrismaClient;

export interface NotificationInput {
  groupId: string;
  recipientMemberId: string;
  type: string;
  title: string;
  body: string;
  entityType?: AuditEntityType;
  entityId?: string;
}

export async function createNotifications(db: DbClient, items: NotificationInput[]) {
  if (items.length === 0) return;
  await db.notification.createMany({
    data: items.map((n) => ({
      groupId: n.groupId,
      recipientMemberId: n.recipientMemberId,
      type: n.type,
      title: n.title.slice(0, 200),
      body: n.body,
      entityType: n.entityType ?? null,
      entityId: n.entityId ?? null,
    })),
  });
}

export async function listMemberNotifications(userId: string, groupId: string) {
  const member = await requireGroupMember(userId, groupId, { allowLeftWithDues: true });
  return prisma.notification.findMany({
    where: { groupId, recipientMemberId: member.id },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
}

export async function markNotificationsRead(userId: string, groupId: string, notificationIds?: string[]) {
  const member = await requireGroupMember(userId, groupId, { allowLeftWithDues: true });
  return prisma.notification.updateMany({
    where: {
      groupId,
      recipientMemberId: member.id,
      readAt: null,
      ...(notificationIds && notificationIds.length > 0 ? { id: { in: notificationIds } } : {}),
    },
    data: { readAt: new Date() },
  });
}
