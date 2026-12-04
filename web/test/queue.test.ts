import { describe, expect, it } from 'vitest';
import type { Track } from '@crate-stream/shared';
import { DEMO_TRACKS } from '../src/lib/demo';
import { DEFAULT_FILTERS, filterTracks } from '../src/lib/filter';
import * as Q from '../src/lib/queue';

/** Deterministic PRNG (mulberry32) for property-style tests. */
function seeded(seed: number): Q.Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const zero: Q.Rng = () => 0;
const almostOne: Q.Rng = () => 0.999999;

const t = (id: string): { id: string } => ({ id });
const ids = (xs: readonly { id: string }[]) => xs.map((x) => x.id);
const ABCDE = ['A', 'B', 'C', 'D', 'E'].map(t);

/** Start playing `id` from `source` with the given modes. */
function playing<T extends { id: string }>(source: readonly T[], id: string, shuffle = false, repeat: Q.RepeatMode = 'off', rng: Q.Rng = zero) {
  const track = source.find((x) => x.id === id)!;
  return Q.startTrack(Q.emptyQueue<T>(shuffle, repeat), track, source, rng).state;
}

/** Follow manual Next until it stops moving; returns the ids visited. */
function walk<T extends { id: string }>(s: Q.QueueState<T>, rng: Q.Rng, max = 50): string[] {
  const seen = [s.current!.id];
  for (let i = 0; i < max; i++) {
    const step = Q.next(s, rng, 'manual');
    if (step.action.kind !== 'play') break;
    s = step.state;
    seen.push(s.current!.id);
  }
  return seen;
}

describe('fisherYates', () => {
  it('handles 0, 1 and 2 items', () => {
    expect(Q.fisherYates([], zero)).toEqual([]);
    let calls = 0;
    expect(Q.fisherYates(['x'], () => (calls++, 0))).toEqual(['x']);
    expect(calls).toBe(0);
    expect(Q.fisherYates(['a', 'b'], zero)).toEqual(['b', 'a']);
    expect(Q.fisherYates(['a', 'b'], almostOne)).toEqual(['a', 'b']);
  });

  it('is deterministic for an injected RNG and never mutates its input', () => {
    const input = ['a', 'b', 'c'];
    // rng 0: i=2 swaps with 0 → c b a; i=1 swaps with 0 → b c a.
    expect(Q.fisherYates(input, zero)).toEqual(['b', 'c', 'a']);
    expect(input).toEqual(['a', 'b', 'c']);
    const big = Array.from({ length: 40 }, (_, i) => i);
    expect(Q.fisherYates(big, seeded(7))).toEqual(Q.fisherYates(big, seeded(7)));
    expect(Q.fisherYates(big, seeded(7))).not.toEqual(Q.fisherYates(big, seeded(8)));
  });

  it('returns a permutation of N items', () => {
    const big = Array.from({ length: 200 }, (_, i) => i);
    const out = Q.fisherYates(big, seeded(1));
    expect(out).toHaveLength(200);
    expect([...out].sort((x, y) => x - y)).toEqual(big);
  });

  it('clamps a misbehaving RNG (exactly 1, NaN, negative)', () => {
    for (const bad of [() => 1, () => Number.NaN, () => -5]) {
      expect([...Q.fisherYates(['a', 'b', 'c'], bad)].sort()).toEqual(['a', 'b', 'c']);
    }
  });

  it('is roughly uniform over the 6 orders of 3 items', () => {
    const rng = seeded(42);
    const counts = new Map<string, number>();
    for (let i = 0; i < 6000; i++) {
      const k = Q.fisherYates(['a', 'b', 'c'], rng).join('');
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    expect(counts.size).toBe(6);
    for (const n of counts.values()) expect(Math.abs(n - 1000)).toBeLessThan(150);
  });
});

describe('repeat mode cycle', () => {
  it('goes off → crate → one → off', () => {
    expect(Q.nextRepeatMode('off')).toBe('crate');
    expect(Q.nextRepeatMode('crate')).toBe('one');
    expect(Q.nextRepeatMode('one')).toBe('off');
  });
});

describe('shuffle anchoring', () => {
  it('tapping a track with Shuffle on plays it first, then the rest shuffled', () => {
    const s = playing(ABCDE, 'C', true, 'off', seeded(3));
    expect(s.order[0]!.id).toBe('C');
    expect(s.index).toBe(0);
    expect([...ids(s.order)].sort()).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  it('toggling Shuffle ON anchors the current track at index 0 without changing it', () => {
    const before = playing(ABCDE, 'D');
    const after = Q.setShuffle(before, true, seeded(9));
    expect(after.current).toBe(before.current);
    expect(after.order[0]!.id).toBe('D');
    expect(after.index).toBe(0);
    expect(after.attached).toBe(true);
    expect([...ids(after.order)].sort()).toEqual(['A', 'B', 'C', 'D', 'E']);
    // The next track is never the one already playing.
    expect(Q.next(after, zero, 'manual').action).toMatchObject({ kind: 'play' });
    expect((Q.next(after, zero, 'manual').action as { track: { id: string } }).track.id).not.toBe('D');
  });

  it('toggling Shuffle OFF returns to list order at the current track', () => {
    const s = Q.setShuffle(Q.setShuffle(playing(ABCDE, 'B'), true, seeded(1)), false, seeded(1));
    expect(ids(s.order)).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(s.index).toBe(1);
    expect(walk(s, zero)).toEqual(['B', 'C', 'D', 'E']);
  });

  it('Shuffle before anything plays just records the flag', () => {
    const s = Q.setShuffle(Q.setSource(Q.emptyQueue(), ABCDE, zero), true, zero);
    expect(s.shuffle).toBe(true);
    expect(s.current).toBeNull();
    expect(Q.next(s, zero, 'manual').action.kind).toBe('none');
  });

  it('a full shuffled pass visits every track exactly once', () => {
    const s = playing(ABCDE, 'A', true, 'off', seeded(5));
    const seen = walk(s, seeded(5));
    expect([...seen].sort()).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  it('Previous walks backward through the shuffled order', () => {
    let s = playing(ABCDE, 'A', true, 'off', seeded(11));
    const forward = [s.current!.id];
    for (let i = 0; i < 3; i++) {
      s = Q.next(s, zero, 'manual').state;
      forward.push(s.current!.id);
    }
    const back = [];
    for (let i = 0; i < 3; i++) {
      s = Q.prev(s, 0).state;
      back.push(s.current!.id);
    }
    expect(back).toEqual(forward.slice(0, 3).reverse());
  });
});

describe('Previous', () => {
  it('restarts the current track after 3 s, otherwise goes back', () => {
    const s = Q.next(playing(ABCDE, 'A'), zero, 'manual').state; // on B
    expect(Q.prev(s, 3.5).action).toEqual({ kind: 'restart' });
    expect(Q.prev(s, 3.5).state).toBe(s);
    const back = Q.prev(s, 2);
    expect(back.action).toEqual({ kind: 'play', track: ABCDE[0] });
  });

  it('restarts at the start of the queue instead of wrapping', () => {
    expect(Q.prev(playing(ABCDE, 'A', false, 'crate'), 0).action).toEqual({ kind: 'restart' });
  });
});

describe('filter changes mid-playback', () => {
  const all = DEMO_TRACKS;
  const startOn = (key: string, shuffle = false, rng: Q.Rng = zero) =>
    playing(all, all.find((x) => x.camelotKey === key)!.id, shuffle, 'off', rng);
  const keyOf = (s: Q.QueueState<Track>) => s.current!.camelotKey;

  it('Camelot Harmonic Match: queue only contains matching keys; current keeps playing', () => {
    const s0 = startOn('8A');
    const visible = filterTracks(all, { ...DEFAULT_FILTERS, camelotKey: '8A', harmonic: true });
    const s1 = Q.setSource(s0, visible, zero);
    expect(s1.current).toBe(s0.current);
    expect(s1.attached).toBe(true);
    const keys = walk(s1, zero).map((id) => all.find((x) => x.id === id)!.camelotKey);
    for (const k of keys) expect(['7A', '8A', '9A', '8B']).toContain(k);
  });

  it('Min Energy with Shuffle on: rebuilds a shuffled queue anchored on the current track', () => {
    const s0 = startOn('8A', true, seeded(2));
    const visible = filterTracks(all, { ...DEFAULT_FILTERS, minEnergy: 6 });
    expect(visible.some((x) => x.id === s0.current!.id)).toBe(true);
    const s1 = Q.setSource(s0, visible, seeded(2));
    expect(s1.order[0]).toBe(s0.current);
    expect(ids(s1.order).sort()).toEqual(ids(visible).sort());
    for (const id of walk(s1, seeded(2))) expect((all.find((x) => x.id === id)!.energy ?? 0) >= 6).toBe(true);
  });

  it('Search that filters out the playing track: it keeps playing, Next moves to the next surviving track', () => {
    const s0 = playing(ABCDE, 'B');
    const s1 = Q.setSource(s0, [ABCDE[0]!, ABCDE[3]!, ABCDE[4]!], zero); // A, D, E
    expect(s1.current!.id).toBe('B');
    expect(s1.attached).toBe(false);
    expect(Q.next(s1, zero, 'manual').action).toEqual({ kind: 'play', track: ABCDE[3] });
    expect(Q.prev(s1, 0).action).toEqual({ kind: 'play', track: ABCDE[0] });
    // Never returns to the filtered-out track.
    expect(walk(Q.next(s1, zero, 'manual').state, zero)).toEqual(['D', 'E']);
  });

  it('filtered-out track with Shuffle on: Next draws only from the new list', () => {
    const s0 = playing(ABCDE, 'B', true, 'crate', seeded(4));
    const s1 = Q.setSource(s0, [ABCDE[2]!, ABCDE[4]!], seeded(4)); // C, E
    expect(s1.current!.id).toBe('B');
    const seen = walk(s1, seeded(4), 10);
    expect(seen[0]).toBe('B');
    for (const id of seen.slice(1)) expect(['C', 'E']).toContain(id);
  });

  it('nothing ahead survives the filter: Repeat off stops, Repeat crate wraps into the new list', () => {
    const s0 = playing(ABCDE, 'D');
    const off = Q.setSource(s0, [ABCDE[0]!], zero);
    expect(Q.next(off, zero, 'ended').action).toEqual({ kind: 'stop' });
    const crate = Q.setRepeat(off, 'crate');
    expect(Q.next(crate, zero, 'ended').action).toEqual({ kind: 'play', track: ABCDE[0] });
  });

  it('a filter that matches nothing stops cleanly at the end of the track', () => {
    const s = Q.setSource(playing(ABCDE, 'C', false, 'crate'), [], zero);
    expect(Q.hasNext(s)).toBe(false);
    expect(Q.next(s, zero, 'ended').action).toEqual({ kind: 'stop' });
  });

  it('an unchanged list (same ids) is a no-op, so the shuffle order is stable', () => {
    const s0 = playing(ABCDE, 'A', true, 'off', seeded(6));
    expect(Q.setSource(s0, ABCDE.map((x) => ({ ...x })), seeded(99))).toBe(s0);
  });

  it('turning the filter back off keeps the current track attached in list order', () => {
    const s0 = playing(ABCDE, 'C');
    const s1 = Q.setSource(Q.setSource(s0, [ABCDE[2]!], zero), ABCDE, zero);
    expect(s1.attached).toBe(true);
    expect(s1.index).toBe(2);
  });
});

describe('Repeat off', () => {
  it('stops cleanly after the last track (ended) and Next is disabled', () => {
    const s = playing(ABCDE, 'E');
    expect(Q.hasNext(s)).toBe(false);
    expect(Q.next(s, zero, 'ended')).toEqual({ state: s, action: { kind: 'stop' } });
    expect(Q.next(s, zero, 'manual').action).toEqual({ kind: 'none' });
  });

  it('advances through the list in order', () => {
    expect(walk(playing(ABCDE, 'A'), zero)).toEqual(['A', 'B', 'C', 'D', 'E']);
  });
});

describe('Repeat crate', () => {
  it('wraps to the start of the queue', () => {
    const s = playing(ABCDE, 'E', false, 'crate');
    expect(Q.hasNext(s)).toBe(true);
    expect(Q.next(s, zero, 'ended').action).toEqual({ kind: 'play', track: ABCDE[0] });
  });

  it('with Shuffle, reshuffles each pass and never starts it with the track that just finished', () => {
    for (let seed = 0; seed < 300; seed++) {
      const rng = seeded(seed);
      let s = playing(ABCDE, 'A', true, 'crate', rng);
      for (let i = 0; i < 4; i++) s = Q.next(s, rng, 'ended').state; // end of pass 1
      const last = s.current!.id;
      const step = Q.next(s, rng, 'ended');
      expect(step.action.kind).toBe('play');
      expect(step.state.current!.id).not.toBe(last);
      expect(ids(step.state.order).sort()).toEqual(['A', 'B', 'C', 'D', 'E']);
    }
  });

  it('forces the swap when the reshuffle would start with the finished track', () => {
    // rng 0 shuffles A B C → B C A; finishing on B must not replay B first.
    const src = ['A', 'B', 'C'].map(t);
    let s = playing(src, 'A', true, 'crate', almostOne); // order A B C (identity)
    s = Q.next(Q.next(s, zero, 'manual').state, zero, 'manual').state;
    expect(s.current!.id).toBe('C');
    s = { ...s, current: src[1]! }; // pretend B finished last
    const step = Q.next(s, zero, 'ended');
    expect(step.state.current!.id).not.toBe('B');
  });

  it('a one-track crate restarts the same track (same ticket path, no new track)', () => {
    const s = playing([t('solo')], 'solo', true, 'crate');
    expect(Q.next(s, zero, 'ended').action).toEqual({ kind: 'restart' });
  });
});

describe('Repeat one', () => {
  it('natural end replays the current track from 0:00 without changing the queue', () => {
    const s = playing(ABCDE, 'C', false, 'one');
    const step = Q.next(s, zero, 'ended');
    expect(step.action).toEqual({ kind: 'restart' });
    expect(step.state).toBe(s);
  });

  it('manual Next and Previous still navigate', () => {
    const s = playing(ABCDE, 'C', false, 'one');
    expect(Q.next(s, zero, 'manual').action).toEqual({ kind: 'play', track: ABCDE[3] });
    expect(Q.prev(s, 0).action).toEqual({ kind: 'play', track: ABCDE[1] });
  });

  it('manual Next at the end wraps instead of trapping', () => {
    const s = playing(ABCDE, 'E', false, 'one');
    expect(Q.hasNext(s)).toBe(true);
    expect(Q.next(s, zero, 'manual').action).toEqual({ kind: 'play', track: ABCDE[0] });
  });
});
