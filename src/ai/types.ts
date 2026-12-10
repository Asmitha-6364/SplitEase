import { z } from 'zod';

export const geminiExtractedExpenseSchema = z.object({
  title: z.string().trim().max(200).nullable(),
  totalAmountRupees: z.number().finite().nullable(),
  payers: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        amountRupees: z.number().finite().nullable().optional(),
      }),
    )
    .default([]),
  splitType: z.enum(['EQUAL', 'EXCLUSION', 'EXACT', 'PERCENTAGE', 'UNKNOWN']).default('UNKNOWN'),
  participantNames: z.array(z.string().trim().min(1).max(120)).default([]),
  excludedNames: z.array(z.string().trim().min(1).max(120)).default([]),
  exactShares: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        amountRupees: z.number().finite(),
      }),
    )
    .default([]),
  percentageShares: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        percent: z.number().finite(),
      }),
    )
    .default([]),
  ambiguities: z.array(z.string().trim().max(300)).default([]),
});

export type GeminiExtractedExpense = z.infer<typeof geminiExtractedExpenseSchema>;
