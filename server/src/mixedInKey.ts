/**
 * Parsing of Mixed In Key (MIK) metadata.
 *
 * MIK writes its analysis into ordinary tags. Common shapes seen in the wild:
 *   Comment: "7A - Energy 6"      (default MIK comment format)
 *   Comment: "07A - Energy 6"     (zero-padded key)
 *   Comment: "7A - 6"             (energy without the word "Energy")
 *   Key:     "7A"                 (TKEY / INITIALKEY written as Camelot)
 *   Key:     "Am" / "Fmin"        (TKEY written in musical notation, e.g. Beatport)
 *   Key:     "4d"                 (TKEY written in Open Key notation, e.g. Traktor)
 *   Comment: " - Energy 8 - "     (energy only, no key)
 *
 * Tag text is untrusted input (files come from anywhere), so the parser is
 * strict: it validates ranges (keys 1–12 A/B, energy 1–10) and returns `null`
 * for anything it does not positively recognise, rather than guessing.
 */

export interface MixedInKeyInfo {
  camelotKey: string | null;
  energy: number | null;
}

/** Hard cap on how much tag text we bother scanning (defends against huge junk tags). */
const MAX_TAG_LENGTH = 512;

/** Camelot token: 1–12 (optionally zero-padded) followed by A or B, as a whole word. */
const CAMELOT_RE = /(?<![\w])(0?[1-9]|1[0-2])\s?([AaBb])(?![\w])/;
/** "Energy 6", "energy: 6", "Energy-6". */
// `(?![\w.])` rather than `\b`, so "Energy 6.5" is rejected instead of read as 6.
const ENERGY_WORD_RE = /\benergy\s*[:\-]?\s*(\d{1,2})(?![\w.])/i;
/** Bare MIK form "7A - 6": a Camelot key, a dash, then the energy number. */
const KEY_DASH_ENERGY_RE = /(?<![\w])(?:0?[1-9]|1[0-2])\s?[AaBb]\s*-\s*(\d{1,2})(?![\w.])/;

/** Musical key → Camelot. Covers sharps/flats and enharmonic spellings MIK and other taggers emit. */
const MUSICAL_TO_CAMELOT: Readonly<Record<string, string>> = {
  // Minor keys (A ring)
  'G#m': '1A', 'Abm': '1A',
  'D#m': '2A', 'Ebm': '2A',
  'A#m': '3A', 'Bbm': '3A',
  'Fm': '4A',
  'Cm': '5A',
  'Gm': '6A',
  'Dm': '7A',
  'Am': '8A',
  'Em': '9A',
  'Bm': '10A',
  'F#m': '11A', 'Gbm': '11A',
  'C#m': '12A', 'Dbm': '12A',
  // Major keys (B ring)
  'B': '1B', 'Cb': '1B',
  'F#': '2B', 'Gb': '2B',
  'C#': '3B', 'Db': '3B',
  'G#': '4B', 'Ab': '4B',
  'D#': '5B', 'Eb': '5B',
  'A#': '6B', 'Bb': '6B',
  'F': '7B',
  'C': '8B',
  'G': '9B',
  'D': '10B',
  'A': '11B',
  'E': '12B',
};

function clip(text: string | null | undefined): string | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  return trimmed.length === 0 ? null : trimmed.slice(0, MAX_TAG_LENGTH);
}

/** Normalises "07a" → "7A". Returns null if not a valid Camelot key. */
export function normalizeCamelot(text: string): string | null {
  const match = CAMELOT_RE.exec(text);
  if (!match) return null;
  const num = Number(match[1]);
  const letter = match[2]!.toUpperCase();
  if (num < 1 || num > 12) return null;
  return `${num}${letter}`;
}

/** Converts a musical key ("Am", "F# minor", "Bbmaj") to Camelot, if recognisable. */
export function musicalKeyToCamelot(text: string): string | null {
  const m = /^\s*([A-Ga-g])\s*([#♯b♭]?)\s*(m|min|minor|maj|major)?\s*$/.exec(text);
  if (!m) return null;
  const root = m[1]!.toUpperCase();
  const accidental = m[2] === '♯' ? '#' : m[2] === '♭' ? 'b' : (m[2] ?? '');
  const isMinor = m[3] !== undefined && m[3].toLowerCase().startsWith('m') && !m[3].toLowerCase().startsWith('maj');
  return MUSICAL_TO_CAMELOT[`${root}${accidental}${isMinor ? 'm' : ''}`] ?? null;
}

/**
 * Converts Open Key notation (Traktor, e.g. "4d", "1m") to Camelot.
 * Open Key 1 is C major / A minor, which is Camelot 8, so the wheel is
 * rotated by 7 positions: camelot = ((n + 6) mod 12) + 1. "d" (dur, major)
 * maps to the B ring and "m" (moll, minor) to the A ring.
 * Only applied to the dedicated key tag, never to free-text comments.
 */
export function openKeyToCamelot(text: string): string | null {
  const m = /^\s*(0?[1-9]|1[0-2])\s*([dDmM])\s*$/.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  const ring = m[2]!.toLowerCase() === 'd' ? 'B' : 'A';
  return `${((n + 6) % 12) + 1}${ring}`;
}

function parseEnergy(text: string): number | null {
  const match = ENERGY_WORD_RE.exec(text) ?? KEY_DASH_ENERGY_RE.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isInteger(value) && value >= 1 && value <= 10 ? value : null;
}

/**
 * Extracts Camelot key and energy from a comment string and/or key tag.
 * The dedicated key tag wins over the comment when both are present, since
 * it is the more specific field.
 */
export function parseMixedInKey(input: { comment?: string | null; key?: string | null }): MixedInKeyInfo {
  const comment = clip(input.comment);
  const key = clip(input.key);

  let camelotKey: string | null = null;
  if (key) camelotKey = normalizeCamelot(key) ?? openKeyToCamelot(key) ?? musicalKeyToCamelot(key);
  if (!camelotKey && comment) camelotKey = normalizeCamelot(comment);

  const energy = comment ? parseEnergy(comment) : null;
  return { camelotKey, energy };
}
