/**
 * Keeps stream-ticket credentials out of request logs.
 *
 * WHY: Fastify's default request serializer logs `req.url` verbatim, query
 * string included. A signed `?exp=&sig=` URL is a bearer credential for its
 * lifetime, so it must not land in log files, terminals, or log shippers.
 *
 * Keys are compared AFTER percent-decoding (the same way Fastify's query
 * parser sees them), so `?%73ig=…` is redacted just like `?sig=…`.
 */
const SENSITIVE_QUERY_KEYS = new Set(['sig', 'exp']);
const REDACTED = '[REDACTED]';

function decodeKey(rawKey: string): string | null {
  try {
    return decodeURIComponent(rawKey.replace(/\+/g, ' ')).toLowerCase();
  } catch {
    return null; // undecodable → treat as sensitive below
  }
}

export function redactUrlForLog(url: string): string {
  const q = url.indexOf('?');
  if (q === -1) return url;
  const pathPart = url.slice(0, q);
  const query = url.slice(q + 1);
  const redacted = query
    .split('&')
    .map((pair) => {
      const eq = pair.indexOf('=');
      const rawKey = eq === -1 ? pair : pair.slice(0, eq);
      const key = decodeKey(rawKey);
      if (key === null || SENSITIVE_QUERY_KEYS.has(key)) return `${rawKey}=${REDACTED}`;
      return pair;
    })
    .join('&');
  return `${pathPart}?${redacted}`;
}

interface SerializableRequest {
  method: string;
  url: string;
  host?: string;
  ip?: string;
  socket?: { remotePort?: number };
}

/** Drop-in replacement for Fastify's default `req` log serializer, with URL redaction. */
export function serializeRequestForLog(request: SerializableRequest) {
  return {
    method: request.method,
    url: redactUrlForLog(request.url),
    host: request.host,
    remoteAddress: request.ip,
    remotePort: request.socket?.remotePort,
  };
}
