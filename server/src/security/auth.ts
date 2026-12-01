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

/**
 * Builds a Fastify `onRequest` hook that rejects requests lacking a valid
 * token. The expected token is pre-hashed once so the raw secret isn't kept
 * around in more places than necessary.
 */
export function createAuthHook(apiToken: string) {
  const expectedDigest = digest(apiToken);
  return async function requireBearerToken(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const token = extractBearerToken(request.headers.authorization);
    // Always run the comparison (even with no token) so timing doesn't reveal
    // whether a header was present vs. merely wrong.
    const ok = tokensMatch(token ?? '', expectedDigest) && token !== null;
    if (!ok) {
      await reply.code(401).header('WWW-Authenticate', 'Bearer realm="crate-stream"').send(UNAUTHORIZED);
    }
  };
}
