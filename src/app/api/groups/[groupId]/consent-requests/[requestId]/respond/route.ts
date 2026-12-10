import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { readJsonWithLimit } from '@/lib/requestBody';
import { enforceRateLimit } from '@/lib/rateLimit';
import { requireUser, verifySameOrigin } from '@/lib/auth/guards';
import { uuidSchema } from '@/lib/validation/phase1Schemas';
import { respondConsentRequestSchema } from '@/lib/validation/phase4Schemas';
import { respondToConsentRequest } from '@/services/consentService';

export async function POST(
  req: Request,
  context: { params: Promise<{ groupId: string; requestId: string }> },
) {
  try {
    verifySameOrigin(req);
    const user = await requireUser(req);
    const { groupId, requestId } = await context.params;
    const validGroupId = uuidSchema.parse(groupId);
    const validRequestId = uuidSchema.parse(requestId);
    enforceRateLimit(`consent:respond:${user.id}`, 20, 60_000);

    const body = await readJsonWithLimit(req);
    const { decision } = respondConsentRequestSchema.parse(body);
    const request = await respondToConsentRequest(user.id, validGroupId, validRequestId, decision);
    return NextResponse.json({ request }, { status: 200 });
  } catch (err) {
    return handleApiError(err);
  }
}
