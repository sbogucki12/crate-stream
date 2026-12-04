import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PlayerBar } from '../src/components/PlayerBar';
import { DEMO_TRACKS } from '../src/lib/demo';
import type { RepeatMode } from '../src/lib/queue';
import type { PlayerControls, PlayerState } from '../src/lib/usePlayer';

const noop = () => {};
function render(over: Partial<PlayerState> = {}) {
  const player: PlayerState & PlayerControls = {
    track: DEMO_TRACKS[0]!,
    queue: DEMO_TRACKS,
    index: 0,
    isPlaying: true,
    isLoading: false,
    currentTime: 10,
    duration: 60,
    error: null,
    shuffle: false,
    repeat: 'off',
    canNext: true,
    playTrack: noop,
    toggle: noop,
    play: noop,
    pause: noop,
    next: noop,
    prev: noop,
    seek: noop,
    stop: noop,
    toggleShuffle: noop,
    cycleRepeat: noop,
    syncQueue: noop,
    ...over,
  };
  return renderToStaticMarkup(createElement(PlayerBar, { player, onMatchKey: noop }));
}
const button = (html: string, label: RegExp) => html.match(new RegExp(`<button[^>]*aria-label="${label.source}"[^>]*>`))?.[0] ?? '';

describe('PlayerBar Shuffle / Repeat controls', () => {
  it('Shuffle is a toggle button reflecting its state', () => {
    expect(button(render({ shuffle: false }), /Shuffle/)).toContain('aria-pressed="false"');
    const on = button(render({ shuffle: true }), /Shuffle/);
    expect(on).toContain('aria-pressed="true"');
    expect(on).toContain('class="ctl mode on"');
  });

  it.each<[RepeatMode, string, string]>([
    ['off', 'Repeat: off', 'false'],
    ['crate', 'Repeat: crate', 'true'],
    ['one', 'Repeat: one track', 'true'],
  ])('Repeat %s has a distinct label, state and badge', (repeat, label, pressed) => {
    const html = render({ repeat });
    const b = button(html, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    expect(b).not.toBe('');
    expect(b).toContain(`aria-pressed="${pressed}"`);
    expect(b).toContain(`data-repeat="${repeat}"`);
    expect(html.includes('class="repeat-one"')).toBe(repeat === 'one');
  });

  it('Next is disabled only when the queue has nowhere to go', () => {
    expect(button(render({ canNext: false }), /Next track/)).toContain('disabled');
    expect(button(render({ canNext: true }), /Next track/)).not.toContain('disabled');
  });

  it('renders no inline styles or handlers (strict CSP)', () => {
    const html = render({ shuffle: true, repeat: 'one' });
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(/\son[a-z]+=/);
  });
});
