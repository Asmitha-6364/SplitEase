import { ExpenseEntryType } from '@prisma/client';
import { prisma } from '@/lib/prisma';

const DUPLICATE_WINDOW_MS = 15 * 60 * 1000;

export interface DuplicateCandidate {
  id: string;
  title: string;
  totalAmountPaise: number;
  createdAt: string;
}

/**
 * Case #5 (Duplicate entry): Detects an existing non-deleted expense in the same group
 * with the same totalAmountPaise and an overlapping payer within a 15-minute window.
 */
export async function findPotentialDuplicateExpense(params: {
  groupId: string;
  payerMemberIds: string[];
  totalAmountPaise: number;
  referenceTime?: Date;
}): Promise<DuplicateCandidate | null> {
  const ref = params.referenceTime ?? new Date();
  const windowStart = new Date(ref.getTime() - DUPLICATE_WINDOW_MS);
  const windowEnd = new Date(ref.getTime() + DUPLICATE_WINDOW_MS);

  const match = await prisma.expense.findFirst({
    where: {
      groupId: params.groupId,
      entryType: ExpenseEntryType.EXPENSE,
      deletedAt: null,
      totalAmountPaise: BigInt(params.totalAmountPaise),
      createdAt: {
        gte: windowStart,
        lte: windowEnd,
      },
      payers: {
        some: {
          memberId: { in: params.payerMemberIds },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      title: true,
      totalAmountPaise: true,
      createdAt: true,
    },
  });

  if (!match) return null;

  return {
    id: match.id,
    title: match.title,
    totalAmountPaise: Number(match.totalAmountPaise),
    createdAt: match.createdAt.toISOString(),
  };
}
