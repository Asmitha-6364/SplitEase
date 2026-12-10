import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { readJsonWithLimit } from '@/lib/requestBody';
import { enforceRateLimit } from '@/lib/rateLimit';
import { requireUser, verifySameOrigin } from '@/lib/auth/guards';
import { uuidSchema } from '@/lib/validation/phase1Schemas';
import { resolveExpenseSchema } from '@/lib/validation/phase4Schemas';
import { resolveExpense } from '@/services/expenseService';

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
    enforceRateLimit(`expenses:resolve:${user.id}`, 20, 60_000);

    const body = await readJsonWithLimit(req);
    const parsed = resolveExpenseSchema.parse(body);
    const expense = await resolveExpense(user.id, validGroupId, validExpenseId, parsed);
    return NextResponse.json({ expense }, { status: 200 });
  } catch (err) {
    return handleApiError(err);
  }
}
