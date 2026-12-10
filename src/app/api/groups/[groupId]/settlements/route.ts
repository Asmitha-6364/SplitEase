import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { readJsonWithLimit } from '@/lib/requestBody';
import { enforceRateLimit } from '@/lib/rateLimit';
import { requireUser, verifySameOrigin } from '@/lib/auth/guards';
import { uuidSchema } from '@/lib/validation/phase1Schemas';
import { createSettlementSchema } from '@/lib/validation/phase5Schemas';
import { createSettlement, getGroupSettlementSummary } from '@/services/settlementService';

export async function GET(
  req: Request,
  context: { params: Promise<{ groupId: string }> },
) {
  try {
    const user = await requireUser(req);
    const { groupId } = await context.params;
    const validGroupId = uuidSchema.parse(groupId);
    const summary = await getGroupSettlementSummary(user.id, validGroupId);
    return NextResponse.json(summary, { status: 200 });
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
    enforceRateLimit(`settlements:create:${user.id}`, 30, 60_000);

    const body = await readJsonWithLimit(req);
    const parsed = createSettlementSchema.parse(body);
    const result = await createSettlement(user.id, validGroupId, parsed);
    return NextResponse.json(result, { status: result.deduplicated ? 200 : 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
