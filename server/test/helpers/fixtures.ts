/**
 * Generates tiny, synthetic audio files for tests at runtime.
 *
 * WHY: real music must never be committed to a public repo (copyright, and
 * .gitignore blocks *.flac/*.mp3 anyway). These generators produce
 * structurally valid containers with known tags and deterministic bytes, so
 * Range-response bodies can be asserted exactly.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface FixtureTags {
  title?: string;
  artist?: string;
  album?: string;
  comment?: string;
  key?: string;
  bpm?: number;
}

function uint32BE(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}
function uint32LE(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
}

/**
 * Minimal FLAC: "fLaC" + STREAMINFO + VORBIS_COMMENT + PADDING.
 * No audio frames are needed for tag parsing; the padding block gives the
 * file a predictable size for Range tests.
 */
export function makeFlac(tags: FixtureTags, paddingBytes = 4096): Buffer {
  const sampleRate = 44_100;
  const channels = 2;
  const bitsPerSample = 16;
  const totalSamples = sampleRate * 3; // 3 seconds

  // STREAMINFO (34 bytes).
  const si = Buffer.alloc(34);
  si.writeUInt16BE(4096, 0); // min block size
  si.writeUInt16BE(4096, 2); // max block size
  // bytes 4-9: min/max frame size (0 = unknown)
  // 20 bits sample rate | 3 bits (channels-1) | 5 bits (bps-1) | 36 bits total samples
  const packed =
    (BigInt(sampleRate) << 44n) |
    (BigInt(channels - 1) << 41n) |
    (BigInt(bitsPerSample - 1) << 36n) |
    BigInt(totalSamples);
  si.writeBigUInt64BE(packed, 10);
  // bytes 18-33: MD5 (zeros = unknown)

  const comments: string[] = [];
  if (tags.title) comments.push(`TITLE=${tags.title}`);
  if (tags.artist) comments.push(`ARTIST=${tags.artist}`);
  if (tags.album) comments.push(`ALBUM=${tags.album}`);
  if (tags.comment) comments.push(`COMMENT=${tags.comment}`);
  if (tags.key) comments.push(`INITIALKEY=${tags.key}`);
  if (tags.bpm !== undefined) comments.push(`BPM=${tags.bpm}`);
  const vendor = Buffer.from('crate-stream-test', 'utf8');
  const vc = Buffer.concat([
    uint32LE(vendor.length),
    vendor,
    uint32LE(comments.length),
    ...comments.flatMap((c) => {
      const b = Buffer.from(c, 'utf8');
      return [uint32LE(b.length), b];
    }),
  ]);

  const blockHeader = (last: boolean, type: number, length: number) =>
    Buffer.from([(last ? 0x80 : 0) | type, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff]);

  // Deterministic, non-zero padding contents make byte-exact assertions meaningful.
  const padding = Buffer.alloc(paddingBytes);
  for (let i = 0; i < paddingBytes; i++) padding[i] = i % 251;

  return Buffer.concat([
    Buffer.from('fLaC', 'ascii'),
    blockHeader(false, 0, si.length),
    si,
    blockHeader(false, 4, vc.length),
    vc,
    blockHeader(true, 1, padding.length),
    padding,
  ]);
}

/** ID3v2.3 text frame. */
function id3TextFrame(id: string, text: string): Buffer {
  const body = Buffer.concat([Buffer.from([0x00]), Buffer.from(text, 'latin1')]);
  return Buffer.concat([Buffer.from(id, 'ascii'), uint32BE(body.length), Buffer.from([0, 0]), body]);
}

/** ID3v2.3 COMM frame: encoding, language, empty description, text. */
function id3CommentFrame(text: string): Buffer {
  const body = Buffer.concat([Buffer.from([0x00]), Buffer.from('eng', 'ascii'), Buffer.from([0x00]), Buffer.from(text, 'latin1')]);
  return Buffer.concat([Buffer.from('COMM', 'ascii'), uint32BE(body.length), Buffer.from([0, 0]), body]);
}

function syncsafe(n: number): Buffer {
  return Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);
}

/** Minimal MP3: ID3v2.3 tag followed by a few silent MPEG-1 Layer III frames (128 kbps, 44.1 kHz). */
export function makeMp3(tags: FixtureTags, frames = 10): Buffer {
  const frameList: Buffer[] = [];
  if (tags.title) frameList.push(id3TextFrame('TIT2', tags.title));
  if (tags.artist) frameList.push(id3TextFrame('TPE1', tags.artist));
  if (tags.album) frameList.push(id3TextFrame('TALB', tags.album));
  if (tags.key) frameList.push(id3TextFrame('TKEY', tags.key));
  if (tags.bpm !== undefined) frameList.push(id3TextFrame('TBPM', String(tags.bpm)));
  if (tags.comment) frameList.push(id3CommentFrame(tags.comment));
  const id3Body = Buffer.concat(frameList);
  const id3 = Buffer.concat([Buffer.from('ID3', 'ascii'), Buffer.from([3, 0, 0]), syncsafe(id3Body.length), id3Body]);

  // Frame length = 144 * bitrate / sampleRate = 144 * 128000 / 44100 = 417 bytes (no padding bit).
  const frameLength = 417;
  const mpegFrame = Buffer.alloc(frameLength);
  mpegFrame.set([0xff, 0xfb, 0x90, 0x00], 0);
  return Buffer.concat([id3, ...Array.from({ length: frames }, () => mpegFrame)]);
}

/** Creates a fresh temp dir for a test; caller removes it in afterAll. */
export function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `crate-stream-${prefix}-`));
}

export function writeFile(root: string, rel: string, data: Buffer | string): string {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, data);
  return abs;
}

/**
 * Creates a directory link. On Windows a "junction" needs no admin rights
 * (unlike symlinks), so tests can exercise link-escape attacks everywhere.
 * Returns false if the platform refuses, so tests can skip gracefully.
 */
export function tryLinkDir(target: string, linkPath: string): boolean {
  try {
    fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch {
    return false;
  }
}

export function tryLinkFile(target: string, linkPath: string): boolean {
  try {
    fs.symlinkSync(target, linkPath, 'file');
    return true;
  } catch {
    return false;
  }
}
