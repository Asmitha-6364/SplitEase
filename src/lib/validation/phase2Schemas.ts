import { z } from 'zod';

const positivePaise = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const nonNegativePaise = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

const splitInputSchema = z.discriminatedUnion('splitType', [
  z.object({
    splitType: z.literal('EQUAL'),
    participantIds: z.array(z.string().uuid()).min(1, 'At least one participant required').max(100),
  }),
  z.object({
    splitType: z.literal('EXCLUSION'),
    excludedMemberIds: z.array(z.string().uuid()).max(100),
  }),
  z.object({
    splitType: z.literal('EXACT'),
    shares: z
      .array(
        z.object({
          memberId: z.string().uuid(),
          amountPaise: nonNegativePaise,
        }),
      )
      .min(1)
      .max(100),
  }),
  z.object({
    splitType: z.literal('PERCENTAGE'),
    shares: z
      .array(
        z.object({
          memberId: z.string().uuid(),
          percentageBps: z.number().int().min(0).max(10_000),
        }),
      )
      .min(1)
      .max(100),
  }),
]);

export const createExpenseSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(200),
  notes: z.string().trim().max(2000).optional(),
  rawInput: z.string().trim().max(1000).optional(),
  totalAmountPaise: positivePaise,
  expenseDate: z.string().datetime().optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
  confirmDuplicate: z.boolean().optional(),
  confirmUnusualValue: z.boolean().optional(),
  payers: z
    .array(
      z.object({
        memberId: z.string().uuid(),
        amountPaise: positivePaise,
      }),
    )
    .min(1, 'At least one payer required')
    .max(100),
  split: splitInputSchema,
});

export const createRefundSchema = z.object({
  parentExpenseId: z.string().uuid(),
  title: z.string().trim().min(1).max(200).optional(),
  notes: z.string().trim().max(2000).optional(),
  refundAmountPaise: positivePaise,
  expenseDate: z.string().datetime().optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
  customPayers: z
    .array(
      z.object({
        memberId: z.string().uuid(),
        amountPaise: positivePaise,
      }),
    )
    .max(100)
    .optional(),
  customSplits: z
    .array(
      z.object({
        memberId: z.string().uuid(),
        amountPaise: nonNegativePaise,
      }),
    )
    .max(100)
    .optional(),
});
