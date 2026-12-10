import { BadRequestError } from '@/lib/errors';

export type SplitInput =
  | {
      splitType: 'EQUAL';
      participantIds: string[];
    }
  | {
      splitType: 'EXCLUSION';
      eligibleMemberIds: string[];
      excludedMemberIds: string[];
    }
  | {
      splitType: 'EXACT';
      shares: Array<{ memberId: string; amountPaise: number }>;
    }
  | {
      splitType: 'PERCENTAGE';
      shares: Array<{ memberId: string; percentageBps: number }>;
    };

export interface PayerInput {
  memberId: string;
  amountPaise: number;
}

export interface ComputedSplit {
  memberId: string;
  owedAmountPaise: number;
  percentageBps: number | null;
}

export interface ComputedPayer {
  memberId: string;
  paidAmountPaise: number;
}

export function assertSafePositivePaise(value: number, fieldName: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new BadRequestError(
      'INVALID_AMOUNT',
      `${fieldName} must be a positive integer in paise`,
    );
  }
  return value;
}

export function assertSafeNonNegativePaise(value: number, fieldName: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new BadRequestError(
      'INVALID_AMOUNT',
      `${fieldName} must be a non-negative integer in paise`,
    );
  }
  return value;
}

function assertUniqueMemberIds(ids: string[], label: string): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) {
      throw new BadRequestError('DUPLICATE_MEMBER', `Duplicate member in ${label}`);
    }
    seen.add(id);
  }
}

/**
 * Validates payers (supports single payer, multi-payer, and payer-not-participant)
 * and ensures payer contributions sum exactly to totalAmountPaise.
 */
export function validateAndComputePayers(
  totalAmountPaise: number,
  payers: PayerInput[],
): ComputedPayer[] {
  assertSafePositivePaise(totalAmountPaise, 'totalAmountPaise');

  if (!payers || payers.length === 0) {
    throw new BadRequestError('MISSING_PAYER', 'At least one payer is required');
  }

  assertUniqueMemberIds(
    payers.map((p) => p.memberId),
    'payers',
  );

  let paidSum = 0;
  const result: ComputedPayer[] = [];
  for (const p of payers) {
    assertSafePositivePaise(p.amountPaise, 'paidAmountPaise');
    paidSum += p.amountPaise;
    result.push({ memberId: p.memberId, paidAmountPaise: p.amountPaise });
  }

  if (paidSum !== totalAmountPaise) {
    throw new BadRequestError(
      'PAYER_SUM_MISMATCH',
      `Sum of payer amounts (${paidSum}) does not equal total (${totalAmountPaise})`,
    );
  }

  return result;
}

/**
 * Distributes `totalPaise` proportionally by integer weights, giving leftover paise (+1 each)
 * deterministically to participants ordered by `memberId` ascending.
 */
export function distributeWithDeterministicRemainder(
  totalPaise: number,
  weightedParticipants: Array<{ memberId: string; weight: number }>,
): Map<string, number> {
  if (weightedParticipants.length === 0) {
    throw new BadRequestError('NO_PARTICIPANTS', 'At least one participant is required');
  }

  const totalWeight = weightedParticipants.reduce((acc, p) => acc + p.weight, 0);
  if (totalWeight <= 0) {
    throw new BadRequestError('INVALID_WEIGHTS', 'Total split weight must be positive');
  }

  // Sort by memberId ascending so leftover paise assignment is 100% deterministic
  const sorted = [...weightedParticipants].sort((a, b) => a.memberId.localeCompare(b.memberId));

  const allocation = new Map<string, number>();
  let allocatedSum = 0;

  for (const item of sorted) {
    const share = Math.floor((totalPaise * item.weight) / totalWeight);
    allocation.set(item.memberId, share);
    allocatedSum += share;
  }

  let remainder = totalPaise - allocatedSum;
  let idx = 0;
  while (remainder > 0) {
    const target = sorted[idx % sorted.length]!;
    allocation.set(target.memberId, (allocation.get(target.memberId) ?? 0) + 1);
    remainder -= 1;
    idx += 1;
  }

  return allocation;
}

/**
 * Computes exact integer-paise participant shares for EQUAL, EXCLUSION, EXACT, and PERCENTAGE splits.
 */
export function calculateExpenseSplits(
  totalAmountPaise: number,
  input: SplitInput,
): ComputedSplit[] {
  assertSafePositivePaise(totalAmountPaise, 'totalAmountPaise');

  if (input.splitType === 'EQUAL') {
    if (input.participantIds.length === 0) {
      throw new BadRequestError('NO_PARTICIPANTS', 'At least one participant is required');
    }
    assertUniqueMemberIds(input.participantIds, 'participants');

    const map = distributeWithDeterministicRemainder(
      totalAmountPaise,
      input.participantIds.map((memberId) => ({ memberId, weight: 1 })),
    );

    return [...map.entries()].map(([memberId, owedAmountPaise]) => ({
      memberId,
      owedAmountPaise,
      percentageBps: null,
    }));
  }

  if (input.splitType === 'EXCLUSION') {
    assertUniqueMemberIds(input.eligibleMemberIds, 'eligible members');
    const excludedSet = new Set(input.excludedMemberIds);
    const remaining = input.eligibleMemberIds.filter((id) => !excludedSet.has(id));

    if (remaining.length === 0) {
      throw new BadRequestError(
        'NO_PARTICIPANTS',
        'Excluding those members leaves zero participants',
      );
    }

    const map = distributeWithDeterministicRemainder(
      totalAmountPaise,
      remaining.map((memberId) => ({ memberId, weight: 1 })),
    );

    return [...map.entries()].map(([memberId, owedAmountPaise]) => ({
      memberId,
      owedAmountPaise,
      percentageBps: null,
    }));
  }

  if (input.splitType === 'EXACT') {
    if (input.shares.length === 0) {
      throw new BadRequestError('NO_PARTICIPANTS', 'At least one participant share is required');
    }
    assertUniqueMemberIds(
      input.shares.map((s) => s.memberId),
      'exact shares',
    );

    let sum = 0;
    const result: ComputedSplit[] = [];
    for (const share of input.shares) {
      assertSafeNonNegativePaise(share.amountPaise, 'owedAmountPaise');
      sum += share.amountPaise;
      result.push({
        memberId: share.memberId,
        owedAmountPaise: share.amountPaise,
        percentageBps: null,
      });
    }

    if (sum !== totalAmountPaise) {
      throw new BadRequestError(
        'SPLIT_SUM_MISMATCH',
        `Exact split amounts (${sum}) do not equal total (${totalAmountPaise})`,
      );
    }

    return result.sort((a, b) => a.memberId.localeCompare(b.memberId));
  }

  if (input.splitType === 'PERCENTAGE') {
    if (input.shares.length === 0) {
      throw new BadRequestError('NO_PARTICIPANTS', 'At least one percentage share is required');
    }
    assertUniqueMemberIds(
      input.shares.map((s) => s.memberId),
      'percentage shares',
    );

    let bpsSum = 0;
    for (const share of input.shares) {
      if (!Number.isSafeInteger(share.percentageBps) || share.percentageBps < 0 || share.percentageBps > 10_000) {
        throw new BadRequestError(
          'INVALID_PERCENTAGE',
          'Percentage basis points must be an integer between 0 and 10000',
        );
      }
      bpsSum += share.percentageBps;
    }

    if (bpsSum !== 10_000) {
      throw new BadRequestError(
        'PERCENTAGE_SUM_MISMATCH',
        `Percentages must sum to 100.00% (10000 bps), got ${bpsSum} bps`,
      );
    }

    const map = distributeWithDeterministicRemainder(
      totalAmountPaise,
      input.shares.map((s) => ({ memberId: s.memberId, weight: s.percentageBps })),
    );

    const bpsByMember = new Map(input.shares.map((s) => [s.memberId, s.percentageBps]));

    return [...map.entries()].map(([memberId, owedAmountPaise]) => ({
      memberId,
      owedAmountPaise,
      percentageBps: bpsByMember.get(memberId) ?? 0,
    }));
  }

  throw new BadRequestError('UNSUPPORTED_SPLIT_TYPE', 'Unsupported split type');
}
