/**
 * The API token travels ONLY in the Authorization header: never in a URL,
 * never in an error message, and it is wiped from storage on Disconnect.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError, fetchAllTracks, mintStreamTicket, probeConnection } from '../src/lib/api';
import { clearConnection, loadConnection, loadServerUrl, saveConnection } from '../src/lib/storage';

const TOKEN = 'tok-' + 'S'.repeat(40);
const conn = { serverUrl: 'https://music.example.com', token: TOKEN };

type Call = { url: string; init: RequestInit };
let calls: Call[];

function mockFetch(respond: (url: string) => Response | Promise<Response>) {
  calls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond(url);
  });
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('API client', () => {
  it('sends the token only as a Bearer header, with no cookies, Referer or caching', async () => {
    mockFetch(() => json({ tracks: [], total: 0 }));
    await fetchAllTracks(conn);
    await probeConnection(conn);
    expect(calls.length).toBe(2);
    for (const { url, init } of calls) {
      expect(url).not.toContain(TOKEN);
      expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
      expect(init.credentials).toBe('omit');
      expect(init.referrerPolicy).toBe('no-referrer');
      expect(init.cache).toBe('no-store');
    }
  });

  it('mints tickets by POST with the header; the playable URL carries a ticket, never the token', async () => {
    mockFetch(() =>
      json({ url: '/api/tracks/abc/stream?exp=123&sig=xyz', expiresAt: '2030-01-01T00:00:00.000Z', ttlSeconds: 600 }),
    );
    const t = await mintStreamTicket(conn, 'abc');
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.url).not.toContain(TOKEN);
    expect(t.src).toBe('https://music.example.com/api/tracks/abc/stream?exp=123&sig=xyz');
    expect(t.src).not.toContain(TOKEN);
  });

  it('refuses a ticket URL that points at another origin', async () => {
    mockFetch(() => json({ url: 'https://evil.example/steal', expiresAt: '2030-01-01T00:00:00.000Z', ttlSeconds: 600 }));
    await expect(mintStreamTicket(conn, 'abc')).rejects.toMatchObject({ code: 'BAD_TICKET' });
    mockFetch(() => json({ url: '//evil.example/steal', expiresAt: '2030-01-01T00:00:00.000Z', ttlSeconds: 600 }));
    await expect(mintStreamTicket(conn, 'abc')).rejects.toMatchObject({ code: 'BAD_TICKET' });
  });

  it.each([
    ['network failure', () => Promise.reject(new TypeError(`failed to fetch ${TOKEN}`))],
    ['401 JSON', () => json({ error: { code: 'UNAUTHORIZED', message: 'Missing or invalid bearer token' } }, 401)],
    ['500 non-JSON', () => new Response('<html>oops</html>', { status: 500 })],
  ] as const)('error banners never include the token (%s)', async (_n, respond) => {
    mockFetch(respond as () => Promise<Response>);
    const err = await probeConnection(conn).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect((err as Error).message).not.toContain(TOKEN);
    expect(JSON.stringify(err)).not.toContain(TOKEN);
  });
});

describe('Disconnect wipes the token', () => {
  class MemoryStorage {
    data = new Map<string, string>();
    getItem = (k: string) => this.data.get(k) ?? null;
    setItem = (k: string, v: string) => void this.data.set(k, v);
    removeItem = (k: string) => void this.data.delete(k);
  }
  let store: MemoryStorage;
  beforeEach(() => {
    store = new MemoryStorage();
    vi.stubGlobal('localStorage', store);
  });

  it('Disconnect removes the token but keeps the server URL', () => {
    saveConnection(conn);
    clearConnection();
    expect(loadConnection()).toBeNull();
    expect(loadServerUrl()).toBe(conn.serverUrl);
    expect([...store.data.values()].join()).not.toContain(TOKEN);
  });

  it('"Clear saved token" removes everything connection-related', () => {
    saveConnection(conn);
    clearConnection({ forgetServer: true });
    expect(loadServerUrl()).toBeNull();
    expect([...store.data.values()].join()).not.toContain(TOKEN);
  });
});
