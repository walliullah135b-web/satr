# Satr

**Blur the wrong. Keep it halal.**

Finds the people in a video and covers exactly their outline, then lets you choose who to show. Videos are handled entirely in the browser: no account and no upload. The only thing on a server is the website's own photos and words, which the owner manages.

```bash
npm install
npm run dev
```

`npm run build` type-checks and builds to `dist`. `npm run preview` serves that build.

## Scan modes

| | |
|---|---|
| **Fast** (default) | Adapts to the device. Runs a lighter version of the network, on the fastest engine it finds. |
| **Standard** | The full network, two to four times slower. Slightly closer outlines. |
| **Thorough** | The full network, plus a close look at each person. Best for crowds and people far away. |

The mode changes only how people are found. Exports are always full resolution, with outlines refined on the full-size picture.

How Fast saves work, in `pace.ts`, `net.ts` and `scan.worker.ts`:

- **Engine.** It tries the graphics card in half precision, then full precision, then WebNN where the browser has it, then the processor with 8-bit weights. It keeps the first that is quick, or the quickest, and remembers it for next time.
- **Fewer looks.** It looks up to 0.4 to 0.5 seconds apart instead of 0.2, and still splits the gap where motion is hard to follow.
- **Smaller looks.** When nothing outside the people has changed, it looks only at the part they are in.
- **Less motion work.** Motion is exact around people and rough elsewhere. Video above 30 frames a second is worked out on fewer frames, and the ones between are filled in.
- **Steadiness.** A look that suddenly shows much less of someone is doubted until a second one agrees, so the cover does not blink.
- **Easing off.** When looks take much longer than at the start, or the browser reports processor strain, it looks less often and rests between looks. It speeds up again once that passes.

The preview is separate. While playing, it uses a smaller picture if the device misses frames. Paused, it is always at full quality.

## How it works

Everything heavy runs in workers, so the page stays responsive. `src/engine` is the pipeline:

1. `scan.worker.ts` decodes the video and runs an outline network (RF-DETR-Seg Small, `net.ts`) on the GPU through WebGPU. `pace.ts` decides how hard to work.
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

- It can still miss someone: people deep in a crowd, very blurred hands and feet, sheer fabric. Use **Check mask**, try **Scan again** with Thorough, or draw over them. Watch the result before publishing.
- Bags and other things people carry are not covered. Nor are reflections.
- Women and Men are guesses from faces. Anyone uncertain stays covered.
- Fast outlines are a little looser than Standard, mostly on fast movement. Use Standard when the edge matters most.
- Without WebGPU the scan runs on the processor and is several times slower. Fast suits that best. Chrome and Edge have WebGPU.
- Exports are always H.264 MP4.

## Changing the home page, and the owner's login

`/admin`, linked at the bottom of the home page, is where the owner changes the home page: the headline, introduction and tagline, the hero image, the banner, and promotional images and screenshots. Uploads and changes are a draft until **Publish**. Visitors then see them within about 30 seconds, with no new deployment. Until photos are published, the home page shows a built-in drawing, and any text left empty shows the built-in words.

### Set it up on Vercel

1. Make the password settings on your own computer. This asks for a password, shows nothing while you type, and prints two lines:
   ```bash
   npm run admin:password
   ```
2. In the Vercel project, open **Settings, Environment Variables** and add these for Production. Mark them sensitive.
   | Name | Value |
   |---|---|
   | `ADMIN_EMAIL` | The email you log in with |
   | `ADMIN_PASSWORD_HASH` | From step 1 |
   | `ADMIN_SESSION_SECRET` | From step 1 |
   | `ADMIN_USERNAME` | Optional. A second name to log in with |
3. In **Storage**, create a **Blob** store with **private** access and connect it to the project. Vercel adds its own settings for it.
4. Deploy again, so the new settings take effect.

To try it on your own computer, copy `.env.example` to `.env.local` and fill it in. Photos then go to the `.data` folder. Git ignores both. The login needs Chrome, Edge or Firefox there, because Safari refuses secure cookies without HTTPS.

Vercel's free plan includes a monthly allowance for Blob. On 15 December 2026 it was 1 GB stored, 10 GB of transfer, 10,000 reads and 2,000 changes. Over the limit, the store pauses rather than billing, and the home page goes back to the built-in drawing. Check [the current terms](https://vercel.com/docs/vercel-blob/usage-and-pricing).

### How it is protected

- Only a slow, salted hash of the password is stored, in an environment variable. Neither it nor the email is in this repository or in the page visitors get.
- Logging in sets a signed cookie that scripts cannot read and other sites cannot use. It lasts 8 hours. Changing the password or email ends every session.
- The server checks every admin request itself, and that it came from Satr's own pages.
- Five wrong attempts from one address block it for 15 minutes. Vercel may run several copies of the server and each counts for itself, so a long password matters most. For a shared limit, add a rate limit rule for `/api/session` in Vercel's Firewall.
- Photos are shrunk and redrawn in the owner's browser before upload, which removes details such as location. The server accepts only real JPEG, PNG and WebP files.
- The page's security policy, in `vercel.json`, stops it from contacting any other site, so a video could not be sent elsewhere even by mistake.

The server code is in `api`. It never handles videos.

## Hosting

On Vercel, `vercel.json` sets everything. Elsewhere, the photo dashboard needs a host that can run `api`; without it the site still works, with the built-in drawing.


Serve `dist` over HTTPS with these headers, and ideally the others in `vercel.json`. Without them everything works, but a computer without WebGPU scans on one thread.

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

The two `person-*.onnx` files are about 62 MB each, and `fast-240-q8.onnx`, for devices without WebGPU, is 38 MB. A browser downloads only the one it needs, once. `tools/build_models.py` and `tools/build_fast_models.py` rebuild them, in that order.

## Credits

Outlines: [RF-DETR](https://github.com/roboflow/rf-detr) by Roboflow (Apache-2.0), modified, run with [ONNX Runtime Web](https://onnxruntime.ai) (MIT). Faces: [Human](https://github.com/vladmandic/human) (MIT), with models from Google MediaPipe and HSE University (Apache-2.0). Video: [Mediabunny](https://mediabunny.dev) (MPL-2.0). Type: Schibsted Grotesk and Kufam (OFL). Home page movement: [GSAP](https://gsap.com) (GreenSock's no-charge licence).

Sources, changes and full licence texts are in [THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES/README.md). Include that folder if you host a build.
