import { ConsentActionType, MemberRole, MemberStatus } from '@prisma/client';
import { BadRequestError, ForbiddenError } from '@/lib/errors';

/**
 * Case #31: Creator-only modification guard for expenses.
 * Even group admins cannot unilaterally edit or delete another member's expense.
 */
export function assertIsExpenseCreator(createdByMemberId: string, actorMemberId: string): void {
  if (createdByMemberId !== actorMemberId) {
    throw new ForbiddenError('Only the expense creator can edit, resolve, or delete this expense');
  }
}

export interface ConsentMemberSnapshot {
  id: string;
  role: MemberRole;
  status: MemberStatus;
}

/**
 * Case #31 Small-Group Consent Rules:
 * - Eligible voters = ACTIVE members excluding targetMemberId and excluding requester.
 * - Requester's own approval does NOT count.
 * - Threshold = floor(otherEligibleVoters.length / 2) + 1.
 * - In a 2-member group:
 *   - CHANGE_AUTO_ACCEPT has 1 other voter -> requires that 1 other member's approval (2-of-2).
 *   - REMOVE_MEMBER targeting the other member has 0 other voters -> blocked (member must leave voluntarily).
 * - In a 1-member solo group: CHANGE_AUTO_ACCEPT has 0 other voters -> executes immediately (requiredApprovals = 0).
 */
export function computeConsentRequirement(params: {
  actionType: ConsentActionType;
  activeMembers: ConsentMemberSnapshot[];
  requesterMemberId: string;
  targetMemberId?: string | null;
}): {
  eligibleVoterIds: string[];
  requiredApprovals: number;
} {
  const { actionType, activeMembers, requesterMemberId, targetMemberId } = params;

  const requester = activeMembers.find(
    (m) => m.id === requesterMemberId && m.status === MemberStatus.ACTIVE,
  );
  if (!requester || requester.role !== MemberRole.ADMIN) {
    throw new ForbiddenError('Only an active group admin can initiate this action');
  }

  if (actionType === ConsentActionType.REMOVE_MEMBER) {
    if (!targetMemberId) {
      throw new BadRequestError('MISSING_TARGET_MEMBER', 'Target member is required for REMOVE_MEMBER');
    }
    if (targetMemberId === requesterMemberId) {
      throw new BadRequestError(
        'CANNOT_REMOVE_SELF_VIA_CONSENT',
        'Use the leave-group action to leave the group yourself',
      );
    }
    const target = activeMembers.find(
      (m) => m.id === targetMemberId && m.status === MemberStatus.ACTIVE,
    );
    if (!target) {
      throw new BadRequestError('TARGET_NOT_FOUND', 'Target active member not found');
    }
  }

  const eligibleVoterIds = activeMembers
    .filter(
      (m) =>
        m.status === MemberStatus.ACTIVE &&
        m.id !== requesterMemberId &&
        m.id !== (targetMemberId ?? ''),
    )
    .map((m) => m.id);

  if (actionType === ConsentActionType.REMOVE_MEMBER && eligibleVoterIds.length === 0) {
    throw new BadRequestError(
      'CONSENT_NOT_POSSIBLE',
      'Cannot remove the only other member in a 2-member group without another eligible voter',
    );
  }

  const requiredApprovals =
    eligibleVoterIds.length === 0 ? 0 : Math.floor(eligibleVoterIds.length / 2) + 1;

  return { eligibleVoterIds, requiredApprovals };
}
