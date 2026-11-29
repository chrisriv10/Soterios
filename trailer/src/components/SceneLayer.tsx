import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import type { SceneViewProps } from '../scenes/Scenes';
import { crossfadeOpacity } from './motion';

export const SceneLayer: React.FC<{
  scene: React.ComponentType<SceneViewProps>;
  offset: number;
  duration: number;
  first: boolean;
  last: boolean;
}> = ({ scene: Scene, offset, duration, first, last }) => {
  const localFrame = useCurrentFrame();
  const frame = localFrame + offset;

  return (
    <AbsoluteFill style={{ opacity: crossfadeOpacity(localFrame, duration, first, last) }}>
      <Scene frame={frame} />
    </AbsoluteFill>
  );
};
