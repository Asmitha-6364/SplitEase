import {
  AuditEntityType,
  ExpenseEntryType,
  ExpenseStatus,
  MemberRole,
  MemberStatus,
  ParticipantApproval,
  SettlementStatus,
  SplitType,
} from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { hashPassword } from '../src/lib/auth/password';

const DEMO_USERS = [
  { name: 'Rahul Sharma', email: 'rahul@splitease.demo' },
  { name: 'Priya Verma', email: 'priya@splitease.demo' },
  { name: 'Amit Patel', email: 'amit@splitease.demo' },
  { name: 'Neha Iyer', email: 'neha@splitease.demo' },
] as const;

const DEMO_PASSWORD = 'DemoPass1234!';
const DEMO_GROUP_NAME = 'Goa Weekend 2026 (Demo)';

function assertSafeSeedEnvironment() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run prisma/seed.ts when NODE_ENV=production.');
  }

  const rawUrl = process.env.DATABASE_URL?.trim();
  if (!rawUrl) {
    throw new Error('DATABASE_URL is not configured.');
  }

  let dbName = '';
  try {
    dbName = new URL(rawUrl).pathname.replace(/^\//, '');
  } catch {
    throw new Error('Unable to parse DATABASE_URL.');
  }

  if ((dbName.endsWith('_test') || dbName.endsWith('-test')) && process.env.ALLOW_SEED_TEST_DB !== 'true') {
    throw new Error(
      `Refusing to seed test database "${dbName}". Set ALLOW_SEED_TEST_DB=true to explicitly allow seeding a test DB.`,
    );
  }
}

async function main() {
  assertSafeSeedEnvironment();

  const existingDemo = await prisma.group.findFirst({
    where: { name: DEMO_GROUP_NAME },
    select: { id: true },
  });

  if (existingDemo) {
    console.log(`Demo login email: ${DEMO_USERS[0].email}`);
    console.log(`Demo login password: ${DEMO_PASSWORD}`);
    return;
  }

  const passwordHash = await hashPassword(DEMO_PASSWORD);
  const now = new Date();
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const twoDaysAhead = new Date(now.getTime() + 48 * 60 * 60 * 1000);

  await prisma.$transaction(async (tx) => {
    const users = [];
    for (const u of DEMO_USERS) {
      const existingUser = await tx.user.findUnique({ where: { email: u.email } });
      if (existingUser) {
        users.push(existingUser);
      } else {
        users.push(
          await tx.user.create({
            data: {
              name: u.name,
              email: u.email,
              passwordHash,
            },
          }),
        );
      }
    }

    const rahulUser = users[0]!;
    const group = await tx.group.create({
      data: {
        name: DEMO_GROUP_NAME,
        description: 'Development demo group showing accepted, pending, disputed, refund, and settlement flows.',
        autoAcceptHours: 48,
        createdByUserId: rahulUser.id,
      },
    });

    const members = [];
    for (let i = 0; i < users.length; i++) {
      members.push(
        await tx.groupMember.create({
          data: {
            groupId: group.id,
            userId: users[i]!.id,
            displayName: users[i]!.name,
            isGuest: false,
            role: i === 0 ? MemberRole.ADMIN : MemberRole.MEMBER,
            status: MemberStatus.ACTIVE,
            joinedAt: yesterday,
          },
        }),
      );
    }

    const [rahul, priya, amit, neha] = members as [
      (typeof members)[0],
      (typeof members)[0],
      (typeof members)[0],
      (typeof members)[0],
    ];

    const guestKaran = await tx.groupMember.create({
      data: {
        groupId: group.id,
        userId: null,
        displayName: 'Karan (Guest)',
        isGuest: true,
        role: MemberRole.MEMBER,
        status: MemberStatus.ACTIVE,
        joinedAt: yesterday,
      },
    });

    // 1. Accepted expense: Villa Booking (₹6,000 split 4 ways = ₹1,500 each)
    const villaExp = await tx.expense.create({
      data: {
        groupId: group.id,
        createdByMemberId: rahul.id,
        title: 'Villa Booking',
        notes: 'Airbnb invoice #GOA-4021',
        totalAmountPaise: BigInt(600_000),
        entryType: ExpenseEntryType.EXPENSE,
        splitType: SplitType.EQUAL,
        status: ExpenseStatus.ACCEPTED,
        expenseDate: yesterday,
        autoAcceptAt: twoDaysAhead,
        payers: { create: [{ memberId: rahul.id, paidAmountPaise: BigInt(600_000) }] },
        splits: {
          create: [rahul, priya, amit, neha].map((m) => ({
            memberId: m.id,
            owedAmountPaise: BigInt(150_000),
            approvalStatus: ParticipantApproval.ACCEPTED,
            respondedAt: yesterday,
          })),
        },
      },
    });

    // 2. Linked Refund (₹1,000 deposit returned against Villa Booking = ₹250 each)
    await tx.expense.create({
      data: {
        groupId: group.id,
        createdByMemberId: rahul.id,
        title: 'Villa Security Deposit Refund',
        notes: 'Partial deposit returned by host',
        totalAmountPaise: BigInt(-100_000),
        entryType: ExpenseEntryType.REFUND,
        parentExpenseId: villaExp.id,
        splitType: SplitType.EQUAL,
        status: ExpenseStatus.ACCEPTED,
        expenseDate: now,
        autoAcceptAt: twoDaysAhead,
        payers: { create: [{ memberId: rahul.id, paidAmountPaise: BigInt(-100_000) }] },
        splits: {
          create: [rahul, priya, amit, neha].map((m) => ({
            memberId: m.id,
            owedAmountPaise: BigInt(-25_000),
            approvalStatus: ParticipantApproval.ACCEPTED,
            respondedAt: now,
          })),
        },
      },
    });

    // 3. Pending expense including Guest (₹1,200 cab = ₹300 each)
    await tx.expense.create({
      data: {
        groupId: group.id,
        createdByMemberId: priya.id,
        title: 'Airport Cab Pool',
        notes: 'Uber Intercity Ref #8821',
        totalAmountPaise: BigInt(120_000),
        entryType: ExpenseEntryType.EXPENSE,
        splitType: SplitType.EQUAL,
        status: ExpenseStatus.PENDING,
        expenseDate: now,
        autoAcceptAt: twoDaysAhead,
        payers: { create: [{ memberId: priya.id, paidAmountPaise: BigInt(120_000) }] },
        splits: {
          create: [rahul, priya, amit, guestKaran].map((m) => ({
            memberId: m.id,
            owedAmountPaise: BigInt(30_000),
            approvalStatus:
              m.id === priya.id ? ParticipantApproval.ACCEPTED : ParticipantApproval.PENDING,
            respondedAt: m.id === priya.id ? now : null,
          })),
        },
      },
    });

    // 4. Disputed expense (₹2,000, disputed by Neha -> excluded from balances)
    await tx.expense.create({
      data: {
        groupId: group.id,
        createdByMemberId: amit.id,
        title: 'Club Entry & Table',
        totalAmountPaise: BigInt(200_000),
        entryType: ExpenseEntryType.EXPENSE,
        splitType: SplitType.EQUAL,
        status: ExpenseStatus.DISPUTED,
        expenseDate: now,
        autoAcceptAt: twoDaysAhead,
        payers: { create: [{ memberId: amit.id, paidAmountPaise: BigInt(200_000) }] },
        splits: {
          create: [
            {
              memberId: amit.id,
              owedAmountPaise: BigInt(100_000),
              approvalStatus: ParticipantApproval.ACCEPTED,
              respondedAt: now,
            },
            {
              memberId: neha.id,
              owedAmountPaise: BigInt(100_000),
              approvalStatus: ParticipantApproval.DISPUTED,
              disputeReason: 'I left early and did not join',
              respondedAt: now,
            },
          ],
        },
      },
    });

    // 5. Partial Confirmed Settlement (Priya paid Rahul ₹500)
    await tx.settlement.create({
      data: {
        groupId: group.id,
        fromMemberId: priya.id,
        toMemberId: rahul.id,
        amountPaise: BigInt(50_000),
        paymentNote: 'GPay partial transfer',
        payerConfirmed: true,
        payerConfirmedAt: now,
        receiverConfirmed: true,
        receiverConfirmedAt: now,
        status: SettlementStatus.CONFIRMED,
        createdByMemberId: priya.id,
      },
    });

    // 6. Pending Confirmation Settlement (Neha marked ₹500 paid to Rahul)
    await tx.settlement.create({
      data: {
        groupId: group.id,
        fromMemberId: neha.id,
        toMemberId: rahul.id,
        amountPaise: BigInt(50_000),
        paymentNote: 'UPI pending confirmation',
        payerConfirmed: true,
        payerConfirmedAt: now,
        receiverConfirmed: false,
        status: SettlementStatus.PENDING_CONFIRMATION,
        createdByMemberId: neha.id,
      },
    });

    await tx.auditLog.create({
      data: {
        groupId: group.id,
        actorMemberId: rahul.id,
        actorUserId: rahulUser.id,
        entityType: AuditEntityType.GROUP,
        entityId: group.id,
        action: 'GROUP_CREATED',
        afterState: { name: group.name, seeded: true },
      },
    });
  });

  console.log(`Demo login email: ${DEMO_USERS[0].email}`);
  console.log(`Demo login password: ${DEMO_PASSWORD}`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : 'Seed failed');
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
