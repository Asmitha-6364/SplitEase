import { PayloadTooLargeError } from './errors';

export const DEFAULT_MAX_JSON_BYTES = 64 * 1024; // 64 KiB

/**
 * Reads and parses a JSON request body with a strict byte-size ceiling before
 * invoking Zod or database queries, rejecting oversized payloads with HTTP 413.
 */
export async function readJsonWithLimit(
  req: Request,
  maxBytes = DEFAULT_MAX_JSON_BYTES,
): Promise<unknown> {
  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new PayloadTooLargeError(maxBytes);
    }
  }

  const rawText = await req.text();
  if (Buffer.byteLength(rawText, 'utf8') > maxBytes) {
    throw new PayloadTooLargeError(maxBytes);
  }

  return JSON.parse(rawText);
}

export async function readOptionalJsonWithLimit(
  req: Request,
  maxBytes = DEFAULT_MAX_JSON_BYTES,
): Promise<unknown | undefined> {
  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new PayloadTooLargeError(maxBytes);
    }
  }

  const rawText = await req.text();
  if (Buffer.byteLength(rawText, 'utf8') > maxBytes) {
    throw new PayloadTooLargeError(maxBytes);
  }
  if (rawText.trim().length === 0) {
    return undefined;
  }

  return JSON.parse(rawText);
}
