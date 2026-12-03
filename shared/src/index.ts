/**
 * Wire-format types shared by the server and the web client.
 *
 * SECURITY NOTE: Nothing in here may ever carry an absolute filesystem path.
 * Tracks are addressed exclusively by an opaque `id`; the server maps that id
 * back to a file internally. Keeping paths out of the public contract means a
 * compromised or curious client learns nothing about the host's disk layout.
 */

/** Audio container formats the server indexes and streams. */
export type AudioFormat = 'flac' | 'mp3';

/** A single indexed track as returned by `GET /api/tracks`. */
export interface Track {
  /** Deterministic opaque UUID derived from the file's library-relative path. */
  id: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  /** Duration in seconds (fractional), when the container reports it. */
  durationSec: number | null;
  format: AudioFormat;
  /** Average bitrate in bits per second. */
  bitrate: number | null;
  bpm: number | null;
  /** Camelot wheel key, e.g. "7A", as written by Mixed In Key. */
  camelotKey: string | null;
  /** Mixed In Key energy level, 1–10. */
  energy: number | null;
  /** File size in bytes (needed by clients to reason about Range requests). */
  sizeBytes: number;
}

/** Response body of `GET /api/tracks`. */
export interface TrackListResponse {
  tracks: Track[];
  total: number;
}

/** Aggregate statistics about the indexed library. */
export interface LibraryStats {
  trackCount: number;
  flacCount: number;
  mp3Count: number;
  totalDurationSec: number;
  totalSizeBytes: number;
  /** ISO-8601 timestamp of the last completed scan, or null if never scanned. */
  lastScanAt: string | null;
}

/**
 * Result of parsing an HTTP `Range` header against a known resource size
 * (RFC 9110 §14). Modelled as a discriminated union so callers are forced by
 * the compiler to handle every case explicitly.
 */
export type RangeParseResult =
  /** No Range header, or one we must ignore (e.g. syntactically invalid) → serve 200 full body. */
  | { kind: 'full' }
  /** A single satisfiable range → serve 206 with inclusive byte offsets. */
  | { kind: 'partial'; start: number; end: number }
  /** Well-formed but no overlap with the representation → 416. */
  | { kind: 'unsatisfiable' };

/**
 * Response body of `POST /api/tracks/:id/stream-ticket`.
 *
 * `url` is a same-origin-relative, short-lived, single-track signed URL
 * (`/api/tracks/:id/stream?exp=…&sig=…`) that a native `<audio>` element can
 * load and seek without an `Authorization` header. Treat it as a secret until
 * it expires: don't log it, persist it, or share it.
 */
export interface StreamTicketResponse {
  /** Path + query relative to the API origin. */
  url: string;
  /** ISO-8601 instant after which the ticket is rejected. */
  expiresAt: string;
  /** Lifetime the ticket was issued with, in seconds. */
  ttlSeconds: number;
}

/** Standard error envelope. Deliberately minimal: no stack traces, no paths. */
export interface ApiError {
  error: {
    /** Stable machine-readable code, e.g. "UNAUTHORIZED", "NOT_FOUND". */
    code: string;
    /** Human-readable, non-sensitive message. */
    message: string;
  };
}

/** Response body of the unauthenticated `GET /api/health` probe. */
export interface HealthResponse {
  status: 'ok';
}

export { CAMELOT_KEYS, getCompatibleCamelotKeys, parseCamelotKey } from './camelot.js';
