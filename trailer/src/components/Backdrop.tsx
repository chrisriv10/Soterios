import React from 'react';
import { AbsoluteFill } from 'remotion';

export const Backdrop: React.FC<{ children: React.ReactNode; light?: boolean }> = ({ children, light = false }) => {
  const background = light ? '#e7edf2' : '#080d12';
  const ink = light ? '#111a22' : '#edf3f8';

  return (
    <AbsoluteFill style={{ background, color: ink, overflow: 'hidden', fontFamily: '"Segoe UI Variable", "Segoe UI", Arial, sans-serif' }}>
      <AbsoluteFill
        style={{
          background: light
            ? 'radial-gradient(ellipse at 76% 34%, rgba(50,137,255,.11), transparent 50%)'
            : 'radial-gradient(ellipse at 76% 36%, rgba(0,91,215,.12), transparent 48%)',
          pointerEvents: 'none',
        }}
      />
      <AbsoluteFill
        style={{
          opacity: light ? 0.12 : 0.16,
          backgroundImage: 'linear-gradient(rgba(183,205,226,.11) 1px, transparent 1px)',
          backgroundSize: '100% 1px',
          maskImage: 'linear-gradient(to bottom, transparent 0%, black 34%, transparent 92%)',
          pointerEvents: 'none',
        }}
      />
      {children}
    </AbsoluteFill>
  );
};
