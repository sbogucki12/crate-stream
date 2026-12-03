import type { Track } from '@crate-stream/shared';

/** "FLAC", "320", "256", or "MP3" when the bitrate is unknown. */
export function formatLabel(t: Pick<Track, 'format' | 'bitrate'>): string {
  if (t.format === 'flac') return 'FLAC';
  if (!t.bitrate) return 'MP3';
  const kbps = Math.round(t.bitrate / 1000);
  return kbps >= 315 ? '320' : String(kbps);
}

/** m:ss, or h:mm:ss for long sets. Non-finite → "--:--". */
export function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '--:--';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export function formatBpm(bpm: number | null): string {
  return bpm ? String(Math.round(bpm)) : '—';
}

export function displayTitle(t: Pick<Track, 'title'>): string {
  return t.title?.trim() || 'Untitled';
}

export function displayArtist(t: Pick<Track, 'artist'>): string {
  return t.artist?.trim() || 'Unknown artist';
}
