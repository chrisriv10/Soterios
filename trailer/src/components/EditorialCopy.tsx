import React from 'react';
import { entrance } from './motion';
import { useVideoConfig } from 'remotion';
import type { Cue } from '../config/timeline';

export const EditorialCopy: React.FC<{
  frame: number;
  titleCue: Cue;
  title: string;
  detail?: string;
  label?: string;
  align?: 'left' | 'center';
  width?: number;
}> = ({ frame, titleCue, title, detail, label, align = 'left', width = 1180 }) => {
  const { fps } = useVideoConfig();
  const p = entrance(frame, titleCue, fps);
  const textAlign = align;
  const center = align === 'center';

  return (
    <div
      style={{
        width,
        textAlign,
        opacity: p,
        transform: `translate3d(0, ${(1 - p) * 44}px, 0)`,
      }}
    >
      {label ? (
        <div style={{ color: '#83baff', fontSize: 23, fontWeight: 650, letterSpacing: '0.2em', textTransform: 'uppercase', marginBottom: 28 }}>
          {label}
        </div>
      ) : null}
      <div
        style={{
          fontSize: 142,
          lineHeight: 0.98,
          letterSpacing: '-0.075em',
          fontWeight: 360,
          maxWidth: '100%',
          textWrap: 'balance',
        }}
      >
        {title}
      </div>
      {detail ? (
        <div style={{ color: '#a5b3c0', fontSize: 38, lineHeight: 1.42, fontWeight: 390, marginTop: 34, maxWidth: 1000, marginInline: center ? 'auto' : 0 }}>
          {detail}
        </div>
      ) : null}
    </div>
  );
};
