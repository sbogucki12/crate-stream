import { describe, expect, it, vi } from 'vitest';
import { mediaSessionHandlers, type TransportControls } from '../src/lib/mediaSession';
import * as Q from '../src/lib/queue';

const handler = (list: ReturnType<typeof mediaSessionHandlers>, action: MediaSessionAction) => {
  const h = list.find(([a]) => a === action)?.[1];
  if (!h) throw new Error(`no handler for ${action}`);
  return h;
};
const details = (d: Partial<MediaSessionActionDetails> = {}) => ({ action: 'play', ...d }) as MediaSessionActionDetails;

function spyControls(): TransportControls & { [K in keyof TransportControls]: ReturnType<typeof vi.fn> } {
  return { play: vi.fn(), pause: vi.fn(), next: vi.fn(), prev: vi.fn(), seek: vi.fn() };
}

describe('Media Session handlers', () => {
  it('routes lock-screen Next/Previous to the same controls as the on-screen buttons', () => {
    const c = spyControls();
    const list = mediaSessionHandlers(() => c, () => 0);
    handler(list, 'nexttrack')(details());
    handler(list, 'previoustrack')(details());
    expect(c.next).toHaveBeenCalledTimes(1);
    expect(c.prev).toHaveBeenCalledTimes(1);
  });

  it('maps play/pause/stop and seeks', () => {
    const c = spyControls();
    const list = mediaSessionHandlers(() => c, () => 100);
    handler(list, 'play')(details());
    handler(list, 'pause')(details());
    handler(list, 'stop')(details());
    handler(list, 'seekto')(details({ seekTime: 42 }));
    handler(list, 'seekbackward')(details());
    handler(list, 'seekforward')(details({ seekOffset: 30 }));
    expect(c.play).toHaveBeenCalledTimes(1);
    expect(c.pause).toHaveBeenCalledTimes(2);
    expect(c.seek.mock.calls).toEqual([[42], [90], [130]]);
  });

  it('reads the latest controls on every call (no stale closure)', () => {
    let current = spyControls();
    const list = mediaSessionHandlers(() => current, () => 0);
    const first = current;
    current = spyControls();
    handler(list, 'nexttrack')(details());
    expect(first.next).not.toHaveBeenCalled();
    expect(current.next).toHaveBeenCalledTimes(1);
  });

  it('end to end with the queue: Repeat One does not trap a lock-screen Next or Previous', () => {
    const tracks = ['A', 'B', 'C'].map((id) => ({ id }));
    let s = Q.startTrack(Q.emptyQueue<{ id: string }>(false, 'one'), tracks[1]!, tracks, () => 0).state;
    const actions: Q.QueueAction<{ id: string }>[] = [];
    const run = (step: Q.Step<{ id: string }>) => {
      s = step.state;
      actions.push(step.action);
    };
    const controls: TransportControls = {
      play() {},
      pause() {},
      seek() {},
      next: () => run(Q.next(s, () => 0, 'manual')),
      prev: () => run(Q.prev(s, 0)),
    };
    const list = mediaSessionHandlers(() => controls, () => 0);

    handler(list, 'nexttrack')(details());
    expect(s.current!.id).toBe('C');
    handler(list, 'previoustrack')(details());
    handler(list, 'previoustrack')(details());
    expect(s.current!.id).toBe('A');
    expect(actions.map((a) => a.kind)).toEqual(['play', 'play', 'play']);
    // …while a natural end still repeats.
    expect(Q.next(s, () => 0, 'ended').action).toEqual({ kind: 'restart' });
  });
});
