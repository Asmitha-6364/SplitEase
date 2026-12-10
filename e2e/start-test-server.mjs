import fs from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';

function loadEnv() {
  const env = { ...process.env };
  const envPath = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(envPath)) {
    for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const idx = line.indexOf('=');
      if (idx <= 0) continue;
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '');
      if (env[key] === undefined) {
        env[key] = val;
      }
    }
  }
  return env;
}

const env = loadEnv();
const testUrl = env.TEST_DATABASE_URL?.trim();
const devUrl = env.DATABASE_URL?.trim();

if (!testUrl || !testUrl.includes('_test') || testUrl === devUrl) {
  console.error('Refusing to start E2E test server: TEST_DATABASE_URL must point to a dedicated *_test database.');
  process.exit(1);
}

env.DATABASE_URL = testUrl;
env.APP_ORIGIN = 'http://127.0.0.1:3100';
env.NODE_ENV = 'production';
if (!env.SESSION_SECRET || env.SESSION_SECRET.trim().length < 16 || env.SESSION_SECRET.startsWith('replace-')) {
  env.SESSION_SECRET = 'ephemeral-playwright-session-secret-32c';
}
if (!env.CRON_SECRET || env.CRON_SECRET.trim().length < 16 || env.CRON_SECRET.startsWith('replace-') || env.CRON_SECRET.startsWith('dev-cron-')) {
  env.CRON_SECRET = 'ephemeral-playwright-cron-secret-32c';
}

const tsxBin = path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs');
execFileSync(process.execPath, [tsxBin, path.resolve(process.cwd(), 'e2e/reset-test-db.ts')], {
  env,
  stdio: 'inherit',
});

const nextBin = path.resolve(process.cwd(), 'node_modules/next/dist/bin/next');
const child = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', '3100'], {
  env,
  stdio: 'inherit',
});

child.on('exit', (code) => process.exit(code ?? 0));
process.on('SIGTERM', () => child.kill('SIGTERM'));
process.on('SIGINT', () => child.kill('SIGINT'));
