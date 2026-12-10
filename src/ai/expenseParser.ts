import { createGeminiClient, GeminiClient } from './geminiClient';
import { MatchableMember } from './memberMatcher';
import {
  normalizeDevanagariNumerals,
  normalizeExpenseInput,
  sanitizeForPrompt,
} from './normalizer';
import { ParseExpenseResult, postProcessExtraction } from './postProcessor';
import { geminiExtractedExpenseSchema } from './types';

/**
 * Deterministic negative-amount detector:
 * Rejects minus sign directly attached to a number (-200, ₹-200, -₹200, INR -200)
 * or spoken "minus 200", while allowing spaced separators like "Dinner - 200".
 */
const ATTACHED_NEGATIVE_REGEX =
  /(?:^|[\s(]|₹|inr|rs\.?)-\d|(?:^|[\s(])-(?:₹|inr\s*|rs\.?\s*)\d|\bminus\s+(?:₹|inr|rs\.?)?\s*\d/i;

export function hasExplicitNegativeAmount(rawInput: string): boolean {
  const withAsciiDigits = normalizeDevanagariNumerals(rawInput);
  return ATTACHED_NEGATIVE_REGEX.test(withAsciiDigits);
}

/**
 * Full natural-language parsing pipeline:
 * 1. Normalizes Devanagari numerals & Hinglish currency markers.
 * 2. Deterministic pre-check rejecting explicit negative amounts (-200, ₹-200, "minus 200").
 * 3. Calls structured Gemini extractor (or injected test client).
 * 4. Strictly validates JSON schema; falls back to manual form if down/invalid.
 * 5. Post-processes with deterministic member matching, clarifier & paise math.
 *
 * Security rule: On AI_UNAVAILABLE, manual-form hint contains ONLY sanitized raw text
 * as the title and NEVER a pre-filled amount.
 */
export async function parseNaturalLanguageExpense(
  params: {
    rawInput: string;
    members: MatchableMember[];
    currentMemberId: string;
  },
  client: GeminiClient = createGeminiClient(),
): Promise<ParseExpenseResult> {
  const normalizedText = normalizeExpenseInput(params.rawInput);
  if (!normalizedText) {
    return {
      status: 'INVALID_VALUE',
      normalizedText,
      message: 'Please enter an expense description.',
    };
  }

  if (hasExplicitNegativeAmount(params.rawInput)) {
    return {
      status: 'INVALID_VALUE',
      normalizedText,
      message: 'Amount must be greater than zero.',
    };
  }

  const currentMember = params.members.find((m) => m.id === params.currentMemberId);
  const currentMemberName = currentMember?.displayName ?? 'Me';
  const sanitizedFallbackTitle = sanitizeForPrompt(normalizedText).slice(0, 80);

  let rawModelOutput: unknown;
  try {
    rawModelOutput = await client.extractExpense({
      normalizedText,
      memberNames: params.members.map((m) => m.displayName),
      currentMemberName,
    });
  } catch (err) {
    return {
      status: 'AI_UNAVAILABLE',
      normalizedText,
      fallbackToManual: true,
      message:
        err instanceof Error
          ? `${err.message}. Please complete the manual form.`
          : 'AI parser unavailable. Please use the manual form.',
      partialHint: {
        title: sanitizedFallbackTitle,
        totalAmountPaise: null,
      },
    };
  }

  const parsed = geminiExtractedExpenseSchema.safeParse(rawModelOutput);
  if (!parsed.success) {
    return {
      status: 'AI_UNAVAILABLE',
      normalizedText,
      fallbackToManual: true,
      message: 'AI returned invalid structured data. Please use the manual form.',
      partialHint: {
        title: sanitizedFallbackTitle,
        totalAmountPaise: null,
      },
    };
  }

  return postProcessExtraction({
    rawInput: params.rawInput,
    normalizedText,
    extracted: parsed.data,
    members: params.members,
    currentMemberId: params.currentMemberId,
  });
}
