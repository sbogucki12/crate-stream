import { describe, expect, it } from 'vitest';
import type { Track } from '@crate-stream/shared';
import { DEMO_TRACKS } from '../src/lib/demo';
import { DEFAULT_FILTERS, filterTracks, keyMatch } from '../src/lib/filter';
import { formatLabel, formatTime } from '../src/lib/format';

const ids = (ts: Track[]) => ts.map((t) => t.camelotKey);

describe('filterTracks (demo crate)', () => {
  it('returns everything with default filters', () => {
    expect(filterTracks(DEMO_TRACKS, DEFAULT_FILTERS)).toHaveLength(8);
  });

  it('exact key only when Harmonic Match is off', () => {
    expect(ids(filterTracks(DEMO_TRACKS, { ...DEFAULT_FILTERS, camelotKey: '8A' }))).toEqual(['8A']);
  });

  it('8A + harmonic → 8A, 7A, 9A, 8B', () => {
    expect(ids(filterTracks(DEMO_TRACKS, { ...DEFAULT_FILTERS, camelotKey: '8A', harmonic: true })).sort()).toEqual(['7A', '8A', '8B', '9A']);
  });

  it('wraps 12 <-> 1 on the wheel', () => {
    expect(ids(filterTracks(DEMO_TRACKS, { ...DEFAULT_FILTERS, camelotKey: '1A', harmonic: true }))).toEqual(['1A']);
    expect(ids(filterTracks(DEMO_TRACKS, { ...DEFAULT_FILTERS, camelotKey: '1B', harmonic: true }))).toEqual(expect.arrayContaining(['12B', '1A']));
  });

  it('min energy, format, and multi-term search combine', () => {
    const r = filterTracks(DEMO_TRACKS, { ...DEFAULT_FILTERS, minEnergy: 8, format: 'flac' });
    expect(r.every((t) => t.format === 'flac' && (t.energy ?? 0) >= 8)).toBe(true);
    expect(r.length).toBe(2);
    expect(filterTracks(DEMO_TRACKS, { ...DEFAULT_FILTERS, search: 'generator TONE 03' }).map((t) => t.title)).toEqual(['Synthetic Tone 03']);
  });

  it('excludes tracks with no key or energy when those filters are set', () => {
    const blank: Track = { ...DEMO_TRACKS[0]!, id: 'x', camelotKey: null, energy: null };
    expect(filterTracks([blank], { ...DEFAULT_FILTERS, camelotKey: '8A' })).toEqual([]);
    expect(filterTracks([blank], { ...DEFAULT_FILTERS, minEnergy: 2 })).toEqual([]);
  });
});

describe('keyMatch', () => {
  it('classifies exact, compatible, and none', () => {
    expect(keyMatch('8A', '8A')).toBe('exact');
    expect(keyMatch('8b', '8A')).toBe('compatible');
    expect(keyMatch('3A', '8A')).toBe('none');
    expect(keyMatch('8A', '')).toBe('none');
  });
});

describe('format helpers', () => {
  it('labels formats the DJ way', () => {
    expect(formatLabel({ format: 'flac', bitrate: 900_000 })).toBe('FLAC');
    expect(formatLabel({ format: 'mp3', bitrate: 320_000 })).toBe('320');
    expect(formatLabel({ format: 'mp3', bitrate: 256_000 })).toBe('256');
    expect(formatLabel({ format: 'mp3', bitrate: null })).toBe('MP3');
  });

  it('formats times including long sets', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(421.9)).toBe('7:01');
    expect(formatTime(5400)).toBe('1:30:00');
    expect(formatTime(Number.NaN)).toBe('--:--');
  });
});
