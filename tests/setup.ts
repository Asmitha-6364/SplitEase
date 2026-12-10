import fs from 'node:fs';
import path from 'node:path';
import { assertSafeTestDatabaseUrl } from './lib/testDbGuard';

function loadEnvFileIfExists(filename: string, override = false): void {
  const filePath = path.resolve(process.cwd(), filename);
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let val = line.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (override || process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadEnvFileIfExists('.env', false);
const devDatabaseUrl = process.env.DATABASE_URL;

loadEnvFileIfExists('.env.test', true);
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (testDatabaseUrl && testDatabaseUrl.trim().length > 0) {
  assertSafeTestDatabaseUrl(testDatabaseUrl, devDatabaseUrl);
  process.env.DATABASE_URL = testDatabaseUrl;
} else {
  assertSafeTestDatabaseUrl(process.env.DATABASE_URL);
}
