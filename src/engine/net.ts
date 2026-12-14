import * as ort from 'onnxruntime-web/webgpu';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import threadUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import { trim, type Grid, type Patch } from './masks';

export const NET = 384;
const MASK = NET / 4;
const PEOPLE = 24;

export interface Sighting { score: number; patch: Patch }
/** Part of the picture, as fractions of it. */
export interface Region { x: number; y: number; w: number; h: number }
export const WHOLE: Region = { x: 0, y: 0, w: 1, h: 1 };

export interface Net { accelerated: boolean; run(rgba: Uint8Array): Promise<Raw>; close(): Promise<void> }
export interface Raw { score: Float32Array; boxes: Float32Array; masks: Float32Array }

async function download(url: string, onProgress: (p: number) => void): Promise<Uint8Array> {
  const store = await caches.open('satr-models-1').catch(() => null);
  const hit = await store?.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Could not load the detector (${res.status}).`);
  const total = Number(res.headers.get('content-length')) || 62_000_000;
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let got = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    onProgress(Math.min(1, got / total));
  }
  const blob = new Blob(parts);
  // Keeping a copy means the next visit needs no network at all.
  await store?.put(url, new Response(blob)).catch(() => {});
  return new Uint8Array(await blob.arrayBuffer());
}

export async function loadNet(onProgress: (p: number) => void): Promise<Net> {
  // Its helper threads start from this file. Left to itself, the built app would start them from the scanner's
  // own file, and each would begin another scanner.
  ort.env.wasm.wasmPaths = { wasm: wasmUrl, mjs: new URL(threadUrl, import.meta.url).href };
  ort.env.logLevel = 'error';
  const base = `${import.meta.env.BASE_URL}models/`;
  const gpu = (navigator as { gpu?: { requestAdapter(o?: object): Promise<{ features: Set<string> } | null> } }).gpu;
  const adapter = await gpu?.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);

  const start = async (file: string, provider: 'webgpu' | 'wasm') => {
    const bytes = await download(base + file, onProgress);
    const session = await ort.InferenceSession.create(bytes, { executionProviders: [provider], logSeverityLevel: 3 });
    const net: Net = {
      accelerated: provider === 'webgpu',
      async run(rgba) {
        const out = await session.run({ rgba: new ort.Tensor('uint8', rgba, [1, NET, NET, 4]) });
        return { score: out.score.data as Float32Array, boxes: out.boxes.data as Float32Array, masks: out.masks.data as Float32Array };
      },
      close: () => session.release(),
    };
    // The first run compiles shaders, and shows whether this GPU really copes with the model.
    const probe = await net.run(new Uint8Array(NET * NET * 4).fill(127));
    if (!probe.score.every(Number.isFinite)) throw new Error('The GPU returned invalid results.');
    return net;
  };

  if (adapter) {
    const tries = adapter.features.has('shader-f16') ? ['person-f16.onnx', 'person-f32.onnx'] : ['person-f32.onnx'];
    for (const file of tries) {
      try { return await start(file, 'webgpu'); } catch (e) { console.warn(`Satr: ${file} did not run on this GPU.`, e); }
    }
  }
  return start('person-f32.onnx', 'wasm');
}

/**
 * Lean a little toward covering. Measured on hand-drawn outlines, this picks up blurred hands and arms
 * the plain answer leaves out, for under one point of spill.
 */
const LEAN = 0.5;
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Turn raw output for one region into people on the mask grid. */
export function readPeople(raw: Raw, region: Region, grid: Grid, floor: number): Sighting[] {
  const out: Sighting[] = [];
  const gx = region.x * grid.w;
  const gy = region.y * grid.h;
  const gw = region.w * grid.w;
  const gh = region.h * grid.h;
  for (let k = 0; k < PEOPLE; k++) {
    const score = sigmoid(raw.score[k]);
    if (score < floor) break;
    const [cx, cy, bw, bh] = raw.boxes.subarray(k * 4, k * 4 + 4);
    const pad = 0.04;
    const x0 = Math.max(0, Math.floor(gx + (cx - bw * (0.5 + pad)) * gw) - 1);
    const y0 = Math.max(0, Math.floor(gy + (cy - bh * (0.5 + pad)) * gh) - 1);
    const x1 = Math.min(grid.w, Math.ceil(gx + (cx + bw * (0.5 + pad)) * gw) + 1);
    const y1 = Math.min(grid.h, Math.ceil(gy + (cy + bh * (0.5 + pad)) * gh) + 1);
    const w = x1 - x0;
    const h = y1 - y0;
    if (w < 2 || h < 2) continue;
    const m = raw.masks.subarray(k * MASK * MASK, (k + 1) * MASK * MASK);
    const a = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const v = Math.min(MASK - 1.001, Math.max(0, ((y0 + y + 0.5 - gy) / gh) * MASK - 0.5));
      const vy = v | 0;
      const ty = v - vy;
      for (let x = 0; x < w; x++) {
        const u = Math.min(MASK - 1.001, Math.max(0, ((x0 + x + 0.5 - gx) / gw) * MASK - 0.5));
        const ux = u | 0;
        const tx = u - ux;
        const i = vy * MASK + ux;
        const top = m[i] + (m[i + 1] - m[i]) * tx;
        const bot = m[i + MASK] + (m[i + MASK + 1] - m[i + MASK]) * tx;
        a[y * w + x] = sigmoid(top + (bot - top) * ty + LEAN) * 255 + 0.5;
      }
    }
    const patch = trim({ x: x0, y: y0, w, h, a });
    if (patch) out.push({ score, patch });
  }
  return out;
}
