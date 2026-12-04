/**
 * Media Session action table (lock screen, notification shade, Bluetooth,
 * Wear OS). Kept separate from the hook so tests can prove that hardware
 * Next/Previous go through exactly the same queue navigation as the on-screen
 * buttons.
 */
export interface TransportControls {
  play(): void;
  pause(): void;
  next(): void;
  prev(): void;
  seek(sec: number): void;
}

export function mediaSessionHandlers(
  controls: () => TransportControls,
  currentTime: () => number,
): [MediaSessionAction, MediaSessionActionHandler][] {
  return [
    ['play', () => controls().play()],
    ['pause', () => controls().pause()],
    ['stop', () => controls().pause()],
    ['previoustrack', () => controls().prev()],
    ['nexttrack', () => controls().next()],
    ['seekto', (d) => d.seekTime !== undefined && controls().seek(d.seekTime)],
    ['seekbackward', (d) => controls().seek(currentTime() - (d.seekOffset ?? 10))],
    ['seekforward', (d) => controls().seek(currentTime() + (d.seekOffset ?? 10))],
  ];
}
