import type * as Ort from 'onnxruntime-web';
import gpuWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import gpuThread from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import cpuWasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import cpuThread from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import { trim, type Grid, type Patch } from './masks';

/** Input size of the exact network. Fast Mode uses the smaller ones. */
const EXACT = 384;
const PEOPLE = 24;

export interface Sighting { score: number; patch: Patch }
/** Part of the picture, as fractions of it. */
export interface Region { x: number; y: number; w: number; h: number }
export const WHOLE: Region = { x: 0, y: 0, w: 1, h: 1 };

export interface Raw { score: Float32Array; boxes: Float32Array; masks: Float32Array }
export interface Net {
  /** False when the processor does the work. */
  accelerated: boolean;
  /** Milliseconds one look takes on this device, measured while loading. */
  cost: number;
  run(rgba: Uint8ClampedArray, size: number): Promise<Raw>;
  close(): Promise<void>;
}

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

const folder = () => `${import.meta.env.BASE_URL}models/`;

/**
 * The network library, in the version that suits. The one for the processor is half the size.
 * Its helper threads start from their own file. Left to itself, the built app would start them from the scanner's,
 * and each would begin another scanner.
 */
async function library(gpu: boolean, threads = 1): Promise<typeof Ort> {
  const ort = (gpu ? await import('onnxruntime-web/webgpu') : await import('onnxruntime-web/wasm')) as unknown as typeof Ort;
  const at = (u: string) => new URL(u, import.meta.url).href;
  ort.env.wasm.wasmPaths = gpu ? { wasm: at(gpuWasm), mjs: at(gpuThread) } : { wasm: at(cpuWasm), mjs: at(cpuThread) };
  ort.env.logLevel = 'error';
  // The graphics card needs no helper threads, and in some browsers waiting for them to start never ends.
  ort.env.wasm.numThreads = threads;
  return ort;
}

/** Threads for the processor: one core stays free, so the page keeps answering. One only, where threads are not allowed or do not start. */
async function threads(): Promise<number> {
  const n = Math.min(4, (navigator.hardwareConcurrency || 2) - 1);
  if (!self.crossOriginIsolated || n < 2) return 1;
  // Started the same way the library starts its own: from a file, inside this worker. Some browsers allow only other ways.
  const w = new Worker(new URL('./probe.worker.ts', import.meta.url), { type: 'module' });
  const works = await new Promise<boolean>((ok) => {
    w.onmessage = () => ok(true);
    w.onerror = () => ok(false);
    setTimeout(() => ok(false), 4000);
    w.postMessage(new SharedArrayBuffer(4));
  });
  w.terminate();
  return works ? n : 1;
}

type Adapter = { features: Set<string>; info?: { isFallbackAdapter?: boolean } };
async function findGpu(): Promise<Adapter | null> {
  const gpu = (navigator as { gpu?: { requestAdapter(o?: object): Promise<Adapter | null> } }).gpu;
  return (await gpu?.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null)) ?? null;
}

const read = (out: Ort.InferenceSession.OnnxValueMapType): Raw =>
  ({ score: out.score.data as Float32Array, boxes: out.boxes.data as Float32Array, masks: out.masks.data as Float32Array });

/** The first run compiles shaders, and shows whether this device really copes with the model. The best of the next few says how fast it is. */
async function time(net: Pick<Net, 'run' | 'accelerated'>, size: number) {
  const grey = new Uint8ClampedArray(size * size * 4).fill(127);
  const t0 = performance.now();
  const first = await net.run(grey, size);
  if (!first.score.every(Number.isFinite)) throw new Error('This device returned invalid results.');
  // The first run also sets things up. On a processor slow enough to notice, one run has to do.
  const spent = performance.now() - t0;
  let best = net.accelerated || spent < 2500 ? Infinity : spent;
  for (let i = 0; i < (net.accelerated ? 3 : 1) && (best === Infinity || best < 700); i++) {
    const t = performance.now();
    await net.run(grey, size);
    best = Math.min(best, performance.now() - t);
  }
  return best;
}

/** The exact network, for Standard and Thorough. */
export async function loadExact(onProgress: (p: number) => void): Promise<Net> {
  const start = async (file: string, provider: 'webgpu' | 'wasm') => {
    const gpu = provider === 'webgpu';
    const ort = await library(gpu, gpu ? 1 : await threads());
    const session = await ort.InferenceSession.create(await download(folder() + file, onProgress), { executionProviders: [provider], logSeverityLevel: 3 });
    const net: Net = {
      accelerated: gpu,
      cost: 0,
      run: async (rgba) => read(await session.run({ rgba: new ort.Tensor('uint8', new Uint8Array(rgba.buffer), [1, EXACT, EXACT, 4]) })),
      close: () => session.release(),
    };
    net.cost = await time(net, EXACT);
    return net;
  };
  const adapter = await findGpu();
  if (adapter) {
    const tries = adapter.features.has('shader-f16') ? ['person-f16.onnx', 'person-f32.onnx'] : ['person-f32.onnx'];
    for (const file of tries) {
      try { return await start(file, 'webgpu'); } catch (e) { console.warn(`Satr: ${file} did not run on this GPU.`, e); }
    }
  }
  return start('person-f32.onnx', 'wasm');
}

/** Ways to run the fast network, and the file holding each one's weights. */
const ENGINES = {
  'gpu-f16': { provider: 'webgpu', kind: 'f16', weights: 'person-f16.onnx' },
  'gpu-f32': { provider: 'webgpu', kind: 'f32', weights: 'person-f32.onnx' },
  webnn: { provider: 'webnn', kind: 'f32', weights: 'person-f32.onnx' },
  cpu: { provider: 'wasm', kind: 'q8', weights: 'fast-240-q8.onnx' },
} as const;
type Engine = keyof typeof ENGINES;

/** A look this quick, in milliseconds, is good enough not to go hunting for something better. */
const QUICK = 350;

/** What worked best on this device last time, and how fast it was, so it is only worked out once for each browser version. */
interface Known { engine: Engine; cost: number }
const NOTE = '/satr-engine';
async function recall(): Promise<Known | null> {
  try {
    const note = await (await (await caches.open('satr-models-1')).match(NOTE))?.json();
    return note?.browser === navigator.userAgent && note.engine in ENGINES && note.cost > 0 ? note : null;
  } catch { return null; }
}
async function remember(known: Known) {
  try { await (await caches.open('satr-models-1')).put(NOTE, Response.json({ ...known, browser: navigator.userAgent })); } catch { /* worked out again next time */ }
}

async function startFast(engine: Engine, onProgress: (p: number) => void, cost = 0): Promise<Net> {
  const { provider, kind, weights } = ENGINES[engine];
  const ort = await library(provider !== 'wasm', provider === 'wasm' ? await threads() : 1);
  let lent: Uint8Array | null = await download(folder() + weights, onProgress);
  const sessions = new Map<number, Promise<Ort.InferenceSession>>();
  const open = (size: number) => {
    let s = sessions.get(size);
    if (!s) {
      s = (async () => {
        const name = `fast-${size}-${kind}.onnx`;
        const data = lent ?? (await download(folder() + weights, () => {}));
        lent = null;
        const whole = name === weights;
        return ort.InferenceSession.create(whole ? data : await download(folder() + name, () => {}), {
          executionProviders: [provider === 'webnn' ? { name: 'webnn', deviceType: 'gpu' } : provider],
          ...(whole ? {} : { externalData: [{ path: weights, data }] }),
          logSeverityLevel: 3,
        });
      })();
      sessions.set(size, s);
    }
    return s;
  };
  const net: Net = {
    accelerated: provider !== 'wasm',
    cost: 0,
    async run(rgba, size) {
      const session = await open(size);
      return read(await session.run({ rgba: new ort.Tensor('float32', new Float32Array(rgba), [1, size, size, 4]) }));
    },
    async close() { for (const s of sessions.values()) await (await s.catch(() => null))?.release(); },
  };
  try { net.cost = cost || (await time(net, 240)); } catch (e) { await net.close().catch(() => {}); throw e; }
  return net;
}

/** Fast Mode's network, on whatever runs it fastest here: graphics card, built-in accelerator or processor. */
export async function loadFast(onProgress: (p: number) => void): Promise<Net> {
  const known = await recall();
  const adapter = await findGpu();
  // A fallback adapter is the processor pretending to be a graphics card, and slower than asking it directly.
  const real = adapter && !adapter.info?.isFallbackAdapter;
  const list: Engine[] = [];
  if (real && adapter.features.has('shader-f16')) list.push('gpu-f16');
  if (real) list.push('gpu-f32');
  if ('ml' in navigator) list.push('webnn');
  list.push('cpu');
  if (known && list.includes(known.engine)) {
    try { return await startFast(known.engine, onProgress, known.cost); } catch (e) { console.warn(`Satr: ${known.engine} no longer works here.`, e); }
  }
  let best: { engine: Engine; net: Net } | null = null;
  let last: unknown;
  for (const engine of list) {
    // Full precision on the same graphics card is never quicker than half.
    if (engine === 'gpu-f32' && best) continue;
    try {
      const net = await startFast(engine, onProgress);
      console.debug('Satr engine', engine, Math.round(net.cost), 'ms a look');
      if (!best || net.cost < best.net.cost) { await best?.net.close().catch(() => {}); best = { engine, net }; } else await net.close();
      if (best.net.cost < QUICK) break;
    } catch (e) { last = e; console.warn(`Satr: ${engine} did not run here.`, e); }
  }
  if (!best) throw last instanceof Error ? last : new Error('The detector could not start.');
  await remember({ engine: best.engine, cost: best.net.cost });
  return best.net;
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
  const MASK = Math.sqrt(raw.masks.length / PEOPLE);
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
