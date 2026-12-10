import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { readJsonWithLimit } from '@/lib/requestBody';
import { enforceRateLimit, getClientIp } from '@/lib/rateLimit';
import { verifySameOrigin } from '@/lib/auth/guards';
import { attachSessionCookie } from '@/lib/auth/session';
import { loginSchema } from '@/lib/validation/phase1Schemas';
import { loginUser } from '@/services/authService';

export async function POST(req: Request) {
  try {
    verifySameOrigin(req);
    enforceRateLimit(`auth:login:${getClientIp(req)}`, 10, 60_000);

    const body = await readJsonWithLimit(req);
    const parsed = loginSchema.parse(body);
    const { user, rawToken, expiresAt } = await loginUser(parsed);

    const res = NextResponse.json({ user }, { status: 200 });
    attachSessionCookie(res, rawToken, expiresAt);
    return res;
  } catch (err) {
    return handleApiError(err);
  }
}
