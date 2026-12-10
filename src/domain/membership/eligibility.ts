import { MemberStatus } from '@prisma/client';
import { BadRequestError } from '@/lib/errors';

export interface MemberEligibilityRecord {
  id: string;
  displayName: string;
  status: MemberStatus;
  joinedAt: Date;
  leftAt: Date | null;
}

/**
 * Checks whether a member was active in the group at `expenseDate`.
 * Case #28: Rejects members if expenseDate < joinedAt OR (leftAt != null && expenseDate > leftAt).
 */
export function isMemberEligibleAtDate(
  member: MemberEligibilityRecord,
  expenseDate: Date,
): boolean {
  if (member.status === MemberStatus.REMOVED) {
    return false;
  }
  const ts = expenseDate.getTime();
  if (ts < member.joinedAt.getTime()) {
    return false;
  }
  if (member.leftAt !== null && ts > member.leftAt.getTime()) {
    return false;
  }
  return true;
}

export function getEligibleMembersAtDate(
  members: MemberEligibilityRecord[],
  expenseDate: Date,
): MemberEligibilityRecord[] {
  return members.filter((m) => isMemberEligibleAtDate(m, expenseDate));
}

export function validateMembersAtExpenseDate(
  members: MemberEligibilityRecord[],
  involvedMemberIds: string[],
  expenseDate: Date,
): void {
  const byId = new Map(members.map((m) => [m.id, m]));

  for (const id of involvedMemberIds) {
    const member = byId.get(id);
    if (!member) {
      throw new BadRequestError(
        'MEMBER_NOT_FOUND',
        `Member ${id} does not belong to this group`,
      );
    }

    if (member.status === MemberStatus.REMOVED) {
      throw new BadRequestError(
        'MEMBER_REMOVED',
        `Member "${member.displayName}" has been removed from this group`,
      );
    }

    const ts = expenseDate.getTime();
    if (ts < member.joinedAt.getTime()) {
      throw new BadRequestError(
        'MEMBER_NOT_IN_GROUP_AT_DATE',
        `"${member.displayName}" joined on ${member.joinedAt.toISOString()} and cannot be included in an expense dated ${expenseDate.toISOString()}`,
      );
    }

    if (member.leftAt !== null && ts > member.leftAt.getTime()) {
      throw new BadRequestError(
        'MEMBER_NOT_IN_GROUP_AT_DATE',
        `"${member.displayName}" left on ${member.leftAt.toISOString()} and cannot be included in an expense dated ${expenseDate.toISOString()}`,
      );
    }
  }
}
