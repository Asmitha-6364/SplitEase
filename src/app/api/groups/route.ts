import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { readJsonWithLimit } from '@/lib/requestBody';
import { enforceRateLimit } from '@/lib/rateLimit';
import { requireUser, verifySameOrigin } from '@/lib/auth/guards';
import { createGroupSchema } from '@/lib/validation/phase1Schemas';
import { createGroup, listUserGroups } from '@/services/groupService';

export async function GET(req: Request) {
  try {
    const user = await requireUser(req);
    const groups = await listUserGroups(user.id);
    return NextResponse.json({ groups });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(req: Request) {
  try {
    verifySameOrigin(req);
    const user = await requireUser(req);
    enforceRateLimit(`groups:create:${user.id}`, 15, 60_000);

    const body = await readJsonWithLimit(req);
    const parsed = createGroupSchema.parse(body);
    const result = await createGroup(user, parsed);

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
