export function formatPaiseToINR(paise: number): string {
  const negative = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  const formatted = rem === 0 ? `${rupees}` : `${rupees}.${String(rem).padStart(2, '0')}`;
  return `${negative ? '-' : ''}₹${formatted}`;
}
