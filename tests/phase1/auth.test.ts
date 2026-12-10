import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as loginPost } from '@/app/api/auth/login/route';
import { POST as logoutPost } from '@/app/api/auth/logout/route';
import { GET as meGet } from '@/app/api/auth/me/route';
import { extractSessionCookie, isDatabaseAvailable, makeJsonRequest, resetDb } from '../helpers/db';

const dbUp = await isDatabaseAvailable();

describe.skipIf(!dbUp)('Phase 1: Auth & Session Lifecycle (Integration)', () => {
  beforeAll(async () => {
    await resetDb();
  });

  beforeEach(async () => {
    await resetDb();
  });

  it('registers, authenticates /me, logs out, and invalidates session', async () => {
    const regRes = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Alice',
        email: 'Alice@Example.com',
        password: 'StrongPassword123!',
      }),
    );
    expect(regRes.status).toBe(201);
    const setCookieHeader = regRes.headers.get('set-cookie') ?? '';
    expect(setCookieHeader).toMatch(/splitease_session=/);
    expect(setCookieHeader).toMatch(/HttpOnly/i);
    expect(setCookieHeader).toMatch(/SameSite=Lax/i);
    expect(setCookieHeader).toMatch(/Path=\//i);
    const regBody = await regRes.json();
    expect(regBody.user.email).toBe('alice@example.com');
    const cookie = extractSessionCookie(regRes);

    const meRes = await meGet(
      new Request('http://localhost:3000/api/auth/me', { headers: { cookie } }),
    );
    expect(meRes.status).toBe(200);
    expect((await meRes.json()).user.name).toBe('Alice');

    const logoutRes = await logoutPost(
      makeJsonRequest('http://localhost:3000/api/auth/logout', 'POST', undefined, { cookie }),
    );
    expect(logoutRes.status).toBe(200);

    const meAfterLogout = await meGet(
      new Request('http://localhost:3000/api/auth/me', { headers: { cookie } }),
    );
    expect(meAfterLogout.status).toBe(401);
  });

  it('rejects duplicate emails, wrong passwords, and expired sessions', async () => {
    await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Bob',
        email: 'bob@example.com',
        password: 'StrongPassword123!',
      }),
    );

    const dupRes = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Bob2',
        email: 'bob@example.com',
        password: 'StrongPassword123!',
      }),
    );
    expect(dupRes.status).toBe(409);

    const badLogin = await loginPost(
      makeJsonRequest('http://localhost:3000/api/auth/login', 'POST', {
        email: 'bob@example.com',
        password: 'WrongPassword!',
      }),
    );
    expect(badLogin.status).toBe(401);

    const goodLogin = await loginPost(
      makeJsonRequest('http://localhost:3000/api/auth/login', 'POST', {
        email: 'bob@example.com',
        password: 'StrongPassword123!',
      }),
    );
    expect(goodLogin.status).toBe(200);
    const loginSetCookie = goodLogin.headers.get('set-cookie') ?? '';
    expect(loginSetCookie).toMatch(/HttpOnly/i);
    expect(loginSetCookie).toMatch(/SameSite=Lax/i);
    const cookie = extractSessionCookie(goodLogin);

    await prisma.session.updateMany({
      data: { expiresAt: new Date(Date.now() - 10_000) },
    });

    const meExpired = await meGet(
      new Request('http://localhost:3000/api/auth/me', { headers: { cookie } }),
    );
    expect(meExpired.status).toBe(401);
  });
});
