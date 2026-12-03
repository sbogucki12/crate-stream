/**
 * Connection settings live ONLY in this browser's localStorage. Nothing is
 * baked into the bundle and nothing leaves the device except as the
 * Authorization header to the server the user typed in.
 *
 * Trade-off (ADR 21): localStorage is readable by any script on this origin,
 * so the strict CSP (`script-src 'self'`, no inline) is what keeps the token
 * safe. "Disconnect" removes it.
 */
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
