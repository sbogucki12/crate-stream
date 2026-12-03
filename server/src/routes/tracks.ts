/**
 * Authenticated track routes: listing/filtering, stream-ticket minting, and
 * byte-range streaming. Registered inside an encapsulated plugin that carries
 * the auth hook, so there is no way to add a route here that accidentally
 * skips auth. Only the stream route opts in to signed-ticket auth.
 */
import fs from 'node:fs';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ApiError, AudioFormat, LibraryStats, StreamTicketResponse, TrackListResponse } from '@crate-stream/shared';
import { toPublicTrack, type TrackRepository } from '../db.js';
import { parseRangeHeader } from '../http/range.js';
import { PathJailError, type PathJail } from '../security/pathJail.js';
import { ticketTtlForDuration, type StreamTicketSigner } from '../security/streamTicket.js';

const MIME_TYPES: Readonly<Record<AudioFormat, string>> = {
  flac: 'audio/flac',
  mp3: 'audio/mpeg',
};

const UUID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

function apiError(code: string, message: string): ApiError {
  return { error: { code, message } };
}

/**
 * Uniform 404 for "no such id", "file vanished", and "jail rejected the path".
 * WHY: distinguishing them would let a caller probe which paths exist or
 * trip the jail; one generic answer reveals nothing.
 */
function notFound(reply: FastifyReply) {
  return reply.code(404).send(apiError('NOT_FOUND', 'Track not found'));
}

interface ListQuery {
  search?: string;
  camelotKey?: string;
  minEnergy?: number;
  format?: AudioFormat;
  limit: number;
  offset: number;
}

export interface TrackRouteOptions {
  repo: TrackRepository;
  jail: PathJail;
  tickets: StreamTicketSigner;
}

const ID_PARAMS_SCHEMA = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: UUID_PATTERN } },
} as const;

export async function trackRoutes(app: FastifyInstance, { repo, jail, tickets }: TrackRouteOptions): Promise<void> {
  app.get<{ Querystring: ListQuery }>(
    '/tracks',
    {
      schema: {
        // Strict input schema: every filter is bounded and typed before it
        // reaches the (parameterised) SQL layer.
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            search: { type: 'string', minLength: 1, maxLength: 200 },
            camelotKey: { type: 'string', pattern: '^(?:[1-9]|1[0-2])[ABab]$' },
            minEnergy: { type: 'integer', minimum: 1, maximum: 10 },
            format: { type: 'string', enum: ['flac', 'mp3'] },
            limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 },
            offset: { type: 'integer', minimum: 0, maximum: 1_000_000, default: 0 },
          },
        },
      },
    },
    async (request): Promise<TrackListResponse> => {
      const q = request.query;
      const { tracks, total } = repo.list({
        ...(q.search !== undefined && { search: q.search }),
        ...(q.camelotKey !== undefined && { camelotKey: q.camelotKey.toUpperCase() }),
        ...(q.minEnergy !== undefined && { minEnergy: q.minEnergy }),
        ...(q.format !== undefined && { format: q.format }),
        limit: q.limit,
        offset: q.offset,
      });
      return { tracks: tracks.map(toPublicTrack), total };
    },
  );

  app.get('/stats', async (): Promise<LibraryStats> => repo.stats());

  /**
   * Mints a short-lived signed URL for ONE track so a native `<audio>` element
   * can stream it without an Authorization header. Bearer-only: this route
   * does not set `acceptsStreamTicket`, so a ticket can't mint more tickets.
   */
  app.post<{ Params: { id: string } }>(
    '/tracks/:id/stream-ticket',
    { schema: { params: ID_PARAMS_SCHEMA } },
    async (request, reply): Promise<StreamTicketResponse | FastifyReply> => {
      const { id } = request.params;
      const record = repo.findById(id);
      if (!record) return notFound(reply);

      // Long tracks (extended mixes, DJ sets) get longer tickets, capped at 1 h.
      const ttlSeconds = ticketTtlForDuration(record.durationSec);
      const nowMs = Date.now();
      const { exp, sig } = tickets.signStreamTicket(id, ttlSeconds, nowMs);
      const query = new URLSearchParams({ exp, sig });
      // The URL is itself a credential: forbid every cache from storing it.
      reply.header('Cache-Control', 'no-store');
      return {
        url: `/api/tracks/${encodeURIComponent(id)}/stream?${query.toString()}`,
        expiresAt: new Date(Number(exp) * 1000).toISOString(),
        ttlSeconds,
      };
    },
  );

  app.get<{ Params: { id: string }; Querystring: { exp?: string; sig?: string } }>(
    '/tracks/:id/stream',
    {
      config: {
        // Audio players issue many small Range requests while seeking, so the
        // stream route gets a more generous (but still finite) budget.
        rateLimit: { max: 1200, timeWindow: '1 minute' },
        // `<audio src>` can't send headers: accept a ticket bound to this :id.
        acceptsStreamTicket: true,
      },
      schema: {
        params: ID_PARAMS_SCHEMA,
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            exp: { type: 'string', maxLength: 12 },
            sig: { type: 'string', maxLength: 64 },
          },
        },
      },
    },
    async (request, reply) => {
      const record = repo.findById(request.params.id);
      if (!record) return notFound(reply);

      // Re-validate the stored path through the jail on EVERY request: the DB
      // is not trusted to be untampered, and the filesystem may have changed
      // (e.g. a file replaced by a symlink) since the scan.
      let absPath: string;
      let stat: fs.Stats;
      try {
        absPath = jail.resolve(record.relPath);
        stat = await fs.promises.stat(absPath);
      } catch (err) {
        if (err instanceof PathJailError && err.code === 'OUTSIDE_ROOT') {
          request.log.warn({ trackId: record.id }, 'Path jail rejected a stored track path');
        }
        return notFound(reply);
      }
      if (!stat.isFile()) return notFound(reply);

      const size = stat.size;
      const lastModified = stat.mtime.toUTCString();

      reply
        .header('Accept-Ranges', 'bytes')
        .header('Content-Type', MIME_TYPES[record.format])
        .header('Last-Modified', lastModified)
        // Private: responses are behind a bearer token and must never be
        // stored by shared caches/proxies.
        .header('Cache-Control', 'private, no-cache')
        // `<audio src>` is a no-cors load. With the PWA on another site
        // (Netlify -> Tailscale Serve), Helmet's `same-origin` CORP makes
        // Chrome abort the stream after the first 206 (MEDIA_ERR_SRC_NOT_SUPPORTED).
        // Only this route relaxes it, and only after auth passed: every request
        // here carried the bearer token or a ticket bound to this one track.
        .header('Cross-Origin-Resource-Policy', 'cross-origin');

      // If-Range (RFC 9110 §13.1.5): only honour Range when the client's
      // validator still matches; otherwise send the whole (changed) file.
      const ifRange = request.headers['if-range'];
      const rangeHeader = ifRange === undefined || ifRange === lastModified ? request.headers.range : undefined;
      const range = parseRangeHeader(rangeHeader, size);

      switch (range.kind) {
        case 'unsatisfiable':
          return reply
            .code(416)
            .header('Content-Range', `bytes */${size}`)
            .header('Content-Type', 'application/json; charset=utf-8')
            .send(apiError('RANGE_NOT_SATISFIABLE', 'Requested range not satisfiable'));
        case 'partial': {
          const { start, end } = range;
          reply
            .code(206)
            .header('Content-Range', `bytes ${start}-${end}/${size}`)
            .header('Content-Length', end - start + 1);
          // Read-only stream ('r' flag is the default); start/end are inclusive.
          return reply.send(fs.createReadStream(absPath, { start, end }));
        }
        case 'full':
          reply.code(200).header('Content-Length', size);
          return reply.send(fs.createReadStream(absPath));
      }
    },
  );
}
