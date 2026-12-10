import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { requireGroupMember, requireUser } from '@/lib/auth/guards';
import { uuidSchema } from '@/lib/validation/phase1Schemas';
import { listGroupAuditLogs } from '@/services/auditService';

export async function GET(
  req: Request,
  context: { params: Promise<{ groupId: string }> },
) {
  try {
    const user = await requireUser(req);
    const { groupId } = await context.params;
    const validGroupId = uuidSchema.parse(groupId);
    await requireGroupMember(user.id, validGroupId, { allowLeftWithDues: true });

    const url = new URL(req.url);
    const entityIdParam = url.searchParams.get('entityId');
    const validEntityId = entityIdParam ? uuidSchema.parse(entityIdParam) : undefined;

    const auditLogs = await listGroupAuditLogs(validGroupId, 50, validEntityId);
    return NextResponse.json({ auditLogs });
  } catch (err) {
    return handleApiError(err);
  }
}
