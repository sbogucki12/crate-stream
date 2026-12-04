/**
 * Audio engine: one <audio> element, a play queue, signed-ticket lifecycle,
 * and Media Session (lock screen / Bluetooth / Wear OS controls).
 *
 * TICKETS: the server returns a short-lived signed URL per track. The browser
 * re-requests byte ranges on its own while seeking, so a ticket can lapse
 * mid-listen. We handle that quietly:
 *   - before resuming or seeking, if the ticket is (nearly) expired, mint a
 *     fresh one, swap `src`, and restore the position;
 *   - on a media `error` (e.g. a 401 on a seek's Range request), do the same,
 *     at most twice in a row, then surface the error.
 *
 * QUEUE (M3A): navigation (Shuffle, Repeat, filter changes) is decided by the
 * pure state machine in `queue.ts`; this hook only carries out its actions.
 * Repeat One replays through the same seek path, so an expired ticket is
 * re-minted exactly as for a manual seek.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Track } from '@crate-stream/shared';
import { displayArtist, displayTitle, formatBpm, formatLabel } from './format';
import { mediaSessionHandlers } from './mediaSession';
import * as Q from './queue';
import { loadPlaybackPrefs, savePlaybackPrefs } from './storage';

export interface ResolvedSource {
  src: string;
  /** null = never expires (demo blob: URLs). */
  expiresAtMs: number | null;
}

export type SourceResolver = (track: Track) => Promise<ResolvedSource>;

/** Refresh when less than this much ticket lifetime is left. */
const EXPIRY_MARGIN_MS = 30_000;
const MAX_SILENT_RETRIES = 2;

export interface PlayerState {
  track: Track | null;
  queue: readonly Track[];
  index: number;
  isPlaying: boolean;
  isLoading: boolean;
  currentTime: number;
  duration: number;
  error: string | null;
  shuffle: boolean;
  repeat: Q.RepeatMode;
  /** Next has somewhere to go (end of queue with Repeat off → false). */
  canNext: boolean;
}

export interface PlayerControls {
  playTrack(track: Track, queue: readonly Track[]): void;
  toggle(): void;
  play(): void;
  pause(): void;
  next(): void;
  prev(): void;
  seek(sec: number): void;
  stop(): void;
  toggleShuffle(): void;
  cycleRepeat(): void;
  /** The filtered list changed: rebuild the queue without interrupting playback. */
  syncQueue(source: readonly Track[]): void;
}

export interface PlayerOptions {
  /** Injectable for tests; defaults to Math.random. */
  rng?: Q.Rng;
}

export function usePlayer(resolve: SourceResolver, { rng = Math.random }: PlayerOptions = {}): PlayerState & PlayerControls {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  if (!audioRef.current && typeof Audio !== 'undefined') {
    audioRef.current = new Audio();
    audioRef.current.preload = 'auto';
  }

  const [q, setQ] = useState<Q.QueueState<Track>>(() => {
    const prefs = loadPlaybackPrefs();
    return Q.emptyQueue<Track>(prefs.shuffle, prefs.repeat);
  });
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);

  // Refs mirror state for event handlers registered once.
  const qRef = useRef(q);
  qRef.current = q;
  const commit = useCallback((next: Q.QueueState<Track>) => {
    if (next === qRef.current) return;
    qRef.current = next;
    setQ(next);
  }, []);
  const rngRef = useRef(rng);
  rngRef.current = rng;
  const resolveRef = useRef(resolve);
  resolveRef.current = resolve;

  const expiresAtRef = useRef<number | null>(null);
  /** Last known good position: survives an errored element resetting to 0. */
  const lastPosRef = useRef(0);
  /** What the user asked for, independent of transient element state. */
  const wantPlayingRef = useRef(false);
  const retriesRef = useRef(0);
  const loadSeqRef = useRef(0);
  const loadingRef = useRef(false);
  /**
   * True while a source is being resolved (ticket minting / demo render): the
   * element still holds the previous src, so its currentTime is stale.
   */
  const srcPendingRef = useRef(false);
  loadingRef.current = isLoading;

  const track = q.current;
  const { shuffle, repeat } = q;

  const load = useCallback(async (t: Track, startAt: number, autoplay: boolean) => {
    const audio = audioRef.current;
    if (!audio) return;
    const seq = ++loadSeqRef.current;
    srcPendingRef.current = true;
    wantPlayingRef.current = autoplay;
    setIsLoading(true);
    setError(null);
    try {
      const { src, expiresAtMs } = await resolveRef.current(t);
      if (seq !== loadSeqRef.current) return; // superseded by a newer load
      expiresAtRef.current = expiresAtMs;
      lastPosRef.current = startAt;
      audio.src = src;
      srcPendingRef.current = false;
      if (startAt > 0) {
        // Seeking before metadata is unreliable across browsers: wait for it.
        audio.addEventListener(
          'loadedmetadata',
          () => {
            if (seq === loadSeqRef.current) audio.currentTime = Math.min(startAt, audio.duration || startAt);
          },
          { once: true },
        );
      }
      // Re-check intent: the user may have hit pause while the ticket was minting.
      if (autoplay && wantPlayingRef.current) await audio.play();
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      // AbortError = a newer src replaced this one before play() settled.
      if (err instanceof DOMException && err.name === 'AbortError') return;
      wantPlayingRef.current = false;
      setError(err instanceof Error && err.message ? err.message : 'Could not start playback');
    } finally {
      if (seq === loadSeqRef.current) {
        srcPendingRef.current = false;
        setIsLoading(false);
      }
    }
  }, []);

  const ticketExpiring = () => expiresAtRef.current !== null && expiresAtRef.current - Date.now() < EXPIRY_MARGIN_MS;

  /** Mint a fresh ticket for the current track and carry on where we were. */
  const refresh = useCallback(
    (startAt: number, autoplay: boolean) => {
      const t = qRef.current.current;
      if (t) void load(t, startAt, autoplay);
    },
    [load],
  );

  const startNew = useCallback(
    (t: Track) => {
      lastPosRef.current = 0;
      setCurrentTime(0);
      setDuration(t.durationSec ?? 0);
      retriesRef.current = 0;
      void load(t, 0, true);
    },
    [load],
  );

  /** Replay the loaded track from 0:00 (Repeat One, Previous after 3 s). */
  const replay = (autoplay: boolean) => {
    const audio = audioRef.current;
    if (!audio || !qRef.current.current) return;
    lastPosRef.current = 0;
    setCurrentTime(0);
    // Same rule as a seek: a near-expired ticket would 401 on the new Range request.
    if (ticketExpiring() || !audio.getAttribute('src')) return refresh(0, autoplay);
    audio.currentTime = 0;
    if (autoplay) {
      wantPlayingRef.current = true;
      audio.play().catch(() => refresh(0, true));
    }
  };

  const syncQueue = useCallback(
    (source: readonly Track[]) => commit(Q.setSource(qRef.current, source, rngRef.current)),
    [commit],
  );

  /** Carry out what the queue decided. */
  const apply = (step: Q.Step<Track>, autoplayRestart: boolean) => {
    commit(step.state);
    const a = step.action;
    if (a.kind === 'play') startNew(a.track);
    else if (a.kind === 'restart') replay(autoplayRestart);
    else if (a.kind === 'stop') wantPlayingRef.current = false;
  };

  const controls: PlayerControls = {
    playTrack: (t, list) => apply(Q.startTrack(qRef.current, t, list, rngRef.current), true),
    play: () => {
      const audio = audioRef.current;
      if (!audio || !qRef.current.current) return;
      if (ticketExpiring() || !audio.src) return refresh(audio.currentTime || lastPosRef.current, true);
      wantPlayingRef.current = true;
      audio.play().catch(() => refresh(lastPosRef.current, true));
    },
    pause: () => {
      wantPlayingRef.current = false;
      audioRef.current?.pause();
    },
    toggle: () => {
      const audio = audioRef.current;
      if (!audio) return;
      // Playing, or about to (ticket minting / buffering at the user's request): pause.
      if (!audio.paused || (wantPlayingRef.current && loadingRef.current)) controls.pause();
      else controls.play();
    },
    next: () => apply(Q.next(qRef.current, rngRef.current, 'manual'), true),
    prev: () => {
      // Mid-load, the element's time belongs to the previous track.
      const elapsed = srcPendingRef.current ? lastPosRef.current : (audioRef.current?.currentTime ?? 0);
      apply(Q.prev(qRef.current, elapsed), wantPlayingRef.current);
    },
    seek: (sec) => {
      const audio = audioRef.current;
      if (!audio || !qRef.current.current) return;
      const target = Math.max(0, Number.isFinite(audio.duration) ? Math.min(sec, audio.duration) : sec);
      lastPosRef.current = target;
      setCurrentTime(target);
      // A seek issues a new Range request: make sure the ticket will be accepted.
      if (ticketExpiring()) return refresh(target, wantPlayingRef.current);
      audio.currentTime = target;
    },
    stop: () => {
      loadSeqRef.current++;
      wantPlayingRef.current = false;
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      }
      expiresAtRef.current = null;
      const s = qRef.current;
      commit(Q.emptyQueue<Track>(s.shuffle, s.repeat));
      setIsPlaying(false);
      setError(null);
    },
    toggleShuffle: () => commit(Q.setShuffle(qRef.current, !qRef.current.shuffle, rngRef.current)),
    cycleRepeat: () => commit(Q.setRepeat(qRef.current, Q.nextRepeatMode(qRef.current.repeat))),
    syncQueue,
  };
  const controlsRef = useRef(controls);
  controlsRef.current = controls;
  const applyRef = useRef(apply);
  applyRef.current = apply;

  // Persist Shuffle / Repeat (validated again on load).
  useEffect(() => savePlaybackPrefs({ shuffle, repeat }), [shuffle, repeat]);

  // Element events.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onTime = () => {
      if (!audio.seeking && audio.currentTime > 0) lastPosRef.current = audio.currentTime;
      setCurrentTime(audio.currentTime);
    };
    const onDuration = () => {
      if (Number.isFinite(audio.duration)) setDuration(audio.duration);
    };
    const onPlaying = () => {
      setIsPlaying(true);
      setIsLoading(false);
      retriesRef.current = 0;
    };
    const onPause = () => setIsPlaying(false);
    const onWaiting = () => setIsLoading(true);
    const onEnded = () => {
      setIsPlaying(false);
      // Natural end: Repeat One replays; otherwise advance, wrap, or stop.
      applyRef.current(Q.next(qRef.current, rngRef.current, 'ended'), true);
    };
    const onError = () => {
      if (!audio.getAttribute('src')) return; // stop() cleared it
      setIsPlaying(false);
      // Most likely an expired/invalid ticket on a Range request (401):
      // quietly re-mint and resume from the last good position.
      if (expiresAtRef.current !== null && retriesRef.current < MAX_SILENT_RETRIES) {
        retriesRef.current++;
        refresh(lastPosRef.current, wantPlayingRef.current);
        return;
      }
      setIsLoading(false);
      wantPlayingRef.current = false;
      setError('Playback failed. Check the connection and try again.');
    };
    const events: [keyof HTMLMediaElementEventMap, () => void][] = [
      ['timeupdate', onTime],
      ['seeked', onTime],
      ['durationchange', onDuration],
      ['loadedmetadata', onDuration],
      ['playing', onPlaying],
      ['pause', onPause],
      ['waiting', onWaiting],
      ['ended', onEnded],
      ['error', onError],
    ];
    for (const [name, fn] of events) audio.addEventListener(name, fn);
    return () => {
      for (const [name, fn] of events) audio.removeEventListener(name, fn);
    };
  }, [refresh]);

  // Tear down on unmount.
  useEffect(() => () => controlsRef.current.stop(), []);

  // Media Session: lock screen, notification shade, Bluetooth, watch.
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    // Same next()/prev() as the on-screen buttons, so Shuffle/Repeat apply.
    const handlers = mediaSessionHandlers(
      () => controlsRef.current,
      () => audioRef.current?.currentTime ?? 0,
    );
    for (const [action, fn] of handlers) {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        /* action unsupported on this platform */
      }
    }
    return () => {
      for (const [action] of handlers) {
        try {
          ms.setActionHandler(action, null);
        } catch {
          /* ignore */
        }
      }
    };
  }, []);

  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    if (!track) {
      navigator.mediaSession.metadata = null;
      return;
    }
    const tags = [track.camelotKey, track.energy ? `Energy ${track.energy}` : null, track.bpm ? `${formatBpm(track.bpm)} BPM` : null, formatLabel(track)];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: displayTitle(track),
      artist: displayArtist(track),
      // Shown as the second line on most Android lock screens: DJ-useful tags.
      album: tags.filter(Boolean).join(' · '),
      artwork: [
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
      ],
    });
  }, [track]);

  useEffect(() => {
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = track ? (isPlaying ? 'playing' : 'paused') : 'none';
  }, [isPlaying, track]);

  // Keep the lock-screen scrubber in sync (cheap; browsers coalesce).
  const lastPositionPush = useRef(0);
  useEffect(() => {
    if (!('mediaSession' in navigator) || !track || !(duration > 0)) return;
    const now = Date.now();
    if (now - lastPositionPush.current < 1000 && isPlaying) return;
    lastPositionPush.current = now;
    try {
      navigator.mediaSession.setPositionState({
        duration,
        position: Math.min(Math.max(0, currentTime), duration),
        playbackRate: audioRef.current?.playbackRate ?? 1,
      });
    } catch {
      /* invalid state mid-transition */
    }
  }, [currentTime, duration, isPlaying, track]);

  return {
    track,
    queue: q.order,
    index: q.attached ? q.index : -1,
    isPlaying,
    isLoading,
    currentTime,
    duration,
    error,
    shuffle,
    repeat,
    canNext: Q.hasNext(q),
    ...controls,
  };
}
