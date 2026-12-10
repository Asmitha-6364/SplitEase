import { BadRequestError } from '@/lib/errors';

export interface AmountGuardWarning {
  code: 'HIGH_TOTAL_AMOUNT' | 'HIGH_PER_PERSON_AMOUNT' | 'UNUSUAL_CATEGORY_AMOUNT';
  message: string;
}

const MAX_REASONABLE_PAISE = 1_000_000_000; // ₹1,00,00,000
const HIGH_TOTAL_THRESHOLD_PAISE = 5_000_000; // ₹50,000
const HIGH_PER_PERSON_THRESHOLD_PAISE = 2_500_000; // ₹25,000
const SMALL_CATEGORY_THRESHOLD_PAISE = 1_000_000; // ₹10,000

const SMALL_CATEGORY_REGEX = /\b(meal|dinner|lunch|breakfast|coffee|tea|chai|snacks|cab|auto|taxi|rickshaw)\b/i;

/**
 * Sanity checks & warnings for Case #4 (Unusual values).
 * Rejects invalid/negative/zero/absurd amounts and flags high values for user confirmation.
 */
export function evaluateExpenseAmountGuards(
  totalAmountPaise: number,
  participantCount: number,
  title: string,
): {
  warnings: AmountGuardWarning[];
  requiresWarningAck: boolean;
} {
  if (!Number.isSafeInteger(totalAmountPaise) || totalAmountPaise <= 0) {
    throw new BadRequestError(
      'INVALID_AMOUNT',
      'Expense amount must be a positive integer in paise',
    );
  }

  if (totalAmountPaise > MAX_REASONABLE_PAISE) {
    throw new BadRequestError(
      'AMOUNT_OUT_OF_RANGE',
      'Expense amount exceeds maximum allowed limit (₹1,00,00,000)',
    );
  }

  const warnings: AmountGuardWarning[] = [];

  if (totalAmountPaise > HIGH_TOTAL_THRESHOLD_PAISE) {
    warnings.push({
      code: 'HIGH_TOTAL_AMOUNT',
      message: `Unusually high total amount (₹${(totalAmountPaise / 100).toLocaleString('en-IN')}). Please double-check before saving.`,
    });
  }

  const safeCount = Math.max(1, participantCount);
  const perPerson = Math.round(totalAmountPaise / safeCount);
  if (perPerson > HIGH_PER_PERSON_THRESHOLD_PAISE) {
    warnings.push({
      code: 'HIGH_PER_PERSON_AMOUNT',
      message: `Per-person share is ₹${(perPerson / 100).toLocaleString('en-IN')}. Confirm this is intentional.`,
    });
  }

  if (SMALL_CATEGORY_REGEX.test(title) && totalAmountPaise > SMALL_CATEGORY_THRESHOLD_PAISE) {
    warnings.push({
      code: 'UNUSUAL_CATEGORY_AMOUNT',
      message: `₹${(totalAmountPaise / 100).toLocaleString('en-IN')} seems unusually high for "${title}".`,
    });
  }

  return {
    warnings,
    requiresWarningAck: warnings.length > 0,
  };
}
