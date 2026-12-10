import { MemberRole, MemberStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { ForbiddenError, UnauthorizedError } from '@/lib/errors';
import {
  getSessionUserFromToken,
  parseCookieHeader,
  SESSION_COOKIE_NAME,
  SessionUser,
} from './session';

/**
 * Verifies same-origin on mutating requests (CSRF mitigation alongside SameSite=Lax cookies).
 */
export function verifySameOrigin(req: Request): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return;
  }

  const allowedOrigins = [
    process.env.APP_ORIGIN,
    process.env.RENDER_EXTERNAL_URL,
    process.env.VERCEL_URL,
  ]
    .filter((value): value is string => Boolean(value))
    .map((value) => {
      const url = new URL(value.includes('://') ? value : `https://${value}`);
      return url.origin;
    });

  if (allowedOrigins.length === 0) {
    allowedOrigins.push('http://localhost:3000');
  }

  const originHeader = req.headers.get('origin');
  if (originHeader) {
    let requestOrigin: string;
    try {
      requestOrigin = new URL(originHeader).origin;
    } catch {
      throw new ForbiddenError('Invalid request origin');
    }
    if (!allowedOrigins.includes(requestOrigin)) {
      throw new ForbiddenError('Cross-origin request blocked');
    }
    return;
  }

  const refererHeader = req.headers.get('referer');
  if (refererHeader) {
    try {
      const refOrigin = new URL(refererHeader).origin;
      if (!allowedOrigins.includes(refOrigin)) {
        throw new ForbiddenError('Cross-origin referer blocked');
      }
    } catch {
      throw new ForbiddenError('Invalid referer origin');
    }
  }
}

export async function requireUser(req: Request): Promise<SessionUser> {
  const rawCookie = parseCookieHeader(req.headers.get('cookie'), SESSION_COOKIE_NAME);
  if (!rawCookie) {
    throw new UnauthorizedError();
  }
  const user = await getSessionUserFromToken(rawCookie);
  if (!user) {
    throw new UnauthorizedError();
  }
  return user;
}

export async function requireGroupMember(
  userId: string,
  groupId: string,
  options: { allowLeftWithDues?: boolean } = {},
) {
  const allowedStatuses: MemberStatus[] = options.allowLeftWithDues
    ? [MemberStatus.ACTIVE, MemberStatus.LEFT_WITH_DUES]
    : [MemberStatus.ACTIVE];

  const member = await prisma.groupMember.findFirst({
    where: {
      groupId,
      userId,
      status: { in: allowedStatuses },
    },
  });

  if (!member) {
    throw new ForbiddenError('You are not an active member of this group');
  }

  return member;
}

export async function requireGroupAdmin(userId: string, groupId: string) {
  const member = await requireGroupMember(userId, groupId, { allowLeftWithDues: false });
  if (member.role !== MemberRole.ADMIN) {
    throw new ForbiddenError('Group admin privileges required');
  }
  return member;
}
