import { prisma } from '@/lib/prisma';
import { rateLimiter } from '@/lib/rateLimit';
import { assertSafeTestDatabaseUrl } from '../lib/testDbGuard';

export async function isDatabaseAvailable(): Promise<boolean> {
  assertSafeTestDatabaseUrl(process.env.DATABASE_URL);
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

export async function resetDb(): Promise<void> {
  assertSafeTestDatabaseUrl(process.env.DATABASE_URL);
  rateLimiter.reset();
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "audit_logs",
      "notifications",
      "admin_consent_requests",
      "settlements",
      "expense_receipts",
      "expense_splits",
      "expense_payers",
      "expenses",
      "invitations",
      "group_members",
      "groups",
      "sessions",
      "users"
    RESTART IDENTITY CASCADE;
  `);
}

export function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie');
  if (!setCookie) {
    throw new Error('Expected Set-Cookie header on response');
  }
  const match = setCookie.match(/splitease_session=([^;]+)/);
  if (!match) {
    throw new Error(`splitease_session cookie missing in: ${setCookie}`);
  }
  return `splitease_session=${match[1]}`;
}

export function makeJsonRequest(
  url: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Request {
  return new Request(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Origin: process.env.APP_ORIGIN || 'http://localhost:3000',
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}
