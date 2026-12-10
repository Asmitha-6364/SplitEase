import { resetDb } from '../tests/helpers/db';
import { prisma } from '../src/lib/prisma';

async function main() {
  if (!process.env.DATABASE_URL?.includes('_test')) {
    throw new Error('Refusing E2E DB reset: DATABASE_URL is not a *_test database');
  }
  await resetDb();
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
