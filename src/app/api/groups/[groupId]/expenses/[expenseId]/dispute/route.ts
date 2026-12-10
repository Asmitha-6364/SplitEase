import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { readJsonWithLimit } from '@/lib/requestBody';
import { enforceRateLimit } from '@/lib/rateLimit';
import { requireUser, verifySameOrigin } from '@/lib/auth/guards';
import { uuidSchema } from '@/lib/validation/phase1Schemas';
import { disputeExpenseSchema } from '@/lib/validation/phase4Schemas';
import { disputeExpense } from '@/services/expenseService';

export async function POST(
  req: Request,
  context: { params: Promise<{ groupId: string; expenseId: string }> },
) {
  try {
    verifySameOrigin(req);
    const user = await requireUser(req);
    const { groupId, expenseId } = await context.params;
    const validGroupId = uuidSchema.parse(groupId);
    const validExpenseId = uuidSchema.parse(expenseId);
    enforceRateLimit(`expenses:dispute:${user.id}`, 20, 60_000);

    const body = await readJsonWithLimit(req);
    const { reason, memberId, onBehalfOfMemberId } = disputeExpenseSchema.parse(body);
    const expense = await disputeExpense(
      user.id,
      validGroupId,
      validExpenseId,
      reason,
      onBehalfOfMemberId ?? memberId,
    );
    return NextResponse.json({ expense }, { status: 200 });
  } catch (err) {
    return handleApiError(err);
  }
}
