/**
 * End-to-end tests: synthetic library on disk → scanner → SQLite → Fastify,
 * exercised through `app.inject()` (no network port needed).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { StreamTicketResponse, Track, TrackListResponse } from '@crate-stream/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { openDatabase, TrackRepository, type DB } from '../src/db.js';
import { scanLibrary, trackIdFromRelativePath } from '../src/scanner.js';
import { PathJail } from '../src/security/pathJail.js';
import { createStreamTicketSigner, deriveTicketKey } from '../src/security/streamTicket.js';
import { makeFlac, makeMp3, makeTempDir, tryLinkDir, writeFile } from './helpers/fixtures.js';

// Clearly-fake test secret, generated per run — never a real credential.
const TOKEN = `test-token-${'x'.repeat(40)}`;
const ORIGIN = 'http://localhost:5173';
const AUTH = { authorization: `Bearer ${TOKEN}` };

let base: string;
let root: string;
let db: DB;
let repo: TrackRepository;
let app: FastifyInstance;
let flacBytes: Buffer;
let mp3Bytes: Buffer;
let flac: Track;
let mp3: Track;
let linkCreated = false;

beforeAll(async () => {
  base = makeTempDir('api');
  root = path.join(base, 'music');
  flacBytes = makeFlac({ title: 'Night Drive', artist: 'Test Artist', album: 'Fixtures', comment: '7A - Energy 6', bpm: 124 });
  mp3Bytes = makeMp3({ title: 'Morning Run', artist: 'Other Artist', album: 'Fixtures', key: '8A', comment: '8A - Energy 4', bpm: 100 });
  writeFile(root, 'Test Artist/Fixtures/01 Night Drive.flac', flacBytes);
  writeFile(root, 'Other Artist/02 Morning Run.mp3', mp3Bytes);
  writeFile(root, 'Other Artist/cover.jpg', 'not audio');
  writeFile(root, '.hidden/ignored.flac', flacBytes);
  // A FLAC outside the root, reachable only through a link planted inside it.
  writeFile(path.join(base, 'outside'), 'Escaped.flac', makeFlac({ title: 'Escaped' }));
  linkCreated = tryLinkDir(path.join(base, 'outside'), path.join(root, 'sneaky-link'));

  db = openDatabase(':memory:');
  repo = new TrackRepository(db);
  const jail = new PathJail(root);
  await scanLibrary(jail, repo);
  app = await buildApp({ apiToken: TOKEN, allowedOrigin: ORIGIN, repo, jail, logger: false });

  const list = await app.inject({ method: 'GET', url: '/api/tracks', headers: AUTH });
  const body = list.json<TrackListResponse>();
  flac = body.tracks.find((t) => t.format === 'flac')!;
  mp3 = body.tracks.find((t) => t.format === 'mp3')!;
});

afterAll(async () => {
  await app?.close();
  db?.close();
  fs.rmSync(base, { recursive: true, force: true });
});

describe('GET /api/health', () => {
  it('is public and leaks nothing beyond status', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('authentication', () => {
  it.each([
    ['no header', {}],
    ['wrong token', { authorization: 'Bearer wrong-token-wrong-token-wrong-token' }],
    ['wrong scheme', { authorization: `Basic ${TOKEN}` }],
    ['token without scheme', { authorization: TOKEN }],
    ['token prefix only', { authorization: `Bearer ${TOKEN.slice(0, -1)}` }],
  ])('rejects %s with 401', async (_label, headers) => {
    const res = await app.inject({ method: 'GET', url: '/api/tracks', headers });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: { code: 'UNAUTHORIZED', message: 'Missing or invalid bearer token' } });
  });

  it('returns 401 on the stream endpoint without a token', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/tracks/${flac.id}/stream`, headers: { range: 'bytes=0-9' } });
    expect(res.statusCode).toBe(401);
    expect(res.rawPayload.length).toBeLessThan(200); // no audio bytes leaked
  });
});

describe('scanner + GET /api/tracks', () => {
  it('indexes exactly the two in-root audio files with parsed tags', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/tracks', headers: AUTH });
    const body = res.json<TrackListResponse>();
    expect(body.total).toBe(2);
    expect(flac).toMatchObject({
      title: 'Night Drive',
      artist: 'Test Artist',
      camelotKey: '7A',
      energy: 6,
      bpm: 124,
      sizeBytes: flacBytes.length,
    });
    expect(flac.durationSec).toBeCloseTo(3, 1);
    expect(mp3).toMatchObject({ title: 'Morning Run', camelotKey: '8A', energy: 4, format: 'mp3' });
    expect(flac.id).toBe(trackIdFromRelativePath('Test Artist/Fixtures/01 Night Drive.flac'));
  });

  it('never skips the jail: a linked folder pointing outside the root is not indexed', () => {
    if (!linkCreated) return;
    expect(repo.list({ search: 'Escaped', limit: 10, offset: 0 }).total).toBe(0);
  });

  it('never exposes filesystem paths in responses', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/tracks', headers: AUTH });
    const raw = res.body;
    expect(raw).not.toContain(base);
    expect(raw).not.toContain(base.replaceAll('\\', '\\\\'));
    expect(raw).not.toMatch(/relPath|rel_path|Fixtures\/01/);
  });

  it.each([
    ['camelotKey=7A', ['Night Drive']],
    ['camelotKey=7a', ['Night Drive']],
    ['minEnergy=5', ['Night Drive']],
    ['minEnergy=1', ['Morning Run', 'Night Drive']],
    ['format=mp3', ['Morning Run']],
    ['search=night', ['Night Drive']],
    ['search=Other%20Artist', ['Morning Run']],
    ['search=%25', []], // LIKE wildcard is matched literally
    ['camelotKey=8A&format=flac', []],
  ])('filters by %s', async (qs, titles) => {
    const res = await app.inject({ method: 'GET', url: `/api/tracks?${qs}`, headers: AUTH });
    expect(res.statusCode).toBe(200);
    expect(res.json<TrackListResponse>().tracks.map((t) => t.title).sort()).toEqual(titles);
  });

  it.each(['minEnergy=11', 'minEnergy=abc', 'camelotKey=13A', 'format=wav', 'limit=100000'])(
    'rejects invalid filter %s with 400',
    async (qs) => {
      const res = await app.inject({ method: 'GET', url: `/api/tracks?${qs}`, headers: AUTH });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: { code: 'BAD_REQUEST', message: 'Invalid request parameters' } });
    },
  );
});

describe('GET /api/tracks/:id/stream', () => {
  const streamUrl = (id: string) => `/api/tracks/${id}/stream`;

  it('returns 206 with exact bytes for a valid range', async () => {
    const res = await app.inject({ method: 'GET', url: streamUrl(flac.id), headers: { ...AUTH, range: 'bytes=0-99' } });
    expect(res.statusCode).toBe(206);
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(res.headers['content-type']).toBe('audio/flac');
    expect(res.headers['content-range']).toBe(`bytes 0-99/${flacBytes.length}`);
    expect(res.headers['content-length']).toBe('100');
    expect(res.rawPayload.equals(flacBytes.subarray(0, 100))).toBe(true);
  });

  it('returns 206 for open-ended and suffix ranges', async () => {
    const open = await app.inject({ method: 'GET', url: streamUrl(flac.id), headers: { ...AUTH, range: 'bytes=4000-' } });
    expect(open.statusCode).toBe(206);
    expect(open.headers['content-range']).toBe(`bytes 4000-${flacBytes.length - 1}/${flacBytes.length}`);
    expect(open.rawPayload.equals(flacBytes.subarray(4000))).toBe(true);

    const suffix = await app.inject({ method: 'GET', url: streamUrl(flac.id), headers: { ...AUTH, range: 'bytes=-16' } });
    expect(suffix.statusCode).toBe(206);
    expect(suffix.rawPayload.equals(flacBytes.subarray(-16))).toBe(true);
  });

  it('serves MP3 with audio/mpeg', async () => {
    const res = await app.inject({ method: 'GET', url: streamUrl(mp3.id), headers: { ...AUTH, range: 'bytes=0-2' } });
    expect(res.statusCode).toBe(206);
    expect(res.headers['content-type']).toBe('audio/mpeg');
    expect(res.rawPayload.toString('latin1')).toBe('ID3');
  });

  it('returns 200 with the full file when no Range is sent', async () => {
    const res = await app.inject({ method: 'GET', url: streamUrl(flac.id), headers: AUTH });
    expect(res.statusCode).toBe(200);
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(res.headers['content-length']).toBe(String(flacBytes.length));
    expect(res.rawPayload.equals(flacBytes)).toBe(true);
  });

  it.each(['bytes=999999-', 'bytes=999999-1000000', 'bytes=-0'])('returns 416 for out-of-bounds %s', async (range) => {
    const res = await app.inject({ method: 'GET', url: streamUrl(flac.id), headers: { ...AUTH, range } });
    expect(res.statusCode).toBe(416);
    expect(res.headers['content-range']).toBe(`bytes */${flacBytes.length}`);
    expect(res.json()).toEqual({ error: { code: 'RANGE_NOT_SATISFIABLE', message: 'Requested range not satisfiable' } });
  });

  it('ignores Range when If-Range does not match (file may have changed)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: streamUrl(flac.id),
      headers: { ...AUTH, range: 'bytes=0-9', 'if-range': 'Thu, 01 Jan 1970 00:00:00 GMT' },
    });
    expect(res.statusCode).toBe(200);
  });

  it('supports HEAD without sending a body', async () => {
    const res = await app.inject({ method: 'HEAD', url: streamUrl(flac.id), headers: { ...AUTH, range: 'bytes=0-99' } });
    expect(res.statusCode).toBe(206);
    expect(res.headers['content-length']).toBe('100');
    expect(res.rawPayload.length).toBe(0);
  });

  it('returns 404 for unknown ids and 400 for malformed ids', async () => {
    const unknown = await app.inject({ method: 'GET', url: streamUrl('00000000-0000-8000-8000-000000000000'), headers: AUTH });
    expect(unknown.statusCode).toBe(404);
    const malformed = await app.inject({ method: 'GET', url: streamUrl('..%2F..%2Fetc%2Fpasswd'), headers: AUTH });
    expect(malformed.statusCode).toBe(400);
  });

  it('re-checks the jail at stream time: a tampered DB row cannot escape', async () => {
    const evilId = trackIdFromRelativePath('evil');
    repo.upsert(
      {
        id: evilId,
        relPath: '../outside/Escaped.flac',
        title: 'evil',
        artist: null,
        album: null,
        durationSec: null,
        format: 'flac',
        bitrate: null,
        bpm: null,
        camelotKey: null,
        energy: null,
        sizeBytes: 1,
        mtimeMs: 0,
      },
      999,
    );
    const res = await app.inject({ method: 'GET', url: streamUrl(evilId), headers: AUTH });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Track not found' } });
  });
});

describe('CORS & security headers', () => {
  it('allows only the configured origin', async () => {
    const ok = await app.inject({ method: 'GET', url: '/api/health', headers: { origin: ORIGIN } });
    expect(ok.headers['access-control-allow-origin']).toBe(ORIGIN);
    const evil = await app.inject({ method: 'GET', url: '/api/health', headers: { origin: 'https://evil.example' } });
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('answers preflight for the allowed origin without requiring a token', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: `/api/tracks/${flac.id}/stream`,
      headers: { origin: ORIGIN, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization,range' },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(String(res.headers['access-control-allow-headers']).toLowerCase()).toContain('range');
  });

  describe('Cross-Origin-Resource-Policy', () => {
    const CORP = 'cross-origin-resource-policy';
    const ticketUrl = async (id: string) =>
      (await app.inject({ method: 'POST', url: `/api/tracks/${id}/stream-ticket`, headers: AUTH })).json<StreamTicketResponse>().url;

    it('keeps same-origin on JSON routes (list, stats, health, ticket minting)', async () => {
      const list = await app.inject({ method: 'GET', url: '/api/tracks', headers: AUTH });
      expect(list.statusCode).toBe(200);
      expect(list.headers[CORP]).toBe('same-origin');
      expect((await app.inject({ method: 'GET', url: '/api/stats', headers: AUTH })).headers[CORP]).toBe('same-origin');
      expect((await app.inject({ method: 'GET', url: '/api/health' })).headers[CORP]).toBe('same-origin');
      const mint = await app.inject({ method: 'POST', url: `/api/tracks/${flac.id}/stream-ticket`, headers: AUTH });
      expect(mint.statusCode).toBe(200);
      expect(mint.headers[CORP]).toBe('same-origin');
    });

    it('sets cross-origin on the audio stream (bearer, full and ranged)', async () => {
      const full = await app.inject({ method: 'GET', url: `/api/tracks/${flac.id}/stream`, headers: AUTH });
      expect(full.statusCode).toBe(200);
      expect(full.headers[CORP]).toBe('cross-origin');
      const ranged = await app.inject({ method: 'GET', url: `/api/tracks/${mp3.id}/stream`, headers: { ...AUTH, range: 'bytes=0-99' } });
      expect(ranged.statusCode).toBe(206);
      expect(ranged.headers[CORP]).toBe('cross-origin');
      // A single value, not a helmet + route duplicate (which would arrive as an array).
      expect(typeof ranged.headers[CORP]).toBe('string');
    });

    it('sets cross-origin on the ticket-authenticated stream <audio> actually loads (GET and HEAD)', async () => {
      const url = await ticketUrl(flac.id);
      const get = await app.inject({ method: 'GET', url, headers: { range: 'bytes=0-' } });
      expect(get.statusCode).toBe(206);
      expect(get.headers[CORP]).toBe('cross-origin');
      const head = await app.inject({ method: 'HEAD', url });
      expect(head.statusCode).toBe(200);
      expect(head.headers[CORP]).toBe('cross-origin');
    });

    it('does not relax CORP on stream requests that fail auth', async () => {
      const res = await app.inject({ method: 'GET', url: `/api/tracks/${flac.id}/stream` });
      expect(res.statusCode).toBe(401);
      expect(res.headers[CORP]).toBe('same-origin');
    });
  });

  it('sets helmet headers and a locked-down CSP', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['strict-transport-security']).toBeDefined();
  });

  it('rate limits excessive requests', async () => {
    const limited = await buildApp({ apiToken: TOKEN, allowedOrigin: ORIGIN, repo, jail: new PathJail(root), logger: false, rateLimitMax: 3 });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await limited.inject({ method: 'GET', url: '/api/health' })).statusCode);
    await limited.close();
    expect(codes).toEqual([200, 200, 200, 429, 429]);
  });
});

describe('POST /api/tracks/:id/stream-ticket', () => {
  const ticketUrl = (id: string) => `/api/tracks/${id}/stream-ticket`;

  it('returns 401 without a bearer token', async () => {
    const res = await app.inject({ method: 'POST', url: ticketUrl(flac.id) });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: { code: 'UNAUTHORIZED', message: 'Missing or invalid bearer token' } });
  });

  it('cannot be minted with a stream ticket instead of a bearer token', async () => {
    const issued = (await app.inject({ method: 'POST', url: ticketUrl(flac.id), headers: AUTH })).json<StreamTicketResponse>();
    const query = issued.url.slice(issued.url.indexOf('?'));
    const res = await app.inject({ method: 'POST', url: `${ticketUrl(flac.id)}${query}` });
    expect(res.statusCode).toBe(401);
  });

  it('returns 404 for a track that is not in the index', async () => {
    const res = await app.inject({ method: 'POST', url: ticketUrl('00000000-0000-8000-8000-000000000000'), headers: AUTH });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Track not found' } });
  });

  it('returns 400 for a malformed id', async () => {
    const res = await app.inject({ method: 'POST', url: ticketUrl('not-a-uuid'), headers: AUTH });
    expect(res.statusCode).toBe(400);
  });

  it('returns 200 with a single-track signed URL, expiry, and TTL', async () => {
    const beforeSec = Math.floor(Date.now() / 1000);
    const res = await app.inject({ method: 'POST', url: ticketUrl(flac.id), headers: AUTH });
    const afterSec = Math.floor(Date.now() / 1000);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json<StreamTicketResponse>();
    expect(Object.keys(body).sort()).toEqual(['expiresAt', 'ttlSeconds', 'url']);
    expect(body.ttlSeconds).toBe(600);
    expect(body.url).toMatch(new RegExp(`^/api/tracks/${flac.id}/stream\\?exp=\\d+&sig=[A-Za-z0-9_-]{43}$`));

    const exp = Number(new URL(body.url, 'http://test.invalid').searchParams.get('exp'));
    expect(exp).toBeGreaterThanOrEqual(beforeSec + 600);
    expect(exp).toBeLessThanOrEqual(afterSec + 600);
    expect(new Date(body.expiresAt).getTime()).toBe(exp * 1000);
  });

  describe('duration-aware TTL', () => {
    // Synthetic index rows (no file needed: minting only looks the id up).
    const longTracks = [
      { id: 'd0d0d0d0-0000-8000-8000-000000000001', durationSec: 420.5, ttl: 841 }, // extended mix
      { id: 'd0d0d0d0-0000-8000-8000-000000000002', durationSec: 5400, ttl: 3600 }, // 90-min set: capped
      { id: 'd0d0d0d0-0000-8000-8000-000000000003', durationSec: null, ttl: 600 }, // unknown length
    ];

    beforeAll(() => {
      for (const t of longTracks) {
        repo.upsert(
          {
            id: t.id,
            relPath: `Synthetic/${t.id}.mp3`,
            title: 'Synthetic Long Mix',
            artist: 'Fixture',
            album: null,
            durationSec: t.durationSec,
            format: 'mp3',
            bitrate: 320_000,
            bpm: 124,
            camelotKey: '8A',
            energy: 7,
            sizeBytes: 1,
            mtimeMs: 0,
          },
          1,
        );
      }
    });

    afterAll(() => {
      for (const t of longTracks) db.prepare('DELETE FROM tracks WHERE id = ?').run(t.id);
    });

    it('keeps the 600 s floor for a short track', async () => {
      const body = (await app.inject({ method: 'POST', url: ticketUrl(flac.id), headers: AUTH })).json<StreamTicketResponse>();
      expect(flac.durationSec).toBeLessThan(300);
      expect(body.ttlSeconds).toBe(600);
    });

    it.each(longTracks)('issues ttl $ttl s for durationSec $durationSec', async ({ id, ttl }) => {
      const beforeSec = Math.floor(Date.now() / 1000);
      const res = await app.inject({ method: 'POST', url: ticketUrl(id), headers: AUTH });
      const afterSec = Math.floor(Date.now() / 1000);
      expect(res.statusCode).toBe(200);
      const body = res.json<StreamTicketResponse>();
      expect(body.ttlSeconds).toBe(ttl);
      const exp = Number(new URL(body.url, 'http://test.invalid').searchParams.get('exp'));
      expect(exp).toBeGreaterThanOrEqual(beforeSec + ttl);
      expect(exp).toBeLessThanOrEqual(afterSec + ttl);
      expect(new Date(body.expiresAt).getTime()).toBe(exp * 1000);
    });

    it('a capped long-mix ticket is accepted by the stream route (auth passes; file is absent so 404, not 401)', async () => {
      const body = (await app.inject({ method: 'POST', url: ticketUrl(longTracks[1]!.id), headers: AUTH })).json<StreamTicketResponse>();
      const res = await app.inject({ method: 'GET', url: body.url });
      expect(res.statusCode).toBe(404);
    });
  });

  it('is allowed by CORS preflight from the configured origin', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: ticketUrl(flac.id),
      headers: { origin: ORIGIN, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization' },
    });
    expect(res.statusCode).toBe(204);
    expect(String(res.headers['access-control-allow-methods'])).toContain('POST');
  });
});

describe('GET /api/tracks/:id/stream with a signed ticket', () => {
  const mint = async (id: string) =>
    (await app.inject({ method: 'POST', url: `/api/tracks/${id}/stream-ticket`, headers: AUTH })).json<StreamTicketResponse>().url;

  /** Correctly-signed ticket URL for an arbitrary exp (bypasses the signer's TTL guard). */
  const forgeWithRealKey = (id: string, expSec: number) => {
    const sig = crypto.createHmac('sha256', deriveTicketKey(TOKEN)).update(`${id}:${expSec}`).digest('base64url');
    return `/api/tracks/${id}/stream?exp=${expSec}&sig=${sig}`;
  };

  it('serves a 206 Range response with the ticket and NO Authorization header', async () => {
    const url = await mint(flac.id);
    const res = await app.inject({ method: 'GET', url, headers: { range: 'bytes=0-99' } });
    expect(res.statusCode).toBe(206);
    expect(res.headers['content-type']).toBe('audio/flac');
    expect(res.headers['content-range']).toBe(`bytes 0-99/${flacBytes.length}`);
    expect(res.rawPayload.equals(flacBytes.subarray(0, 100))).toBe(true);
  });

  it('supports seeking (repeated Range requests on one ticket) and HEAD', async () => {
    const url = await mint(mp3.id);
    const seek = await app.inject({ method: 'GET', url, headers: { range: 'bytes=100-199' } });
    expect(seek.statusCode).toBe(206);
    expect(seek.rawPayload.equals(mp3Bytes.subarray(100, 200))).toBe(true);
    const head = await app.inject({ method: 'HEAD', url, headers: { range: 'bytes=0-9' } });
    expect(head.statusCode).toBe(206);
    expect(head.rawPayload.length).toBe(0);
  });

  it('still accepts a bearer token with no ticket (for fetch()-based offline pinning)', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/tracks/${flac.id}/stream`, headers: { ...AUTH, range: 'bytes=0-9' } });
    expect(res.statusCode).toBe(206);
  });

  it('returns 401 for a ticket issued for a different track', async () => {
    const url = await mint(mp3.id);
    const res = await app.inject({ method: 'GET', url: url.replace(mp3.id, flac.id), headers: { range: 'bytes=0-9' } });
    expect(res.statusCode).toBe(401);
    expect(res.rawPayload.length).toBeLessThan(200); // no audio bytes leaked
  });

  it('returns 401 for an expired ticket', async () => {
    const url = forgeWithRealKey(flac.id, Math.floor(Date.now() / 1000) - 1);
    const res = await app.inject({ method: 'GET', url, headers: { range: 'bytes=0-9' } });
    expect(res.statusCode).toBe(401);
  });

  it('returns 401 for a correctly-signed ticket whose exp is beyond the max TTL', async () => {
    const url = forgeWithRealKey(flac.id, Math.floor(Date.now() / 1000) + 86_400);
    const res = await app.inject({ method: 'GET', url, headers: { range: 'bytes=0-9' } });
    expect(res.statusCode).toBe(401);
  });

  it.each([
    ['missing sig', (u: string) => u.replace(/&sig=[^&]+/, '')],
    ['missing exp', (u: string) => u.replace(/exp=\d+&/, '')],
    ['tampered sig', (u: string) => u.replace(/sig=(.)/, (_m, c: string) => `sig=${c === 'A' ? 'B' : 'A'}`)],
    ['extended exp', (u: string) => u.replace(/exp=(\d+)/, (_m, e: string) => `exp=${Number(e) + 60}`)],
    ['duplicated sig param', (u: string) => `${u}&sig=AAAA`],
  ])('returns 401 for %s', async (_label, mutate) => {
    const res = await app.inject({ method: 'GET', url: mutate(await mint(flac.id)), headers: { range: 'bytes=0-9' } });
    expect(res.statusCode).toBe(401);
  });

  it('returns 401 for a ticket signed with a different secret', async () => {
    const other = createStreamTicketSigner(`other-token-${'y'.repeat(40)}`).signStreamTicket(flac.id);
    const res = await app.inject({
      method: 'GET',
      url: `/api/tracks/${flac.id}/stream?exp=${other.exp}&sig=${other.sig}`,
      headers: { range: 'bytes=0-9' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('does not let a ticket unlock any other authenticated route', async () => {
    const url = await mint(flac.id);
    const query = url.slice(url.indexOf('?'));
    expect((await app.inject({ method: 'GET', url: `/api/tracks${query}` })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: `/api/stats${query}` })).statusCode).toBe(401);
  });

  it('never writes ticket query params or the bearer token to the request log', async () => {
    const lines: string[] = [];
    const logged = await buildApp({
      apiToken: TOKEN,
      allowedOrigin: ORIGIN,
      repo,
      jail: new PathJail(root),
      logger: { level: 'info', stream: { write: (msg: string) => void lines.push(msg) } },
    });
    try {
      const minted = await logged.inject({ method: 'POST', url: `/api/tracks/${flac.id}/stream-ticket`, headers: AUTH });
      const url = minted.json<StreamTicketResponse>().url;
      const params = new URL(url, 'http://test.invalid').searchParams;
      const res = await logged.inject({ method: 'GET', url, headers: { range: 'bytes=0-9' } });
      expect(res.statusCode).toBe(206);

      const log = lines.join('');
      expect(log).toContain(`/api/tracks/${flac.id}/stream?exp=[REDACTED]&sig=[REDACTED]`);
      expect(log).not.toContain(params.get('sig')!);
      expect(log).not.toContain(`exp=${params.get('exp')!}`);
      expect(log).not.toContain(TOKEN);
    } finally {
      await logged.close();
    }
  });
});
