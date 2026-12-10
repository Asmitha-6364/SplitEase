export type LedgerExpenseStatus = 'PENDING' | 'ACCEPTED' | 'DISPUTED' | 'RESOLVED';

export interface LedgerExpenseRecord {
  id: string;
  status: LedgerExpenseStatus;
  deletedAt: Date | null;
  payers: Array<{ memberId: string; paidAmountPaise: number }>;
  splits: Array<{ memberId: string; owedAmountPaise: number }>;
}

export interface ConfirmedSettlementRecord {
  fromMemberId: string;
  toMemberId: string;
  amountPaise: number;
}

export interface MemberBalance {
  memberId: string;
  paidPaise: number;
  owedPaise: number;
  settledOutPaise: number;
  settledInPaise: number;
  netBalancePaise: number; // positive = owed money (creditor); negative = owes money (debtor)
}

/**
 * Recomputes exact member balances from the full expense & confirmed-settlement log.
 * Never relies on mutable running totals.
 *
 * Invariant: sum(netBalancePaise across all members) === 0 whenever every entry's
 * sum(paidAmountPaise) === sum(owedAmountPaise).
 */
export function computeGroupBalances(
  memberIds: string[],
  expenses: LedgerExpenseRecord[],
  confirmedSettlements: ConfirmedSettlementRecord[] = [],
  options: { includeStatuses?: LedgerExpenseStatus[] } = {},
): MemberBalance[] {
  const includedStatuses = new Set<LedgerExpenseStatus>(
    options.includeStatuses ?? ['PENDING', 'ACCEPTED', 'RESOLVED'],
  );

  const map = new Map<string, MemberBalance>();
  for (const memberId of memberIds) {
    map.set(memberId, {
      memberId,
      paidPaise: 0,
      owedPaise: 0,
      settledOutPaise: 0,
      settledInPaise: 0,
      netBalancePaise: 0,
    });
  }

  const ensure = (memberId: string): MemberBalance => {
    let entry = map.get(memberId);
    if (!entry) {
      entry = {
        memberId,
        paidPaise: 0,
        owedPaise: 0,
        settledOutPaise: 0,
        settledInPaise: 0,
        netBalancePaise: 0,
      };
      map.set(memberId, entry);
    }
    return entry;
  };

  for (const exp of expenses) {
    if (exp.deletedAt !== null) continue;
    if (!includedStatuses.has(exp.status)) continue;

    for (const payer of exp.payers) {
      const m = ensure(payer.memberId);
      m.paidPaise += payer.paidAmountPaise;
      m.netBalancePaise += payer.paidAmountPaise;
    }

    for (const split of exp.splits) {
      const m = ensure(split.memberId);
      m.owedPaise += split.owedAmountPaise;
      m.netBalancePaise -= split.owedAmountPaise;
    }
  }

  // Confirmed settlement: fromMember paid toMember -> fromMember's debt decreases (net rises),
  // toMember's receivable decreases (net drops).
  for (const s of confirmedSettlements) {
    const from = ensure(s.fromMemberId);
    const to = ensure(s.toMemberId);
    from.settledOutPaise += s.amountPaise;
    from.netBalancePaise += s.amountPaise;
    to.settledInPaise += s.amountPaise;
    to.netBalancePaise -= s.amountPaise;
  }

  return [...map.values()];
}
