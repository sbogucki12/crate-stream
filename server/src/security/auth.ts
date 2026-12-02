/**
 * Bearer-token authentication.
 *
 * WHY TIMING-SAFE: a naive `provided === expected` returns as soon as the
 * first byte differs, so response time leaks how many leading bytes were
 * correct — enough, over many requests, to recover the token byte by byte.
 * `crypto.timingSafeEqual` compares in constant time.
 *
 * WHY HASH FIRST: `timingSafeEqual` throws if the buffers differ in length,
 * and branching on length would itself leak the token's length. Hashing both
 * sides with SHA-256 yields fixed 32-byte digests, so the comparison is
 * constant-time regardless of what the client sends.
 */
import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ApiError } from '@crate-stream/shared';
import type { StreamTicketSigner } from './streamTicket.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * When true, the route also accepts a signed `?exp=&sig=` stream ticket
     * bound to its `:id` param, as an alternative to the bearer token.
     * Opt-in per route so a ticket can never unlock anything else.
     */
    acceptsStreamTicket?: boolean;
  }
}

function digest(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

/** Constant-time token comparison. Exported for unit testing. */
export function tokensMatch(provided: string, expectedDigest: Buffer): boolean {
  return crypto.timingSafeEqual(digest(provided), expectedDigest);
}

/** Extracts the token from `Authorization: Bearer <token>` (scheme is case-insensitive per RFC 9110). */
export function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer[ ]+([A-Za-z0-9\-._~+/]+=*)\s*$/i.exec(header);
  return match?.[1] ?? null;
}

const UNAUTHORIZED: ApiError = { error: { code: 'UNAUTHORIZED', message: 'Missing or invalid bearer token' } };

/** Reads a single string query value; repeated (`?sig=a&sig=b`) or absent values yield null. */
function singleQueryValue(query: unknown, key: string): string | null {
  if (!query || typeof query !== 'object') return null;
  const value = (query as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : null;
}

/**
 * Builds a Fastify `onRequest` hook that rejects requests lacking a valid
 * credential. The expected token is pre-hashed once so the raw secret isn't
 * kept around in more places than necessary.
 *
 * Accepted credentials:
 *   1. `Authorization: Bearer <API_TOKEN>` on every route.
 *   2. A signed stream ticket (`?exp=&sig=`) — ONLY on routes whose config sets
 *      `acceptsStreamTicket`, and only for the exact `:id` the ticket was
 *      signed for.
 */
export function createAuthHook(apiToken: string, tickets?: StreamTicketSigner) {
  const expectedDigest = digest(apiToken);
  return async function requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const token = extractBearerToken(request.headers.authorization);
    // Always run the comparison (even with no token) so timing doesn't reveal
    // whether a header was present vs. merely wrong.
    let ok = tokensMatch(token ?? '', expectedDigest) && token !== null;

    if (!ok && tickets && request.routeOptions.config.acceptsStreamTicket) {
      const trackId = (request.params as { id?: unknown } | undefined)?.id;
      const exp = singleQueryValue(request.query, 'exp');
      const sig = singleQueryValue(request.query, 'sig');
      ok = typeof trackId === 'string' && exp !== null && sig !== null && tickets.verifyStreamTicket(trackId, exp, sig);
    }

    if (!ok) {
      await reply.code(401).header('WWW-Authenticate', 'Bearer realm="crate-stream"').send(UNAUTHORIZED);
    }
  };
}
