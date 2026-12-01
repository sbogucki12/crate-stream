/**
 * SQLite persistence for the library index.
 *
 * SECURITY NOTES:
 *   - The DB stores only *library-relative* paths (`rel_path`), never absolute
 *     OS paths. The absolute location is reconstructed at stream time via the
 *     PathJail, so a leaked DB reveals folder names but not the host layout,
 *     and moving MUSIC_ROOT doesn't invalidate the index.
 *   - `rel_path` is never selected into API responses; `rowToTrack` is the
 *     single place that shapes the public `Track` object.
 *   - Every query is parameterised. User-supplied filter values are bound, not
 *     concatenated, which rules out SQL injection.
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { AudioFormat, LibraryStats, Track } from '@crate-stream/shared';

export type DB = Database.Database;

export interface TrackRecord {
  id: string;
  relPath: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  durationSec: number | null;
  format: AudioFormat;
  bitrate: number | null;
  bpm: number | null;
  camelotKey: string | null;
  energy: number | null;
  sizeBytes: number;
  mtimeMs: number;
}

interface TrackRow {
  id: string;
  rel_path: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  duration_sec: number | null;
  format: AudioFormat;
  bitrate: number | null;
  bpm: number | null;
  camelot_key: string | null;
  energy: number | null;
  size_bytes: number;
  mtime_ms: number;
}

export interface TrackFilter {
  search?: string;
  camelotKey?: string;
  minEnergy?: number;
  format?: AudioFormat;
  limit: number;
  offset: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tracks (
  id            TEXT PRIMARY KEY,
  rel_path      TEXT NOT NULL UNIQUE,
  title         TEXT,
  artist        TEXT,
  album         TEXT,
  duration_sec  REAL,
  format        TEXT NOT NULL CHECK (format IN ('flac', 'mp3')),
  bitrate       INTEGER,
  bpm           REAL,
  camelot_key   TEXT,
  energy        INTEGER CHECK (energy IS NULL OR energy BETWEEN 1 AND 10),
  size_bytes    INTEGER NOT NULL,
  mtime_ms      REAL NOT NULL,
  scan_id       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tracks_camelot ON tracks (camelot_key);
CREATE INDEX IF NOT EXISTS idx_tracks_energy  ON tracks (energy);
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

/** Opens (creating if needed) the index database. Pass ':memory:' for tests. */
export function openDatabase(dbPath: string): DB {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}

function rowToRecord(row: TrackRow): TrackRecord {
  return {
    id: row.id,
    relPath: row.rel_path,
    title: row.title,
    artist: row.artist,
    album: row.album,
    durationSec: row.duration_sec,
    format: row.format,
    bitrate: row.bitrate,
    bpm: row.bpm,
    camelotKey: row.camelot_key,
    energy: row.energy,
    sizeBytes: row.size_bytes,
    mtimeMs: row.mtime_ms,
  };
}

/** The ONLY function that shapes public Track objects. Drops relPath/mtime. */
export function toPublicTrack(record: TrackRecord): Track {
  return {
    id: record.id,
    title: record.title,
    artist: record.artist,
    album: record.album,
    durationSec: record.durationSec,
    format: record.format,
    bitrate: record.bitrate,
    bpm: record.bpm,
    camelotKey: record.camelotKey,
    energy: record.energy,
    sizeBytes: record.sizeBytes,
  };
}

export class TrackRepository {
  private readonly upsertStmt;
  private readonly byIdStmt;
  private readonly byPathStmt;

  constructor(private readonly db: DB) {
    this.upsertStmt = db.prepare(`
      INSERT INTO tracks (id, rel_path, title, artist, album, duration_sec, format, bitrate, bpm,
                          camelot_key, energy, size_bytes, mtime_ms, scan_id)
      VALUES (@id, @relPath, @title, @artist, @album, @durationSec, @format, @bitrate, @bpm,
              @camelotKey, @energy, @sizeBytes, @mtimeMs, @scanId)
      ON CONFLICT (id) DO UPDATE SET
        rel_path = excluded.rel_path, title = excluded.title, artist = excluded.artist,
        album = excluded.album, duration_sec = excluded.duration_sec, format = excluded.format,
        bitrate = excluded.bitrate, bpm = excluded.bpm, camelot_key = excluded.camelot_key,
        energy = excluded.energy, size_bytes = excluded.size_bytes, mtime_ms = excluded.mtime_ms,
        scan_id = excluded.scan_id
    `);
    this.byIdStmt = db.prepare<[string], TrackRow>('SELECT * FROM tracks WHERE id = ?');
    this.byPathStmt = db.prepare<[string], TrackRow>('SELECT * FROM tracks WHERE rel_path = ?');
  }

  upsert(record: TrackRecord, scanId: number): void {
    this.upsertStmt.run({ ...record, scanId });
  }

  /** Marks an unchanged file as seen in this scan without re-reading its tags. */
  touch(id: string, scanId: number): void {
    this.db.prepare('UPDATE tracks SET scan_id = ? WHERE id = ?').run(scanId, id);
  }

  findById(id: string): TrackRecord | undefined {
    const row = this.byIdStmt.get(id);
    return row ? rowToRecord(row) : undefined;
  }

  findByRelPath(relPath: string): TrackRecord | undefined {
    const row = this.byPathStmt.get(relPath);
    return row ? rowToRecord(row) : undefined;
  }

  /** Removes tracks not seen in the given scan (files deleted/moved since). */
  pruneNotSeenIn(scanId: number): number {
    return this.db.prepare('DELETE FROM tracks WHERE scan_id <> ?').run(scanId).changes;
  }

  list(filter: TrackFilter): { tracks: TrackRecord[]; total: number } {
    const where: string[] = [];
    const params: Record<string, string | number> = {};

    if (filter.search) {
      // Escape LIKE wildcards so user input is matched literally.
      const escaped = filter.search.replace(/[\\%_]/g, (c) => `\\${c}`);
      params.search = `%${escaped}%`;
      where.push(
        "(title LIKE @search ESCAPE '\\' OR artist LIKE @search ESCAPE '\\' OR album LIKE @search ESCAPE '\\')",
      );
    }
    if (filter.camelotKey) {
      params.camelotKey = filter.camelotKey;
      where.push('camelot_key = @camelotKey');
    }
    if (filter.minEnergy !== undefined) {
      params.minEnergy = filter.minEnergy;
      where.push('energy >= @minEnergy');
    }
    if (filter.format) {
      params.format = filter.format;
      where.push('format = @format');
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM tracks ${whereSql}`).get(params) as { n: number }).n;
    const rows = this.db
      .prepare<Record<string, string | number>, TrackRow>(
        `SELECT * FROM tracks ${whereSql}
         ORDER BY artist COLLATE NOCASE, album COLLATE NOCASE, title COLLATE NOCASE, id
         LIMIT @limit OFFSET @offset`,
      )
      .all({ ...params, limit: filter.limit, offset: filter.offset });
    return { tracks: rows.map(rowToRecord), total };
  }

  stats(): LibraryStats {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS trackCount,
                COALESCE(SUM(format = 'flac'), 0) AS flacCount,
                COALESCE(SUM(format = 'mp3'), 0) AS mp3Count,
                COALESCE(SUM(duration_sec), 0) AS totalDurationSec,
                COALESCE(SUM(size_bytes), 0) AS totalSizeBytes
         FROM tracks`,
      )
      .get() as Omit<LibraryStats, 'lastScanAt'>;
    const last = this.db.prepare("SELECT value FROM meta WHERE key = 'last_scan_at'").get() as
      | { value: string }
      | undefined;
    return { ...row, lastScanAt: last?.value ?? null };
  }

  /** Allocates a new monotonically increasing scan id. */
  nextScanId(): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(scan_id), 0) + 1 AS id FROM tracks').get() as { id: number };
    return row.id;
  }

  setLastScanAt(iso: string): void {
    this.db
      .prepare("INSERT INTO meta (key, value) VALUES ('last_scan_at', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
      .run(iso);
  }
}
