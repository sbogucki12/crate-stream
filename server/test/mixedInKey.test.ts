import { describe, expect, it } from 'vitest';
import { musicalKeyToCamelot, normalizeCamelot, parseMixedInKey } from '../src/mixedInKey.js';

describe('parseMixedInKey', () => {
  it('parses the canonical MIK comment "7A - Energy 6"', () => {
    expect(parseMixedInKey({ comment: '7A - Energy 6' })).toEqual({ camelotKey: '7A', energy: 6 });
  });

  it.each([
    ['07A - Energy 6', '7A', 6],
    ['12B - Energy 10', '12B', 10],
    ['1a - energy 3', '1A', 3],
    ['8B - 7', '8B', 7],
    ['  10A  -  Energy:  9  ', '10A', 9],
    ['Energy 5 - 4B', '4B', 5],
  ])('parses variant %j', (comment, key, energy) => {
    expect(parseMixedInKey({ comment })).toEqual({ camelotKey: key, energy });
  });

  it('returns nulls when tags are missing', () => {
    expect(parseMixedInKey({})).toEqual({ camelotKey: null, energy: null });
    expect(parseMixedInKey({ comment: null, key: null })).toEqual({ camelotKey: null, energy: null });
    expect(parseMixedInKey({ comment: '   ' })).toEqual({ camelotKey: null, energy: null });
  });

  it('ignores unrelated comments', () => {
    expect(parseMixedInKey({ comment: 'Ripped by EAC, great track!' })).toEqual({ camelotKey: null, energy: null });
  });

  it.each([
    ['13A - Energy 6', null, 6], // key out of range
    ['0A - Energy 6', null, 6], // key out of range
    ['7C - Energy 6', null, 6], // invalid ring letter
    ['7A - Energy 11', '7A', null], // energy out of range
    ['7A - Energy 0', '7A', null],
    ['7A - Energy', '7A', null], // energy missing
    ['17A - Energy 6', null, 6], // must not match "7A" inside "17A"
    ['B7A2 - Energy 6', null, 6], // key embedded in a word
    ['7A - Energy 6.5', '7A', null], // non-integer energy
  ])('handles malformed %j', (comment, key, energy) => {
    expect(parseMixedInKey({ comment })).toEqual({ camelotKey: key, energy });
  });

  it('prefers the dedicated key tag over the comment', () => {
    expect(parseMixedInKey({ comment: '7A - Energy 6', key: '8A' })).toEqual({ camelotKey: '8A', energy: 6 });
  });

  it('converts a musical key tag to Camelot', () => {
    expect(parseMixedInKey({ key: 'Am' })).toEqual({ camelotKey: '8A', energy: null });
    expect(parseMixedInKey({ key: 'F#m', comment: 'Energy 7' })).toEqual({ camelotKey: '11A', energy: 7 });
  });

  it('converts Beatport-style "Fmin"/"Gbmaj" key tags', () => {
    expect(parseMixedInKey({ key: 'Fmin', comment: 'Purchased at Beatport' })).toEqual({ camelotKey: '4A', energy: null });
    expect(parseMixedInKey({ key: 'Gbmaj' })).toEqual({ camelotKey: '2B', energy: null });
  });

  it('converts Open Key (Traktor) key tags and keeps an energy-only comment', () => {
    expect(parseMixedInKey({ key: '4d', comment: ' - Energy 8 - ' })).toEqual({ camelotKey: '11B', energy: 8 });
    expect(parseMixedInKey({ key: '1m' })).toEqual({ camelotKey: '8A', energy: null });
    expect(parseMixedInKey({ key: '1d' })).toEqual({ camelotKey: '8B', energy: null });
    expect(parseMixedInKey({ key: '6d' })).toEqual({ camelotKey: '1B', energy: null });
    expect(parseMixedInKey({ key: '12m' })).toEqual({ camelotKey: '7A', energy: null });
    expect(parseMixedInKey({ key: '13d' })).toEqual({ camelotKey: null, energy: null });
  });

  it('does not treat Open Key-like text in comments as a key', () => {
    expect(parseMixedInKey({ comment: 'Recorded 4d ago' })).toEqual({ camelotKey: null, energy: null });
  });

  it('falls back to the comment when the key tag is unparseable', () => {
    expect(parseMixedInKey({ key: '???', comment: '5B - Energy 4' })).toEqual({ camelotKey: '5B', energy: 4 });
  });

  it('caps pathological tag lengths without hanging', () => {
    const huge = `${'x'.repeat(100_000)} 7A - Energy 6`;
    const start = Date.now();
    expect(parseMixedInKey({ comment: huge })).toEqual({ camelotKey: null, energy: null });
    expect(Date.now() - start).toBeLessThan(500);
  });
});

describe('normalizeCamelot / musicalKeyToCamelot', () => {
  it('normalizes padding and case', () => {
    expect(normalizeCamelot('01b')).toBe('1B');
    expect(normalizeCamelot('nope')).toBeNull();
  });

  it('maps majors, minors, sharps and flats', () => {
    expect(musicalKeyToCamelot('C')).toBe('8B');
    expect(musicalKeyToCamelot('Bbm')).toBe('3A');
    expect(musicalKeyToCamelot('E♭ minor')).toBe('2A');
    expect(musicalKeyToCamelot('D major')).toBe('10B');
    expect(musicalKeyToCamelot('H')).toBeNull();
  });
});
