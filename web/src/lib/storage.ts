/**
 * Connection settings live ONLY in this browser's localStorage. Nothing is
 * baked into the bundle and nothing leaves the device except as the
 * Authorization header to the server the user typed in.
 *
 * Trade-off (ADR 21): localStorage is readable by any script on this origin,
 * so the strict CSP (`script-src 'self'`, no inline) is what keeps the token
 * safe. "Disconnect" removes it.
 */
import { REPEAT_MODES, type RepeatMode } from './queue';

const SERVER_KEY = 'crate-stream.serverUrl';
const TOKEN_KEY = 'crate-stream.apiToken';

export interface Connection {
  serverUrl: string;
  token: string;
}

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage disabled (private mode, policy)
  }
}

export function loadConnection(): Connection | null {
  const serverUrl = safeGet(SERVER_KEY);
  const token = safeGet(TOKEN_KEY);
  return serverUrl && token ? { serverUrl, token } : null;
}

/** Last server URL, kept after Disconnect so reconnecting is one paste. */
export function loadServerUrl(): string | null {
  return safeGet(SERVER_KEY);
}

export function saveConnection(c: Connection): void {
  localStorage.setItem(SERVER_KEY, c.serverUrl);
  localStorage.setItem(TOKEN_KEY, c.token);
}

/** Removes the token (and optionally the server URL) from this device. */
export function clearConnection({ forgetServer = false } = {}): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    if (forgetServer) localStorage.removeItem(SERVER_KEY);
  } catch {
    /* nothing stored */
  }
}

/*
 * Playback preferences (M3A). Not sensitive, so they survive Disconnect.
 * Anything stored is untrusted on load: unknown values fall back to defaults.
 */
const SHUFFLE_KEY = 'crate-stream.shuffle';
const REPEAT_KEY = 'crate-stream.repeat';

export interface PlaybackPrefs {
  shuffle: boolean;
  repeat: RepeatMode;
}

export const DEFAULT_PLAYBACK_PREFS: PlaybackPrefs = { shuffle: false, repeat: 'off' };

export function loadPlaybackPrefs(): PlaybackPrefs {
  const shuffle = safeGet(SHUFFLE_KEY);
  const repeat = safeGet(REPEAT_KEY);
  return {
    shuffle: shuffle === 'true',
    repeat: REPEAT_MODES.find((m) => m === repeat) ?? DEFAULT_PLAYBACK_PREFS.repeat,
  };
}

export function savePlaybackPrefs(p: PlaybackPrefs): void {
  try {
    localStorage.setItem(SHUFFLE_KEY, p.shuffle ? 'true' : 'false');
    localStorage.setItem(REPEAT_KEY, p.repeat);
  } catch {
    /* storage disabled or full: preferences just won't persist */
  }
}
