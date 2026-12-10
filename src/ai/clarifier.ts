import type { MatchableMember } from './memberMatcher';

export type ClarificationQuestion =
  | {
      code: 'MISSING_AMOUNT';
      message: string;
    }
  | {
      code: 'MISSING_PAYER';
      message: string;
    }
  | {
      code: 'MISSING_PARTICIPANTS';
      message: string;
    }
  | {
      code: 'AMBIGUOUS_MEMBER';
      field: 'payer' | 'participant' | 'excluded' | 'share';
      queryName: string;
      message: string;
      candidates: MatchableMember[];
    }
  | {
      code: 'UNKNOWN_MEMBER';
      field: 'payer' | 'participant' | 'excluded' | 'share';
      queryName: string;
      message: string;
    }
  | {
      code: 'SPLIT_VALIDATION_ISSUE';
      message: string;
    };

export function deduplicateQuestions(questions: ClarificationQuestion[]): ClarificationQuestion[] {
  const seen = new Set<string>();
  const out: ClarificationQuestion[] = [];
  for (const q of questions) {
    const key =
      q.code === 'AMBIGUOUS_MEMBER' || q.code === 'UNKNOWN_MEMBER'
        ? `${q.code}:${q.field}:${q.queryName.toLowerCase()}`
        : `${q.code}:${q.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(q);
    }
  }
  return out;
}
