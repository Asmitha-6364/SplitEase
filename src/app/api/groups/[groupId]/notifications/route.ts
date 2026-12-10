import { NextResponse } from 'next/server';
import { z } from 'zod';
import { handleApiError } from '@/lib/errors';
import { readJsonWithLimit } from '@/lib/requestBody';
import { requireUser, verifySameOrigin } from '@/lib/auth/guards';
import { uuidSchema } from '@/lib/validation/phase1Schemas';
import { listMemberNotifications, markNotificationsRead } from '@/services/notificationService';

const markReadSchema = z.object({
  notificationIds: z.array(z.string().uuid()).optional(),
});

export async function GET(
  req: Request,
  context: { params: Promise<{ groupId: string }> },
) {
  try {
    const user = await requireUser(req);
    const { groupId } = await context.params;
    const validGroupId = uuidSchema.parse(groupId);
    const notifications = await listMemberNotifications(user.id, validGroupId);
    return NextResponse.json({ notifications });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ groupId: string }> },
) {
  try {
    verifySameOrigin(req);
    const user = await requireUser(req);
    const { groupId } = await context.params;
    const validGroupId = uuidSchema.parse(groupId);
    const body = await readJsonWithLimit(req);
    const { notificationIds } = markReadSchema.parse(body);
    await markNotificationsRead(user.id, validGroupId, notificationIds);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleApiError(err);
  }
}
