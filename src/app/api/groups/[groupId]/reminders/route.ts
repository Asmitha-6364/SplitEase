import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { readJsonWithLimit } from '@/lib/requestBody';
import { enforceRateLimit } from '@/lib/rateLimit';
import { requireUser, verifySameOrigin } from '@/lib/auth/guards';
import { uuidSchema } from '@/lib/validation/phase1Schemas';
import { createReminderSchema } from '@/lib/validation/phase5Schemas';
import { sendPaymentReminder } from '@/services/reminderService';

export async function POST(
  req: Request,
  context: { params: Promise<{ groupId: string }> },
) {
  try {
    verifySameOrigin(req);
    const user = await requireUser(req);
    const { groupId } = await context.params;
    const validGroupId = uuidSchema.parse(groupId);
    enforceRateLimit(`reminders:send:${user.id}`, 20, 60_000);

    const body = await readJsonWithLimit(req);
    const { debtorMemberId } = createReminderSchema.parse(body);
    const result = await sendPaymentReminder(user.id, validGroupId, debtorMemberId);
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
