const DEVANAGARI_DIGITS: Record<string, string> = {
  '०': '0',
  '१': '1',
  '२': '2',
  '३': '3',
  '४': '4',
  '५': '5',
  '६': '6',
  '७': '7',
  '८': '8',
  '९': '9',
};

/**
 * Converts Devanagari numerals (०-९) to ASCII digits (0-9).
 */
export function normalizeDevanagariNumerals(input: string): string {
  return input.replace(/[०-९]/g, (ch) => DEVANAGARI_DIGITS[ch] ?? ch);
}

/**
 * Normalizes mixed-language expense text (Hindi/Hinglish/English) before AI parsing:
 * - Converts Devanagari digits to ASCII
 * - Strips grouping commas inside numbers (e.g., 1,200 -> 1200)
 * - Normalizes whitespace
 */
export function normalizeExpenseInput(rawInput: string): string {
  let text = normalizeDevanagariNumerals(rawInput).trim();
  // Remove commas between digits (e.g. 80,000 -> 80000)
  text = text.replace(/(\d),(?=\d)/g, '$1');
  // Normalize currency markers
  text = text.replace(/₹\s*/g, 'INR ');
  text = text.replace(/\bRs\.?\s*/gi, 'INR ');
  // Collapse whitespace
  text = text.replace(/\s+/g, ' ').trim();
  return text;
}

/**
 * Neutralizes prompt delimiter tags inside untrusted user input to prevent prompt injection breakout.
 */
export function sanitizeForPrompt(text: string): string {
  return text
    .replace(/<\/?user_expense_text>/gi, '')
    .replace(/<\/?system>/gi, '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .trim();
}
