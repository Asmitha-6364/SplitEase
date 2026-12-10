import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { verifySameOrigin } from '@/lib/auth/guards';
import {
  clearSessionCookieOnResponse,
  parseCookieHeader,
  SESSION_COOKIE_NAME,
} from '@/lib/auth/session';
import { logoutUser } from '@/services/authService';

export async function POST(req: Request) {
  try {
    verifySameOrigin(req);
    const rawToken = parseCookieHeader(req.headers.get('cookie'), SESSION_COOKIE_NAME) ?? undefined;
    await logoutUser(rawToken);
    const res = NextResponse.json({ ok: true });
    clearSessionCookieOnResponse(res);
    return res;
  } catch (err) {
    return handleApiError(err);
  }
}
