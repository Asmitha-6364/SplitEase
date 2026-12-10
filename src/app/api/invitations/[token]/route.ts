import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { enforceRateLimit, getClientIp } from '@/lib/rateLimit';
import { getInvitationPreview } from '@/services/invitationService';

export async function GET(
  req: Request,
  context: { params: Promise<{ token: string }> },
) {
  try {
    enforceRateLimit(`invites:preview:${getClientIp(req)}`, 30, 60_000);
    const { token } = await context.params;
    const invitation = await getInvitationPreview(token);
    return NextResponse.json({ invitation });
  } catch (err) {
    return handleApiError(err);
  }
}
