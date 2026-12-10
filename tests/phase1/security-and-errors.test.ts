import { describe, expect, it, beforeEach } from 'vitest';
import { z } from 'zod';
import { handleApiError, BadRequestError } from '@/lib/errors';
import { enforceRateLimit, rateLimiter } from '@/lib/rateLimit';
import { verifySameOrigin } from '@/lib/auth/guards';
import { hashPassword, verifyPassword } from '@/lib/auth/password';
import { securityHeaders } from '../../next.config';
import { assertSafeTestDatabaseUrl } from '../lib/testDbGuard';

describe('Phase 1: Security headers, central error handler, CSRF & Argon2id', () => {
  beforeEach(() => {
    rateLimiter.reset();
  });

  it('never leaks stack traces or internal details on unhandled errors', async () => {
    const secretError = new Error('SELECT password_hash FROM users WHERE secret_db_path=/var/lib');
    const res = handleApiError(secretError);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected internal error occurred',
      },
    });
    expect(JSON.stringify(body)).not.toContain('password_hash');
    expect(JSON.stringify(body)).not.toContain('stack');
  });

  it('formats AppError and ZodError cleanly without stack traces', async () => {
    const appRes = handleApiError(new BadRequestError('INVALID_AMOUNT', 'Amount must be positive'));
    expect(appRes.status).toBe(400);
    expect(await appRes.json()).toEqual({
      error: { code: 'INVALID_AMOUNT', message: 'Amount must be positive' },
    });

    const schema = z.object({ name: z.string().min(2) });
    let zodErr: unknown;
    try {
      schema.parse({ name: '' });
    } catch (e) {
      zodErr = e;
    }
    const zodRes = handleApiError(zodErr);
    expect(zodRes.status).toBe(400);
    const zodBody = await zodRes.json();
    expect(zodBody.error.code).toBe('VALIDATION_ERROR');
    expect(zodBody.error.details.issues[0].path).toBe('name');
  });

  it('blocks cross-origin mutating requests and allows same-origin requests', () => {
    const badReq = new Request('http://localhost:3000/api/groups', {
      method: 'POST',
      headers: { Origin: 'https://evil.example.com' },
    });
    expect(() => verifySameOrigin(badReq)).toThrow('Cross-origin request blocked');

    const goodReq = new Request('http://localhost:3000/api/groups', {
      method: 'POST',
      headers: { Origin: 'http://localhost:3000' },
    });
    expect(() => verifySameOrigin(goodReq)).not.toThrow();
  });

  it('uses Render external URL when APP_ORIGIN is not configured', () => {
    const previousAppOrigin = process.env.APP_ORIGIN;
    const previousRenderExternalUrl = process.env.RENDER_EXTERNAL_URL;
    const previousVercelUrl = process.env.VERCEL_URL;
    delete process.env.APP_ORIGIN;
    process.env.RENDER_EXTERNAL_URL = 'https://splitease.onrender.com';
    delete process.env.VERCEL_URL;

    try {
      const req = new Request('https://splitease.onrender.com/api/groups', {
        method: 'POST',
        headers: { Origin: 'https://splitease.onrender.com' },
      });
      expect(() => verifySameOrigin(req)).not.toThrow();
    } finally {
      if (previousAppOrigin === undefined) {
        delete process.env.APP_ORIGIN;
      } else {
        process.env.APP_ORIGIN = previousAppOrigin;
      }
      if (previousRenderExternalUrl === undefined) {
        delete process.env.RENDER_EXTERNAL_URL;
      } else {
        process.env.RENDER_EXTERNAL_URL = previousRenderExternalUrl;
      }
      if (previousVercelUrl === undefined) {
        delete process.env.VERCEL_URL;
      } else {
        process.env.VERCEL_URL = previousVercelUrl;
      }
    }
  });

  it('allows the configured canonical origin and the current Vercel deployment origin', () => {
    const previousAppOrigin = process.env.APP_ORIGIN;
    const previousRenderExternalUrl = process.env.RENDER_EXTERNAL_URL;
    const previousVercelUrl = process.env.VERCEL_URL;
    process.env.APP_ORIGIN = 'https://splitease.example.com';
    delete process.env.RENDER_EXTERNAL_URL;
    process.env.VERCEL_URL = 'splitease-git-feature-team.vercel.app';

    try {
      const canonicalReq = new Request('https://splitease.example.com/api/auth/register', {
        method: 'POST',
        headers: { Origin: 'https://splitease.example.com' },
      });
      const previewReq = new Request(
        'https://splitease-git-feature-team.vercel.app/api/auth/register',
        {
          method: 'POST',
          headers: { Origin: 'https://splitease-git-feature-team.vercel.app' },
        },
      );
      const crossOriginReq = new Request(
        'https://splitease-git-feature-team.vercel.app/api/auth/register',
        {
          method: 'POST',
          headers: { Origin: 'https://attacker.example' },
        },
      );

      expect(() => verifySameOrigin(canonicalReq)).not.toThrow();
      expect(() => verifySameOrigin(previewReq)).not.toThrow();
      expect(() => verifySameOrigin(crossOriginReq)).toThrow('Cross-origin request blocked');
    } finally {
      if (previousAppOrigin === undefined) {
        delete process.env.APP_ORIGIN;
      } else {
        process.env.APP_ORIGIN = previousAppOrigin;
      }
      if (previousRenderExternalUrl === undefined) {
        delete process.env.RENDER_EXTERNAL_URL;
      } else {
        process.env.RENDER_EXTERNAL_URL = previousRenderExternalUrl;
      }
      if (previousVercelUrl === undefined) {
        delete process.env.VERCEL_URL;
      } else {
        process.env.VERCEL_URL = previousVercelUrl;
      }
    }
  });

  it('enforces sliding-window rate limits with Retry-After', async () => {
    enforceRateLimit('test:ip', 2, 60_000);
    enforceRateLimit('test:ip', 2, 60_000);
    let caught: unknown;
    try {
      enforceRateLimit('test:ip', 2, 60_000);
    } catch (e) {
      caught = e;
    }
    const res = handleApiError(caught);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBeTruthy();
  });

  it('configures CSP and strict security headers', () => {
    const map = new Map(securityHeaders.map((h) => [h.key, h.value]));
    expect(map.get('X-Content-Type-Options')).toBe('nosniff');
    expect(map.get('X-Frame-Options')).toBe('DENY');
    expect(map.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    const csp = map.get('Content-Security-Policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it('hashes and verifies passwords with Argon2id', async () => {
    const hashed = await hashPassword('CorrectHorseBattery99');
    expect(hashed).toContain('$argon2id$');
    expect(await verifyPassword(hashed, 'CorrectHorseBattery99')).toBe(true);
    expect(await verifyPassword(hashed, 'WrongPassword')).toBe(false);
  });

  it('refuses non-test or matching dev database URLs in test guard', () => {
    expect(() =>
      assertSafeTestDatabaseUrl('postgresql://user:pass@ep-xyz.neon.tech/splitease_dev?sslmode=require'),
    ).toThrow(/TEST GUARD ABORT/);
    expect(() =>
      assertSafeTestDatabaseUrl('postgresql://user:pass@ep-xyz.neon.tech/neondb?sslmode=require'),
    ).toThrow(/TEST GUARD ABORT/);
    expect(() =>
      assertSafeTestDatabaseUrl(
        'postgresql://user:pass@ep-xyz.neon.tech/splitease_test?sslmode=require',
        'postgresql://user:pass@ep-xyz.neon.tech/splitease_test?sslmode=require',
      ),
    ).toThrow(/must not match/);
    expect(
      assertSafeTestDatabaseUrl(
        'postgresql://user:pass@ep-xyz.neon.tech/splitease_test?sslmode=require',
        'postgresql://user:pass@ep-xyz.neon.tech/splitease_dev?sslmode=require',
      ),
    ).toContain('splitease_test');
  });
});
