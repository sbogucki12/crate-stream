import type { ApiError, StreamTicketResponse, Track, TrackListResponse } from '@crate-stream/shared';
import type { Connection } from './storage';

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

const PAGE_SIZE = 500; // server maximum
const MAX_TRACKS = 50_000; // hard stop against a misbehaving server

async function request<T>(conn: Connection, path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${conn.serverUrl}${path}`, {
      ...init,
      signal: signal ?? null,
      // Never send cookies or a Referer to the API; auth is the bearer token only.
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      headers: { ...init.headers, Authorization: `Bearer ${conn.token}` },
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiRequestError(0, 'NETWORK', 'Could not reach the server. Check the URL, that it is running, and its CORS origin.');
  }
  if (!res.ok) {
    let code = `HTTP_${res.status}`;
    let message = `Server responded ${res.status}`;
    try {
      const body = (await res.json()) as Partial<ApiError>;
      if (body.error) ({ code, message } = body.error);
    } catch {
      /* non-JSON error body */
    }
    throw new ApiRequestError(res.status, code, message);
  }
  return (await res.json()) as T;
}

/** Loads the whole crate (paged) so search and filters run instantly on-device. */
export async function fetchAllTracks(conn: Connection, signal?: AbortSignal): Promise<Track[]> {
  const all: Track[] = [];
  for (let offset = 0; offset < MAX_TRACKS; offset += PAGE_SIZE) {
    const page = await request<TrackListResponse>(conn, `/api/tracks?limit=${PAGE_SIZE}&offset=${offset}`, {}, signal);
    all.push(...page.tracks);
    if (page.tracks.length < PAGE_SIZE || all.length >= page.total) break;
  }
  return all;
}

export interface MintedTicket {
  /** Absolute URL for `<audio src>`. */
  src: string;
  expiresAtMs: number;
}

export async function mintStreamTicket(conn: Connection, trackId: string): Promise<MintedTicket> {
  const body = await request<StreamTicketResponse>(conn, `/api/tracks/${encodeURIComponent(trackId)}/stream-ticket`, { method: 'POST' });
  // `url` is origin-relative; resolve against the configured server only.
  const src = new URL(body.url, `${conn.serverUrl}/`);
  if (src.origin !== new URL(conn.serverUrl).origin) throw new ApiRequestError(0, 'BAD_TICKET', 'Ticket URL points at another origin');
  return { src: src.href, expiresAtMs: Date.parse(body.expiresAt) };
}

/** Cheap authenticated round-trip used by the Connect screen. */
export async function probeConnection(conn: Connection): Promise<void> {
  await request<TrackListResponse>(conn, '/api/tracks?limit=1');
}
