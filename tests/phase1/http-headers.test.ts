import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isDatabaseAvailable, resetDb } from '../helpers/db';

const dbUp = await isDatabaseAvailable();

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('Failed to get free port'))));
    });
    srv.on('error', reject);
  });
}

async function waitForServer(url: string, timeoutMs = 15_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status === 200) return;
    } catch {
      // Server not listening yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Next.js server did not become ready at ${url} within ${timeoutMs}ms`);
}

describe.skipIf(!dbUp)('Phase 1: Real HTTP Security Headers & Session Cookie Flags', () => {
  let serverProc: ChildProcess | null = null;
  let baseUrl = '';

  beforeAll(async () => {
    const port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    const nextBin = path.resolve(process.cwd(), 'node_modules/next/dist/bin/next');
    let stderrLogs = '';
    serverProc = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(port)], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: 'production',
        NEXT_TELEMETRY_DISABLED: '1',
        APP_ORIGIN: baseUrl,
        SESSION_SECRET: 'http-headers-test-session-secret-32chars',
        CRON_SECRET: 'http-headers-test-cron-secret-32chars',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    serverProc.stderr?.on('data', (chunk) => {
      stderrLogs += chunk.toString();
    });
    try {
      await waitForServer(`${baseUrl}/api/health`, 30_000);
    } catch (e) {
      throw new Error(`${(e as Error).message}\nstderr: ${stderrLogs}`);
    }
  }, 35_000);

  afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      serverProc.kill();
    }
    if (dbUp) {
      await resetDb();
    }
  });

  it('serves CSP, X-Content-Type-Options: nosniff, and X-Frame-Options: DENY on real HTTP requests', async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);

    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");

    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
  });

  it('sets HttpOnly and SameSite=Lax on real HTTP register session cookie', async () => {
    const email = `http-cookie-${Date.now()}@example.com`;
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
      },
      body: JSON.stringify({
        name: 'Cookie Tester',
        email,
        password: 'StrongPassword123!',
      }),
    });
    expect(res.status).toBe(201);
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/splitease_session=/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
  });
});
