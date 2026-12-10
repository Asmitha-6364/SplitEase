export interface MatchableMember {
  id: string;
  displayName: string;
}

export type MemberMatchResult =
  | { status: 'MATCHED'; member: MatchableMember }
  | { status: 'AMBIGUOUS'; queryName: string; candidates: MatchableMember[] }
  | { status: 'UNKNOWN'; queryName: string };

const SELF_ALIASES = new Set([
  'i',
  'me',
  'my',
  'myself',
  'self',
  'main',
  'maine',
  'mein',
  'mujhe',
  'mera',
  'meri',
  'mere',
  'मैं',
  'मैंने',
  'मुझे',
]);

/**
 * Matches a spoken/typed name against active group members only.
 * Handles self-pronouns, exact case-insensitive matches, and multi-candidate disambiguation.
 */
export function matchMemberName(
  rawName: string,
  members: MatchableMember[],
  currentMemberId: string,
): MemberMatchResult {
  const query = rawName.trim();
  if (!query) {
    return { status: 'UNKNOWN', queryName: rawName };
  }

  const lower = query.toLowerCase();

  if (SELF_ALIASES.has(lower)) {
    const self = members.find((m) => m.id === currentMemberId);
    if (self) {
      return { status: 'MATCHED', member: self };
    }
  }

  // 1. Exact case-insensitive match
  const exactMatches = members.filter((m) => m.displayName.trim().toLowerCase() === lower);
  if (exactMatches.length === 1) {
    return { status: 'MATCHED', member: exactMatches[0]! };
  }
  if (exactMatches.length > 1) {
    return { status: 'AMBIGUOUS', queryName: query, candidates: exactMatches };
  }

  // 2. First-name / token / prefix match (e.g. "Rahul" matches "Rahul S." & "Rahul K.")
  const tokenMatches = members.filter((m) => {
    const mLower = m.displayName.trim().toLowerCase();
    const tokens = mLower.split(/\s+/);
    return tokens.some((t) => t === lower || t.startsWith(lower)) || mLower.startsWith(lower);
  });

  if (tokenMatches.length === 1) {
    return { status: 'MATCHED', member: tokenMatches[0]! };
  }
  if (tokenMatches.length > 1) {
    return { status: 'AMBIGUOUS', queryName: query, candidates: tokenMatches };
  }

  return { status: 'UNKNOWN', queryName: query };
}
