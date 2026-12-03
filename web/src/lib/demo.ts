/**
 * "Try Demo Crate": eight synthetic tracks so anyone (GitHub / Netlify
 * visitors) can explore the UI, filters, and player with no server.
 *
 * Nothing here is real: titles are generic, there are no filenames, and the
 * audio is a short chord + kick loop rendered on-device with the Web Audio
 * API (OfflineAudioContext) in the track's own key and tempo, then wrapped as
 * a WAV blob: URL. No network requests, no media files in the repo.
 */
import type { Track } from '@crate-stream/shared';
import { parseCamelotKey } from '@crate-stream/shared';

export const DEMO_DURATION_SEC = 24;

interface DemoSpec {
  key: string;
  bpm: number;
  energy: number;
  format: 'flac' | 'mp3';
}

const SPECS: readonly DemoSpec[] = [
  { key: '8A', bpm: 124, energy: 6, format: 'flac' },
  { key: '9A', bpm: 126, energy: 7, format: 'mp3' },
  { key: '7A', bpm: 122, energy: 5, format: 'mp3' },
  { key: '8B', bpm: 125, energy: 8, format: 'flac' },
  { key: '3A', bpm: 128, energy: 9, format: 'mp3' },
  { key: '12B', bpm: 118, energy: 4, format: 'mp3' },
  { key: '1A', bpm: 132, energy: 8, format: 'flac' },
  { key: '5B', bpm: 120, energy: 3, format: 'mp3' },
];

/** Stable, obviously-synthetic UUIDs (namespace "dem0"). */
const demoId = (i: number) => `de300000-0000-8000-8000-${String(i + 1).padStart(12, '0')}`;

export const DEMO_TRACKS: readonly Track[] = SPECS.map((s, i) => ({
  id: demoId(i),
  title: `Synthetic Tone ${String(i + 1).padStart(2, '0')}`,
  artist: 'Demo Generator',
  album: 'crate-stream demo',
  durationSec: DEMO_DURATION_SEC,
  format: s.format,
  bitrate: s.format === 'flac' ? 1_000_000 : 320_000,
  bpm: s.bpm,
  camelotKey: s.key,
  energy: s.energy,
  sizeBytes: 0,
}));

export function isDemoTrack(id: string): boolean {
  return id.startsWith('de300000-');
}

/**
 * Root pitch class (semitones above C) of each Camelot number. A ring =
 * minor, B ring = major (e.g. 8A = A minor, 8B = C major).
 */
const MINOR_ROOT = [8, 3, 10, 5, 0, 7, 2, 9, 4, 11, 6, 1]; // 1A..12A: Ab Eb Bb F C G D A E B F# Db
const MAJOR_ROOT = [11, 6, 1, 8, 3, 10, 5, 0, 7, 2, 9, 4]; // 1B..12B: B F# Db Ab Eb Bb F C G D A E

function chordFrequencies(camelot: string): number[] {
  const parsed = parseCamelotKey(camelot);
  const minor = parsed?.letter !== 'B';
  const root = (minor ? MINOR_ROOT : MAJOR_ROOT)[(parsed?.num ?? 8) - 1] ?? 9;
  const midiRoot = 48 + root; // octave 3
  const third = minor ? 3 : 4;
  return [midiRoot, midiRoot + third, midiRoot + 7, midiRoot + 12].map((m) => 440 * 2 ** ((m - 69) / 12));
}

const SAMPLE_RATE = 22_050;

async function renderTone(track: Track): Promise<AudioBuffer> {
  const length = SAMPLE_RATE * DEMO_DURATION_SEC;
  const ctx = new OfflineAudioContext(1, length, SAMPLE_RATE);
  const master = ctx.createGain();
  master.gain.value = 0.5;
  master.connect(ctx.destination);

  // Pad: the key's triad + octave, gently faded in and out.
  const pad = ctx.createGain();
  pad.gain.setValueAtTime(0, 0);
  pad.gain.linearRampToValueAtTime(0.12, 1.5);
  pad.gain.setValueAtTime(0.12, DEMO_DURATION_SEC - 2);
  pad.gain.linearRampToValueAtTime(0, DEMO_DURATION_SEC);
  pad.connect(master);
  for (const f of chordFrequencies(track.camelotKey ?? '8A')) {
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = f;
    osc.connect(pad);
    osc.start(0);
    osc.stop(DEMO_DURATION_SEC);
  }

  // Four-on-the-floor kick at the track's BPM; louder with higher energy.
  const beat = 60 / (track.bpm ?? 124);
  const kickLevel = 0.25 + (track.energy ?? 5) * 0.05;
  for (let t = 0.5; t < DEMO_DURATION_SEC - 0.5; t += beat) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.frequency.setValueAtTime(140, t);
    osc.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    g.gain.setValueAtTime(kickLevel, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    osc.connect(g).connect(master);
    osc.start(t);
    osc.stop(t + 0.26);
  }
  return ctx.startRendering();
}

/** 16-bit PCM mono WAV. */
function encodeWav(buffer: AudioBuffer): Blob {
  const samples = buffer.getChannelData(0);
  const data = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const ascii = (o: number, s: string) => [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)));
  ascii(0, 'RIFF');
  data.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true); // PCM
  data.setUint16(22, 1, true); // mono
  data.setUint32(24, buffer.sampleRate, true);
  data.setUint32(28, buffer.sampleRate * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  ascii(36, 'data');
  data.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    data.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([data.buffer], { type: 'audio/wav' });
}

const cache = new Map<string, Promise<string>>();

/** blob: URL for a demo track's synthesised audio (rendered once, then cached). */
export function demoTrackSrc(track: Track): Promise<string> {
  let p = cache.get(track.id);
  if (!p) {
    p = renderTone(track).then((buf) => URL.createObjectURL(encodeWav(buf)));
    p.catch(() => cache.delete(track.id));
    cache.set(track.id, p);
  }
  return p;
}
