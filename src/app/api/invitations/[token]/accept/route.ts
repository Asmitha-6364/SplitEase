import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { enforceRateLimit } from '@/lib/rateLimit';
import { requireUser, verifySameOrigin } from '@/lib/auth/guards';
import { acceptInvitation } from '@/services/invitationService';

export async function POST(
  req: Request,
  context: { params: Promise<{ token: string }> },
) {
  try {
    verifySameOrigin(req);
    const user = await requireUser(req);
    enforceRateLimit(`invites:accept:${user.id}`, 10, 60_000);
    const { token } = await context.params;
    const result = await acceptInvitation(user, token);
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    return handleApiError(err);
  }
}
