/**
 * Read-only smoke-test report: `npm run scan:report`.
 *
 * Scans MUSIC_ROOT into an IN-MEMORY database (nothing is written to disk —
 * not the audio, not even the index) and prints a summary of how well tags
 * were parsed, plus a few sample tracks so the owner can eyeball their real
 * Mixed In Key data. Output goes to the terminal only; it is never written to
 * a file, so real track names cannot end up in the repo.
 */
import { ConfigError, loadConfig, loadDotEnv } from '../config.js';
import { openDatabase, TrackRepository, type TrackRecord } from '../db.js';
import { scanLibrary } from '../scanner.js';
import { PathJail } from '../security/pathJail.js';

const SAMPLE_SIZE = 5;

function pct(n: number, total: number): string {
  return total === 0 ? '—' : `${((n / total) * 100).toFixed(1)}%`;
}

try {
  loadDotEnv();
  const config = loadConfig();
  const db = openDatabase(':memory:');
  const repo = new TrackRepository(db);

  const started = Date.now();
  const summary = await scanLibrary(new PathJail(config.musicRoot), repo, { warn: (m) => console.warn(`  ! ${m}`) });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);

  const all: TrackRecord[] = repo.list({ limit: Number.MAX_SAFE_INTEGER, offset: 0 }).tracks;
  const total = all.length;
  const count = (pred: (t: TrackRecord) => boolean) => all.filter(pred).length;
  const flac = count((t) => t.format === 'flac');
  const mp3 = count((t) => t.format === 'mp3');
  const mp3At320 = count((t) => t.format === 'mp3' && t.bitrate !== null && t.bitrate >= 319_000);

  console.log(`\nRead-only scan finished in ${seconds}s (in-memory index; nothing written to disk)\n`);
  console.table({
    'Files scanned': { count: total, share: '' },
    '  FLAC': { count: flac, share: pct(flac, total) },
    '  MP3': { count: mp3, share: pct(mp3, total) },
    '    MP3 @ 320 kbps': { count: mp3At320, share: pct(mp3At320, mp3) },
    'camelotKey parsed': { count: count((t) => t.camelotKey !== null), share: pct(count((t) => t.camelotKey !== null), total) },
    'energy parsed': { count: count((t) => t.energy !== null), share: pct(count((t) => t.energy !== null), total) },
    'bpm parsed': { count: count((t) => t.bpm !== null), share: pct(count((t) => t.bpm !== null), total) },
    'Tag parse errors': { count: summary.tagErrors, share: pct(summary.tagErrors, total) },
    'Skipped (jail/unreadable)': { count: summary.skipped, share: '' },
  });

  // Prefer tracks that carry MIK data, spread across the library.
  const withMik = all.filter((t) => t.camelotKey !== null || t.energy !== null);
  const pool = withMik.length >= SAMPLE_SIZE ? withMik : all;
  const step = Math.max(1, Math.floor(pool.length / SAMPLE_SIZE));
  const samples = pool.filter((_, i) => i % step === 0).slice(0, SAMPLE_SIZE);

  console.log(`\n${samples.length} sample tracks:`);
  console.table(
    samples.map((t) => ({
      artist: t.artist ?? '—',
      title: t.title ?? '—',
      format: t.format,
      kbps: t.bitrate ? Math.round(t.bitrate / 1000) : '—',
      bpm: t.bpm ?? '—',
      key: t.camelotKey ?? '—',
      energy: t.energy ?? '—',
    })),
  );
  db.close();
} catch (err) {
  if (err instanceof ConfigError) console.error(`Configuration error: ${err.message}`);
  else console.error(err);
  process.exit(1);
}
