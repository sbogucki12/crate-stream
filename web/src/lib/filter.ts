import { getCompatibleCamelotKeys } from '@crate-stream/shared';
import type { Track } from '@crate-stream/shared';

export type FormatFilter = 'all' | 'flac' | 'mp3';

export interface CrateFilters {
  search: string;
  /** Selected Camelot key, or '' for any. */
  camelotKey: string;
  /** Include ±1 and relative major/minor of `camelotKey`. */
  harmonic: boolean;
  /** 1 = no filter. */
  minEnergy: number;
  format: FormatFilter;
}

export const DEFAULT_FILTERS: CrateFilters = { search: '', camelotKey: '', harmonic: false, minEnergy: 1, format: 'all' };

/** How a track's key relates to the selected key; drives badge colour. */
export type KeyMatch = 'exact' | 'compatible' | 'none';

export function keyMatch(trackKey: string | null, selected: string): KeyMatch {
  if (!selected || !trackKey) return 'none';
  const compat = getCompatibleCamelotKeys(selected);
  const k = trackKey.toUpperCase();
  if (k === compat[0]) return 'exact';
  return compat.includes(k) ? 'compatible' : 'none';
}

export function filterTracks(tracks: readonly Track[], f: CrateFilters): Track[] {
  const terms = f.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const keys = f.camelotKey ? new Set(f.harmonic ? getCompatibleCamelotKeys(f.camelotKey) : [f.camelotKey.toUpperCase()]) : null;

  return tracks.filter((t) => {
    if (f.format !== 'all' && t.format !== f.format) return false;
    if (f.minEnergy > 1 && (t.energy ?? 0) < f.minEnergy) return false;
    if (keys && !(t.camelotKey && keys.has(t.camelotKey.toUpperCase()))) return false;
    if (terms.length) {
      const hay = `${t.title ?? ''} ${t.artist ?? ''}`.toLowerCase();
      if (!terms.every((term) => hay.includes(term))) return false;
    }
    return true;
  });
}
