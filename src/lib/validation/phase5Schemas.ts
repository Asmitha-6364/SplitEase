import { z } from 'zod';

export const createSettlementSchema = z.object({
  fromMemberId: z.string().uuid().optional(),
  toMemberId: z.string().uuid('Select a recipient member'),
  amountPaise: z
    .number()
    .int('Settlement amount must be an integer in paise')
    .positive('Settlement amount must be greater than zero')
    .max(100_000_000, 'Settlement amount exceeds single-transfer limit'),
  paymentNote: z.string().trim().max(255).optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

export const confirmSettlementSchema = z.object({
  version: z.number().int().positive('Version must be a positive integer'),
});

export const disputeSettlementSchema = z.object({
  version: z.number().int().positive('Version must be a positive integer'),
  reason: z.string().trim().min(3, 'Provide a reason for disputing this payment').max(500),
});

export const createReminderSchema = z.object({
  debtorMemberId: z.string().uuid('Select a debtor member'),
});
