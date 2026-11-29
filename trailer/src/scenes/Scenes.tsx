import React from 'react';
import { AbsoluteFill, Img, staticFile, useVideoConfig } from 'remotion';
import { Backdrop } from '../components/Backdrop';
import { EditorialCopy } from '../components/EditorialCopy';
import { ScreenPanel } from '../components/ScreenPanel';
import { entrance, progress } from '../components/motion';
import { MUSIC_CUES } from '../config/timeline';

export type SceneViewProps = { frame: number };

const SOTERIOS_BLUE = '#006bff';

export const OpeningScene: React.FC<SceneViewProps> = ({ frame }) => {
  const { fps } = useVideoConfig();
  const reveal = progress(frame, MUSIC_CUES.logoReveal);
  const wordmark = entrance(frame, MUSIC_CUES.logoWordmark, fps);
  const lift = 90 * (1 - reveal);
  const turn = 4.8 * (1 - reveal);
  const sweep = progress(frame, MUSIC_CUES.logoSweep);

  return (
    <Backdrop>
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ position: 'relative', width: 670, height: 670, transform: `perspective(1800px) translate3d(0, ${lift}px, 0) rotateY(${turn}deg) scale(${0.78 + reveal * 0.22})`, opacity: reveal }}>
          <Img src={staticFile('brand/soterios-mark.png')} style={{ width: '100%', height: '100%', objectFit: 'contain', filter: 'drop-shadow(0 44px 88px rgba(0,68,173,.24))' }} />
          <div
            aria-hidden
            style={{
              position: 'absolute',
              top: -70,
              bottom: -70,
              left: `${-45 + sweep * 145}%`,
              width: '13%',
              opacity: 0.5 * Math.sin(Math.PI * Math.min(1, Math.max(0, sweep))),
              filter: 'blur(30px)',
              background: 'linear-gradient(90deg, transparent, rgba(106,177,255,.85), transparent)',
              mixBlendMode: 'screen',
            }}
          />
        </div>
        <Img
          src={staticFile('brand/soterios-wordmark.png')}
          style={{ width: 840, height: 'auto', marginTop: -18, opacity: wordmark, transform: `translateY(${(1 - wordmark) * 34}px)`, filter: 'drop-shadow(0 5px 28px rgba(188,220,250,.12))' }}
        />
      </AbsoluteFill>
      <div style={{ position: 'absolute', bottom: 118, left: 0, right: 0, textAlign: 'center', color: '#667582', letterSpacing: '.22em', fontSize: 20, fontWeight: 600, opacity: progress(frame, MUSIC_CUES.openingContext) }}>
        WINDOWS SECURITY · PRIVACY · SYSTEM MAINTENANCE
      </div>
    </Backdrop>
  );
};

export const DashboardScene: React.FC<SceneViewProps> = ({ frame }) => (
  <Backdrop>
    <div style={{ position: 'absolute', left: 185, top: 390 }}>
      <EditorialCopy
        frame={frame}
        titleCue={MUSIC_CUES.dashboardTitle}
        label="SOTERIOS 1.5.0"
        title="Customize your dashboard."
        detail="Choose and arrange six status cards."
        width={1110}
      />
    </div>
    <div style={{ position: 'absolute', left: 180, top: 430, width: 1000 }}>
      <div style={{ position: 'absolute', left: -30, top: -62, width: 5, height: 455, background: `linear-gradient(180deg, ${SOTERIOS_BLUE}, transparent)`, opacity: 0.7 }} />
    </div>
    <div style={{ position: 'absolute', right: -70, top: 750 }}>
      <ScreenPanel
        source="screenshots/dashboard-toolbar.png"
        frame={frame}
        moveCue={MUSIC_CUES.dashboardScreen}
        width={2740}
        height={390}
        fromX={160}
        toX={-15}
        fromY={48}
        toY={-18}
        fromRotateY={-8}
        toRotateY={-1}
      />
    </div>
    <div style={{ position: 'absolute', left: 185, bottom: 200, color: '#71808d', fontSize: 25, letterSpacing: '.08em', opacity: progress(frame, MUSIC_CUES.dashboardFocus) }}>
      SYSTEM STATUS · DEFENDER · FIREWALL · RECENT SCANS
    </div>
  </Backdrop>
);

export const ScanningScene: React.FC<SceneViewProps> = ({ frame }) => {
  const { fps } = useVideoConfig();
  const secondLine = entrance(frame, MUSIC_CUES.monitoringTitle, fps);

  return (
    <Backdrop>
      <div style={{ position: 'absolute', left: 230, top: 410 }}>
        <EditorialCopy
          frame={frame}
          titleCue={MUSIC_CUES.scanningTitle}
          label="MALWARE SCANNER"
          title="Scan with ClamAV."
          detail="Review detections and Defender status in Soterios."
          width={1260}
        />
        <div style={{ marginTop: 78, opacity: secondLine, transform: `translateY(${(1 - secondLine) * 28}px)`, color: '#83baff', fontSize: 51, fontWeight: 430, letterSpacing: '-.035em' }}>
          Monitor system status.
        </div>
      </div>
      <div style={{ position: 'absolute', right: 150, top: 270 }}>
        <ScreenPanel
          source="screenshots/navigation-rail.png"
          frame={frame}
          moveCue={MUSIC_CUES.scanningRail}
          width={750}
          height={1450}
          fromX={120}
          toX={-10}
          fromY={42}
          toY={-24}
          fromRotateY={-12}
          toRotateY={-2}
        />
      </div>
    </Backdrop>
  );
};

export const ToolsScene: React.FC<SceneViewProps> = ({ frame }) => {
  const { fps } = useVideoConfig();
  const p = entrance(frame, MUSIC_CUES.toolsTitle, fps);
  const offset = progress(frame, MUSIC_CUES.toolsFocus);

  return (
    <Backdrop>
      <div style={{ position: 'absolute', left: 215, top: 395, width: 1150, opacity: p, transform: `translate3d(0, ${(1 - p) * 40}px, 0)` }}>
        <div style={{ color: '#83baff', fontSize: 23, fontWeight: 650, letterSpacing: '.2em', marginBottom: 26 }}>PROCESS INSPECTOR</div>
        <div style={{ fontSize: 132, lineHeight: 1.02, fontWeight: 360, letterSpacing: '-.075em' }}>Processes.<br />Connections.<br />Maintenance.</div>
        <div style={{ color: '#a5b3c0', fontSize: 35, lineHeight: 1.42, marginTop: 38, maxWidth: 1030 }}>Inspect running processes, review network activity, and run system tools.</div>
      </div>
      <div style={{ position: 'absolute', right: 85, top: 470 }}>
        <ScreenPanel
          source="screenshots/maintenance.png"
          frame={frame}
          moveCue={MUSIC_CUES.toolsScreen}
          width={2320}
          height={1112}
          fromX={115}
          toX={-34 - offset * 25}
          fromY={46}
          toY={-12}
          fromRotateY={-8}
          toRotateY={1.2}
          fromRotateX={1.1}
          toRotateX={-0.3}
        />
      </div>
    </Backdrop>
  );
};

export const PrivacyScene: React.FC<SceneViewProps> = ({ frame }) => {
  const { fps } = useVideoConfig();
  const privacy = entrance(frame, MUSIC_CUES.privacyTitle, fps);
  const noTelemetry = entrance(frame, MUSIC_CUES.privacyNoTelemetry, fps);
  const internet = entrance(frame, MUSIC_CUES.privacyInternetNote, fps);
  const source = entrance(frame, MUSIC_CUES.openSourceTitle, fps);

  return (
    <Backdrop light>
      <div style={{ position: 'absolute', left: 225, top: 450, width: 1120, opacity: privacy, transform: `translateY(${(1 - privacy) * 34}px)` }}>
        <div style={{ color: '#005fcb', fontSize: 23, fontWeight: 650, letterSpacing: '.2em', marginBottom: 26 }}>PRIVACY MODE</div>
        <div style={{ color: '#111a22', fontSize: 132, lineHeight: 1.02, fontWeight: 360, letterSpacing: '-.075em' }}>Local first.</div>
        <div style={{ color: '#576674', fontSize: 36, lineHeight: 1.45, marginTop: 34, maxWidth: 1010 }}>Pause optional lookups and selected history features.</div>
        <div style={{ color: '#005fcb', fontSize: 31, marginTop: 22, opacity: noTelemetry, transform: `translateY(${(1 - noTelemetry) * 20}px)` }}>No telemetry.</div>
        <div style={{ color: '#758391', fontSize: 24, marginTop: 18, opacity: internet, transform: `translateY(${(1 - internet) * 16}px)` }}>ClamAV definition updates need an internet connection.</div>
      </div>
      <div style={{ position: 'absolute', right: 45, top: 310 }}>
        <ScreenPanel
          source="screenshots/privacy-settings.png"
          frame={frame}
          moveCue={MUSIC_CUES.privacyScreen}
          width={2290}
          height={1420}
          fromX={100}
          toX={-12}
          fromY={36}
          toY={-16}
          fromRotateY={-6.5}
          toRotateY={1}
        />
      </div>
      <div style={{ position: 'absolute', left: 230, bottom: 148, opacity: source, transform: `translateY(${(1 - source) * 26}px)`, color: '#111a22', fontSize: 46, fontWeight: 440, letterSpacing: '-.035em' }}>
        Free and open source under the MIT License.
      </div>
    </Backdrop>
  );
};

export const ClosingScene: React.FC<SceneViewProps> = ({ frame }) => {
  const { fps } = useVideoConfig();
  const mark = entrance(frame, MUSIC_CUES.closingMark, fps);
  const wordmark = entrance(frame, MUSIC_CUES.closingWordmark, fps);
  const url = entrance(frame, MUSIC_CUES.closingUrl, fps);

  return (
    <Backdrop>
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', paddingBottom: 100 }}>
        <Img src={staticFile('brand/soterios-mark.png')} style={{ width: 540, height: 540, objectFit: 'contain', opacity: mark, transform: `translateY(${(1 - mark) * 45}px) scale(${0.9 + 0.1 * mark})`, filter: 'drop-shadow(0 36px 90px rgba(0,73,180,.22))' }} />
        <Img src={staticFile('brand/soterios-wordmark.png')} style={{ width: 840, height: 'auto', marginTop: -12, opacity: wordmark, transform: `translateY(${(1 - wordmark) * 25}px)` }} />
        <div style={{ opacity: progress(frame, MUSIC_CUES.closingVersion), color: '#83baff', fontSize: 54, letterSpacing: '.06em', marginTop: 54, fontWeight: 420 }}>SOTERIOS 1.5.0</div>
        <div style={{ opacity: url, color: '#a5b3c0', fontSize: 30, marginTop: 26, letterSpacing: '.07em' }}>chrisriv10.github.io/Soterios</div>
      </AbsoluteFill>
      <div style={{ position: 'absolute', left: 0, right: 0, bottom: 100, textAlign: 'center', opacity: progress(frame, MUSIC_CUES.closingSystemLine), color: '#687784', fontSize: 22, letterSpacing: '.18em' }}>
        WINDOWS 10 / 11 · X64 · MIT LICENSE
      </div>
    </Backdrop>
  );
};
