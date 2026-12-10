import { AuditEntityType, Prisma, PrismaClient } from '@prisma/client';
import { prisma } from '@/lib/prisma';

type DbClient = Prisma.TransactionClient | PrismaClient;

export function toAuditJson(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === undefined || value === null) return undefined;
  return JSON.parse(
    JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
  ) as Prisma.InputJsonValue;
}

export interface RecordAuditInput {
  groupId: string;
  actorMemberId?: string | null;
  actorUserId?: string | null;
  entityType: AuditEntityType;
  entityId: string;
  action: string;
  beforeState?: unknown;
  afterState?: unknown;
  metadata?: unknown;
}

export async function recordAuditLog(db: DbClient, input: RecordAuditInput) {
  return db.auditLog.create({
    data: {
      groupId: input.groupId,
      actorMemberId: input.actorMemberId ?? null,
      actorUserId: input.actorUserId ?? null,
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      beforeState: toAuditJson(input.beforeState),
      afterState: toAuditJson(input.afterState),
      metadata: toAuditJson(input.metadata),
    },
  });
}

export async function listGroupAuditLogs(
  groupId: string,
  limit = 50,
  entityId?: string,
) {
  return prisma.auditLog.findMany({
    where: {
      groupId,
      ...(entityId ? { entityId } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: Math.min(Math.max(limit, 1), 200),
    include: {
      actorMember: {
        select: { id: true, displayName: true },
      },
    },
  });
}
