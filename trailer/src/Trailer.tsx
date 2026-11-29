import React from 'react';
import { Sequence } from 'remotion';
import { SCENES, getSequenceRange } from './config/timeline';
import { TrailerAudio } from './components/TrailerAudio';
import { SceneLayer } from './components/SceneLayer';
import {
  ClosingScene,
  DashboardScene,
  OpeningScene,
  PrivacyScene,
  ScanningScene,
  ToolsScene,
} from './scenes/Scenes';

export type TrailerProps = { audioPath: string | null };
export type SceneView = React.ComponentType<{ frame: number }>;

const SCENE_VIEWS: Record<(typeof SCENES)[number]['id'], SceneView> = {
  opening: OpeningScene,
  dashboard: DashboardScene,
  scanning: ScanningScene,
  tools: ToolsScene,
  privacy: PrivacyScene,
  closing: ClosingScene,
};

export const SoteriosTrailer: React.FC<TrailerProps> = ({ audioPath }) => (
  <>
    {SCENES.map((scene, index) => {
      const range = getSequenceRange(scene, index);
      return (
        <Sequence
          key={scene.id}
          name={scene.id}
          from={range.from}
          durationInFrames={range.durationInFrames}
          style={{ zIndex: index }}
        >
          <SceneLayer
            scene={SCENE_VIEWS[scene.id]}
            offset={range.from}
            duration={range.durationInFrames}
            first={index === 0}
            last={index === SCENES.length - 1}
          />
        </Sequence>
      );
    })}
    {audioPath ? <TrailerAudio path={audioPath} /> : null}
  </>
);
