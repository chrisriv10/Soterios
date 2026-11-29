export const VIDEO = {
  width: 3840,
  height: 2160,
  fps: 60,
  durationInFrames: 2400,
  transitionFrames: 24,
} as const;

export const SCENES = [
  { id: 'opening', start: 0, end: 300 },
  { id: 'dashboard', start: 300, end: 720 },
  { id: 'scanning', start: 720, end: 1140 },
  { id: 'tools', start: 1140, end: 1680 },
  { id: 'privacy', start: 1680, end: 2040 },
  { id: 'closing', start: 2040, end: 2400 },
] as const;

/**
 * Manual soundtrack cue positions in frames. These are editable authoring
 * markers, not results of beat analysis. Align them to the local track by ear.
 */
export const MUSIC_CUES = {
  logoReveal: { start: 28, end: 132 },
  logoSweep: { start: 46, end: 142 },
  logoWordmark: { start: 128, end: 198 },
  openingContext: { start: 190, end: 232 },
  dashboardTitle: { start: 322, end: 368 },
  dashboardScreen: { start: 350, end: 424 },
  dashboardFocus: { start: 472, end: 586 },
  scanningTitle: { start: 746, end: 792 },
  scanningRail: { start: 772, end: 896 },
  monitoringTitle: { start: 944, end: 990 },
  toolsTitle: { start: 1162, end: 1208 },
  toolsScreen: { start: 1200, end: 1326 },
  toolsFocus: { start: 1394, end: 1574 },
  privacyTitle: { start: 1702, end: 1750 },
  privacyScreen: { start: 1728, end: 1842 },
  privacyNoTelemetry: { start: 1784, end: 1828 },
  privacyInternetNote: { start: 1830, end: 1872 },
  openSourceTitle: { start: 1880, end: 1932 },
  closingMark: { start: 2056, end: 2162 },
  closingWordmark: { start: 2140, end: 2216 },
  closingVersion: { start: 2090, end: 2140 },
  closingUrl: { start: 2228, end: 2292 },
  closingSystemLine: { start: 2270, end: 2320 },
} as const;

export type Cue = { readonly start: number; readonly end: number };
export type Scene = (typeof SCENES)[number];

export function getSequenceRange(scene: Scene, index: number) {
  const from = index === 0 ? 0 : scene.start - VIDEO.transitionFrames;
  return { from, durationInFrames: scene.end - from };
}
