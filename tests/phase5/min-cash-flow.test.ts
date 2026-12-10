import { describe, expect, it } from 'vitest';
import {
  applySettlementPlan,
  computeMinimalSettlements,
  MemberNetBalance,
} from '@/domain/settlement/minCashFlow';

describe('Phase 5: Case #22 Minimal Cash Flow Settlement Algorithm', () => {
  it('reduces a dense 4-member balance graph to at most n - 1 (3) transfers netting to 0', () => {
    const balances: MemberNetBalance[] = [
      { memberId: 'm1', netBalancePaise: 50_000 },
      { memberId: 'm2', netBalancePaise: 30_000 },
      { memberId: 'm3', netBalancePaise: -40_000 },
      { memberId: 'm4', netBalancePaise: -40_000 },
    ];

    const plan = computeMinimalSettlements(balances);
    expect(plan.length).toBeLessThanOrEqual(3);
    // Deterministic tie-break by memberId ascending: m3 chosen before m4 when both owe 40_000
    expect(plan[0]).toEqual({ fromMemberId: 'm3', toMemberId: 'm1', amountPaise: 40_000 });

    const residual = applySettlementPlan(balances, plan);
    expect(residual.every((r) => r.netBalancePaise === 0)).toBe(true);
  });

  it('reduces a dense 6-member balance graph to at most n - 1 (5) transfers netting to 0', () => {
    const balances: MemberNetBalance[] = [
      { memberId: 'a', netBalancePaise: 125_000 },
      { memberId: 'b', netBalancePaise: 42_500 },
      { memberId: 'c', netBalancePaise: -60_000 },
      { memberId: 'd', netBalancePaise: -55_000 },
      { memberId: 'e', netBalancePaise: -37_500 },
      { memberId: 'f', netBalancePaise: -15_000 },
    ];

    const plan = computeMinimalSettlements(balances);
    expect(plan.length).toBeLessThanOrEqual(5);
    expect(plan.every((t) => Number.isSafeInteger(t.amountPaise) && t.amountPaise > 0)).toBe(true);

    const residual = applySettlementPlan(balances, plan);
    expect(residual.every((r) => r.netBalancePaise === 0)).toBe(true);
  });

  it('breaks ties deterministically regardless of input ordering', () => {
    const ordered: MemberNetBalance[] = [
      { memberId: 'm-a', netBalancePaise: 10_000 },
      { memberId: 'm-b', netBalancePaise: 10_000 },
      { memberId: 'm-c', netBalancePaise: -10_000 },
      { memberId: 'm-d', netBalancePaise: -10_000 },
    ];
    const reversed = [...ordered].reverse();

    expect(computeMinimalSettlements(ordered)).toEqual(computeMinimalSettlements(reversed));
  });

  it('property test (1,000 random groups): <= n - 1 transfers and all residual balances equal 0', () => {
    let seed = 133742;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    for (let trial = 0; trial < 1000; trial++) {
      const n = 2 + Math.floor(nextRand() * 9); // 2..10 members
      const raw: number[] = Array.from({ length: n }, () => Math.floor(nextRand() * 200_000) - 100_000);
      const sumExceptLast = raw.slice(0, n - 1).reduce((a, b) => a + b, 0);
      raw[n - 1] = -sumExceptLast;

      const balances: MemberNetBalance[] = raw.map((val, idx) => ({
        memberId: `member-${String(idx).padStart(2, '0')}`,
        netBalancePaise: val,
      }));

      const plan = computeMinimalSettlements(balances);
      expect(plan.length).toBeLessThanOrEqual(n - 1);
      for (const t of plan) {
        expect(Number.isSafeInteger(t.amountPaise)).toBe(true);
        expect(t.amountPaise).toBeGreaterThan(0);
        expect(t.fromMemberId).not.toBe(t.toMemberId);
      }

      const residual = applySettlementPlan(balances, plan);
      for (const r of residual) {
        expect(r.netBalancePaise).toBe(0);
      }
    }
  });
});
