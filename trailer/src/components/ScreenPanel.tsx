import React from 'react';
import { Img, staticFile } from 'remotion';
import { progress } from './motion';
import type { Cue } from '../config/timeline';

export const ScreenPanel: React.FC<{
  source: string;
  frame: number;
  moveCue: Cue;
  width: number;
  height: number;
  fromX?: number;
  toX?: number;
  fromY?: number;
  toY?: number;
  fromRotateY?: number;
  toRotateY?: number;
  fromRotateX?: number;
  toRotateX?: number;
  fromScale?: number;
  toScale?: number;
  objectFit?: 'contain' | 'cover';
  objectPosition?: string;
}> = ({
  source, frame, moveCue, width, height,
  fromX = 72, toX = -24, fromY = 26, toY = -18,
  fromRotateY = -7, toRotateY = 2.5, fromRotateX = 1.2, toRotateX = -0.5,
  fromScale = 0.96, toScale = 1.015, objectFit = 'contain', objectPosition = 'center',
}) => {
  const p = progress(frame, moveCue);
  const x = fromX + (toX - fromX) * p;
  const y = fromY + (toY - fromY) * p;
  const rotateY = fromRotateY + (toRotateY - fromRotateY) * p;
  const rotateX = fromRotateX + (toRotateX - fromRotateX) * p;
  const scale = fromScale + (toScale - fromScale) * p;

  return (
    <div
      style={{
        width,
        height,
        padding: 15,
        borderRadius: 31,
        border: '1px solid rgba(204,223,240,.2)',
        background: 'linear-gradient(145deg, rgba(235,244,252,.095), rgba(69,93,113,.055) 42%, rgba(9,15,21,.82))',
        boxShadow: '0 68px 150px rgba(0,0,0,.46), 0 12px 54px rgba(0,70,176,.14), inset 0 1px 0 rgba(255,255,255,.18)',
        transform: `perspective(2800px) translate3d(${x}px, ${y}px, 0) rotateX(${rotateX}deg) rotateY(${rotateY}deg) scale(${scale})`,
        transformStyle: 'preserve-3d',
        willChange: 'transform',
        boxSizing: 'border-box',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      <div style={{ width: '100%', height: '100%', borderRadius: 21, overflow: 'hidden', background: '#0a0f14', position: 'relative' }}>
        <Img
          src={staticFile(source)}
          style={{ width: '100%', height: '100%', display: 'block', objectFit, objectPosition }}
        />
        <div
          aria-hidden
          style={{
            position: 'absolute',
            inset: 0,
            background: 'linear-gradient(116deg, rgba(255,255,255,.12), transparent 18%, transparent 73%, rgba(184,218,248,.045))',
            pointerEvents: 'none',
          }}
        />
      </div>
      <div aria-hidden style={{ position: 'absolute', top: 0, left: 36, right: 36, height: 1, background: 'linear-gradient(90deg, transparent, rgba(255,255,255,.34), transparent)' }} />
    </div>
  );
};
