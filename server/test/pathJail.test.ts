import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPathInside, PathJail, PathJailError, validateRelativePath } from '../src/security/pathJail.js';
import { makeTempDir, tryLinkDir, tryLinkFile, writeFile } from './helpers/fixtures.js';

function expectJailError(fn: () => unknown, code: PathJailError['code']): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(PathJailError);
    expect((err as PathJailError).code).toBe(code);
    return;
  }
  throw new Error(`Expected PathJailError(${code}) but nothing was thrown`);
}

describe('isPathInside (lexical containment)', () => {
  it('accepts nested POSIX paths and the root itself', () => {
    expect(isPathInside('/music', '/music/a/b.flac', path.posix)).toBe(true);
    expect(isPathInside('/music', '/music', path.posix)).toBe(true);
  });

  it('rejects parents and siblings, including the prefix trick', () => {
    expect(isPathInside('/music', '/etc/passwd', path.posix)).toBe(false);
    expect(isPathInside('/music', '/music/../etc/passwd', path.posix)).toBe(false);
    // "/music-evil" starts with "/music" as a string but is NOT inside it.
    expect(isPathInside('/music', '/music-evil/x.flac', path.posix)).toBe(false);
  });

  it('allows file names that merely start with ".."', () => {
    expect(isPathInside('/music', '/music/..hidden.flac', path.posix)).toBe(true);
  });

  it('handles Windows semantics: backslashes, case-insensitivity, other drives, UNC', () => {
    const w = path.win32;
    expect(isPathInside('C:\\Music', 'C:\\Music\\Album\\t.flac', w)).toBe(true);
    expect(isPathInside('C:\\Music', 'c:\\music\\album\\t.flac', w)).toBe(true);
    expect(isPathInside('C:\\Music', 'C:\\Music\\..\\Windows\\win.ini', w)).toBe(false);
    expect(isPathInside('C:\\Music', 'D:\\Music\\t.flac', w)).toBe(false);
    expect(isPathInside('C:\\Music', 'C:\\Music-evil\\t.flac', w)).toBe(false);
    // Prefix collision with no separator character: C:\Music2 is a sibling.
    expect(isPathInside('C:\\Music', 'C:\\Music2\\t.flac', w)).toBe(false);
    expect(isPathInside('C:\\Music', 'c:\\MUSIC2', w)).toBe(false);
    expect(isPathInside('/music', '/music2/t.flac', path.posix)).toBe(false);
    expect(isPathInside('C:\\Music', '\\\\server\\share\\t.flac', w)).toBe(false);
  });
});

describe('validateRelativePath (lexical pre-checks)', () => {
  const attacks: Array<[string, string]> = [
    ['parent traversal', '../secret.txt'],
    ['deep parent traversal', '../../../../etc/passwd'],
    ['traversal mid-path', 'Album/../../secret.txt'],
    ['Windows backslash traversal', '..\\..\\Windows\\win.ini'],
    ['mixed separators', 'Album\\..//..\\secret.txt'],
    ['POSIX absolute', '/etc/passwd'],
    ['Windows absolute (drive)', 'C:\\Windows\\win.ini'],
    ['Windows absolute (forward slashes)', 'C:/Windows/win.ini'],
    ['Windows drive-relative', 'C:secret.txt'],
    ['Windows root-relative', '\\Windows\\win.ini'],
    ['UNC share', '\\\\attacker\\share\\x.flac'],
    ['Win32 device namespace', '\\\\?\\C:\\Windows\\win.ini'],
    ['Win32 dot-space normalisation', 'Album/.. /secret.txt'],
    ['triple dot', '.../secret.txt'],
    ['null byte truncation', 'song.flac\0../../etc/passwd'],
    ['control character', 'song\u0007.flac'],
  ];

  it.each(attacks)('rejects %s', (_label, input) => {
    expectJailError(() => validateRelativePath(input, 'linux'), 'INVALID_PATH');
  });

  it('rejects NTFS alternate data streams on Windows only', () => {
    expectJailError(() => validateRelativePath('song.flac:hidden', 'win32'), 'INVALID_PATH');
    expect(validateRelativePath('Intro: Live.mp3', 'linux')).toBe('Intro: Live.mp3');
  });

  it('rejects non-strings, empty and overlong input', () => {
    expectJailError(() => validateRelativePath(undefined), 'INVALID_PATH');
    expectJailError(() => validateRelativePath(''), 'INVALID_PATH');
    expectJailError(() => validateRelativePath('a/'.repeat(3000)), 'INVALID_PATH');
  });

  it('accepts ordinary library paths', () => {
    for (const ok of ['Artist/Album/01 - Track.flac', 'Artist\\Album\\02.mp3', './x.flac', 'Björk/Homogenic/Jóga.flac']) {
      expect(validateRelativePath(ok, 'linux')).toBe(ok);
    }
  });
});

describe('PathJail (real filesystem)', () => {
  let base: string;
  let root: string;
  let outside: string;
  let jail: PathJail;

  beforeAll(() => {
    base = makeTempDir('jail');
    root = path.join(base, 'music');
    outside = path.join(base, 'outside');
    writeFile(root, 'Artist/Album/track.flac', 'audio');
    writeFile(outside, 'secret.txt', 'top secret');
    // Sibling whose name shares the root's prefix.
    writeFile(path.join(base, 'music-evil'), 'x.flac', 'evil');
    jail = new PathJail(root);
  });

  afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

  it('resolves a legitimate file to its canonical path inside the root', () => {
    const resolved = jail.resolve('Artist/Album/track.flac');
    expect(fs.readFileSync(resolved, 'utf8')).toBe('audio');
    expect(isPathInside(jail.root, resolved)).toBe(true);
  });

  it('accepts backslash separators for legitimate files on this platform', () => {
    if (process.platform !== 'win32') return; // On POSIX "\\" is a filename char.
    expect(fs.readFileSync(jail.resolve('Artist\\Album\\track.flac'), 'utf8')).toBe('audio');
  });

  it('blocks ../ escapes to real files', () => {
    expectJailError(() => jail.resolve('../outside/secret.txt'), 'INVALID_PATH');
    expectJailError(() => jail.resolve('..\\outside\\secret.txt'), 'INVALID_PATH');
  });

  it('blocks the sibling-prefix trick', () => {
    expectJailError(() => jail.resolve('../music-evil/x.flac'), 'INVALID_PATH');
    expectJailError(() => jail.assertInside(path.join(base, 'music-evil', 'x.flac')), 'OUTSIDE_ROOT');
    // "music2" shares the root's full name as a prefix (no "-" separator).
    writeFile(path.join(base, 'music2'), 'y.flac', 'evil');
    expectJailError(() => jail.assertInside(path.join(base, 'music2', 'y.flac')), 'OUTSIDE_ROOT');
  });

  it('never percent-decodes: encoded traversal is a literal (missing) file name, not a parent hop', () => {
    for (const encoded of ['..%2Foutside%2Fsecret.txt', '%2e%2e%2foutside%2fsecret.txt', '..%5Coutside%5Csecret.txt', '%252e%252e%252f']) {
      // Lexically fine (no real ".." segment), resolves INSIDE the root, and doesn't exist.
      expectJailError(() => jail.resolve(encoded), 'NOT_FOUND');
    }
  });

  it('blocks absolute paths, including the real absolute path of an outside file', () => {
    expectJailError(() => jail.resolve(path.join(outside, 'secret.txt')), 'INVALID_PATH');
  });

  it('reports NOT_FOUND for missing files inside the root', () => {
    expectJailError(() => jail.resolve('Artist/Album/missing.flac'), 'NOT_FOUND');
  });

  it('blocks directory symlink/junction escapes', () => {
    const link = path.join(root, 'escape-dir');
    if (!tryLinkDir(outside, link)) return; // platform refused to create links
    expectJailError(() => jail.resolve('escape-dir/secret.txt'), 'OUTSIDE_ROOT');
  });

  it('blocks file symlink escapes (where the OS allows creating them)', () => {
    const link = path.join(root, 'escape.flac');
    if (!tryLinkFile(path.join(outside, 'secret.txt'), link)) return; // Windows w/o Developer Mode
    expectJailError(() => jail.resolve('escape.flac'), 'OUTSIDE_ROOT');
  });

  it('allows symlinks that stay inside the root', () => {
    const link = path.join(root, 'alias');
    if (!tryLinkDir(path.join(root, 'Artist'), link)) return;
    expect(fs.readFileSync(jail.resolve('alias/Album/track.flac'), 'utf8')).toBe('audio');
  });

  it('toRelative produces portable forward-slash paths and refuses outsiders', () => {
    expect(jail.toRelative(path.join(jail.root, 'Artist', 'Album', 'track.flac'))).toBe('Artist/Album/track.flac');
    expectJailError(() => jail.toRelative(path.join(outside, 'secret.txt')), 'OUTSIDE_ROOT');
  });
});
