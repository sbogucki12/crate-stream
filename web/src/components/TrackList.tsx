import { memo } from 'react';
import type { Track } from '@crate-stream/shared';
import { keyMatch } from '../lib/filter';
import { displayArtist, displayTitle, formatBpm, formatLabel } from '../lib/format';

interface Props {
  tracks: readonly Track[];
  selectedKey: string;
  activeId: string | null;
  isPlaying: boolean;
  onPick(track: Track): void;
}

export const TrackList = memo(function TrackList({ tracks, selectedKey, activeId, isPlaying, onPick }: Props) {
  if (tracks.length === 0) return <p className="empty">No tracks match these filters.</p>;
  return (
    <ul className="tracks">
      {tracks.map((t) => {
        const active = t.id === activeId;
        const match = keyMatch(t.camelotKey, selectedKey);
        return (
          <li key={t.id}>
            <button
              type="button"
              className={`track${active ? ' active' : ''}`}
              aria-current={active ? 'true' : undefined}
              aria-label={`${displayTitle(t)} by ${displayArtist(t)}${active && isPlaying ? ', now playing' : ''}`}
              onClick={() => onPick(t)}
            >
              <span className="track-main">
                <span className="track-title">{displayTitle(t)}</span>
                <span className="track-artist">{displayArtist(t)}</span>
              </span>
              <span className="track-meta" aria-hidden="true">
                <span className="bpm">{formatBpm(t.bpm)}</span>
                <span className={`badge key key-${match}`}>{t.camelotKey ?? '—'}</span>
                <span className="badge energy">{t.energy ? `E${t.energy}` : 'E–'}</span>
                <span className={`badge fmt fmt-${t.format}`}>{formatLabel(t)}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
});
