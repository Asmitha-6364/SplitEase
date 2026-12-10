import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { readJsonWithLimit } from '@/lib/requestBody';
import { enforceRateLimit } from '@/lib/rateLimit';
import { requireUser, verifySameOrigin } from '@/lib/auth/guards';
import { uuidSchema } from '@/lib/validation/phase1Schemas';
import { disputeSettlementSchema } from '@/lib/validation/phase5Schemas';
import { disputeSettlement } from '@/services/settlementService';

export async function POST(
  req: Request,
  context: { params: Promise<{ groupId: string; settlementId: string }> },
) {
  try {
    verifySameOrigin(req);
    const user = await requireUser(req);
    const { groupId, settlementId } = await context.params;
    const validGroupId = uuidSchema.parse(groupId);
    const validSettlementId = uuidSchema.parse(settlementId);
    enforceRateLimit(`settlements:dispute:${user.id}`, 20, 60_000);

    const body = await readJsonWithLimit(req);
    const parsed = disputeSettlementSchema.parse(body);
    const settlement = await disputeSettlement(user.id, validGroupId, validSettlementId, parsed);
    return NextResponse.json({ settlement }, { status: 200 });
  } catch (err) {
    return handleApiError(err);
  }
}
