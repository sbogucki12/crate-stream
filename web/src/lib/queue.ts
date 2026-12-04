/**
 * Pure playback-queue state machine: Shuffle, Repeat and filter awareness
 * (M3A). No React, no DOM, no audio: every function takes a state and returns
 * a new one, plus (for navigation) the action the audio engine should take.
 * Randomness is injected (`Rng`) so tests are deterministic.
 *
 * Invariants:
 *   - `source` is the active filtered list in display order. `order` is the
 *     play order: `source` itself, or a permutation of it when shuffling.
 *     Navigation only ever moves to tracks in `order`, so a filtered-out
 *     track is never advanced into.
 *   - `current` is the loaded track. It is normally `order[index]`
 *     ("attached"). If a filter change removes it from the list, it keeps
 *     playing but becomes "detached": `index` is then the slot of the track
 *     that Next would play, and Previous plays `index - 1`.
 */

export type RepeatMode = 'off' | 'crate' | 'one';
export const REPEAT_MODES: readonly RepeatMode[] = ['off', 'crate', 'one'];

/** off → crate → one → off. */
export function nextRepeatMode(mode: RepeatMode): RepeatMode {
  return REPEAT_MODES[(REPEAT_MODES.indexOf(mode) + 1) % REPEAT_MODES.length] ?? 'off';
}

/** Uniform in [0, 1), like `Math.random`. */
export type Rng = () => number;

/** "Previous" restarts the current track if we're further in than this. */
export const RESTART_THRESHOLD_SEC = 3;

interface HasId {
  readonly id: string;
}

/** Integer in [0, n). Clamps a misbehaving RNG (1, NaN, negatives). */
function randInt(rng: Rng, n: number): number {
  const r = rng();
  const i = Math.floor((Number.isFinite(r) ? r : 0) * n);
  return Math.min(n - 1, Math.max(0, i));
}

/** Fisher–Yates (Durstenfeld) shuffle. Returns a new array. */
export function fisherYates<T>(items: readonly T[], rng: Rng): T[] {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = randInt(rng, i + 1);
    const tmp = a[i]!;
    a[i] = a[j]!;
    a[j] = tmp;
  }
  return a;
}

export interface QueueState<T extends HasId> {
  readonly source: readonly T[];
  readonly order: readonly T[];
  readonly current: T | null;
  readonly index: number;
  readonly attached: boolean;
  readonly shuffle: boolean;
  readonly repeat: RepeatMode;
}

export type QueueAction<T> =
  | { kind: 'play'; track: T }
  /** Replay the current track from 0:00 (no new track, same ticket if still valid). */
  | { kind: 'restart' }
  /** End of the queue with Repeat off: stop cleanly. */
  | { kind: 'stop' }
  | { kind: 'none' };

export interface Step<T extends HasId> {
  state: QueueState<T>;
  action: QueueAction<T>;
}

export function emptyQueue<T extends HasId>(shuffle = false, repeat: RepeatMode = 'off'): QueueState<T> {
  return { source: [], order: [], current: null, index: -1, attached: false, shuffle, repeat };
}

const indexOfId = <T extends HasId>(list: readonly T[], id: string) => list.findIndex((t) => t.id === id);

/** `anchor` first, the rest of `pool` shuffled behind it. */
function anchoredShuffle<T extends HasId>(anchor: T, pool: readonly T[], rng: Rng): T[] {
  return [anchor, ...fisherYates(pool.filter((t) => t.id !== anchor.id), rng)];
}

function sameIds<T extends HasId>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((t, i) => t.id === b[i]!.id);
}

/** Move to `order[i]`. Moving to the track that's already loaded is a restart. */
function goTo<T extends HasId>(s: QueueState<T>, order: readonly T[], i: number): Step<T> {
  const track = order[i]!;
  const state: QueueState<T> = { ...s, order, index: i, attached: true, current: track };
  return { state, action: s.current?.id === track.id ? { kind: 'restart' } : { kind: 'play', track } };
}

/** The user tapped `track` in the (filtered) `source` list. */
export function startTrack<T extends HasId>(s: QueueState<T>, track: T, source: readonly T[], rng: Rng): Step<T> {
  const src = indexOfId(source, track.id) >= 0 ? source : [track];
  const order = s.shuffle ? anchoredShuffle(track, src, rng) : src;
  const state: QueueState<T> = { ...s, source: src, order, current: track, index: indexOfId(order, track.id), attached: true };
  return { state, action: { kind: 'play', track } };
}

/**
 * Toggle Shuffle without touching the audio. ON anchors the current track at
 * index 0 and shuffles everything else behind it; OFF returns to list order at
 * the current track's position.
 */
export function setShuffle<T extends HasId>(s: QueueState<T>, on: boolean, rng: Rng): QueueState<T> {
  if (on === s.shuffle) return s;
  const base = { ...s, shuffle: on };
  if (!s.current) return { ...base, order: s.source, index: -1, attached: false };
  const inSource = indexOfId(s.source, s.current.id) >= 0;
  if (on) {
    return inSource
      ? { ...base, order: anchoredShuffle(s.current, s.source, rng), index: 0, attached: true }
      : { ...base, order: fisherYates(s.source, rng), index: 0, attached: false };
  }
  const i = indexOfId(s.source, s.current.id);
  return i >= 0 ? { ...base, order: s.source, index: i, attached: true } : { ...base, order: s.source, index: 0, attached: false };
}

export function setRepeat<T extends HasId>(s: QueueState<T>, repeat: RepeatMode): QueueState<T> {
  return repeat === s.repeat ? s : { ...s, repeat };
}

/**
 * The filtered list changed (search, Camelot / Harmonic Match, energy,
 * format, or the crate reloaded). Rebuild the queue around the current track
 * without interrupting it. An unchanged id list is a no-op, so the shuffle
 * order is stable across re-renders.
 */
export function setSource<T extends HasId>(s: QueueState<T>, source: readonly T[], rng: Rng): QueueState<T> {
  if (sameIds(source, s.source)) return s;
  if (!s.current) return { ...s, source, order: source, index: -1, attached: false };
  const i = indexOfId(source, s.current.id);

  if (s.shuffle) {
    return i >= 0
      ? { ...s, source, order: anchoredShuffle(s.current, source, rng), index: 0, attached: true }
      : { ...s, source, order: fisherYates(source, rng), index: 0, attached: false };
  }
  if (i >= 0) return { ...s, source, order: source, index: i, attached: true };

  // Current track was filtered out. Next should be the first track that was
  // still ahead of it in the old order and survives the new filter.
  const keep = new Set(source.map((t) => t.id));
  let slot = source.length;
  for (let k = s.attached ? s.index + 1 : s.index; k < s.order.length; k++) {
    const t = s.order[k];
    if (t && keep.has(t.id)) {
      slot = indexOfId(source, t.id);
      break;
    }
  }
  return { ...s, source, order: source, index: slot, attached: false };
}

/** Slot Next would play within the current pass (may equal `order.length`). */
const nextSlot = <T extends HasId>(s: QueueState<T>) => (s.attached ? s.index + 1 : s.index);

/** Whether Next has anywhere to go (drives the button's disabled state). */
export function hasNext<T extends HasId>(s: QueueState<T>): boolean {
  if (!s.current) return false;
  return nextSlot(s) < s.order.length || (s.repeat !== 'off' && s.order.length > 0);
}

/**
 * Next track. `reason` distinguishes the user (button, lock screen, headset)
 * from the media element's natural `ended`: Repeat One only traps `ended`.
 * At the end of a pass, Repeat Crate (and Repeat One for manual skips) wraps;
 * with Shuffle on it reshuffles, never starting the new pass with the track
 * that just finished.
 */
export function next<T extends HasId>(s: QueueState<T>, rng: Rng, reason: 'manual' | 'ended'): Step<T> {
  if (!s.current) return { state: s, action: { kind: 'none' } };
  if (reason === 'ended' && s.repeat === 'one') return { state: s, action: { kind: 'restart' } };

  const slot = nextSlot(s);
  if (slot < s.order.length) return goTo(s, s.order, slot);

  if (s.repeat === 'off' || s.order.length === 0) {
    return { state: s, action: reason === 'ended' ? { kind: 'stop' } : { kind: 'none' } };
  }
  let order = s.order;
  if (s.shuffle && s.source.length > 1) {
    const o = fisherYates(s.source, rng);
    if (o[0]!.id === s.current.id) {
      const j = 1 + randInt(rng, o.length - 1);
      const tmp = o[0]!;
      o[0] = o[j]!;
      o[j] = tmp;
    }
    order = o;
  }
  return goTo(s, order, 0);
}

/**
 * Previous track, or restart the current one if more than 3 s in (standard
 * player ergonomics). At the start of the queue it restarts rather than wrapping.
 */
export function prev<T extends HasId>(s: QueueState<T>, elapsedSec: number): Step<T> {
  if (!s.current) return { state: s, action: { kind: 'none' } };
  if (elapsedSec > RESTART_THRESHOLD_SEC) return { state: s, action: { kind: 'restart' } };
  const slot = s.index - 1;
  if (slot >= 0 && slot < s.order.length) return goTo(s, s.order, slot);
  return { state: s, action: { kind: 'restart' } };
}
