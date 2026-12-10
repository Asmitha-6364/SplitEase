import { BadRequestError } from '@/lib/errors';
import {
  assertSafeNonNegativePaise,
  assertSafePositivePaise,
  ComputedPayer,
  ComputedSplit,
  distributeWithDeterministicRemainder,
} from './splitCalculator';

export interface ParentExpenseSnapshot {
  totalAmountPaise: number;
  existingRefundedPaise: number; // positive sum of abs(refunds) already recorded
  payers: Array<{ memberId: string; paidAmountPaise: number }>;
  splits: Array<{ memberId: string; owedAmountPaise: number }>;
}

export interface RefundInput {
  refundAmountPaise: number; // positive value representing amount refunded
  /** Optional explicit breakdown; defaults to proportional reversal of parent payers & splits */
  customPayers?: Array<{ memberId: string; amountPaise: number }>;
  customSplits?: Array<{ memberId: string; amountPaise: number }>;
}

/**
 * Computes negative payer and split adjustments for a linked REFUND entry.
 */
export function calculateRefundAllocation(
  parent: ParentExpenseSnapshot,
  input: RefundInput,
): {
  signedTotalPaise: number;
  payers: ComputedPayer[];
  splits: ComputedSplit[];
} {
  const refundAmt = assertSafePositivePaise(input.refundAmountPaise, 'refundAmountPaise');
  const remainingRefundable = parent.totalAmountPaise - parent.existingRefundedPaise;

  if (refundAmt > remainingRefundable) {
    throw new BadRequestError(
      'REFUND_EXCEEDS_ORIGINAL',
      `Refund (${refundAmt} paise) exceeds remaining refundable amount (${remainingRefundable} paise)`,
    );
  }

  let payerCredits: Map<string, number>;
  if (input.customPayers && input.customPayers.length > 0) {
    const seen = new Set<string>();
    let sum = 0;
    payerCredits = new Map();
    for (const p of input.customPayers) {
      if (seen.has(p.memberId)) {
        throw new BadRequestError('DUPLICATE_MEMBER', 'Duplicate member in refund payers');
      }
      seen.add(p.memberId);
      assertSafePositivePaise(p.amountPaise, 'refundPayerAmountPaise');
      sum += p.amountPaise;
      payerCredits.set(p.memberId, p.amountPaise);
    }
    if (sum !== refundAmt) {
      throw new BadRequestError(
        'PAYER_SUM_MISMATCH',
        `Refund payer sum (${sum}) must equal refund amount (${refundAmt})`,
      );
    }
  } else {
    payerCredits = distributeWithDeterministicRemainder(
      refundAmt,
      parent.payers.map((p) => ({ memberId: p.memberId, weight: p.paidAmountPaise })),
    );
  }

  let splitCredits: Map<string, number>;
  if (input.customSplits && input.customSplits.length > 0) {
    const seen = new Set<string>();
    let sum = 0;
    splitCredits = new Map();
    for (const s of input.customSplits) {
      if (seen.has(s.memberId)) {
        throw new BadRequestError('DUPLICATE_MEMBER', 'Duplicate member in refund splits');
      }
      seen.add(s.memberId);
      assertSafeNonNegativePaise(s.amountPaise, 'refundSplitAmountPaise');
      sum += s.amountPaise;
      splitCredits.set(s.memberId, s.amountPaise);
    }
    if (sum !== refundAmt) {
      throw new BadRequestError(
        'SPLIT_SUM_MISMATCH',
        `Refund split sum (${sum}) must equal refund amount (${refundAmt})`,
      );
    }
  } else {
    const nonZeroSplits = parent.splits.filter((s) => s.owedAmountPaise > 0);
    splitCredits = distributeWithDeterministicRemainder(
      refundAmt,
      nonZeroSplits.map((s) => ({ memberId: s.memberId, weight: s.owedAmountPaise })),
    );
  }

  return {
    signedTotalPaise: -refundAmt,
    payers: [...payerCredits.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([memberId, amount]) => ({
        memberId,
        paidAmountPaise: -amount,
      })),
    splits: [...splitCredits.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([memberId, amount]) => ({
        memberId,
        owedAmountPaise: -amount,
        percentageBps: null,
      })),
  };
}
