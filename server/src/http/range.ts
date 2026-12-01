/**
 * HTTP `Range` header parsing per RFC 9110 §14.1–14.2.
 *
 * WHY HAND-ROLLED: audio seeking depends entirely on correct Range handling,
 * and it is a security-relevant parser (untrusted header → file offsets). A
 * small, exhaustively-tested function is easier to audit than a dependency.
 *
 * Behaviour:
 *   - No header, or syntactically invalid header → `full` (RFC 9110 says a
 *     server MAY ignore a Range it cannot parse and send 200).
 *   - Unit other than `bytes` → `full` (ignore, per spec).
 *   - Multiple ranges → `full`. Multipart/byteranges responses add
 *     complexity (and a historic DoS vector: overlapping-range amplification)
 *     for no benefit to audio players, which only request one range.
 *   - Single range that does not overlap the file → `unsatisfiable` (416).
 *   - Otherwise → `partial` with inclusive, clamped offsets.
 */
import type { RangeParseResult } from '@crate-stream/shared';

/** Reject absurdly long headers before running any regex over them. */
const MAX_RANGE_HEADER_LENGTH = 200;
/** Max digits in a byte position. 15 digits ≈ 1 PB — always below Number.MAX_SAFE_INTEGER, so no precision loss. */
const MAX_DIGITS = 15;
const SINGLE_RANGE_RE = new RegExp(`^bytes=(\\d{0,${MAX_DIGITS}})-(\\d{0,${MAX_DIGITS}})$`, 'i');

export function parseRangeHeader(header: string | undefined, size: number): RangeParseResult {
  if (header === undefined) return { kind: 'full' };
  if (header.length > MAX_RANGE_HEADER_LENGTH) return { kind: 'full' };

  // Strip optional whitespace around the spec (OWS is allowed around commas
  // and the header value as a whole).
  const value = header.trim().replace(/\s+/g, '');
  if (!/^bytes=/i.test(value)) return { kind: 'full' };
  if (value.includes(',')) return { kind: 'full' };

  const match = SINGLE_RANGE_RE.exec(value);
  if (!match) return { kind: 'full' };
  const [, startStr = '', endStr = ''] = match;

  if (startStr === '' && endStr === '') return { kind: 'full' }; // "bytes=-" is invalid syntax

  if (startStr === '') {
    // Suffix range "bytes=-N": the last N bytes.
    const suffixLength = Number(endStr);
    if (suffixLength === 0 || size === 0) return { kind: 'unsatisfiable' };
    const start = Math.max(0, size - suffixLength);
    return { kind: 'partial', start, end: size - 1 };
  }

  const start = Number(startStr);
  if (start >= size) return { kind: 'unsatisfiable' };

  if (endStr === '') return { kind: 'partial', start, end: size - 1 };

  const end = Number(endStr);
  if (end < start) return { kind: 'full' }; // last-pos < first-pos is invalid syntax → ignore
  return { kind: 'partial', start, end: Math.min(end, size - 1) };
}
