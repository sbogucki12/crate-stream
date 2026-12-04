/**
 * IOC hardening checks: information leakage (headers, errors, logs),
 * URL-encoded traversal at the HTTP layer, CORS fail-closed behaviour,
 * request size bounds, and rate limits that still allow real-world scrubbing.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Track, TrackListResponse } from '@crate-stream/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuildAppOptions } from '../src/app.js';
import { openDatabase, TrackRepository, type DB } from '../src/db.js';
import { scanLibrary } from '../src/scanner.js';
import { PathJail } from '../src/security/pathJail.js';
import { createStreamTicketSigner } from '../src/security/streamTicket.js';
import { makeFlac, makeTempDir, writeFile } from './helpers/fixtures.js';

const TOKEN = `test-token-${'h'.repeat(40)}`;
const ORIGIN = 'https://crate.example.com';
const AUTH = { authorization: `Bearer ${TOKEN}` };

let base: string;
let root: string;
let db: DB;
let repo: TrackRepository;
let app: FastifyInstance;
let track: Track;

const opts = (over: Partial<BuildAppOptions> = {}): BuildAppOptions => ({
  apiToken: TOKEN,
  allowedOrigin: ORIGIN,
  repo,
  jail: new PathJail(root),
  logger: false,
  ...over,
});

beforeAll(async () => {
  base = makeTempDir('hardening');
  root = path.join(base, 'music');
  writeFile(root, 'Artist/01 Track.flac', makeFlac({ title: 'Fixture', artist: 'Fixture Artist' }, 200_000));
  writeFile(base, 'secret.txt', 'TOP-SECRET-OUTSIDE-ROOT');
  db = openDatabase(':memory:');
  repo = new TrackRepository(db);
  await scanLibrary(new PathJail(root), repo);
  app = await buildApp(opts());
  track = (await app.inject({ method: 'GET', url: '/api/tracks', headers: AUTH })).json<TrackListResponse>().tracks[0]!;
});

afterAll(async () => {
  await app?.close();
  db?.close();
  fs.rmSync(base, { recursive: true, force: true });
});

describe('no framework or version fingerprinting', () => {
  it.each([
    ['health', 'GET', '/api/health', {}],
    ['unauthenticated', 'GET', '/api/tracks', {}],
    ['not found', 'GET', '/nope', {}],
    ['stream', 'GET', '', AUTH],
  ] as const)('%s response has no X-Powered-By or Server header', async (_n, method, url, headers) => {
    const res = await app.inject({ method, url: url || `/api/tracks/${track.id}/stream`, headers: { ...headers, range: 'bytes=0-9' } });
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers.server).toBeUndefined();
  });
});

describe('error responses leak nothing', () => {
  /** A repository whose lookups fail like a broken SQLite file would. */
  function brokenRepo(): TrackRepository {
    const failure = new Error(`SQLITE_CORRUPT: database disk image is malformed (${path.join(base, 'data', 'crate.db')})`);
    return new Proxy(repo, {
      get(target, prop, receiver) {
        if (prop === 'findById' || prop === 'list') {
          return () => {
            throw failure;
          };
        }
        const v = Reflect.get(target, prop, receiver);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  }

  it('a 500 returns a generic envelope: no stack, path, SQL or library detail', async () => {
    const broken = await buildApp(opts({ repo: brokenRepo() }));
    try {
      for (const url of ['/api/tracks', `/api/tracks/${track.id}/stream`]) {
        const res = await broken.inject({ method: 'GET', url, headers: AUTH });
        expect(res.statusCode).toBe(500);
        expect(res.json()).toEqual({ error: { code: 'INTERNAL', message: 'Internal server error' } });
        for (const leak of ['SQLITE', 'malformed', base, 'at ', '.ts', 'node:']) expect(res.body).not.toContain(leak);
      }
    } finally {
      await broken.close();
    }
  });

  it('the 500 error log carries no ticket signature, expiry, or bearer token', async () => {
    const lines: string[] = [];
    const broken = await buildApp(
      opts({ repo: brokenRepo(), logger: { level: 'info', stream: { write: (m: string) => void lines.push(m) } } }),
    );
    try {
      const { exp, sig } = createStreamTicketSigner(TOKEN).signStreamTicket(track.id, 600);
      const res = await broken.inject({ method: 'GET', url: `/api/tracks/${track.id}/stream?exp=${exp}&sig=${sig}` });
      expect(res.statusCode).toBe(500);
      await broken.inject({ method: 'GET', url: '/api/tracks', headers: AUTH });
      const log = lines.join('');
      expect(log).toContain('SQLITE_CORRUPT'); // the operator still gets the real cause…
      expect(log).not.toContain(sig); // …but never the credential
      expect(log).not.toContain(`exp=${exp}`);
      expect(log).not.toContain(TOKEN);
    } finally {
      await broken.close();
    }
  });

  it.each([
    ['unknown route', 'GET', '/api/does-not-exist', 404],
    ['wrong method', 'DELETE', '/api/tracks', 404],
    ['invalid query', 'GET', '/api/tracks?limit=-1', 400],
  ] as const)('%s → generic %s %s body', async (_n, method, url, status) => {
    const res = await app.inject({ method, url, headers: AUTH });
    expect(res.statusCode).toBe(status);
    expect(Object.keys(res.json<{ error: object }>().error).sort()).toEqual(['code', 'message']);
    expect(res.body).not.toMatch(/querystring|must be|FST_|at \w+ \(/);
  });
});

it('unknown and prototype-polluting query keys are stripped, never applied', async () => {
  const res = await app.inject({
    method: 'GET',
    url: '/api/tracks?__proto__[polluted]=1&constructor[prototype][polluted]=1&extra=1',
    headers: AUTH,
  });
  expect(res.statusCode).toBe(200);
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  expect(Object.prototype).not.toHaveProperty('polluted');
});

describe('URL-encoded traversal never reaches the filesystem', () => {
  it.each([
    '..%2F..%2Fsecret.txt',
    '%2e%2e%2f%2e%2e%2fsecret.txt',
    '..%5C..%5Csecret.txt',
    '%252e%252e%252fsecret.txt',
    '..%00.flac',
    '%5C%5Cattacker%5Cshare%5Cx.flac',
    'C%3A%5CWindows%5Cwin.ini',
  ])('id %s is rejected before any lookup', async (id) => {
    for (const route of ['stream', 'stream-ticket']) {
      const res = await app.inject({ method: route === 'stream' ? 'GET' : 'POST', url: `/api/tracks/${id}/${route}`, headers: AUTH });
      expect([400, 404]).toContain(res.statusCode);
      expect(res.body).not.toContain('TOP-SECRET');
    }
  });

  it('raw dot segments in the URL do not escape the API either', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/tracks/../../../secret.txt', headers: AUTH });
    expect([400, 404]).toContain(res.statusCode);
    expect(res.body).not.toContain('TOP-SECRET');
  });
});

describe('CORS fails closed', () => {
  it.each(['https://evil.example', 'null', 'https://crate.example.com.evil.example', 'http://crate.example.com', 'https://CRATE.example.com:444'])(
    'origin %s gets no Access-Control-Allow-Origin (simple and preflight)',
    async (origin) => {
      const simple = await app.inject({ method: 'GET', url: '/api/health', headers: { origin } });
      expect(simple.headers['access-control-allow-origin']).toBeUndefined();
      const pre = await app.inject({
        method: 'OPTIONS',
        url: '/api/tracks',
        headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' },
      });
      expect(pre.headers['access-control-allow-origin']).toBeUndefined();
    },
  );

  it('never answers with a wildcard or allows credentials', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health', headers: { origin: ORIGIN } });
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
  });
});

describe('request size bounds', () => {
  it('rejects an oversized body with a generic 413', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/tracks/${track.id}/stream-ticket`,
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: JSON.stringify({ pad: 'x'.repeat(4096) }),
    });
    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ error: { code: 'BAD_REQUEST', message: 'Bad request' } });
  });

  it('bounds search length', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/tracks?search=${'a'.repeat(201)}`, headers: AUTH });
    expect(res.statusCode).toBe(400);
  });

  it('bounds the ticket query values on the stream route', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/tracks/${track.id}/stream?exp=1&sig=${'A'.repeat(65)}` });
    expect([400, 401]).toContain(res.statusCode);
  });
});

describe('rate limits allow real listening patterns', () => {
  it('rapid Range scrubbing on one ticket (300 seeks) is never throttled', async () => {
    const fresh = await buildApp(opts());
    try {
      const { exp, sig } = createStreamTicketSigner(TOKEN).signStreamTicket(track.id, 600);
      const codes = new Set<number>();
      for (let i = 0; i < 300; i++) {
        const start = (i * 613) % 100_000;
        const res = await fresh.inject({ method: 'GET', url: `/api/tracks/${track.id}/stream?exp=${exp}&sig=${sig}`, headers: { range: `bytes=${start}-${start + 1023}` } });
        codes.add(res.statusCode);
      }
      expect([...codes]).toEqual([206]);
    } finally {
      await fresh.close();
    }
  });

  it('a long Shuffle-skipping session (200 ticket mints in a minute) stays under the global budget', async () => {
    const fresh = await buildApp(opts());
    try {
      const codes = new Set<number>();
      for (let i = 0; i < 200; i++) codes.add((await fresh.inject({ method: 'POST', url: `/api/tracks/${track.id}/stream-ticket`, headers: AUTH })).statusCode);
      expect([...codes]).toEqual([200]);
    } finally {
      await fresh.close();
    }
  });

  // Regression: auth used to run as a plugin-level onRequest hook, which fires
  // BEFORE the limiter's route-level hook, so failed guesses were never counted.
  it('throttles brute-force token guessing on authenticated routes', async () => {
    const fresh = await buildApp(opts({ rateLimitMax: 20 }));
    try {
      const codes: number[] = [];
      for (let i = 0; i < 25; i++) codes.push((await fresh.inject({ method: 'GET', url: '/api/tracks', headers: { authorization: `Bearer guess-${i}-${'z'.repeat(40)}` } })).statusCode);
      expect(codes.slice(0, 20).every((c) => c === 401)).toBe(true);
      expect(codes.slice(20).every((c) => c === 429)).toBe(true);
    } finally {
      await fresh.close();
    }
  });

  it('throttles forged stream tickets on the stream route', async () => {
    const fresh = await buildApp(opts());
    try {
      const codes = new Set<number>();
      for (let i = 0; i < 1210; i++) {
        const sig = Buffer.alloc(32, i % 256).toString('base64url');
        codes.add((await fresh.inject({ method: 'GET', url: `/api/tracks/${track.id}/stream?exp=9999999999&sig=${sig}` })).statusCode);
      }
      expect(codes).toEqual(new Set([401, 429]));
    } finally {
      await fresh.close();
    }
  });
});
