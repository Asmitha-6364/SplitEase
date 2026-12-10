/**
 * Ensures the test runner never executes against a development or production database.
 * Refuses to proceed unless the resolved database name ends with `_test` or `-test`,
 * and is distinct from any configured development DATABASE_URL.
 */
export function assertSafeTestDatabaseUrl(
  targetUrl: string | undefined,
  devUrl?: string,
): string {
  if (!targetUrl || !targetUrl.trim()) {
    throw new Error(
      'TEST GUARD ABORT: DATABASE_URL (or TEST_DATABASE_URL) is missing. Set TEST_DATABASE_URL to your dedicated *_test database.',
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    throw new Error('TEST GUARD ABORT: DATABASE_URL is not a valid PostgreSQL connection URL.');
  }

  const dbName = parsed.pathname.replace(/^\/+/, '').split('/')[0] ?? '';
  if (!/(_test|-test)$/i.test(dbName)) {
    throw new Error(
      `TEST GUARD ABORT: Refusing to run tests against non-test database "${dbName || '(empty)'}". Database name must end with "_test" or "-test".`,
    );
  }

  if (devUrl && devUrl.trim() === targetUrl.trim()) {
    throw new Error(
      'TEST GUARD ABORT: TEST_DATABASE_URL must not match the development DATABASE_URL.',
    );
  }

  return targetUrl;
}
