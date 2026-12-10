import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { readOptionalJsonWithLimit } from '@/lib/requestBody';
import { enforceRateLimit } from '@/lib/rateLimit';
import { requireUser, verifySameOrigin } from '@/lib/auth/guards';
import { uuidSchema } from '@/lib/validation/phase1Schemas';
import { acceptExpenseSchema } from '@/lib/validation/phase4Schemas';
import { acceptExpense } from '@/services/expenseService';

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
    enforceRateLimit(`expenses:accept:${user.id}`, 40, 60_000);

    let onBehalfOfMemberId: string | undefined;
    const rawBody = await readOptionalJsonWithLimit(req);
    if (rawBody !== undefined) {
      const parsed = acceptExpenseSchema.parse(rawBody);
      onBehalfOfMemberId = parsed?.onBehalfOfMemberId ?? parsed?.memberId;
    }

    const expense = await acceptExpense(user.id, validGroupId, validExpenseId, onBehalfOfMemberId);
    return NextResponse.json({ expense }, { status: 200 });
  } catch (err) {
    return handleApiError(err);
  }
}
