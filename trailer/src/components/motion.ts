import { Easing, interpolate, spring } from 'remotion';
import type { Cue } from '../config/timeline';

const ease = Easing.bezier(0.22, 0.75, 0.18, 1);

export function progress(frame: number, cue: Cue): number {
  return interpolate(frame, [cue.start, cue.end], [0, 1], {
    easing: ease,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
}

export function entrance(frame: number, cue: Cue, fps: number): number {
  return spring({
    frame: frame - cue.start,
    fps,
    durationInFrames: Math.max(1, cue.end - cue.start),
    config: { damping: 28, stiffness: 68, mass: 0.92 },
  });
}

export function crossfadeOpacity(frame: number, duration: number, first: boolean, last: boolean): number {
  const transition = 24;
  const fadeIn = first
    ? 1
    : interpolate(frame, [0, transition], [0, 1], { easing: ease, extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const fadeOut = last
    ? 1
    : interpolate(frame, [duration - transition, duration], [1, 0], { easing: ease, extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  return Math.min(fadeIn, fadeOut);
}
