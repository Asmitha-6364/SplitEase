import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { requireUser } from '@/lib/auth/guards';
import { uuidSchema } from '@/lib/validation/phase1Schemas';
import { getGroupDetails } from '@/services/groupService';

export async function GET(
  req: Request,
  context: { params: Promise<{ groupId: string }> },
) {
  try {
    const user = await requireUser(req);
    const { groupId } = await context.params;
    const validGroupId = uuidSchema.parse(groupId);
    const result = await getGroupDetails(user.id, validGroupId);
    return NextResponse.json(result);
  } catch (err) {
    return handleApiError(err);
  }
}
