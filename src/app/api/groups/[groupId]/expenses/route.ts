import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { readJsonWithLimit } from '@/lib/requestBody';
import { enforceRateLimit } from '@/lib/rateLimit';
import { requireUser, verifySameOrigin } from '@/lib/auth/guards';
import { uuidSchema } from '@/lib/validation/phase1Schemas';
import { createExpenseSchema } from '@/lib/validation/phase2Schemas';
import { createExpense, listGroupExpenses } from '@/services/expenseService';

export async function GET(
  req: Request,
  context: { params: Promise<{ groupId: string }> },
) {
  try {
    const user = await requireUser(req);
    const { groupId } = await context.params;
    const validGroupId = uuidSchema.parse(groupId);
    const includeDeleted = new URL(req.url).searchParams.get('includeDeleted') === 'true';
    const expenses = await listGroupExpenses(user.id, validGroupId, { includeDeleted });
    return NextResponse.json({ expenses });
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
    enforceRateLimit(`expenses:create:${user.id}`, 30, 60_000);

    const body = await readJsonWithLimit(req);
    const parsed = createExpenseSchema.parse(body);
    const result = await createExpense(user.id, validGroupId, parsed);

    return NextResponse.json(result, { status: result.deduplicated ? 200 : 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
