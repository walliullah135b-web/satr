import {
  ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output, Quality, StreamTarget,
  type StreamTargetChunk, type VideoSample,
} from 'mediabunny';
import type { Edits, Person } from '../types';
import { Composer, drawShapes, frameAt } from './compose';
import { Painter } from './paint';
import type { ScanResult } from './scan.worker';

export interface ExportRequest { file: File; scan: ScanResult; people: Person[]; edits: Edits }
export type ExportMessage =
  | { type: 'progress'; done: number; fps: number }
  | { type: 'done'; file: Blob; seconds: number; frames: number }
  | { type: 'error'; message: string };

const say = (m: ExportMessage) => (self as unknown as Worker).postMessage(m);
const NAME = 'satr-export.mp4';

/** A file in the browser's private storage, so a long video never has to fit in memory. */
async function diskFile() {
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(NAME).catch(() => {});
    const handle = await root.getFileHandle(NAME, { create: true });
    const access = await (handle as unknown as { createSyncAccessHandle(): Promise<{ write(b: Uint8Array, o: { at: number }): number; flush(): void; close(): void }> }).createSyncAccessHandle();
    let open = true;
    const close = () => { if (open) { open = false; access.flush(); access.close(); } };
    const stream = new WritableStream<StreamTargetChunk>({
      write({ data, position }) {
        if (access.write(data, { at: position }) < data.byteLength) throw new Error('There is not enough free disk space for the finished video.');
      },
      close,
      abort: close,
    });
    return { target: new StreamTarget(stream, { chunked: true, chunkSize: 8 * 2 ** 20 }), read: () => handle.getFile(), close };
  } catch {
    return null;
  }
}

self.onmessage = async (e: MessageEvent<ExportRequest>) => {
  const { file, scan, people, edits } = e.data;
  const t0 = performance.now();
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const disk = await diskFile();
  const memory = new BufferTarget();
  try {
    const track = (await input.getPrimaryVideoTrack())!;
    const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
    const canvas = new OffscreenCanvas(even(await track.getDisplayWidth()), even(await track.getDisplayHeight()));
    const upright = (await track.getRotation()) === 0;
    const painter = new Painter(canvas);
    const composer = new Composer(scan);
    const z = Math.min(1, 960 / Math.max(canvas.width, canvas.height));
    const shapes = new OffscreenCanvas(Math.round(canvas.width * z), Math.round(canvas.height * z)).getContext('2d')!;
    const turned = upright ? null : new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')!;
    const duration = await input.computeDuration();
    // The picture is encoded a second time, so give it more room than the first had, or the untouched parts would soften.
    const { averageBitrate, averagePacketRate } = await track.computePacketStats(300);
    const old = (await track.getCodec()) === 'avc';
    const bitrate = Math.round(Math.min(120e6, Math.max(canvas.width * canvas.height * averagePacketRate * 0.13, averageBitrate * (old ? 1.6 : 2.4))));
    let frames = 0;
    let told = 0;

    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: disk ? false : 'in-memory' }),
      target: disk?.target ?? memory,
    });
    const conversion = await Conversion.init({
      input,
      output,
      video: {
        codec: 'avc',
        forceTranscode: true,
        allowTransformationMetadata: false,
        width: canvas.width,
        height: canvas.height,
        fit: 'fill',
        quality: new Quality({ bitrate }),
        hardwareAcceleration: 'prefer-hardware',
        process: (sample: VideoSample) => {
          const t = sample.timestamp;
          const any = composer.compose(frameAt(scan.times, t), t, people, edits);
          const drawn = drawShapes(shapes, t, edits, people, scan);
          const job = { mask: any ? composer.mask : null, grid: scan.grid, shapes: drawn ? shapes.canvas : null, look: edits.look, view: 'result' as const };
          if (turned) {
            sample.draw(turned, 0, 0, canvas.width, canvas.height);
            painter.paint(turned.canvas, job);
          } else {
            const f = sample.toVideoFrame();
            painter.paint(f, job);
            f.close();
          }
          frames++;
          const now = performance.now();
          if (now - told > 200) {
            told = now;
            say({ type: 'progress', done: Math.min(1, t / duration), fps: frames / ((now - t0) / 1000) });
          }
          return canvas;
        },
      },
    });
    if (!conversion.isValid || !conversion.utilizedTracks.some((t) => t.type === 'video')) {
      throw new Error('This browser can’t encode the finished video. Chrome or Edge on a computer usually can.');
    }
    const lost = conversion.discardedTracks.find((d) => d.track.type === 'audio');
    if (lost) throw new Error('The sound in this video can’t be carried into an MP4 by this browser.');
    await conversion.execute();
    disk?.close();
    const blob = disk ? await disk.read() : new Blob([memory.buffer!], { type: 'video/mp4' });
    say({ type: 'done', file: blob, seconds: (performance.now() - t0) / 1000, frames });
  } catch (err) {
    disk?.close();
    say({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  } finally {
    input.dispose();
  }
};
