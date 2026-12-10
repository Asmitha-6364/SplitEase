import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { assertProductionSecrets } from '@/lib/config/env';
import { handleApiError, UnauthorizedError } from '@/lib/errors';
import { runAutoAccept } from '@/services/autoAcceptService';

function isValidCronSecret(authHeader: string | null): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || !authHeader) return false;
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(authHeader, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  try {
    if (process.env.NODE_ENV === 'production') {
      assertProductionSecrets();
    }
    if (!isValidCronSecret(req.headers.get('authorization'))) {
      throw new UnauthorizedError('Invalid or missing cron authorization');
    }

    const result = await runAutoAccept();
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    return handleApiError(err);
  }
}
