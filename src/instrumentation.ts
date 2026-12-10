import { assertProductionSecrets } from '@/lib/config/env';

export async function register() {
  if (process.env.NEXT_PHASE === 'phase-production-build') {
    return;
  }
  assertProductionSecrets();
}
