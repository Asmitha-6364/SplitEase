import { NextResponse } from 'next/server';
import { z } from 'zod';
import { MemberStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { handleApiError } from '@/lib/errors';
import { readJsonWithLimit } from '@/lib/requestBody';
import { enforceRateLimit } from '@/lib/rateLimit';
import { requireGroupMember, requireUser, verifySameOrigin } from '@/lib/auth/guards';
import { uuidSchema } from '@/lib/validation/phase1Schemas';
import { parseNaturalLanguageExpense } from '@/ai/expenseParser';

const parseRequestSchema = z.object({
  rawText: z.string().trim().min(1, 'Enter an expense description').max(500),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ groupId: string }> },
) {
  try {
    verifySameOrigin(req);
    const user = await requireUser(req);
    const { groupId } = await context.params;
    const validGroupId = uuidSchema.parse(groupId);
    const actor = await requireGroupMember(user.id, validGroupId);

    enforceRateLimit(`ai:parse:${user.id}`, 20, 60_000);

    const body = await readJsonWithLimit(req);
    const { rawText } = parseRequestSchema.parse(body);

    const activeMembers = await prisma.groupMember.findMany({
      where: { groupId: validGroupId, status: MemberStatus.ACTIVE },
      select: { id: true, displayName: true },
      orderBy: { displayName: 'asc' },
    });

    const result = await parseNaturalLanguageExpense({
      rawInput: rawText,
      members: activeMembers,
      currentMemberId: actor.id,
    });

    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    return handleApiError(err);
  }
}
