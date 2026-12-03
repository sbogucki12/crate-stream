/**
 * Camelot wheel helpers for harmonic mixing.
 *
 * The Camelot wheel numbers the 24 keys 1–12 around a circle, with `A` for
 * minor and `B` for major. Keys that mix cleanly are the same key, a
 * neighbour one step either way on the SAME ring (12 wraps to 1), and the
 * relative major/minor (same number, other letter).
 *
 * Pure functions only: shared by the web filter and any future server-side
 * "harmonic match" query, so both always agree.
 */

/** Canonical Camelot key: 1–12 followed by uppercase A or B, e.g. "8A". */
const CAMELOT_PATTERN = /^(1[0-2]|[1-9])([AB])$/;

/** Parses `key` into its number and ring, or null if it isn't a Camelot key. */
export function parseCamelotKey(key: string): { num: number; letter: 'A' | 'B' } | null {
  if (typeof key !== 'string') return null;
  const m = CAMELOT_PATTERN.exec(key.trim().toUpperCase());
  if (!m) return null;
  return { num: Number(m[1]), letter: m[2] as 'A' | 'B' };
}

/**
 * Keys that mix harmonically with `key`, in a stable order:
 * `[exact, one step down, one step up, relative major/minor]`.
 *
 * @example getCompatibleCamelotKeys('8A') // ["8A", "7A", "9A", "8B"]
 * @example getCompatibleCamelotKeys('1A') // ["1A", "12A", "2A", "1B"]
 *
 * Input is case- and whitespace-tolerant (`" 8a "` works); output is always
 * canonical. Anything that isn't a Camelot key (including "0A", "13B",
 * Open Key "4d", or musical "Am") returns an empty array.
 */
export function getCompatibleCamelotKeys(key: string): string[] {
  const parsed = parseCamelotKey(key);
  if (!parsed) return [];
  const { num, letter } = parsed;
  const down = num === 1 ? 12 : num - 1;
  const up = num === 12 ? 1 : num + 1;
  const relative = letter === 'A' ? 'B' : 'A';
  return [`${num}${letter}`, `${down}${letter}`, `${up}${letter}`, `${num}${relative}`];
}

/** All 24 Camelot keys in wheel order: 1A, 1B, 2A, 2B … 12A, 12B. */
export const CAMELOT_KEYS: readonly string[] = Array.from({ length: 24 }, (_, i) => `${Math.floor(i / 2) + 1}${i % 2 ? 'B' : 'A'}`);
