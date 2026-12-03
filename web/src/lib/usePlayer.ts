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
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Track } from '@crate-stream/shared';
import { displayArtist, displayTitle, formatBpm, formatLabel } from './format';

export interface ResolvedSource {
  src: string;
  /** null = never expires (demo blob: URLs). */
  expiresAtMs: number | null;
}

export type SourceResolver = (track: Track) => Promise<ResolvedSource>;

/** Refresh when less than this much ticket lifetime is left. */
const EXPIRY_MARGIN_MS = 30_000;
const MAX_SILENT_RETRIES = 2;
/** "Previous" restarts the track if we're further in than this. */
const RESTART_THRESHOLD_SEC = 3;

export interface PlayerState {
  track: Track | null;
  queue: readonly Track[];
  index: number;
  isPlaying: boolean;
  isLoading: boolean;
  currentTime: number;
  duration: number;
  error: string | null;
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
}

export function usePlayer(resolve: SourceResolver): PlayerState & PlayerControls {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  if (!audioRef.current && typeof Audio !== 'undefined') {
    audioRef.current = new Audio();
    audioRef.current.preload = 'auto';
  }

  const [queue, setQueue] = useState<readonly Track[]>([]);
  const [index, setIndex] = useState(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);

  // Refs mirror state for event handlers registered once.
  const queueRef = useRef(queue);
  const indexRef = useRef(index);
  queueRef.current = queue;
  indexRef.current = index;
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
  loadingRef.current = isLoading;

  const track = index >= 0 ? (queue[index] ?? null) : null;

  const load = useCallback(async (t: Track, startAt: number, autoplay: boolean) => {
    const audio = audioRef.current;
    if (!audio) return;
    const seq = ++loadSeqRef.current;
    wantPlayingRef.current = autoplay;
    setIsLoading(true);
    setError(null);
    try {
      const { src, expiresAtMs } = await resolveRef.current(t);
      if (seq !== loadSeqRef.current) return; // superseded by a newer load
      expiresAtRef.current = expiresAtMs;
      lastPosRef.current = startAt;
      audio.src = src;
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
      if (seq === loadSeqRef.current) setIsLoading(false);
    }
  }, []);

  const ticketExpiring = () => expiresAtRef.current !== null && expiresAtRef.current - Date.now() < EXPIRY_MARGIN_MS;

  /** Mint a fresh ticket for the current track and carry on where we were. */
  const refresh = useCallback(
    (startAt: number, autoplay: boolean) => {
      const t = queueRef.current[indexRef.current];
      if (t) void load(t, startAt, autoplay);
    },
    [load],
  );

  const playAt = useCallback(
    (i: number, q: readonly Track[] = queueRef.current) => {
      const t = q[i];
      if (!t) return;
      queueRef.current = q;
      indexRef.current = i;
      setQueue(q);
      setIndex(i);
      setCurrentTime(0);
      setDuration(t.durationSec ?? 0);
      retriesRef.current = 0;
      void load(t, 0, true);
    },
    [load],
  );

  const controls: PlayerControls = {
    playTrack: (t, q) => {
      const i = q.findIndex((x) => x.id === t.id);
      playAt(i >= 0 ? i : 0, i >= 0 ? q : [t]);
    },
    play: () => {
      const audio = audioRef.current;
      if (!audio || indexRef.current < 0) return;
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
    next: () => {
      if (indexRef.current + 1 < queueRef.current.length) playAt(indexRef.current + 1);
    },
    prev: () => {
      const audio = audioRef.current;
      if (audio && audio.currentTime > RESTART_THRESHOLD_SEC) return controls.seek(0);
      if (indexRef.current > 0) playAt(indexRef.current - 1);
      else controls.seek(0);
    },
    seek: (sec) => {
      const audio = audioRef.current;
      if (!audio || indexRef.current < 0) return;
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
      setQueue([]);
      setIndex(-1);
      setIsPlaying(false);
      setError(null);
    },
  };
  const controlsRef = useRef(controls);
  controlsRef.current = controls;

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
      if (indexRef.current + 1 < queueRef.current.length) controlsRef.current.next();
      else wantPlayingRef.current = false;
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
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', () => controlsRef.current.play()],
      ['pause', () => controlsRef.current.pause()],
      ['stop', () => controlsRef.current.pause()],
      ['previoustrack', () => controlsRef.current.prev()],
      ['nexttrack', () => controlsRef.current.next()],
      ['seekto', (d) => d.seekTime !== undefined && controlsRef.current.seek(d.seekTime)],
      ['seekbackward', (d) => controlsRef.current.seek((audioRef.current?.currentTime ?? 0) - (d.seekOffset ?? 10))],
      ['seekforward', (d) => controlsRef.current.seek((audioRef.current?.currentTime ?? 0) + (d.seekOffset ?? 10))],
    ];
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

  return { track, queue, index, isPlaying, isLoading, currentTime, duration, error, ...controls };
}
