import type { PlayerControls, PlayerState } from '../lib/usePlayer';
import { displayArtist, displayTitle, formatBpm, formatLabel, formatTime } from '../lib/format';
import { nextRepeatMode, type RepeatMode } from '../lib/queue';

const REPEAT_LABEL: Record<RepeatMode, string> = { off: 'off', crate: 'crate', one: 'one track' };

interface Props {
  player: PlayerState & PlayerControls;
  onMatchKey(key: string): void;
}

export function PlayerBar({ player, onMatchKey }: Props) {
  const { track, isPlaying, isLoading, currentTime, duration, error, shuffle, repeat, canNext } = player;
  if (!track) return null;
  const dur = duration > 0 ? duration : (track.durationSec ?? 0);
  const remain = Math.max(0, dur - currentTime);

  return (
    <section className="player" aria-label="Player">
      <input
        className="scrub"
        type="range"
        min={0}
        max={dur || 1}
        step={0.1}
        value={Math.min(currentTime, dur || 1)}
        onChange={(e) => player.seek(Number(e.target.value))}
        aria-label="Seek"
        aria-valuetext={`${formatTime(currentTime)} of ${formatTime(dur)}`}
        disabled={!dur}
      />
      <div className="times" aria-hidden="true">
        <span>{formatTime(currentTime)}</span>
        <span className="remain">-{formatTime(remain)}</span>
      </div>

      <div className="np">
        <div className="np-text">
          <p className="np-title">{displayTitle(track)}</p>
          <p className="np-artist">{displayArtist(track)}</p>
        </div>
        <div className="np-tags">
          {track.camelotKey && (
            <button
              type="button"
              className="badge key key-exact tap"
              onClick={() => onMatchKey(track.camelotKey!)}
              aria-label={`Key ${track.camelotKey}. Show harmonic matches`}
            >
              {track.camelotKey}
            </button>
          )}
          <span className="badge energy">{track.energy ? `E${track.energy}` : 'E–'}</span>
          <span className="np-small">
            {formatBpm(track.bpm)} · {formatLabel(track)}
          </span>
        </div>
      </div>

      {error && (
        <p className="player-err" role="alert">
          {error}
        </p>
      )}

      <div className="controls">
        <button
          type="button"
          className={`ctl mode${shuffle ? ' on' : ''}`}
          onClick={player.toggleShuffle}
          aria-label="Shuffle"
          aria-pressed={shuffle}
          title={shuffle ? 'Shuffle on' : 'Shuffle off'}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M10.59 9.17 5.41 4 4 5.41l5.17 5.17zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04z" />
          </svg>
        </button>
        <button type="button" className="ctl" onClick={player.prev} aria-label="Previous track">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 5h2v14H6zM20 5v14L9 12z" />
          </svg>
        </button>
        <button
          type="button"
          className={`ctl play${isLoading ? ' loading' : ''}`}
          onClick={player.toggle}
          aria-label={isPlaying ? 'Pause' : 'Play'}
        >
          {isPlaying ? (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 5h4v14H6zM14 5h4v14h-4z" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7 4v16l13-8z" />
            </svg>
          )}
        </button>
        <button type="button" className="ctl" onClick={player.next} aria-label="Next track" disabled={!canNext}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M16 5h2v14h-2zM4 5v14l11-7z" />
          </svg>
        </button>
        <button
          type="button"
          className={`ctl mode${repeat !== 'off' ? ' on' : ''}`}
          onClick={player.cycleRepeat}
          aria-label={`Repeat: ${REPEAT_LABEL[repeat]}`}
          aria-pressed={repeat !== 'off'}
          title={`Repeat ${REPEAT_LABEL[repeat]} (tap for ${REPEAT_LABEL[nextRepeatMode(repeat)]})`}
          data-repeat={repeat}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M7 7h10v3l4-4-4-4v3H5v6h2zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2z" />
            {repeat === 'one' && <path className="repeat-one" d="M13 15V9h-1l-2 1v1h1.5v4z" />}
          </svg>
        </button>
      </div>
    </section>
  );
}
