import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { requireUser } from '@/lib/auth/guards';

export async function GET(req: Request) {
  try {
    const user = await requireUser(req);
    return NextResponse.json({ user });
  } catch (err) {
    return handleApiError(err);
  }
}
