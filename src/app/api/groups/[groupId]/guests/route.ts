import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { readJsonWithLimit } from '@/lib/requestBody';
import { enforceRateLimit } from '@/lib/rateLimit';
import { requireUser, verifySameOrigin } from '@/lib/auth/guards';
import { addGuestSchema, uuidSchema } from '@/lib/validation/phase1Schemas';
import { addGuestMember } from '@/services/membershipService';

export async function POST(
  req: Request,
  context: { params: Promise<{ groupId: string }> },
) {
  try {
    verifySameOrigin(req);
    const user = await requireUser(req);
    const { groupId } = await context.params;
    const validGroupId = uuidSchema.parse(groupId);
    enforceRateLimit(`groups:guest:${user.id}`, 20, 60_000);

    const body = await readJsonWithLimit(req);
    const parsed = addGuestSchema.parse(body);
    const guest = await addGuestMember(user.id, validGroupId, parsed);

    return NextResponse.json({ guest }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
