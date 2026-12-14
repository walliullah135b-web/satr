# Satr

Finds the people in a video and covers exactly their outline, then lets you choose who to show. Runs entirely in the browser: no account, no server, no upload.

```bash
npm install
npm run dev
```

`npm run build` type-checks and builds to `dist`. `npm run preview` serves that build.

## How it works

Everything heavy runs in workers, so the page stays responsive. `src/engine` is the pipeline:

1. `scan.worker.ts` decodes the video and runs an outline network (RF-DETR-Seg Small, `net.ts`) on the GPU through WebGPU.
2. The network does not look at every frame. `flow.worker.ts` measures how the picture moves between frames, and outlines are carried along that motion from both sides of the gap. If the carried outline and a fresh one disagree, the gap is split and the network looks again in the middle. Still scenes need few looks; fast ones get nearly all of them.
3. `track.ts` keeps each person the same person: through overlaps, and for up to 4 seconds behind something. Tracks always end at a hard cut. People are only linked across a cut when their faces clearly match.
4. `face.worker.ts` reads faces on the side, for the Women and Men rules and for face-only covers.
5. `paint.ts` snaps each outline to the edges in the full-size picture, then covers it. Colours are weighted by the outline, so the background never mixes into a cover and pixels outside are copied as they are. The preview and the export share this code, so they match.
6. `export.worker.ts` re-encodes the picture to MP4 at a higher bitrate than the source, copies the sound, and writes to disk as it goes, so length is limited by free space and not by memory.

Scans and edits are saved in this browser for the last 12 videos. They include small thumbnails of the people found.

## Keys

| | |
|---|---|
| Space | Play or pause |
| Left, Right | One frame. With Shift, one second |
| M | Check the mask |
| Double-click a person | Cover or show them |
| Cmd/Ctrl+Z, with Shift | Undo, redo |
| Delete | Remove the selected shape |
| Esc | Put the tool down |

## Limits

- It can still miss someone: people deep in a crowd, very blurred hands and feet, sheer fabric. Use **Check mask**, try **Scan again, thoroughly**, or draw over them. Watch the result before publishing.
- Bags and other things people carry are not covered. Nor are reflections.
- Women and Men are guesses from faces. Anyone uncertain stays covered.
- Without WebGPU the scan runs on the processor and is several times slower. Chrome and Edge have it.
- Exports are always H.264 MP4.

## Hosting

Serve `dist` over HTTPS with these headers, as `vite.config.ts` does. Without them everything works, but a computer without WebGPU scans on one thread.

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

The two `person-*.onnx` files are about 62 MB each. A browser downloads only the one it needs, once. `tools/build_models.py` rebuilds them.

## Credits

Outlines: [RF-DETR](https://github.com/roboflow/rf-detr) by Roboflow (Apache-2.0), modified, run with [ONNX Runtime Web](https://onnxruntime.ai) (MIT). Faces: [Human](https://github.com/vladmandic/human) (MIT), with models from Google MediaPipe and HSE University (Apache-2.0). Video: [Mediabunny](https://mediabunny.dev) (MPL-2.0). Type: Schibsted Grotesk (OFL).

Sources, changes and full licence texts are in [THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES/README.md). Include that folder if you host a build.
