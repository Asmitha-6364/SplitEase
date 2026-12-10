import { BadRequestError } from '@/lib/errors';

export interface MemberNetBalance {
  memberId: string;
  netBalancePaise: number;
}

export interface SettlementTransfer {
  fromMemberId: string;
  toMemberId: string;
  amountPaise: number;
}

/**
 * Case #22: Minimal Cash Flow Settlement Algorithm.
 *
 * Matches the largest creditor with the largest debtor greedily (breaking ties
 * deterministically by `memberId` ascending), producing at most `n - 1` transfers.
 * Pure function — never includes disputed expenses (those are already excluded
 * from `computeGroupBalances`) and verifies all residual balances settle to 0.
 */
export function computeMinimalSettlements(
  balances: MemberNetBalance[],
): SettlementTransfer[] {
  const creditors: Array<{ memberId: string; remainingPaise: number }> = [];
  const debtors: Array<{ memberId: string; remainingPaise: number }> = [];

  let sum = 0;
  for (const row of balances) {
    if (!Number.isSafeInteger(row.netBalancePaise)) {
      throw new BadRequestError('INVALID_BALANCE', 'Net balance must be an integer');
    }
    sum += row.netBalancePaise;
    if (row.netBalancePaise > 0) {
      creditors.push({ memberId: row.memberId, remainingPaise: row.netBalancePaise });
    } else if (row.netBalancePaise < 0) {
      debtors.push({ memberId: row.memberId, remainingPaise: -row.netBalancePaise });
    }
  }

  if (sum !== 0) {
    throw new BadRequestError(
      'UNBALANCED_LEDGER',
      `Cannot compute settlements: net balances sum to ${sum} instead of 0`,
    );
  }

  const sortDescending = (
    a: { memberId: string; remainingPaise: number },
    b: { memberId: string; remainingPaise: number },
  ) => {
    if (b.remainingPaise !== a.remainingPaise) {
      return b.remainingPaise - a.remainingPaise;
    }
    return a.memberId < b.memberId ? -1 : a.memberId > b.memberId ? 1 : 0;
  };

  const transfers: SettlementTransfer[] = [];

  while (creditors.length > 0 && debtors.length > 0) {
    creditors.sort(sortDescending);
    debtors.sort(sortDescending);

    const maxCreditor = creditors[0]!;
    const maxDebtor = debtors[0]!;
    const transferPaise = Math.min(maxCreditor.remainingPaise, maxDebtor.remainingPaise);

    if (transferPaise > 0 && maxDebtor.memberId !== maxCreditor.memberId) {
      transfers.push({
        fromMemberId: maxDebtor.memberId,
        toMemberId: maxCreditor.memberId,
        amountPaise: transferPaise,
      });
    }

    maxCreditor.remainingPaise -= transferPaise;
    maxDebtor.remainingPaise -= transferPaise;

    if (maxCreditor.remainingPaise === 0) {
      creditors.shift();
    }
    if (maxDebtor.remainingPaise === 0) {
      debtors.shift();
    }
  }

  return transfers;
}

/**
 * Applies a settlement plan to member balances and returns residual balances.
 * After a valid minimal plan, every residual balance equals 0.
 */
export function applySettlementPlan(
  balances: MemberNetBalance[],
  transfers: SettlementTransfer[],
): MemberNetBalance[] {
  const map = new Map<string, number>();
  for (const row of balances) {
    map.set(row.memberId, row.netBalancePaise);
  }

  for (const t of transfers) {
    map.set(t.fromMemberId, (map.get(t.fromMemberId) ?? 0) + t.amountPaise);
    map.set(t.toMemberId, (map.get(t.toMemberId) ?? 0) - t.amountPaise);
  }

  return Array.from(map.entries()).map(([memberId, netBalancePaise]) => ({
    memberId,
    netBalancePaise,
  }));
}
