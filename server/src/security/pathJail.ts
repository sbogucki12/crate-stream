/**
 * Filesystem jail: the single choke point between "a path we got from
 * somewhere" and "a file we will open".
 *
 * WHY THIS EXISTS: A streaming server is, at heart, a file server. The classic
 * failure mode is path traversal — a crafted path like `../../etc/passwd`,
 * `..\..\Windows\win.ini`, `C:\secrets.txt`, or a symlink inside the library
 * that points outside it — turning the server into a read-anything oracle.
 * Every path the server opens MUST go through `PathJail.resolve()` (for
 * library-relative paths) or `PathJail.assertInside()` (for absolute paths
 * discovered while walking the tree).
 *
 * Defense in depth, in order:
 *   1. Lexical validation of the relative path (cheap, platform-aware):
 *      null bytes, absolute paths, drive letters, UNC prefixes, `..`
 *      segments, Windows dot/space-only segments, and NTFS alternate data
 *      streams are rejected outright — we never try to "clean" them.
 *   2. `path.resolve` + containment check against the *real* root.
 *   3. `fs.realpathSync.native` on the candidate, then a second containment
 *      check — this is what catches symlink / junction escapes, since a link
 *      can look perfectly innocent lexically.
 *
 * Residual risk (documented in ARCHITECTURE.md): a TOCTOU race where someone
 * with write access to MUSIC_ROOT swaps a file for a symlink between our
 * check and the open. Mitigation is operational — MUSIC_ROOT should not be
 * writable by untrusted users.
 */
import fs from 'node:fs';
import path from 'node:path';

export type PathJailErrorCode = 'INVALID_PATH' | 'OUTSIDE_ROOT' | 'NOT_FOUND';

export class PathJailError extends Error {
  override name = 'PathJailError';
  constructor(
    public readonly code: PathJailErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** Upper bound on relative-path length; real library paths are far shorter. */
const MAX_RELATIVE_PATH_LENGTH = 4096;

/**
 * Pure containment check: is `candidate` equal to or nested under `root`?
 *
 * Uses `path.relative` rather than a string `startsWith`, because the naive
 * prefix check is itself a classic bug: `/music-evil/x` starts with `/music`.
 * `pathImpl` is injectable so Windows semantics (case-insensitivity, drive
 * letters) can be unit-tested on any OS via `path.win32`.
 */
export function isPathInside(root: string, candidate: string, pathImpl: typeof path.posix = path): boolean {
  const rel = pathImpl.relative(root, candidate);
  if (rel === '') return true;
  // On Windows, a different drive yields an absolute `rel` (e.g. "D:\\x").
  if (pathImpl.isAbsolute(rel)) return false;
  const firstSegment = rel.split(pathImpl.sep)[0];
  return firstSegment !== '..';
}

/**
 * Lexically validates a library-relative path *before* it touches the
 * filesystem. Throws `PathJailError('INVALID_PATH')` on anything suspicious.
 *
 * Both `/` and `\` are treated as separators on every platform: a path stored
 * on one OS may be served on another, and treating `\` as an ordinary
 * character on POSIX would let `..\..\x` slip past a POSIX-only check only to
 * become dangerous if the DB is later moved to a Windows host.
 */
export function validateRelativePath(rel: unknown, platform: NodeJS.Platform = process.platform): string {
  if (typeof rel !== 'string' || rel.length === 0) {
    throw new PathJailError('INVALID_PATH', 'Path must be a non-empty string');
  }
  if (rel.length > MAX_RELATIVE_PATH_LENGTH) {
    throw new PathJailError('INVALID_PATH', 'Path too long');
  }
  // Null bytes truncate paths in C-level APIs ("song.flac\0../../x").
  if (rel.includes('\0')) {
    throw new PathJailError('INVALID_PATH', 'Path contains a null byte');
  }
  // Other control characters have no business in a library path.
  // eslint-disable-next-line no-control-regex
  if (/[\u0001-\u001f\u007f]/.test(rel)) {
    throw new PathJailError('INVALID_PATH', 'Path contains control characters');
  }
  // Absolute in *either* flavour: "/etc", "\\Windows", "C:\\x", "\\\\server\\share", "\\\\?\\C:\\x".
  if (path.posix.isAbsolute(rel) || path.win32.isAbsolute(rel)) {
    throw new PathJailError('INVALID_PATH', 'Absolute paths are not allowed');
  }
  // Drive-relative paths like "C:secret.txt" are not "absolute" per Node, but
  // on Windows they resolve against that drive's CWD — outside the jail.
  if (/^[a-zA-Z]:/.test(rel)) {
    throw new PathJailError('INVALID_PATH', 'Drive-letter paths are not allowed');
  }

  const segments = rel.split(/[\\/]+/);
  for (const segment of segments) {
    if (segment === '..') {
      throw new PathJailError('INVALID_PATH', 'Parent-directory segments are not allowed');
    }
    // Win32 strips trailing dots and spaces from path components, so "... "
    // or ".. " can be normalised by the OS into "..". Reject any segment that
    // is only dots/spaces (other than the harmless single ".").
    if (segment !== '.' && segment !== '' && /^[. ]+$/.test(segment)) {
      throw new PathJailError('INVALID_PATH', 'Dot/space-only path segments are not allowed');
    }
    // NTFS alternate data streams ("song.flac:hidden") — colons are legal in
    // POSIX filenames (e.g. "Intro: Live.mp3"), so only reject on Windows.
    if (platform === 'win32' && segment.includes(':')) {
      throw new PathJailError('INVALID_PATH', 'Colons are not allowed in Windows paths');
    }
  }
  return rel;
}

export class PathJail {
  /** Canonical (symlink-free) absolute path of the library root. */
  readonly root: string;

  constructor(musicRoot: string) {
    // Resolve the root itself through realpath, so a MUSIC_ROOT that is a
    // symlink is compared using its true location — otherwise every
    // legitimate file would look like an "escape".
    this.root = fs.realpathSync.native(path.resolve(musicRoot));
  }

  /**
   * Maps a library-relative path to a canonical absolute path that is
   * guaranteed (at check time) to exist and live inside the root.
   */
  resolve(relativePath: string): string {
    const rel = validateRelativePath(relativePath);
    const candidate = path.resolve(this.root, rel);
    if (!isPathInside(this.root, candidate)) {
      throw new PathJailError('OUTSIDE_ROOT', 'Path escapes the library root');
    }
    return this.assertInside(candidate);
  }

  /**
   * Canonicalises an absolute path (following symlinks) and verifies the
   * result is inside the root. Used by the scanner for paths found on disk.
   */
  assertInside(absolutePath: string): string {
    let real: string;
    try {
      real = fs.realpathSync.native(absolutePath);
    } catch {
      throw new PathJailError('NOT_FOUND', 'File not found');
    }
    if (!isPathInside(this.root, real)) {
      throw new PathJailError('OUTSIDE_ROOT', 'Path escapes the library root');
    }
    return real;
  }

  /**
   * Converts an absolute in-root path into the portable library-relative form
   * we store in the DB (always `/`-separated, never absolute).
   */
  toRelative(absolutePath: string): string {
    const rel = path.relative(this.root, absolutePath);
    if (!isPathInside(this.root, absolutePath) || rel === '') {
      throw new PathJailError('OUTSIDE_ROOT', 'Path escapes the library root');
    }
    return rel.split(path.sep).join('/');
  }
}
