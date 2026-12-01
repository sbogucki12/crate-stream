/**
 * Read-only library scanner.
 *
 * Walks MUSIC_ROOT for .flac/.mp3 files, extracts tags with `music-metadata`,
 * and upserts them into SQLite.
 *
 * READ-ONLY GUARANTEE: this module only ever calls read APIs (`opendir`,
 * `stat`, `realpath`, and music-metadata's `parseFile`, which opens files
 * read-only). It never writes, renames, or retags audio — your library is
 * the source of truth and the server treats it as immutable.
 *
 * SECURITY: every discovered entry goes through `PathJail.assertInside`, so a
 * symlink planted in the library that points at, say, `/etc` or another
 * drive is skipped rather than indexed (and therefore can never be streamed).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseFile } from 'music-metadata';
import type { AudioFormat } from '@crate-stream/shared';
import type { TrackRecord, TrackRepository } from './db.js';
import { parseMixedInKey } from './mixedInKey.js';
import { PathJailError, type PathJail } from './security/pathJail.js';

const EXTENSION_FORMATS: Readonly<Record<string, AudioFormat>> = {
  '.flac': 'flac',
  '.mp3': 'mp3',
};

/** Guard against pathological/looping trees. Real libraries are nowhere near this deep. */
const MAX_DEPTH = 64;

export interface ScanSummary {
  scanned: number;
  added: number;
  updated: number;
  unchanged: number;
  removed: number;
  /** Entries skipped for safety (symlink escapes, unreadable dirs, etc.). */
  skipped: number;
  /** Files whose tags could not be parsed (still indexed with fallbacks). */
  tagErrors: number;
}

export interface ScanLogger {
  warn(msg: string): void;
}

/**
 * Deterministic, opaque track id: SHA-256 of the library-relative path,
 * formatted as an RFC 9562 version-8 ("custom") UUID.
 *
 * WHY: the id is stable across rescans and restarts (so playlists/links keep
 * working) yet reveals nothing about the path to someone who only sees the
 * id. Note it is an *identifier*, not a secret — authorization is enforced by
 * the API token, not by ids being unguessable.
 */
export function trackIdFromRelativePath(relPath: string): string {
  const bytes = crypto.createHash('sha256').update(relPath.normalize('NFC'), 'utf8').digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80; // version 8
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // RFC 9562 variant
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function firstComment(comment: unknown): string | null {
  // music-metadata has represented comments both as string[] and as
  // { text?: string }[] across versions — accept either defensively.
  if (!Array.isArray(comment)) return null;
  for (const entry of comment) {
    if (typeof entry === 'string' && entry.trim()) return entry;
    if (entry && typeof entry === 'object' && 'text' in entry && typeof entry.text === 'string' && entry.text.trim()) {
      return entry.text;
    }
  }
  return null;
}

function cleanText(value: unknown, maxLength = 512): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : null;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

async function readTrack(
  absPath: string,
  relPath: string,
  format: AudioFormat,
  stat: fs.Stats,
): Promise<{ record: TrackRecord; tagError: boolean }> {
  const base: TrackRecord = {
    id: trackIdFromRelativePath(relPath),
    relPath,
    // Fallback title: the file's basename (never the directory path).
    title: path.basename(relPath, path.extname(relPath)),
    artist: null,
    album: null,
    durationSec: null,
    format,
    bitrate: null,
    bpm: null,
    camelotKey: null,
    energy: null,
    sizeBytes: stat.size,
    mtimeMs: stat.mtimeMs,
  };

  try {
    const meta = await parseFile(absPath, { skipCovers: true, duration: false });
    const { common, format: fmt } = meta;
    const mik = parseMixedInKey({ comment: firstComment(common.comments), key: cleanText(common.key, 32) });
    return {
      record: {
        ...base,
        title: cleanText(common.title) ?? base.title,
        artist: cleanText(common.artist),
        album: cleanText(common.album),
        durationSec: finiteOrNull(fmt.duration),
        bitrate: finiteOrNull(fmt.bitrate) === null ? null : Math.round(fmt.bitrate!),
        bpm: finiteOrNull(common.bpm),
        camelotKey: mik.camelotKey,
        energy: mik.energy,
      },
      tagError: false,
    };
  } catch {
    return { record: base, tagError: true };
  }
}

export async function scanLibrary(
  jail: PathJail,
  repo: TrackRepository,
  logger: ScanLogger = { warn: () => {} },
): Promise<ScanSummary> {
  const summary: ScanSummary = { scanned: 0, added: 0, updated: 0, unchanged: 0, removed: 0, skipped: 0, tagErrors: 0 };
  const scanId = repo.nextScanId();
  // Real directories already walked — prevents infinite loops via symlink cycles.
  const visited = new Set<string>();

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH || visited.has(dir)) return;
    visited.add(dir);

    let handle: fs.Dir;
    try {
      handle = await fs.promises.opendir(dir);
    } catch {
      summary.skipped++;
      logger.warn('Skipping unreadable directory inside library');
      return;
    }

    for await (const entry of handle) {
      // Skip dotfiles/dirs (.Trash, macOS "._" resource forks, etc.).
      if (entry.name.startsWith('.')) continue;
      const entryPath = path.join(dir, entry.name);

      let realPath: string;
      try {
        // Canonicalise and enforce the jail on every entry, symlink or not.
        realPath = jail.assertInside(entryPath);
      } catch (err) {
        summary.skipped++;
        if (err instanceof PathJailError && err.code === 'OUTSIDE_ROOT') {
          // Log the relative location only — never the absolute target.
          logger.warn(`Skipping link that escapes MUSIC_ROOT: ${jail.toRelative(entryPath)}`);
        }
        continue;
      }

      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(realPath);
      } catch {
        summary.skipped++;
        continue;
      }

      if (stat.isDirectory()) {
        await walk(realPath, depth + 1);
        continue;
      }
      if (!stat.isFile()) continue;

      const format = EXTENSION_FORMATS[path.extname(entry.name).toLowerCase()];
      if (!format) continue;

      summary.scanned++;
      // `dir` is always canonical (we only recurse into real paths), so this
      // relative path is stable and is what the id is derived from.
      const relPath = jail.toRelative(entryPath);
      const existing = repo.findByRelPath(relPath);
      if (existing && existing.sizeBytes === stat.size && existing.mtimeMs === stat.mtimeMs) {
        repo.touch(existing.id, scanId);
        summary.unchanged++;
        continue;
      }

      const { record, tagError } = await readTrack(realPath, relPath, format, stat);
      if (tagError) summary.tagErrors++;
      repo.upsert(record, scanId);
      if (existing) summary.updated++;
      else summary.added++;
    }
  }

  await walk(jail.root, 0);
  summary.removed = repo.pruneNotSeenIn(scanId);
  repo.setLastScanAt(new Date().toISOString());
  return summary;
}
