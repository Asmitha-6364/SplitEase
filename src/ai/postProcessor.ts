import {
  calculateExpenseSplits,
  ComputedPayer,
  ComputedSplit,
  SplitInput,
  validateAndComputePayers,
} from '@/domain/money/splitCalculator';
import {
  AmountGuardWarning,
  evaluateExpenseAmountGuards,
} from '@/domain/validation/expenseGuards';
import { ClarificationQuestion, deduplicateQuestions } from './clarifier';
import { MatchableMember, matchMemberName } from './memberMatcher';
import { GeminiExtractedExpense } from './types';

export interface ParsedExpenseDraft {
  title: string;
  totalAmountPaise: number;
  splitType: 'EQUAL' | 'EXCLUSION' | 'EXACT' | 'PERCENTAGE';
  payers: Array<{ memberId: string; displayName: string; amountPaise: number }>;
  splits: Array<{
    memberId: string;
    displayName: string;
    owedAmountPaise: number;
    percentageBps: number | null;
  }>;
  splitPayload:
    | { splitType: 'EQUAL'; participantIds: string[] }
    | { splitType: 'EXCLUSION'; excludedMemberIds: string[] }
    | { splitType: 'EXACT'; shares: Array<{ memberId: string; amountPaise: number }> }
    | { splitType: 'PERCENTAGE'; shares: Array<{ memberId: string; percentageBps: number }> };
  rawInput: string;
}

export type ParseExpenseResult =
  | {
      status: 'READY_FOR_CONFIRMATION';
      normalizedText: string;
      draft: ParsedExpenseDraft;
      warnings: AmountGuardWarning[];
      requiresWarningAck: boolean;
    }
  | {
      status: 'NEEDS_CLARIFICATION';
      normalizedText: string;
      questions: ClarificationQuestion[];
      partialHint: {
        title: string;
        totalAmountPaise: number | null;
      };
    }
  | {
      status: 'INVALID_VALUE';
      normalizedText: string;
      message: string;
    }
  | {
      status: 'AI_UNAVAILABLE';
      normalizedText: string;
      fallbackToManual: true;
      message: string;
      partialHint: {
        title: string;
        totalAmountPaise: null;
      };
    };

const ALL_ALIASES = new Set(['all', 'everyone', 'everybody', 'sab', 'sabhi', 'all members']);

function rupeesToPaise(rupees: number): number {
  return Math.round(rupees * 100);
}

/**
 * Deterministic post-processor: resolves member names, checks ambiguities,
 * validates numeric guards, and computes exact integer-paise splits.
 */
export function postProcessExtraction(params: {
  rawInput: string;
  normalizedText: string;
  extracted: GeminiExtractedExpense;
  members: MatchableMember[];
  currentMemberId: string;
}): ParseExpenseResult {
  const { rawInput, normalizedText, extracted, members, currentMemberId } = params;
  const memberById = new Map(members.map((m) => [m.id, m]));
  const title = extracted.title?.trim() || 'Shared Expense';

  if (
    extracted.totalAmountRupees !== null &&
    (!Number.isFinite(extracted.totalAmountRupees) || extracted.totalAmountRupees <= 0)
  ) {
    return {
      status: 'INVALID_VALUE',
      normalizedText,
      message: 'Amount must be greater than zero.',
    };
  }

  const questions: ClarificationQuestion[] = [];

  let totalAmountPaise: number | null = null;
  if (extracted.totalAmountRupees === null) {
    questions.push({
      code: 'MISSING_AMOUNT',
      message: 'How much was the total expense amount (in ₹)?',
    });
  } else {
    totalAmountPaise = rupeesToPaise(extracted.totalAmountRupees);
    if (!Number.isSafeInteger(totalAmountPaise) || totalAmountPaise <= 0 || totalAmountPaise > 1_000_000_000) {
      return {
        status: 'INVALID_VALUE',
        normalizedText,
        message: 'Amount is invalid or exceeds maximum supported limit.',
      };
    }
  }

  const resolvedPayers: Array<{ member: MatchableMember; amountRupees: number | null }> = [];
  if (extracted.payers.length === 0) {
    questions.push({
      code: 'MISSING_PAYER',
      message: 'Who paid for this expense?',
    });
  } else {
    for (const p of extracted.payers) {
      const m = matchMemberName(p.name, members, currentMemberId);
      if (m.status === 'MATCHED') {
        resolvedPayers.push({ member: m.member, amountRupees: p.amountRupees ?? null });
      } else if (m.status === 'AMBIGUOUS') {
        questions.push({
          code: 'AMBIGUOUS_MEMBER',
          field: 'payer',
          queryName: m.queryName,
          message: `Multiple members match "${m.queryName}". Which one paid?`,
          candidates: m.candidates,
        });
      } else {
        questions.push({
          code: 'UNKNOWN_MEMBER',
          field: 'payer',
          queryName: m.queryName,
          message: `Could not find "${m.queryName}" in this group. Choose a member or add them as a guest.`,
        });
      }
    }
  }

  const resolveMemberList = (
    names: string[],
    field: 'participant' | 'excluded',
  ): MatchableMember[] => {
    const out: MatchableMember[] = [];
    const seenIds = new Set<string>();
    for (const name of names) {
      if (ALL_ALIASES.has(name.trim().toLowerCase())) {
        for (const m of members) {
          if (!seenIds.has(m.id)) {
            seenIds.add(m.id);
            out.push(m);
          }
        }
        continue;
      }
      const match = matchMemberName(name, members, currentMemberId);
      if (match.status === 'MATCHED') {
        if (!seenIds.has(match.member.id)) {
          seenIds.add(match.member.id);
          out.push(match.member);
        }
      } else if (match.status === 'AMBIGUOUS') {
        questions.push({
          code: 'AMBIGUOUS_MEMBER',
          field,
          queryName: match.queryName,
          message: `Multiple members match "${match.queryName}". Please select the exact member.`,
          candidates: match.candidates,
        });
      } else {
        questions.push({
          code: 'UNKNOWN_MEMBER',
          field,
          queryName: match.queryName,
          message: `Could not find "${match.queryName}" in this group.`,
        });
      }
    }
    return out;
  };

  let splitType = extracted.splitType;
  if (splitType === 'UNKNOWN') {
    if (extracted.excludedNames.length > 0) splitType = 'EXCLUSION';
    else if (extracted.exactShares.length > 0) splitType = 'EXACT';
    else if (extracted.percentageShares.length > 0) splitType = 'PERCENTAGE';
    else if (extracted.participantNames.length > 0) splitType = 'EQUAL';
  }

  let splitInput: SplitInput | null = null;
  let splitPayload: ParsedExpenseDraft['splitPayload'] | null = null;

  if (splitType === 'EXCLUSION') {
    const excluded = resolveMemberList(extracted.excludedNames, 'excluded');
    if (excluded.length === 0) {
      questions.push({
        code: 'MISSING_PARTICIPANTS',
        message: 'Who should be excluded or included in this split?',
      });
    } else if (questions.length === 0) {
      splitInput = {
        splitType: 'EXCLUSION',
        eligibleMemberIds: members.map((m) => m.id),
        excludedMemberIds: excluded.map((m) => m.id),
      };
      splitPayload = {
        splitType: 'EXCLUSION',
        excludedMemberIds: excluded.map((m) => m.id),
      };
    }
  } else if (splitType === 'EXACT') {
    const shares: Array<{ memberId: string; amountPaise: number }> = [];
    for (const item of extracted.exactShares) {
      if (!Number.isFinite(item.amountRupees) || item.amountRupees < 0) {
        return {
          status: 'INVALID_VALUE',
          normalizedText,
          message: 'Exact split shares cannot be negative.',
        };
      }
      const match = matchMemberName(item.name, members, currentMemberId);
      if (match.status === 'MATCHED') {
        shares.push({ memberId: match.member.id, amountPaise: rupeesToPaise(item.amountRupees) });
      } else if (match.status === 'AMBIGUOUS') {
        questions.push({
          code: 'AMBIGUOUS_MEMBER',
          field: 'share',
          queryName: match.queryName,
          message: `Multiple members match "${match.queryName}".`,
          candidates: match.candidates,
        });
      } else {
        questions.push({
          code: 'UNKNOWN_MEMBER',
          field: 'share',
          queryName: match.queryName,
          message: `Could not find "${match.queryName}" in this group.`,
        });
      }
    }
    if (shares.length === 0) {
      questions.push({
        code: 'MISSING_PARTICIPANTS',
        message: 'Specify each participant’s exact amount.',
      });
    } else if (questions.length === 0) {
      splitInput = { splitType: 'EXACT', shares };
      splitPayload = { splitType: 'EXACT', shares };
    }
  } else if (splitType === 'PERCENTAGE') {
    const shares: Array<{ memberId: string; percentageBps: number }> = [];
    for (const item of extracted.percentageShares) {
      if (!Number.isFinite(item.percent) || item.percent < 0 || item.percent > 100) {
        return {
          status: 'INVALID_VALUE',
          normalizedText,
          message: 'Percentages must be between 0% and 100%.',
        };
      }
      const match = matchMemberName(item.name, members, currentMemberId);
      if (match.status === 'MATCHED') {
        shares.push({ memberId: match.member.id, percentageBps: Math.round(item.percent * 100) });
      } else if (match.status === 'AMBIGUOUS') {
        questions.push({
          code: 'AMBIGUOUS_MEMBER',
          field: 'share',
          queryName: match.queryName,
          message: `Multiple members match "${match.queryName}".`,
          candidates: match.candidates,
        });
      } else {
        questions.push({
          code: 'UNKNOWN_MEMBER',
          field: 'share',
          queryName: match.queryName,
          message: `Could not find "${match.queryName}" in this group.`,
        });
      }
    }
    if (shares.length === 0) {
      questions.push({
        code: 'MISSING_PARTICIPANTS',
        message: 'Specify each participant’s percentage.',
      });
    } else if (questions.length === 0) {
      splitInput = { splitType: 'PERCENTAGE', shares };
      splitPayload = { splitType: 'PERCENTAGE', shares };
    }
  } else {
    // EQUAL or UNKNOWN without explicit shares
    const participants = resolveMemberList(extracted.participantNames, 'participant');
    if (participants.length === 0) {
      questions.push({
        code: 'MISSING_PARTICIPANTS',
        message: 'Who should split this expense?',
      });
    } else if (questions.length === 0) {
      splitInput = {
        splitType: 'EQUAL',
        participantIds: participants.map((m) => m.id),
      };
      splitPayload = splitInput;
    }
  }

  if (extracted.ambiguities.length > 0 && questions.length === 0) {
    questions.push({
      code: 'MISSING_PARTICIPANTS',
      message: extracted.ambiguities[0]!,
    });
  }

  const deduped = deduplicateQuestions(questions);
  if (deduped.length > 0 || totalAmountPaise === null || !splitInput || !splitPayload) {
    return {
      status: 'NEEDS_CLARIFICATION',
      normalizedText,
      questions: deduped.length > 0 ? deduped : [{ code: 'MISSING_PARTICIPANTS', message: 'Please clarify participants and payer.' }],
      partialHint: { title, totalAmountPaise },
    };
  }

  // Deterministic payer computation
  let computedPayers: ComputedPayer[];
  try {
    const payerInputs =
      resolvedPayers.length === 1 && resolvedPayers[0]!.amountRupees === null
        ? [{ memberId: resolvedPayers[0]!.member.id, amountPaise: totalAmountPaise }]
        : resolvedPayers.map((p) => {
            if (p.amountRupees === null || p.amountRupees <= 0) {
              throw new Error('Specify how much each payer contributed.');
            }
            return { memberId: p.member.id, amountPaise: rupeesToPaise(p.amountRupees) };
          });

    computedPayers = validateAndComputePayers(totalAmountPaise, payerInputs);
  } catch (err) {
    return {
      status: 'NEEDS_CLARIFICATION',
      normalizedText,
      questions: [
        {
          code: 'SPLIT_VALIDATION_ISSUE',
          message: err instanceof Error ? err.message : 'Payer amounts do not match total',
        },
      ],
      partialHint: { title, totalAmountPaise },
    };
  }

  let computedSplits: ComputedSplit[];
  try {
    computedSplits = calculateExpenseSplits(totalAmountPaise, splitInput);
  } catch (err) {
    return {
      status: 'NEEDS_CLARIFICATION',
      normalizedText,
      questions: [
        {
          code: 'SPLIT_VALIDATION_ISSUE',
          message: err instanceof Error ? err.message : 'Split validation failed',
        },
      ],
      partialHint: { title, totalAmountPaise },
    };
  }

  const guardResult = evaluateExpenseAmountGuards(
    totalAmountPaise,
    computedSplits.length,
    title,
  );

  return {
    status: 'READY_FOR_CONFIRMATION',
    normalizedText,
    draft: {
      title,
      totalAmountPaise,
      splitType: splitPayload.splitType,
      payers: computedPayers.map((p) => ({
        memberId: p.memberId,
        displayName: memberById.get(p.memberId)?.displayName ?? 'Unknown',
        amountPaise: p.paidAmountPaise,
      })),
      splits: computedSplits.map((s) => ({
        memberId: s.memberId,
        displayName: memberById.get(s.memberId)?.displayName ?? 'Unknown',
        owedAmountPaise: s.owedAmountPaise,
        percentageBps: s.percentageBps,
      })),
      splitPayload,
      rawInput,
    },
    warnings: guardResult.warnings,
    requiresWarningAck: guardResult.requiresWarningAck,
  };
}
