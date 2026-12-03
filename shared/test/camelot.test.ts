import { describe, expect, it } from 'vitest';
import { CAMELOT_KEYS, getCompatibleCamelotKeys, parseCamelotKey } from '../src/camelot.js';

describe('getCompatibleCamelotKeys', () => {
  it('returns exact, ±1 on the same ring, and the relative key (8A)', () => {
    expect(getCompatibleCamelotKeys('8A')).toEqual(['8A', '7A', '9A', '8B']);
  });

  it('works on the major ring (5B)', () => {
    expect(getCompatibleCamelotKeys('5B')).toEqual(['5B', '4B', '6B', '5A']);
  });

  it('wraps 1 down to 12 (1A)', () => {
    expect(getCompatibleCamelotKeys('1A')).toEqual(['1A', '12A', '2A', '1B']);
  });

  it('wraps 12 up to 1 (12B)', () => {
    expect(getCompatibleCamelotKeys('12B')).toEqual(['12B', '11B', '1B', '12A']);
  });

  it('handles both two-digit boundaries (10A, 11B)', () => {
    expect(getCompatibleCamelotKeys('10A')).toEqual(['10A', '9A', '11A', '10B']);
    expect(getCompatibleCamelotKeys('11B')).toEqual(['11B', '10B', '12B', '11A']);
  });

  it('is case- and whitespace-tolerant but returns canonical keys', () => {
    expect(getCompatibleCamelotKeys(' 8a ')).toEqual(['8A', '7A', '9A', '8B']);
  });

  it('returns 4 distinct, valid keys for every key on the wheel', () => {
    for (const key of CAMELOT_KEYS) {
      const out = getCompatibleCamelotKeys(key);
      expect(out).toHaveLength(4);
      expect(new Set(out).size).toBe(4);
      expect(out[0]).toBe(key);
      for (const k of out) expect(CAMELOT_KEYS).toContain(k);
    }
  });

  it('is symmetric: if B is compatible with A, A is compatible with B', () => {
    for (const a of CAMELOT_KEYS) {
      for (const b of getCompatibleCamelotKeys(a)) expect(getCompatibleCamelotKeys(b)).toContain(a);
    }
  });

  it.each(['', ' ', '0A', '13A', '8C', '8', 'A', 'A8', '08A', '8AA', '-1A', '1.5A', '4d', 'Am', 'Fmin', '8 A', '８A'])(
    'returns [] for invalid input %j',
    (bad) => {
      expect(getCompatibleCamelotKeys(bad)).toEqual([]);
    },
  );

  it('returns [] for non-string input at runtime', () => {
    expect(getCompatibleCamelotKeys(null as unknown as string)).toEqual([]);
    expect(getCompatibleCamelotKeys(8 as unknown as string)).toEqual([]);
  });
});

describe('parseCamelotKey', () => {
  it('parses number and ring', () => {
    expect(parseCamelotKey('12b')).toEqual({ num: 12, letter: 'B' });
    expect(parseCamelotKey('13A')).toBeNull();
  });
});

describe('CAMELOT_KEYS', () => {
  it('lists all 24 keys in wheel order', () => {
    expect(CAMELOT_KEYS).toHaveLength(24);
    expect(CAMELOT_KEYS.slice(0, 4)).toEqual(['1A', '1B', '2A', '2B']);
    expect(CAMELOT_KEYS.at(-1)).toBe('12B');
  });
});
