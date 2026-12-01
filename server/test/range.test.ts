import { describe, expect, it } from 'vitest';
import { parseRangeHeader } from '../src/http/range.js';

const SIZE = 1000;

describe('parseRangeHeader (RFC 9110)', () => {
  it('returns full when no header is present', () => {
    expect(parseRangeHeader(undefined, SIZE)).toEqual({ kind: 'full' });
  });

  it.each([
    ['bytes=0-99', 0, 99],
    ['bytes=500-', 500, 999],
    ['bytes=-100', 900, 999],
    ['bytes=-5000', 0, 999], // suffix longer than file → whole file
    ['bytes=900-5000', 900, 999], // end clamped to size-1
    ['BYTES=0-0', 0, 0], // unit is case-insensitive
    [' bytes = 10 - 20 ', 10, 20], // tolerate whitespace
    ['bytes=999-999', 999, 999],
  ])('%j → partial', (header, start, end) => {
    expect(parseRangeHeader(header, SIZE)).toEqual({ kind: 'partial', start, end });
  });

  it.each(['bytes=1000-', 'bytes=1000-1001', 'bytes=5000-6000', 'bytes=-0'])('%j → unsatisfiable', (header) => {
    expect(parseRangeHeader(header, SIZE)).toEqual({ kind: 'unsatisfiable' });
  });

  it('treats every range on an empty file as unsatisfiable', () => {
    expect(parseRangeHeader('bytes=0-', 0)).toEqual({ kind: 'unsatisfiable' });
    expect(parseRangeHeader('bytes=-10', 0)).toEqual({ kind: 'unsatisfiable' });
  });

  it.each([
    'items=0-10', // unknown unit
    'bytes=', // empty
    'bytes=-', // no positions
    'bytes=abc-def',
    'bytes=10-5', // last < first
    'bytes=0-10,20-30', // multi-range deliberately not supported
    'bytes=1e3-', // no exponents
    'bytes=-1-5',
    `bytes=${'9'.repeat(20)}-`, // too many digits → no precision games
    `bytes=0-${'1'.repeat(500)}`, // overlong header
  ])('ignores invalid %j (serve full 200)', (header) => {
    expect(parseRangeHeader(header, SIZE)).toEqual({ kind: 'full' });
  });
});
