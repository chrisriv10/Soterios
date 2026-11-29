import React from 'react';
import { Composition } from 'remotion';
import { SoteriosTrailer } from './Trailer';
import { VIDEO } from './config/timeline';
import { assertLocalAudioPath } from './components/TrailerAudio';

type PublicProps = { licensedAudio: string | null };

const PersonalComposition: React.FC = () => (
  <SoteriosTrailer audioPath="audio/phoenix.mp3" />
);

const PublicComposition: React.FC<PublicProps> = ({ licensedAudio }) => {
  const audioPath = licensedAudio ? assertLocalAudioPath(licensedAudio) : null;
  return <SoteriosTrailer audioPath={audioPath} />;
};

export const RemotionRoot: React.FC = () => (
  <>
    <Composition
      id="Soterios-Personal"
      component={PersonalComposition}
      width={VIDEO.width}
      height={VIDEO.height}
      fps={VIDEO.fps}
      durationInFrames={VIDEO.durationInFrames}
      defaultProps={{}}
    />
    <Composition
      id="Soterios-Public"
      component={PublicComposition}
      width={VIDEO.width}
      height={VIDEO.height}
      fps={VIDEO.fps}
      durationInFrames={VIDEO.durationInFrames}
      defaultProps={{ licensedAudio: null }}
    />
  </>
);
