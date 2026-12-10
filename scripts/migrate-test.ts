import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { assertSafeTestDatabaseUrl } from '../tests/lib/testDbGuard';

function parseDotEnv(): Record<string, string> {
  const envPath = path.resolve(process.cwd(), '.env');
  const vars: Record<string, string> = {};
  if (!fs.existsSync(envPath)) return vars;
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    vars[key] = val;
  }
  return vars;
}

const fileVars = parseDotEnv();
const devUrl = process.env.DATABASE_URL ?? fileVars.DATABASE_URL;
const testUrl = process.env.TEST_DATABASE_URL ?? fileVars.TEST_DATABASE_URL;

assertSafeTestDatabaseUrl(testUrl, devUrl);

execSync('npx prisma migrate deploy', {
  stdio: 'inherit',
  env: {
    ...process.env,
    DATABASE_URL: testUrl,
  },
});
