import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import type { Track } from '@crate-stream/shared';
import { ApiRequestError, fetchAllTracks, mintStreamTicket } from '../lib/api';
import { DEMO_TRACKS, demoTrackSrc } from '../lib/demo';
import { DEFAULT_FILTERS, filterTracks, type CrateFilters } from '../lib/filter';
import type { Connection } from '../lib/storage';
import { usePlayer, type SourceResolver } from '../lib/usePlayer';
import { Brand } from './Brand';
import { Filters } from './Filters';
import { PlayerBar } from './PlayerBar';
import { TrackList } from './TrackList';

export type Session = { kind: 'live'; conn: Connection } | { kind: 'demo' };

interface Props {
  session: Session;
  /** Leave this screen; `reason` is shown on the Connect screen. */
  onExit(reason?: string): void;
}

type LoadState = { kind: 'loading' } | { kind: 'ready'; tracks: readonly Track[] } | { kind: 'error'; message: string };

export function CrateScreen({ session, onExit }: Props) {
  const [load, setLoad] = useState<LoadState>(() =>
    session.kind === 'demo' ? { kind: 'ready', tracks: DEMO_TRACKS } : { kind: 'loading' },
  );
  const [reloadKey, setReloadKey] = useState(0);
  const [filters, setFilters] = useState<CrateFilters>(DEFAULT_FILTERS);
  const deferred = useDeferredValue(filters);

  useEffect(() => {
    if (session.kind !== 'live') return;
    const ctrl = new AbortController();
    setLoad({ kind: 'loading' });
    fetchAllTracks(session.conn, ctrl.signal)
      .then((tracks) => setLoad({ kind: 'ready', tracks }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        if (err instanceof ApiRequestError && err.status === 401) return onExit('Your token was rejected. Reconnect with a valid one.');
        setLoad({ kind: 'error', message: err instanceof Error ? err.message : 'Could not load your crate.' });
      });
    return () => ctrl.abort();
  }, [session, reloadKey, onExit]);

  const resolve = useCallback<SourceResolver>(
    async (track) => {
      if (session.kind === 'demo') return { src: await demoTrackSrc(track), expiresAtMs: null };
      try {
        const t = await mintStreamTicket(session.conn, track.id);
        return { src: t.src, expiresAtMs: t.expiresAtMs };
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 401) onExit('Your token was rejected. Reconnect with a valid one.');
        throw err;
      }
    },
    [session, onExit],
  );
  const player = usePlayer(resolve);

  const all = load.kind === 'ready' ? load.tracks : [];
  const visible = useMemo(() => filterTracks(all, deferred), [all, deferred]);
  const onPick = useCallback((t: Track) => player.playTrack(t, visible), [player.playTrack, visible]);
  // Filters changed mid-playback: Next/Previous/Shuffle only ever draw from
  // what's on screen now. The playing track carries on uninterrupted.
  const { syncQueue } = player;
  useEffect(() => syncQueue(visible), [syncQueue, visible]);

  const host = session.kind === 'live' ? new URL(session.conn.serverUrl).host : null;

  return (
    <div className={`app${player.track ? ' has-player' : ''}`}>
      <header className="topbar">
        <Brand />
        <div className="topbar-right">
          <span className={`chip${session.kind === 'demo' ? ' chip-demo' : ''}`} title={host ?? 'Demo crate'}>
            {session.kind === 'demo' ? 'DEMO' : host}
          </span>
          <button
            type="button"
            className="btn ghost small"
            onClick={() => {
              player.stop();
              onExit(session.kind === 'live' ? 'Disconnected. Your token was removed from this device.' : undefined);
            }}
          >
            {session.kind === 'demo' ? 'Exit demo' : 'Disconnect'}
          </button>
        </div>
      </header>

      <main className="crate">
        <Filters value={filters} onChange={setFilters} shown={visible.length} total={all.length} />
        {load.kind === 'loading' && <p className="empty">Loading your crate…</p>}
        {load.kind === 'error' && (
          <div className="empty" role="alert">
            <p>{load.message}</p>
            <button type="button" className="btn cyan" onClick={() => setReloadKey((k) => k + 1)}>
              Retry
            </button>
          </div>
        )}
        {load.kind === 'ready' && (
          <TrackList
            tracks={visible}
            selectedKey={deferred.camelotKey}
            activeId={player.track?.id ?? null}
            isPlaying={player.isPlaying}
            onPick={onPick}
          />
        )}
      </main>

      <PlayerBar player={player} onMatchKey={(k) => setFilters((f) => ({ ...f, camelotKey: k, harmonic: true }))} />
    </div>
  );
}
