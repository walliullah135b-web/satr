import { ALL_FORMATS, BlobSource, Input, VideoSampleSink } from 'mediabunny';
import type { FaceReply, FaceRequest } from './face.worker';
import { FLOW_LONG } from './flow';
import type { FlowReply, FlowRequest } from './flow.worker';
import { area, guessHead, join, overlap, shared, type Grid, type Patch } from './masks';
import { loadNet, NET, readPeople, WHOLE, type Net, type Region, type Sighting } from './net';
import { describe, Tracker, type Live, type Span } from './track';

export interface ScanRequest { file: File; thorough: boolean }
export interface ScanResult {
  grid: Grid;
  /** Presentation time of every frame, in seconds. */
  times: Float64Array;
  spans: Span[];
}
export type ScanMessage =
  | { type: 'loading'; part: number }
  | { type: 'progress'; done: number; found: number; accelerated: boolean }
  | { type: 'done'; result: ScanResult; stats: Record<string, number> }
  | { type: 'error'; message: string };

const say = (m: ScanMessage, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

interface Frame { big: OffscreenCanvas; small: Uint8ClampedArray; cut: boolean }
interface Seen { people: Sighting[]; looks: Map<Sighting, Float32Array> }

/** Frames to decode before they are needed. */
const AHEAD = 12;

/** Below this, a gap between two looks is split and the network runs again in the middle. */
const AGREE = 0.85;

/** A one-frame gap is the easiest to fill, so it needs less agreement than a longer one. */
const AGREE_SHORT = 0.7;

let loaded: Promise<Net> | null = null;
/** Motion is worked out on spare processor cores, a few frames ahead of the scan. */
let movers: Worker[] = [];
/** Faces are read alongside the scan, never in its way. */
let faceWorker: Worker | null = null;

self.onmessage = async (e: MessageEvent<ScanRequest>) => {
  try {
    faceWorker ??= new Worker(new URL('./face.worker.ts', import.meta.url), { type: 'module' });
    if (!movers.length) {
      const n = Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 4) - 3));
      movers = Array.from({ length: n }, () => new Worker(new URL('./flow.worker.ts', import.meta.url), { type: 'module' }));
    }
    loaded ??= loadNet((part) => say({ type: 'loading', part }));
    await new Scan(await loaded, faceWorker, movers, e.data).run();
  } catch (err) {
    loaded = null;
    say({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};

/** A face being read: who it should be, and where they were at the time. */
interface Asked { id: number; live: Live; frame: number; patch: Patch; x: number; y: number; side: number; full: boolean; crop: OffscreenCanvas }

class Scan {
  private frames = new Map<number, Frame>();
  private steps = new Map<number, Promise<FlowReply>>();
  private waiting = new Map<number, (r: FlowReply) => void>();
  private seen = new Map<number, Promise<Seen>>();
  private pool: OffscreenCanvas[] = [];
  private times: number[] = [];
  private ended = false;
  private samples!: AsyncGenerator<import('mediabunny').VideoSample, void, unknown>;
  private grid!: Grid;
  private tracker!: Tracker;
  private fps = 30;
  private big!: Grid;
  private flow!: Grid;
  private flowCanvas!: OffscreenCanvasRenderingContext2D;
  private netCanvas = new OffscreenCanvas(NET, NET).getContext('2d', { willReadFrequently: true })!;
  private asked: Asked | null = null;
  private faceDone: (() => void) | null = null;
  private now = 0;
  private split = false;
  private lastSweep = -1e9;
  private stats = { frames: 0, looks: 0, crops: 0, faces: 0, flowMs: 0, planMs: 0, netMs: 0, decodeMs: 0, totalMs: 0 };

  constructor(private net: Net, private faces: Worker, private movers: Worker[], private req: ScanRequest) {
    for (const m of movers) m.onmessage = ({ data }: MessageEvent<FlowReply>) => { this.waiting.get(data.id)?.(data); this.waiting.delete(data.id); };
    faces.onmessage = ({ data }: MessageEvent<FaceReply>) => this.hear(data);
  }

  async run() {
    const t0 = performance.now();
    const input = new Input({ source: new BlobSource(this.req.file), formats: ALL_FORMATS });
    try {
      const video = (await input.getPrimaryVideoTrack())!;
      const W = await video.getDisplayWidth();
      const H = await video.getDisplayHeight();
      const duration = await video.computeDuration();
      this.fps = Math.min(240, Math.max(1, (await video.computePacketStats(120)).averagePacketRate || 30));
      const fit = (long: number): Grid => {
        const k = long / Math.max(W, H);
        return { w: Math.max(16, Math.round((W * k) / 2) * 2), h: Math.max(16, Math.round((H * k) / 2) * 2) };
      };
      this.flow = fit(FLOW_LONG);
      this.grid = this.req.thorough ? fit(320) : this.flow;
      this.big = fit(Math.min(Math.max(W, H), this.req.thorough ? 1600 : 960));
      this.flowCanvas = new OffscreenCanvas(this.flow.w, this.flow.h).getContext('2d', { willReadFrequently: true })!;
      this.flowCanvas.imageSmoothingQuality = 'medium';
      this.tracker = new Tracker(this.grid, this.fps);
      this.samples = new VideoSampleSink(video).samples();

      const longest = Math.max(1, Math.round(this.fps * 0.2));
      let gap = Math.max(1, longest >> 1);
      let a = 0;
      if (!(await this.have(0))) throw new Error('That video has no frames.');
      await this.begin(0);
      let told = 0;
      while (await this.have(a + 1)) {
        if (this.frames.get(a + 1)!.cut) {
          this.tracker.cut();
          this.forget(a + 1);
          await this.begin(++a);
          continue;
        }
        let c = a + 1;
        while (c < a + gap && (await this.have(c + 1)) && !this.frames.get(c + 1)!.cut) c++;
        this.split = false;
        await this.advance(a, c);
        // Calm footage earns longer gaps; busy footage goes back to short ones.
        gap = this.split ? Math.max(1, gap >> 1) : Math.min(longest, gap + 1);
        a = c;
        this.forget(a);
        const now = performance.now();
        if (now - told > 120) {
          told = now;
          say({ type: 'progress', done: Math.min(1, this.times[a] / duration), found: this.tracker.count, accelerated: this.net.accelerated });
        }
      }

      // Wait for the last face, but not forever: a lost worker must not hang a finished scan.
      if (this.asked) await Promise.race([new Promise<void>((ok) => { this.faceDone = ok; }), new Promise((ok) => setTimeout(ok, 1500))]);
      const spans: Span[] = [];
      for (const s of this.tracker.finish()) spans.push({ ...s, thumb: s.thumb ? await toUrl(s.thumb) : '' });
      this.stats.frames = this.times.length;
      this.stats.totalMs = performance.now() - t0;
      const result: ScanResult = { grid: this.grid, times: Float64Array.from(this.times), spans };
      say({ type: 'done', result, stats: this.stats }, [
        result.times.buffer, ...spans.flatMap((s) => s.runs.flatMap((r) => [r.offsets.buffer, r.bytes.buffer])),
      ]);
    } finally {
      await this.samples?.return?.(undefined);
      input.dispose();
    }
  }

  private reading: Promise<unknown> = Promise.resolve();

  /** Decode up to frame i. False when the video ends first. */
  private async have(i: number): Promise<boolean> {
    if (i < this.ready) return true;
    const turn = this.reading.then(() => this.decode(i));
    this.reading = turn.catch(() => {});
    return turn;
  }

  private ahead(i: number) { return this.have(i).catch(() => {}); }

  /** Frames below this are decoded and have had their cut check. */
  private ready = 0;

  private async decode(i: number): Promise<boolean> {
    while (this.times.length <= i && !this.ended) {
      const t0 = performance.now();
      const { value: sample, done } = await this.samples.next();
      if (done || !sample) { this.ended = true; break; }
      const n = this.times.length;
      this.times.push(sample.timestamp);
      const big = this.pool.pop() ?? new OffscreenCanvas(this.big.w, this.big.h);
      sample.draw(big.getContext('2d')!, 0, 0, big.width, big.height);
      sample.draw(this.flowCanvas, 0, 0, this.flow.w, this.flow.h);
      sample.close();
      const small = this.flowCanvas.getImageData(0, 0, this.flow.w, this.flow.h).data;
      this.stats.decodeMs += performance.now() - t0;
      const frame: Frame = { big, small, cut: false };
      this.frames.set(n, frame);
      if (n > 0) {
        this.measure(n - 1);
        frame.cut = await this.isCut(n);
      }
      this.ready = n + 1;
    }
    return i < this.ready;
  }

  /** A whip pan also changes every pixel, but motion explains it. Nothing explains a cut. */
  private async isCut(n: number) {
    const p = this.frames.get(n - 1);
    const q = this.frames.get(n)!;
    if (!p) return false;
    let sum = 0;
    for (let i = 0; i < q.small.length; i += 16) {
      sum += Math.abs(q.small[i] - p.small[i]) + Math.abs(q.small[i + 1] - p.small[i + 1]) + Math.abs(q.small[i + 2] - p.small[i + 2]);
    }
    const raw = sum / ((q.small.length / 16) * 3);
    if (raw < 10) return false;
    const { left } = await this.steps.get(n - 1)!;
    return left > 12 && left > raw * 0.42;
  }

  /** Ask for the motion between frames i and i + 1. Neighbouring pairs go to the same core, which can reuse half the work. */
  private measure(i: number) {
    const a = this.frames.get(i);
    if (!a || this.steps.has(i)) return;
    const b = this.frames.get(i + 1)!;
    this.steps.set(i, new Promise((ok) => this.waiting.set(i, ok)));
    const { w, h } = this.flow;
    this.movers[(i >> 2) % this.movers.length].postMessage({ id: i, w, h, a: a.small, b: b.small } satisfies FlowRequest);
  }

  private forget(before: number) {
    for (const [i, f] of this.frames) if (i < before) { this.pool.push(f.big); this.frames.delete(i); }
    for (const i of this.steps.keys()) if (i < before) this.steps.delete(i);
    for (const i of this.seen.keys()) if (i < before) this.seen.delete(i);
  }

  private async begin(i: number) {
    await this.accept(i, i, await this.look(i), []);
  }

  private async advance(a: number, c: number): Promise<void> {
    const pending = this.look(c);
    // While the GPU works on this frame, get the next few decoded and their motion under way.
    void this.ahead(c + AHEAD);
    const seen = await pending;
    const t0 = performance.now();
    const steps = await Promise.all(Array.from({ length: c - a }, (_, k) => this.steps.get(a + k)!));
    this.stats.flowMs += performance.now() - t0;
    const finest = this.fps > 40 ? 2 : 1;
    if (c - a > finest) {
      const plan = this.tracker.plan(seen.people, seen.people.map((p) => seen.looks.get(p)!), steps);
      if (plan.agree < (c - a > finest * 2 ? AGREE : AGREE_SHORT)) {
        this.split = true;
        const mid = (a + c) >> 1;
        await this.advance(a, mid);
        return this.advance(mid, c);
      }
    }
    await this.accept(a, c, seen, steps);
  }

  private async accept(a: number, c: number, seen: Seen, steps: FlowReply[]) {
    const t0 = performance.now();
    const plan = this.tracker.plan(seen.people, seen.people.map((p) => seen.looks.get(p)!), steps);
    const owners = this.tracker.commit(plan, a, c, steps, seen.looks);
    this.stats.planMs += performance.now() - t0;
    this.now = c;
    const sure = [...owners].filter(([s]) => s.score > 0.5);
    for (const [s, l] of sure) this.portrait(c, s.patch, l);
    if (this.asked) return;
    const k = this.big.w / this.grid.w;
    const turn = sure
      .filter(([s, l]) => c >= l.faceNext && s.patch.h * k > 70 && s.patch.w * k > 26)
      .sort(([, p], [, q]) => p.faceNext - q.faceNext || q.size - p.size)[0];
    if (turn) this.ask(c, turn[0].patch, turn[1]);
  }

  /** Send the top of one person's outline to the face reader. */
  private ask(i: number, p: Patch, l: Live) {
    const { big } = this.frames.get(i)!;
    const k = big.width / this.grid.w;
    const side = Math.max(Math.min(p.h * 0.62, p.w * 1.5), p.w * 0.9);
    const x = p.x + p.w / 2 - side / 2;
    const y = p.y - side * 0.1;
    const crop = new OffscreenCanvas(256, 256);
    crop.getContext('2d')!.drawImage(big, x * k, y * k, side * k, side * k, 0, 0, 256, 256);
    const full = l.votes.count < 5;
    const asked: Asked = { id: ++this.stats.faces, live: l, frame: i, patch: p, x, y, side, full, crop };
    this.asked = asked;
    void createImageBitmap(crop).then((image) => this.faces.postMessage({ id: asked.id, image, full } satisfies FaceRequest, [image]));
  }

  private hear({ id, face: f }: FaceReply) {
    const q = this.asked;
    if (!q || q.id !== id) return;
    this.asked = null;
    const { live: l, patch: p } = q;
    let found = false;
    if (f) {
      const face = { x: q.x + f.x * q.side, y: q.y + f.y * q.side, w: f.w * q.side, h: f.h * q.side };
      const cx = Math.round(face.x + face.w / 2) - p.x;
      const cy = Math.round(face.y + face.h / 2) - p.y;
      const likely = guessHead(p);
      // The face has to belong to this outline, not to whoever is standing behind, and suit its size:
      // the back of a shirt can pass for a giant face.
      if (face.h < likely.h * 1.9 && face.w < likely.w * 2.1 && cx >= 0 && cy >= 0 && cx < p.w && cy < p.h && p.a[cy * p.w + cx] > 100) {
        found = true;
        // They may have moved while we were reading. The top middle of the outline says by how much.
        const n = l.patch;
        this.tracker.setHead(l, { ...face, x: face.x + n.x + n.w / 2 - p.x - p.w / 2, y: face.y + n.y - p.y }, q.frame);
        if (q.full) {
          l.votes.woman += f.woman;
          l.votes.man += f.man;
          l.votes.count++;
          if (f.print.length && face.h * (this.big.w / this.grid.w) > 36) l.print = mean(l.print, f.print, l.prints++);
        }
        const worth = area(p) * 2;
        if (worth > l.best) {
          l.best = worth;
          const z = Math.min(256, f.h * 256 * 2.8);
          const px = clamp((f.x + f.w / 2) * 256 - z / 2, 0, 256 - z);
          const py = clamp((f.y + f.h * 0.6) * 256 - z / 2, 0, 256 - z);
          l.thumb = new OffscreenCanvas(112, 112);
          l.thumb.getContext('2d')!.drawImage(q.crop, px, py, z, z, 0, 0, 112, 112);
        }
      }
    }
    l.misses = found ? 0 : l.misses + 1;
    l.faceNext = this.now + this.fps * (found ? (l.votes.count < 5 ? 0.15 : 0.5) : Math.min(2, 0.25 * 2 ** l.misses));
    this.faceDone?.();
  }

  /** Keep the clearest picture of each person for the list. */
  private portrait(i: number, p: Patch, l: Live) {
    const worth = area(p);
    if (worth <= l.best * 1.3) return;
    l.best = worth;
    const { big } = this.frames.get(i)!;
    const k = big.width / this.grid.w;
    const side = Math.min(big.width, big.height, Math.min(p.w * 1.2, p.h) * k);
    const x = clamp((p.x + p.w / 2) * k - side / 2, 0, big.width - side);
    const y = clamp(p.y * k, 0, big.height - side);
    l.thumb = new OffscreenCanvas(112, 112);
    l.thumb.getContext('2d')!.drawImage(big, x, y, side, side, 0, 0, 112, 112);
  }

  private look(i: number): Promise<Seen> {
    let s = this.seen.get(i);
    if (!s) { s = this.detect(i); this.seen.set(i, s); }
    return s;
  }

  private async infer(big: OffscreenCanvas, r: Region, floor: number) {
    const c = this.netCanvas;
    c.imageSmoothingQuality = 'medium';
    c.drawImage(big, r.x * big.width, r.y * big.height, r.w * big.width, r.h * big.height, 0, 0, NET, NET);
    const rgba = new Uint8Array(c.getImageData(0, 0, NET, NET).data.buffer);
    const t0 = performance.now();
    const raw = await this.net.run(rgba);
    this.stats.netMs += performance.now() - t0;
    return { people: readPeople(raw, r, this.grid, floor), rgba };
  }

  private async detect(i: number): Promise<Seen> {
    const { big } = this.frames.get(i)!;
    this.stats.looks++;
    const { people: raw, rgba } = await this.infer(big, WHOLE, 0.2);
    let people = tidy(raw);
    if (this.req.thorough) people = await this.lookCloser(i, big, people);
    const least = (this.grid.w * this.grid.h) / 4000;
    people = people.filter((p) => area(p.patch) >= least && p.patch.h >= 3);
    const looks = new Map(people.map((p) => [p, describe(p.patch, rgba, NET, this.grid)]));
    return { people, looks };
  }

  /** Thorough scan: give each person, and now and then each half of the picture, the network's full attention. */
  private async lookCloser(i: number, big: OffscreenCanvas, people: Sighting[]) {
    const G = this.grid;
    const regions: (Region & { of: Sighting[] })[] = [];
    for (const s of [...people].sort((a, b) => area(b.patch) - area(a.patch))) {
      if (s.score < 0.3) continue;
      const p = s.patch;
      let w = Math.max(p.w * 1.4, p.h * 0.8, G.w * 0.12);
      let h = Math.max(p.h * 1.3, p.w * 0.6, G.h * 0.2);
      w = Math.min(G.w, w);
      h = Math.min(G.h, h);
      const r = { x: clamp(p.x + p.w / 2 - w / 2, 0, G.w - w) / G.w, y: clamp(p.y + p.h / 2 - h / 2, 0, G.h - h) / G.h, w: w / G.w, h: h / G.h, of: [s] };
      const near = regions.find((q) => {
        const u = union(q, r);
        return u.w * u.h < (q.w * q.h + r.w * r.h) * 0.9;
      });
      if (near) { Object.assign(near, union(near, r)); near.of.push(s); } else regions.push(r);
    }
    const out = new Map(people.map((p) => [p, p]));
    for (const r of regions.filter((q) => q.w * q.h < 0.55).slice(0, 4)) {
      this.stats.crops++;
      const { people: closer } = await this.infer(big, r, 0.3);
      for (const s of r.of) {
        const hit = closer.map((c) => ({ c, o: overlap(c.patch, s.patch) })).sort((a, b) => b.o - a.o)[0];
        if (hit && hit.o > 0.55) {
          // A crop can cut off a foot the wide view was sure of, so the close-up adds to it and never replaces it.
          out.set(s, { score: Math.max(s.score, hit.c.score), patch: join(hit.c.patch, s.patch, 150) });
        }
      }
    }
    let all = [...out.values()];
    if (Math.abs(i - this.lastSweep) > this.fps * 0.5) {
      this.lastSweep = i;
      const wide = big.width >= big.height;
      for (const at of [0, 0.4]) {
        this.stats.crops++;
        const r: Region = wide ? { x: at, y: 0, w: 0.6, h: 1 } : { x: 0, y: at, w: 1, h: 0.6 };
        const { people: more } = await this.infer(big, r, 0.45);
        all = all.concat(more.filter((m) => all.every((s) => shared(m.patch, s.patch) < 0.4 * Math.min(area(m.patch), area(s.patch)))));
      }
    }
    return tidy(all);
  }
}

/** The network sometimes reports one person twice, such as once with their legs and once without. Make those one. */
function tidy(found: Sighting[]): Sighting[] {
  const kept: Sighting[] = [];
  for (const s of [...found].sort((a, b) => b.score - a.score)) {
    const n = area(s.patch);
    if (!n) continue;
    let known = false;
    for (const k of kept) {
      const m = area(k.patch);
      const c = shared(k.patch, s.patch);
      const same = c / (n + m - c) > 0.6;
      if (same && s.score > 0.25) k.patch = join(k.patch, s.patch, 100);
      if (same || c / Math.min(n, m) > 0.85) { known = true; break; }
    }
    if (!known) kept.push({ ...s });
  }
  return kept;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function union(a: Region, b: Region): Region {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

function mean(have: Float32Array | null, add: number[], n: number) {
  const out = new Float32Array(add.length);
  let len = 0;
  for (let i = 0; i < add.length; i++) {
    out[i] = ((have?.[i] ?? 0) * Math.min(n, 20) + add[i]) / (Math.min(n, 20) + 1);
    len += out[i] * out[i];
  }
  len = Math.sqrt(len) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= len;
  return out;
}

async function toUrl(c: OffscreenCanvas) {
  const b = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.75 })).arrayBuffer());
  let s = '';
  for (const v of b) s += String.fromCharCode(v);
  return `data:image/jpeg;base64,${btoa(s)}`;
}
