import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { readJsonWithLimit } from '@/lib/requestBody';
import { enforceRateLimit } from '@/lib/rateLimit';
import { requireUser, verifySameOrigin } from '@/lib/auth/guards';
import { createInvitationSchema, uuidSchema } from '@/lib/validation/phase1Schemas';
import { createInvitation, listGroupInvitations } from '@/services/invitationService';

export async function GET(
  req: Request,
  context: { params: Promise<{ groupId: string }> },
) {
  try {
    const user = await requireUser(req);
    const { groupId } = await context.params;
    const validGroupId = uuidSchema.parse(groupId);
    const invitations = await listGroupInvitations(user.id, validGroupId);
    return NextResponse.json({ invitations });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(
  req: Request,
  context: { params: Promise<{ groupId: string }> },
) {
  try {
    verifySameOrigin(req);
    const user = await requireUser(req);
    const { groupId } = await context.params;
    const validGroupId = uuidSchema.parse(groupId);
    enforceRateLimit(`invites:create:${user.id}`, 10, 60_000);

    const body = await readJsonWithLimit(req);
    const parsed = createInvitationSchema.parse(body);
    const invitation = await createInvitation(user.id, validGroupId, parsed);

    return NextResponse.json({ invitation }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
