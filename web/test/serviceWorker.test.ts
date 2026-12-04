/**
 * Runs the real web/public/sw.js against fake fetch events and proves it only
 * ever handles same-origin app-shell requests: never the API, never a signed
 * stream URL, never anything cross-origin or non-GET.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const SW = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/sw.js'), 'utf8');
const APP = 'https://crate-stream-app.netlify.app';

function loadWorker() {
  const listeners: Record<string, (e: unknown) => void> = {};
  const put: string[] = [];
  const cache = { put: async (req: Request | string) => void put.push(typeof req === 'string' ? req : req.url), addAll: async () => {}, match: async () => undefined };
  const self = {
    location: new URL(APP),
    addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] = fn),
    skipWaiting: () => {},
    clients: { claim: async () => {} },
  };
  const caches = { open: async () => cache, keys: async () => [], delete: async () => true, match: async () => undefined };
  const fetchStub = async () => new Response('ok', { status: 200 });
  vm.runInNewContext(SW, { self, caches, fetch: fetchStub, URL, Response, Promise });

  /** Dispatch a fetch event; returns whether the worker took it over. */
  async function dispatch(url: string, init: { method?: string; mode?: string } = {}) {
    let handled: Promise<unknown> | null = null;
    listeners.fetch!({
      request: { url, method: init.method ?? 'GET', mode: init.mode ?? 'cors' },
      respondWith: (p: Promise<unknown>) => (handled = p),
    });
    if (handled) await handled;
    await new Promise((r) => setTimeout(r, 0));
    return handled !== null;
  }
  return { dispatch, put };
}

describe('service worker caching scope', () => {
  it.each([
    ['the API on another origin (bearer)', 'https://box.example.ts.net/api/tracks?limit=500'],
    ['a signed stream ticket URL', 'https://box.example.ts.net/api/tracks/abc/stream?exp=1&sig=xyz'],
    ['a same-origin /api path', `${APP}/api/tracks`],
    ['a same-origin signed stream path', `${APP}/api/tracks/abc/stream?exp=1&sig=xyz`],
    ['a third-party origin', 'https://cdn.example.com/lib.js'],
    ['a loopback API', 'http://localhost:4000/api/tracks'],
  ])('never intercepts or caches %s', async (_n, url) => {
    const { dispatch, put } = loadWorker();
    expect(await dispatch(url)).toBe(false);
    expect(await dispatch(url, { mode: 'navigate' })).toBe(false);
    expect(put).toEqual([]);
  });

  it('ignores non-GET requests (ticket minting is POST)', async () => {
    const { dispatch, put } = loadWorker();
    expect(await dispatch(`${APP}/assets/app.js`, { method: 'POST' })).toBe(false);
    expect(put).toEqual([]);
  });

  it('caches only the app shell: hashed /assets/ and the navigation document', async () => {
    const { dispatch, put } = loadWorker();
    expect(await dispatch(`${APP}/assets/index-abc123.js`)).toBe(true);
    expect(await dispatch(`${APP}/`, { mode: 'navigate' })).toBe(true);
    expect(put).toEqual([`${APP}/assets/index-abc123.js`, '/']);
  });

  it('passes other same-origin files through untouched', async () => {
    const { dispatch, put } = loadWorker();
    expect(await dispatch(`${APP}/manifest.webmanifest`)).toBe(false);
    expect(put).toEqual([]);
  });
});
