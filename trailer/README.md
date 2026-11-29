# Soterios v1.5.0 trailer

A local Remotion project for two 40-second, 4K UHD (3840 × 2160), 60 fps compositions. Both versions use the same scenes and frame timings. The visuals use genuine Soterios screenshots from the repository and its current app, with safe crops that omit local system status.

No screen recordings were present in the repository, so the trailer animates real screenshots with camera moves, layered depth, and typography. It does not construct mock app screens.

## Setup

Requires Node.js 26 or newer and npm.

```powershell
npm ci
npm run typecheck
npm run compositions
```

The project has its own pinned dependencies and does not change the desktop app's package manifest.

## Preview

```powershell
npm run studio
```

Choose `Soterios-Personal` or `Soterios-Public` in Remotion Studio and scrub the timeline. Use the CLI commands below to export MP4 files locally.

## Personal soundtrack

The personal composition uses “Phoenix” by boy 2000. Obtain a copy through a source that gives you the right to use it, then place it locally at:

```text
public/audio/phoenix.mp3
```

Then render:

```powershell
npm run render:personal
```

The file is ignored by Git. It is not included in this project, the public composition, or any render artifact. The repository did not contain the soundtrack, so the cue positions are editable timing markers, not measured beat analysis. Adjust them by listening to your local copy in `src/config/timeline.ts`.

## Public soundtrack options

The public composition is silent by default. It does not reference the personal soundtrack. For an optional replacement you have permission to use, put a local file under `public/audio/`, then create `props/public-licensed.json`:

```json
{
  "licensedAudio": "audio/my-licensed-track.mp3"
}
```

Render that variant with:

```powershell
npm run render:public:licensed
```

Without that props file, use `npm run render:public`; the result has no audio track.

## Render

```powershell
npm run render:personal
npm run render:public
```

Both commands export H.264 MP4 at 3840 × 2160 and 60 fps into `out/`. Personal exports and all audio assets are ignored by Git. Renders are local; no cloud renderer, paid API, or video service is used.

## Timing and scenes

`src/config/timeline.ts` is the single source for resolution, frame rate, scene boundaries, crossfades, and editable music cues. There are 2,400 frames total. The six scenes cover the logo, dashboard, scanning and system status, process/network/maintenance tools, privacy/open source, and the v1.5.0 close.

The personal and public compositions share the exact same visual component and timeline. Only the audio layer differs.
