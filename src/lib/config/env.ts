const KNOWN_SECRET_PLACEHOLDERS = new Set([
  'replace-with-32-plus-char-random-secret',
  'replace-with-cron-secret',
  'dev-cron-secret-change-in-production',
  'changeme',
  'secret',
  'default',
]);

function validateSecretValue(
  name: string,
  value: string | undefined,
  minLength = 16,
): void {
  const trimmed = value?.trim();
  if (!trimmed) {
    throw new Error(`Security configuration error: ${name} must be set when NODE_ENV=production`);
  }
  if (trimmed.length < minLength) {
    throw new Error(
      `Security configuration error: ${name} must be at least ${minLength} characters in production`,
    );
  }
  if (KNOWN_SECRET_PLACEHOLDERS.has(trimmed.toLowerCase())) {
    throw new Error(
      `Security configuration error: ${name} must not use a placeholder value in production`,
    );
  }
}

/**
 * Verifies required production secrets on startup / auth / cron paths.
 * Refuses to run in NODE_ENV=production if SESSION_SECRET or CRON_SECRET is missing or a placeholder.
 */
export function assertProductionSecrets(
  env: Record<string, string | undefined> = process.env,
): void {
  if (env.NODE_ENV !== 'production') {
    return;
  }
  validateSecretValue('SESSION_SECRET', env.SESSION_SECRET, 16);
  validateSecretValue('CRON_SECRET', env.CRON_SECRET, 16);
}
