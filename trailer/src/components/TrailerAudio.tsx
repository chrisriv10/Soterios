import React from 'react';
import { Audio } from '@remotion/media';
import { interpolate, staticFile } from 'remotion';
import { VIDEO } from '../config/timeline';

export function assertLocalAudioPath(path: string): string {
  const valid = /^audio\/[A-Za-z0-9][A-Za-z0-9._/-]*\.(mp3|m4a|wav|aac)$/i.test(path)
    && !path.includes('..')
    && !path.includes('\\');
  if (!valid) {
    throw new Error('Audio must be a local file under public/audio with an mp3, m4a, wav, or aac extension.');
  }
  return path;
}

export const TrailerAudio: React.FC<{ path: string }> = ({ path }) => (
  <Audio
    src={staticFile(assertLocalAudioPath(path))}
    volume={(frame) => {
      const fadeIn = interpolate(frame, [0, 44], [0, 0.78], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
      const fadeOut = interpolate(frame, [VIDEO.durationInFrames - 84, VIDEO.durationInFrames], [0.78, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
      return Math.min(fadeIn, fadeOut);
    }}
  />
);
