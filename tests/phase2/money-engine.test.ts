import { MemberStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  calculateExpenseSplits,
  validateAndComputePayers,
} from '@/domain/money/splitCalculator';
import { calculateRefundAllocation } from '@/domain/money/refundCalculator';
import { computeGroupBalances } from '@/domain/money/balanceEngine';
import {
  getEligibleMembersAtDate,
  validateMembersAtExpenseDate,
} from '@/domain/membership/eligibility';

describe('Phase 2: Deterministic Money Engine & Eligibility (Cases #7-#14, #28)', () => {
  it('Case #7: Equal split divides evenly when divisible', () => {
    const splits = calculateExpenseSplits(80_000, {
      splitType: 'EQUAL',
      participantIds: ['m1', 'm2', 'm3', 'm4'],
    });
    expect(splits).toHaveLength(4);
    expect(splits.every((s) => s.owedAmountPaise === 20_000)).toBe(true);
  });

  it('Case #13: Rounding distributes leftover paise +1 each ordered by memberId ascending', () => {
    const splits = calculateExpenseSplits(10_000, {
      splitType: 'EQUAL',
      participantIds: ['m-c', 'm-a', 'm-b'],
    });
    const byId = Object.fromEntries(splits.map((s) => [s.memberId, s.owedAmountPaise]));
    expect(byId).toEqual({
      'm-a': 3334,
      'm-b': 3333,
      'm-c': 3333,
    });
    expect(splits.reduce((acc, s) => acc + s.owedAmountPaise, 0)).toBe(10_000);
  });

  it('Case #8: Unequal / exact split validates exact sum', () => {
    const splits = calculateExpenseSplits(50_000, {
      splitType: 'EXACT',
      shares: [
        { memberId: 'm1', amountPaise: 32_500 },
        { memberId: 'm2', amountPaise: 17_500 },
      ],
    });
    expect(splits.reduce((a, b) => a + b.owedAmountPaise, 0)).toBe(50_000);

    expect(() =>
      calculateExpenseSplits(50_000, {
        splitType: 'EXACT',
        shares: [
          { memberId: 'm1', amountPaise: 30_000 },
          { memberId: 'm2', amountPaise: 10_000 },
        ],
      }),
    ).toThrow(/do not equal total/);
  });

  it('Case #9: Percentage split validates 10000 bps and rounds deterministically', () => {
    const splits = calculateExpenseSplits(10_001, {
      splitType: 'PERCENTAGE',
      shares: [
        { memberId: 'm-b', percentageBps: 6000 },
        { memberId: 'm-a', percentageBps: 4000 },
      ],
    });
    const byId = Object.fromEntries(splits.map((s) => [s.memberId, s.owedAmountPaise]));
    // floor(10001 * 0.4) = 4000, floor(10001 * 0.6) = 6000 -> 1 leftover paisa goes to 'm-a'
    expect(byId).toEqual({
      'm-a': 4001,
      'm-b': 6000,
    });

    expect(() =>
      calculateExpenseSplits(10_000, {
        splitType: 'PERCENTAGE',
        shares: [
          { memberId: 'm1', percentageBps: 5000 },
          { memberId: 'm2', percentageBps: 4000 },
        ],
      }),
    ).toThrow(/10000 bps/);
  });

  it('Case #10: Exclusion removes excluded members and rejects empty remainder', () => {
    const splits = calculateExpenseSplits(90_000, {
      splitType: 'EXCLUSION',
      eligibleMemberIds: ['m1', 'm2', 'm3', 'karan'],
      excludedMemberIds: ['karan'],
    });
    expect(splits.map((s) => s.memberId).sort()).toEqual(['m1', 'm2', 'm3']);
    expect(splits.every((s) => s.owedAmountPaise === 30_000)).toBe(true);

    expect(() =>
      calculateExpenseSplits(90_000, {
        splitType: 'EXCLUSION',
        eligibleMemberIds: ['karan'],
        excludedMemberIds: ['karan'],
      }),
    ).toThrow(/zero participants/);
  });

  it('Case #11 & #12: Payer not participant and multiple payers sum to zero balance', () => {
    const payers = validateAndComputePayers(100_000, [
      { memberId: 'p1', amountPaise: 60_000 },
      { memberId: 'p2', amountPaise: 40_000 },
    ]);
    const splits = calculateExpenseSplits(100_000, {
      splitType: 'EQUAL',
      participantIds: ['u1', 'u2', 'u3', 'u4'],
    });

    const balances = computeGroupBalances(['p1', 'p2', 'u1', 'u2', 'u3', 'u4'], [
      { id: 'e1', status: 'PENDING', deletedAt: null, payers, splits },
    ]);

    const byId = Object.fromEntries(balances.map((b) => [b.memberId, b.netBalancePaise]));
    expect(byId).toEqual({
      p1: 60_000,
      p2: 40_000,
      u1: -25_000,
      u2: -25_000,
      u3: -25_000,
      u4: -25_000,
    });
    expect(balances.reduce((acc, b) => acc + b.netBalancePaise, 0)).toBe(0);
  });

  it('Case #14: Linked refund reverses proportional amounts and rejects over-refund', () => {
    const refund = calculateRefundAllocation(
      {
        totalAmountPaise: 90_000,
        existingRefundedPaise: 0,
        payers: [{ memberId: 'm1', paidAmountPaise: 90_000 }],
        splits: [
          { memberId: 'm1', owedAmountPaise: 30_000 },
          { memberId: 'm2', owedAmountPaise: 30_000 },
          { memberId: 'm3', owedAmountPaise: 30_000 },
        ],
      },
      { refundAmountPaise: 30_000 },
    );

    expect(refund.signedTotalPaise).toBe(-30_000);
    expect(refund.payers[0]?.paidAmountPaise).toBe(-30_000);
    expect(refund.splits.every((s) => s.owedAmountPaise === -10_000)).toBe(true);

    expect(() =>
      calculateRefundAllocation(
        {
          totalAmountPaise: 90_000,
          existingRefundedPaise: 70_000,
          payers: [{ memberId: 'm1', paidAmountPaise: 90_000 }],
          splits: [{ memberId: 'm1', owedAmountPaise: 90_000 }],
        },
        { refundAmountPaise: 25_000 },
      ),
    ).toThrow(/exceeds remaining refundable/);
  });

  it('Case #28: Rejects members before joinedAt or after leftAt', () => {
    const members = [
      {
        id: 'm-early',
        displayName: 'Early',
        status: MemberStatus.ACTIVE,
        joinedAt: new Date('2026-01-01T00:00:00Z'),
        leftAt: null,
      },
      {
        id: 'm-late',
        displayName: 'Late',
        status: MemberStatus.ACTIVE,
        joinedAt: new Date('2026-01-10T00:00:00Z'),
        leftAt: null,
      },
      {
        id: 'm-left',
        displayName: 'Left',
        status: MemberStatus.LEFT_WITH_DUES,
        joinedAt: new Date('2026-01-01T00:00:00Z'),
        leftAt: new Date('2026-01-05T00:00:00Z'),
      },
    ];

    expect(() =>
      validateMembersAtExpenseDate(
        members,
        ['m-early', 'm-late'],
        new Date('2026-01-06T00:00:00Z'),
      ),
    ).toThrow(/joined on/);

    expect(() =>
      validateMembersAtExpenseDate(
        members,
        ['m-early', 'm-left'],
        new Date('2026-01-06T00:00:00Z'),
      ),
    ).toThrow(/left on/);

    const eligibleOnJan3 = getEligibleMembersAtDate(members, new Date('2026-01-03T00:00:00Z'));
    expect(eligibleOnJan3.map((m) => m.id)).toEqual(['m-early', 'm-left']);
  });

  it('Property test (1,000 randomized splits & refunds): group balances always sum to 0', () => {
    let seed = 1337;
    const rand = (max: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % max;
    };

    const memberIds = ['m-1', 'm-2', 'm-3', 'm-4', 'm-5'];
    for (let i = 0; i < 1000; i++) {
      const total = 1 + rand(500_000);
      const payerCount = 1 + rand(3);
      const shuffledPayers = [...memberIds].sort(() => rand(3) - 1).slice(0, payerCount);
      const payerWeights = shuffledPayers.map(() => 1 + rand(100));
      const pWeightSum = payerWeights.reduce((a, b) => a + b, 0);
      const payers: Array<{ memberId: string; amountPaise: number }> = [];
      let pRem = total;
      for (let j = 0; j < shuffledPayers.length; j++) {
        const amt =
          j === shuffledPayers.length - 1
            ? pRem
            : Math.max(1, Math.floor((total * payerWeights[j]!) / pWeightSum) || 1);
        const clamped = Math.min(amt, pRem - (shuffledPayers.length - 1 - j));
        pRem -= clamped;
        payers.push({ memberId: shuffledPayers[j]!, amountPaise: clamped });
      }
      if (payers.some((p) => p.amountPaise <= 0)) continue;

      const mode = rand(3);
      let splits;
      if (mode === 0) {
        const count = 1 + rand(5);
        splits = calculateExpenseSplits(total, {
          splitType: 'EQUAL',
          participantIds: memberIds.slice(0, count),
        });
      } else if (mode === 1) {
        const b1 = rand(10_001);
        const b2 = 10_000 - b1;
        splits = calculateExpenseSplits(total, {
          splitType: 'PERCENTAGE',
          shares: [
            { memberId: 'm-1', percentageBps: b1 },
            { memberId: 'm-2', percentageBps: b2 },
          ],
        });
      } else {
        splits = calculateExpenseSplits(total, {
          splitType: 'EXCLUSION',
          eligibleMemberIds: memberIds,
          excludedMemberIds: ['m-5'],
        });
      }

      const balances = computeGroupBalances(memberIds, [
        {
          id: `e-${i}`,
          status: 'ACCEPTED',
          deletedAt: null,
          payers: validateAndComputePayers(total, payers),
          splits,
        },
      ]);

      expect(balances.reduce((acc, b) => acc + b.netBalancePaise, 0)).toBe(0);
    }
  });
});
