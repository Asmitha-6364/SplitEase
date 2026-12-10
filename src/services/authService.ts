import { prisma } from '@/lib/prisma';
import { ConflictError, UnauthorizedError } from '@/lib/errors';
import { hashPassword, verifyPassword } from '@/lib/auth/password';
import { createSession, deleteSessionByToken, SessionUser } from '@/lib/auth/session';

export async function registerUser(input: {
  email: string;
  name: string;
  password: string;
}): Promise<{ user: SessionUser; rawToken: string; expiresAt: Date }> {
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    throw new ConflictError('EMAIL_ALREADY_EXISTS', 'An account with this email already exists');
  }

  const passwordHash = await hashPassword(input.password);
  const user = await prisma.user.create({
    data: {
      email,
      name,
      passwordHash,
    },
    select: {
      id: true,
      email: true,
      name: true,
    },
  });

  const { rawToken, expiresAt } = await createSession(user.id);
  return { user, rawToken, expiresAt };
}

export async function loginUser(input: {
  email: string;
  password: string;
}): Promise<{ user: SessionUser; rawToken: string; expiresAt: Date }> {
  const email = input.email.trim().toLowerCase();

  const user = await prisma.user.findUnique({
    where: { email },
  });

  if (!user) {
    throw new UnauthorizedError('Invalid email or password');
  }

  const valid = await verifyPassword(user.passwordHash, input.password);
  if (!valid) {
    throw new UnauthorizedError('Invalid email or password');
  }

  const { rawToken, expiresAt } = await createSession(user.id);
  return {
    user: { id: user.id, email: user.email, name: user.name },
    rawToken,
    expiresAt,
  };
}

export async function logoutUser(rawToken: string | undefined): Promise<void> {
  if (!rawToken) return;
  await deleteSessionByToken(rawToken);
}
