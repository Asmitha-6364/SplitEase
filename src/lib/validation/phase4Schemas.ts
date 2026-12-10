import { z } from 'zod';
import { createExpenseSchema } from './phase2Schemas';

export const updateExpenseSchema = createExpenseSchema
  .omit({ idempotencyKey: true, rawInput: true })
  .extend({
    version: z.number().int().positive('Version must be a positive integer'),
  });

export const acceptExpenseSchema = z
  .object({
    memberId: z.string().uuid().optional(),
    onBehalfOfMemberId: z.string().uuid().optional(),
  })
  .optional();

export const disputeExpenseSchema = z.object({
  reason: z.string().trim().min(3, 'Provide a reason for the dispute').max(500),
  memberId: z.string().uuid().optional(),
  onBehalfOfMemberId: z.string().uuid().optional(),
});

export const resolveExpenseSchema = z.object({
  version: z.number().int().positive('Version must be a positive integer'),
  resolutionNote: z.string().trim().min(1, 'Provide a resolution note').max(500),
});

export const softDeleteExpenseSchema = z.object({
  version: z.number().int().positive('Version must be a positive integer'),
  reason: z.string().trim().min(1, 'Provide a deletion reason').max(500),
});

export const createConsentRequestSchema = z.discriminatedUnion('actionType', [
  z.object({
    actionType: z.literal('REMOVE_MEMBER'),
    targetMemberId: z.string().uuid(),
  }),
  z.object({
    actionType: z.literal('CHANGE_AUTO_ACCEPT'),
    autoAcceptHours: z.number().int().min(1).max(720),
  }),
]);

export const respondConsentRequestSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
});
