/**
 * Fastify application factory. Kept separate from `index.ts` (which reads
 * env, scans, and listens) so tests can build a fully-wired app in memory
 * and exercise it with `app.inject()` — no ports, no real library.
 */
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import type { ApiError, HealthResponse } from '@crate-stream/shared';
import type { TrackRepository } from './db.js';
import { serializeRequestForLog } from './http/logRedaction.js';
import { trackRoutes } from './routes/tracks.js';
import { createAuthHook } from './security/auth.js';
import type { PathJail } from './security/pathJail.js';
import { createStreamTicketSigner } from './security/streamTicket.js';

export interface BuildAppOptions {
  apiToken: string;
  allowedOrigin: string;
  repo: TrackRepository;
  jail: PathJail;
  /**
   * `false` disables logging. An object tweaks level/destination; redaction
   * and the URL-scrubbing request serializer are ALWAYS applied on top, so a
   * caller can't accidentally turn them off.
   */
  logger?: false | { level?: string; stream?: { write(msg: string): void } };
  /** Global per-IP request budget per minute. */
  rateLimitMax?: number;
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      opts.logger === false
        ? false
        : {
            level: 'info',
            ...opts.logger,
            // Never write the bearer token to logs.
            redact: ['req.headers.authorization'],
            // Never write signed stream-ticket query params (`?exp=&sig=`) to logs.
            serializers: { req: serializeRequestForLog },
          },
    // Don't trust X-Forwarded-* unless a reverse proxy is explicitly
    // configured later; otherwise clients could spoof their IP to dodge
    // rate limiting.
    trustProxy: false,
    // The API accepts no request bodies; keep the parser budget tiny.
    bodyLimit: 1024,
  });

  // --- Security headers -----------------------------------------------------
  await app.register(helmet, {
    // The API serves JSON and audio only, never HTML, so the tightest CSP applies.
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    // Strictest default for every route. CORP only governs `no-cors` loads
    // (e.g. <img>/<audio> without `crossorigin`); the PWA's fetch() calls are
    // CORS-mode and governed by the CORS policy below, so JSON is unaffected.
    // The audio stream route alone overrides this to `cross-origin` (see
    // routes/tracks.ts), because the PWA and API are deployed on different
    // sites (e.g. *.netlify.app -> *.ts.net).
    crossOriginResourcePolicy: { policy: 'same-origin' },
  });

  // --- CORS: exactly one allowed origin -------------------------------------
  await app.register(cors, {
    // A function (not a bare string) so non-matching origins get NO
    // Access-Control-Allow-Origin header at all, rather than a reflected one.
    origin: (origin, cb) => cb(null, origin === opts.allowedOrigin),
    // POST is only for minting stream tickets (no body, bearer-authenticated).
    methods: ['GET', 'HEAD', 'POST'],
    allowedHeaders: ['Authorization', 'Range', 'If-Range'],
    exposedHeaders: ['Accept-Ranges', 'Content-Range', 'Content-Length'],
    credentials: false,
    maxAge: 600,
  });

  // --- Rate limiting: counts every request, including failed auth (see the
  // preParsing note on the auth hook below; a test guards the ordering).
  await app.register(rateLimit, {
    global: true,
    max: opts.rateLimitMax ?? 300,
    timeWindow: '1 minute',
  });

  // --- Uniform, non-leaky error envelopes ------------------------------------
  app.setErrorHandler((err: { statusCode?: number; validation?: unknown; message?: string }, request, reply) => {
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    if (status >= 500) request.log.error(err);
    let body: ApiError;
    if (err.validation) body = { error: { code: 'BAD_REQUEST', message: 'Invalid request parameters' } };
    else if (status === 429) body = { error: { code: 'RATE_LIMITED', message: 'Too many requests' } };
    else if (status >= 500) body = { error: { code: 'INTERNAL', message: 'Internal server error' } };
    else body = { error: { code: 'BAD_REQUEST', message: 'Bad request' } };
    return reply.code(status).send(body);
  });

  app.setNotFoundHandler((_request, reply) => {
    const body: ApiError = { error: { code: 'NOT_FOUND', message: 'Not found' } };
    return reply.code(404).send(body);
  });

  // --- Public: health probe (no version, uptime, or path details) -----------
  app.get('/api/health', async (): Promise<HealthResponse> => ({ status: 'ok' }));

  // --- Authenticated API ------------------------------------------------------
  // Encapsulated plugin: the auth hook applies to every route registered
  // inside it, and only to those.
  await app.register(
    async (api) => {
      const tickets = createStreamTicketSigner(opts.apiToken);
      // Auth runs at `preParsing`, NOT `onRequest`. @fastify/rate-limit attaches
      // its limiter as a ROUTE-level onRequest hook, and plugin-level onRequest
      // hooks run before route-level ones, so an onRequest auth hook would
      // reject bad tokens before the limiter ever counted them (brute force
      // unthrottled). preParsing runs after every onRequest hook, but still
      // before body parsing and schema validation.
      const requireAuth = createAuthHook(opts.apiToken, tickets);
      api.addHook('preParsing', async (request, reply, payload) => {
        await requireAuth(request, reply);
        return reply.sent ? reply : payload;
      });
      await api.register(trackRoutes, { repo: opts.repo, jail: opts.jail, tickets });
    },
    { prefix: '/api' },
  );

  return app;
}
