import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_PLAYBACK_PREFS, loadPlaybackPrefs, savePlaybackPrefs } from '../src/lib/storage';

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, String(v));
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

const g = globalThis as { localStorage?: unknown };
function install(store: unknown) {
  Object.defineProperty(globalThis, 'localStorage', { value: store, configurable: true, writable: true });
}
afterEach(() => {
  delete g.localStorage;
});

describe('playback preferences (localStorage)', () => {
  it('round-trips every valid combination', () => {
    install(new MemoryStorage());
    for (const shuffle of [true, false]) {
      for (const repeat of ['off', 'crate', 'one'] as const) {
        savePlaybackPrefs({ shuffle, repeat });
        expect(loadPlaybackPrefs()).toEqual({ shuffle, repeat });
      }
    }
  });

  it('defaults when nothing is stored', () => {
    install(new MemoryStorage());
    expect(loadPlaybackPrefs()).toEqual(DEFAULT_PLAYBACK_PREFS);
    expect(DEFAULT_PLAYBACK_PREFS).toEqual({ shuffle: false, repeat: 'off' });
  });

  it.each([
    ['TRUE', 'ONE'],
    ['1', 'all'],
    ['yes', 'crate '],
    ['{"on":true}', '["one"]'],
    ['', ''],
    ['true\u0000', 'one\u0000'],
  ])('falls back on malformed values (%j, %j)', (shuffle, repeat) => {
    const s = new MemoryStorage();
    s.setItem('crate-stream.shuffle', shuffle);
    s.setItem('crate-stream.repeat', repeat);
    install(s);
    expect(loadPlaybackPrefs()).toEqual(DEFAULT_PLAYBACK_PREFS);
  });

  it('survives storage that throws (private mode / policy) on read and write', () => {
    install({
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
    });
    expect(loadPlaybackPrefs()).toEqual(DEFAULT_PLAYBACK_PREFS);
    expect(() => savePlaybackPrefs({ shuffle: true, repeat: 'one' })).not.toThrow();
  });

  it('survives localStorage being absent entirely', () => {
    expect(loadPlaybackPrefs()).toEqual(DEFAULT_PLAYBACK_PREFS);
    expect(() => savePlaybackPrefs({ shuffle: true, repeat: 'crate' })).not.toThrow();
  });
});
