import { ALL_FORMATS, BlobSource, Input, VideoSampleSink } from 'mediabunny';
import type { FaceReply, FaceRequest } from './face.worker';
import { CELL, type Focus } from './flow';
import type { FlowReply, FlowRequest } from './flow.worker';
import { area, guessHead, join, overlap, shared, spread, type Grid, type Patch } from './masks';
import { loadExact, loadFast, readPeople, WHOLE, type Net, type Region, type Sighting } from './net';
import { Pace, watchStrain, type Mode } from './pace';
import { describe, Tracker, type Live, type Plan, type Span } from './track';

export interface ScanRequest { file: File; mode: Mode }
/** Sent once, before the first request: lines to the workers that measure motion and read faces. */
export interface ScanHelpers { faces: MessagePort; movers: MessagePort[] }
export interface ScanResult {
  grid: Grid;
  /** Presentation time of every frame, in seconds. */
  times: Float64Array;
  spans: Span[];
  /** How it was scanned. Missing from scans saved before there was a choice. */
  mode?: Mode;
}
export type ScanMessage =
  | { type: 'loading'; part: number }
  | { type: 'progress'; done: number; found: number; accelerated: boolean; easing: boolean }
  | { type: 'done'; result: ScanResult; stats: Record<string, number> }
  | { type: 'error'; message: string };

const say = (m: ScanMessage, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

interface Frame { big: OffscreenCanvas; small: Uint8ClampedArray; cut: boolean }
interface Seen { people: Sighting[]; looks: Map<Sighting, Float32Array> }

/** Readings of one face after which another hardly helps. */
const ENOUGH = 4;

let loaded: { fast: boolean; net: Promise<Net> } | null = null;
/** Motion is worked out on spare processor cores, a few frames ahead of the scan. */
let movers: MessagePort[] = [];
/** Faces are read alongside the scan, never in its way. */
let faces: MessagePort;

self.onmessage = async (e: MessageEvent<ScanRequest | ScanHelpers>) => {
  if ('movers' in e.data) { ({ movers, faces } = e.data); return; }
  try {
    const fast = e.data.mode === 'fast';
    if (loaded?.fast !== fast) {
      // One network at a time. Two would fill a phone's memory.
      const old = loaded;
      loaded = null;
      await old?.net.then((n) => n.close()).catch(() => {});
      const tell = (part: number) => say({ type: 'loading', part });
      loaded = { fast, net: fast ? loadFast(tell) : loadExact(tell) };
    }
    await new Scan(await loaded!.net, faces, movers, e.data).run();
  } catch (err) {
    loaded = null;
    say({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};

/** A face being read: who it should be, and where they were at the time. */
interface Asked { id: number; live: Live; frame: number; patch: Patch; x: number; y: number; side: number; full: boolean; crop: OffscreenCanvas; at: number; late?: boolean }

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
  private halfCanvas!: OffscreenCanvasRenderingContext2D;
  private canvases = new Map<number, OffscreenCanvasRenderingContext2D>();
  private pace: Pace;
  private fast: boolean;
  /** Frames decoded in one go. */
  private batch: number;
  /** Only every `stride`th frame is worked on. The rest are filled in at the end. */
  private stride = 1;
  private faceFree = 0;
  /** The last frame the network saw whole, to tell whether anything outside the people has changed since. */
  private wide: { frame: number; small: Uint8ClampedArray } | null = null;
  private asked: Asked | null = null;
  private faceDone: (() => void) | null = null;
  private now = 0;
  private kept = new Map<Live, Asked[]>();
  private keptCount = 0;
  private split = false;
  /** The frame before this one did not follow from the one before it. */
  private jumped = false;
  private lastSweep = -1e9;
  private stats = { frames: 0, looks: 0, crops: 0, faces: 0, flowMs: 0, planMs: 0, netMs: 0, decodeMs: 0, totalMs: 0, eased: 0, cost: 0 };

  constructor(private net: Net, private faces: MessagePort, private movers: MessagePort[], private req: ScanRequest) {
    this.fast = req.mode === 'fast';
    this.batch = this.fast ? 5 : 1;
    this.pace = new Pace(req.mode, net.cost);
    this.stats.cost = net.cost;
    for (const m of movers) m.onmessage = ({ data }: MessageEvent<FlowReply>) => { this.waiting.get(data.id)?.(data); this.waiting.delete(data.id); };
    faces.onmessage = ({ data }: MessageEvent<FaceReply>) => this.hear(data);
  }

  async run() {
    const t0 = performance.now();
    const input = new Input({ source: new BlobSource(this.req.file), formats: ALL_FORMATS });
    const unwatch = this.fast ? watchStrain((yes) => this.pace.strain(yes)) : () => {};
    const { setup } = this.pace;
    try {
      const video = (await input.getPrimaryVideoTrack())!;
      const W = await video.getDisplayWidth();
      const H = await video.getDisplayHeight();
      const duration = await video.computeDuration();
      this.fps = Math.min(240, Math.max(1, (await video.computePacketStats(120)).averagePacketRate || 30));
      this.stride = Math.max(1, Math.ceil(this.fps / setup.rate - 0.1));
      this.fps /= this.stride;
      const fit = (long: number): Grid => {
        const k = long / Math.max(W, H);
        return { w: Math.max(16, Math.round((W * k) / 2) * 2), h: Math.max(16, Math.round((H * k) / 2) * 2) };
      };
      this.flow = fit(setup.flow);
      this.grid = this.req.mode === 'thorough' ? fit(320) : this.fast ? fit(192) : this.flow;
      this.big = fit(Math.min(Math.max(W, H), setup.big));
      this.flowCanvas = new OffscreenCanvas(this.flow.w, this.flow.h * this.batch).getContext('2d', { willReadFrequently: !this.fast })!;
      this.flowCanvas.imageSmoothingQuality = 'medium';
      this.halfCanvas = new OffscreenCanvas(this.flow.w * 2, this.flow.h * 2).getContext('2d')!;
      this.halfCanvas.imageSmoothingQuality = 'medium';
      this.tracker = new Tracker(this.grid, this.fps, this.fast);
      this.samples = new VideoSampleSink(video).samples();

      const longest = () => Math.max(1, Math.round(this.fps * this.pace.now.gap));
      let gap = Math.max(1, longest() >> 1);
      let a = 0;
      if (!(await this.have(0))) throw new Error('That video has no frames.');
      await this.begin(0);
      let told = 0;
      while (await this.have(a + 1)) {
        if (this.frames.get(a + 1)!.cut) {
          this.tracker.cut();
          this.wide = null;
          this.forget(a + 1);
          await this.begin(++a);
          continue;
        }
        let c = a + 1;
        while (c < a + gap && (await this.have(c + 1)) && !this.frames.get(c + 1)!.cut) c++;
        this.split = false;
        await this.advance(a, c);
        // Calm footage earns longer gaps; busy footage goes back to short ones.
        gap = this.split ? Math.max(1, gap >> 1) : Math.min(longest(), gap + 1);
        a = c;
        this.forget(a);
        const now = performance.now();
        if (now - told > 120) {
          told = now;
          say({ type: 'progress', done: Math.min(1, this.times[a * this.stride] / duration), found: this.tracker.count, accelerated: this.net.accelerated, easing: this.pace.easing });
        }
      }

      await this.settleFace(this.fast ? 4000 : 1500);
      if (this.fast) await this.catchUp(Math.max(3000, (performance.now() - t0) * 0.3));
      const spans: Span[] = [];
      const total = this.times.length;
      for (const s of this.tracker.finish()) {
        const runs = s.runs.map((r) => spread(r, this.stride, total));
        const last = runs[runs.length - 1];
        spans.push({ ...s, runs, from: runs[0].first, to: last.first + last.offsets.length - 2, thumb: s.thumb ? await toUrl(s.thumb) : '' });
      }
      this.stats.frames = total;
      this.stats.eased = this.pace.eased;
      this.stats.totalMs = performance.now() - t0;
      const result: ScanResult = { grid: this.grid, times: Float64Array.from(this.times), spans, mode: this.req.mode };
      say({ type: 'done', result, stats: this.stats }, [
        result.times.buffer, ...spans.flatMap((s) => s.runs.flatMap((r) => [r.offsets.buffer, r.bytes.buffer])),
      ]);
    } finally {
      unwatch();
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
    const { w, h } = this.flow;
    while (this.ready <= i && !this.ended) {
      const t0 = performance.now();
      const bigs: OffscreenCanvas[] = [];
      while (bigs.length < this.batch && !this.ended) {
        const { value: sample, done } = await this.samples.next();
        if (done || !sample) { this.ended = true; break; }
        this.times.push(sample.timestamp);
        if ((this.times.length - 1) % this.stride) { sample.close(); continue; }
        const big = this.pool.pop() ?? new OffscreenCanvas(this.big.w, this.big.h);
        sample.draw(big.getContext('2d')!, 0, 0, big.width, big.height);
        const y = bigs.length * h;
        if (this.fast) {
          // From the picture that is already small: fetching the full frame a second time costs several times more.
          // In two steps, because one big step skips pixels and the result shimmers.
          this.halfCanvas.drawImage(big, 0, 0, w * 2, h * 2);
          this.flowCanvas.drawImage(this.halfCanvas.canvas, 0, 0, w * 2, h * 2, 0, y, w, h);
        } else sample.draw(this.flowCanvas, 0, y, w, h);
        sample.close();
        bigs.push(big);
      }
      if (!bigs.length) break;
      // Reading pixels back makes the processor wait for the graphics card, so do it once for the whole batch.
      const px = this.flowCanvas.getImageData(0, 0, w, h * bigs.length).data;
      this.stats.decodeMs += performance.now() - t0;
      for (const [k, big] of bigs.entries()) {
        const n = this.ready;
        const frame: Frame = { big, small: px.slice(k * w * h * 4, (k + 1) * w * h * 4), cut: false };
        this.frames.set(n, frame);
        if (n > 0) {
          const raw = this.change(n);
          this.measure(n - 1, raw < 10);
          // A cut is one jump. Jump after jump is an effect, such as a grainy dissolve, and people must stay covered through it.
          const jump = raw >= 10 && await this.isCut(n, raw);
          frame.cut = jump && !this.jumped;
          this.jumped = jump;
        }
        this.ready = n + 1;
      }
    }
    return i < this.ready;
  }

  /** Average difference between frame n and the one before. */
  private change(n: number) {
    const p = this.frames.get(n - 1);
    const q = this.frames.get(n)!;
    if (!p) return 0;
    let sum = 0;
    for (let i = 0; i < q.small.length; i += 16) {
      sum += Math.abs(q.small[i] - p.small[i]) + Math.abs(q.small[i + 1] - p.small[i + 1]) + Math.abs(q.small[i + 2] - p.small[i + 2]);
    }
    return sum / ((q.small.length / 16) * 3);
  }

  /** A whip pan also changes every pixel, but motion explains it. Nothing explains a cut. */
  private async isCut(n: number, raw: number) {
    const step = this.steps.get(n - 1);
    if (!step) return false;
    const { left } = await step;
    return left > 12 && left > raw * 0.42;
  }

  /** Ask for the motion between frames i and i + 1. Neighbouring pairs go to the same core, which can reuse half the work. */
  private measure(i: number, calm: boolean) {
    const a = this.frames.get(i);
    if (!a || this.steps.has(i)) return;
    const b = this.frames.get(i + 1)!;
    this.steps.set(i, new Promise((ok) => this.waiting.set(i, ok)));
    const { w, h } = this.flow;
    this.movers[(i >> 2) % this.movers.length].postMessage({ id: i, w, h, a: a.small, b: b.small, focus: calm && this.fast ? this.focus() : null } satisfies FlowRequest);
  }

  /** Fast Mode works motion out exactly only around people. */
  private focus(): Focus | null {
    if (!this.tracker?.live.length) return null;
    const w = Math.ceil(this.flow.w / CELL);
    const h = Math.ceil(this.flow.h / CELL);
    const on = new Uint8Array(w * h);
    for (const { patch: p } of this.tracker.live) {
      const r = this.room(p, 0.35);
      const x1 = Math.min(w, Math.ceil(r.x1 * w));
      for (let y = Math.floor(r.y0 * h); y < Math.min(h, r.y1 * h); y++) on.fill(1, y * w + Math.floor(r.x0 * w), y * w + x1);
    }
    return { w, on };
  }

  /** An outline's box with room to move, as fractions of the picture. */
  private room(p: Patch, by: number) {
    const { w, h } = this.grid;
    const m = Math.max(p.w, p.h) * by + 6;
    return { x0: Math.max(0, p.x - m) / w, y0: Math.max(0, p.y - m) / h, x1: Math.min(w, p.x + p.w + m) / w, y1: Math.min(h, p.y + p.h + m) / h };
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
    void this.ahead(c + this.pace.setup.ahead);
    const seen = await pending;
    const t0 = performance.now();
    const steps = await Promise.all(Array.from({ length: c - a }, (_, k) => this.steps.get(a + k)!));
    this.stats.flowMs += performance.now() - t0;
    const effort = this.pace.now;
    const finest = Math.max(this.fps > 40 ? 2 : 1, Math.round(this.fps * effort.finest));
    let plan: Plan | undefined;
    if (c - a > finest) {
      plan = this.tracker.plan(seen.people, seen.people.map((p) => seen.looks.get(p)!), steps);
      if (plan.agree < (c - a > finest * 2 ? effort.agree : effort.agreeShort)) {
        this.split = true;
        const mid = (a + c) >> 1;
        await this.advance(a, mid);
        return this.advance(mid, c);
      }
    }
    await this.accept(a, c, seen, steps, plan);
  }

  private async accept(a: number, c: number, seen: Seen, steps: FlowReply[], plan = this.tracker.plan(seen.people, seen.people.map((p) => seen.looks.get(p)!), steps)) {
    const t0 = performance.now();
    const owners = this.tracker.commit(plan, a, c, steps, seen.looks);
    this.stats.planMs += performance.now() - t0;
    this.now = c;
    const sure = [...owners].filter(([s]) => s.score > 0.5);
    for (const [s, l] of sure) this.portrait(c, s.patch, l);
    const k = this.big.w / this.grid.w;
    const near = sure.filter(([s]) => s.patch.h * k > 70 && s.patch.w * k > 26);
    if (this.fast) {
      for (const [s, l] of near) {
        // A slow device reads few faces on the way. Keep some to read at the end, or nobody could be told apart.
        const kept = this.kept.get(l) ?? [];
        if (kept.length + l.votes.count >= ENOUGH || this.keptCount >= 60 || c - (kept[kept.length - 1]?.frame ?? -1e9) < this.fps * 0.6) continue;
        kept.push(this.frameFace(c, s.patch, l, true));
        this.kept.set(l, kept);
        this.keptCount++;
      }
    }
    if (this.asked || t0 < this.faceFree) return;
    const turn = near
      .filter(([, l]) => c >= l.faceNext)
      .sort(([, p], [, q]) => p.faceNext - q.faceNext || q.size - p.size)[0];
    if (turn) this.ask(this.frameFace(c, turn[0].patch, turn[1], turn[1].votes.count < 5));
  }

  /** Cut out the top of one person's outline, where their face should be. */
  private frameFace(i: number, p: Patch, l: Live, full: boolean): Asked {
    const { big } = this.frames.get(i)!;
    const k = big.width / this.grid.w;
    const side = Math.max(Math.min(p.h * 0.62, p.w * 1.5), p.w * 0.9);
    const x = p.x + p.w / 2 - side / 2;
    const y = p.y - side * 0.1;
    const crop = new OffscreenCanvas(256, 256);
    crop.getContext('2d')!.drawImage(big, x * k, y * k, side * k, side * k, 0, 0, 256, 256);
    return { id: 0, live: l, frame: i, patch: p, x, y, side, full, crop, at: 0 };
  }

  private ask(q: Asked) {
    q.id = ++this.stats.faces;
    q.at = performance.now();
    this.asked = q;
    void createImageBitmap(q.crop).then((image) => this.faces.postMessage({ id: q.id, image, full: q.full } satisfies FaceRequest, [image]));
  }

  /** Give the face reader a little longer, but never wait forever: a lost worker must not hang a finished scan. */
  private async settleFace(ms: number) {
    if (this.asked) await Promise.race([new Promise<void>((ok) => { this.faceDone = ok; }), new Promise((ok) => setTimeout(ok, ms))]);
  }

  /** Read the faces kept along the way, one for each person in turn, until everyone is settled or it has taken long enough. */
  private async catchUp(limit: number) {
    const until = performance.now() + limit;
    for (let turn = 0; turn < ENOUGH; turn++) {
      for (const [l, kept] of this.kept) {
        const left = until - performance.now();
        if (left <= 0 || this.asked) return;
        const q = kept[turn];
        if (!q || l.votes.count >= 2 && Math.abs(l.votes.woman - l.votes.man) > 1.05) continue;
        this.ask({ ...q, late: true });
        await this.settleFace(left);
      }
    }
  }

  private hear({ id, face: f }: FaceReply) {
    const q = this.asked;
    if (!q || q.id !== id) return;
    this.asked = null;
    const spent = performance.now() - q.at;
    this.faceFree = performance.now() + spent / this.pace.now.faces - spent;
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
        if (!q.late) this.tracker.setHead(l, { ...face, x: face.x + n.x + n.w / 2 - p.x - p.w / 2, y: face.y + n.y - p.y }, q.frame);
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

  private async infer(big: OffscreenCanvas, r: Region, floor: number, size: number) {
    let c = this.canvases.get(size);
    if (!c) {
      c = new OffscreenCanvas(size, size).getContext('2d', { willReadFrequently: true })!;
      c.imageSmoothingQuality = 'medium';
      this.canvases.set(size, c);
    }
    c.drawImage(big, r.x * big.width, r.y * big.height, r.w * big.width, r.h * big.height, 0, 0, size, size);
    const rgba = c.getImageData(0, 0, size, size).data;
    const t0 = performance.now();
    const raw = await this.net.run(rgba, size);
    const ms = performance.now() - t0;
    this.stats.netMs += ms;
    this.pace.took(ms, size);
    const { rest } = this.pace.now;
    if (rest) await new Promise((ok) => setTimeout(ok, Math.min(500, ms * rest)));
    return { people: readPeople(raw, r, this.grid, floor), rgba };
  }

  private async detect(i: number): Promise<Seen> {
    const { big, small } = this.frames.get(i)!;
    this.stats.looks++;
    const { whole, close } = this.pace.now;
    const near = this.fast ? this.region(i) : null;
    // A smaller size is another network to load, so it has to be worth it: not for a short clip or a busy one.
    const size = !near || this.stats.crops < 5 ? whole : close;
    let found = await this.infer(big, near ?? WHOLE, 0.2, size);
    if (near) {
      this.stats.crops++;
      if (found.people.some((p) => p.score > 0.3 && this.clipped(p.patch, near))) found = await this.infer(big, WHOLE, 0.2, whole);
    } else this.wide = { frame: i, small };
    let people = tidy(found.people);
    if (this.req.mode === 'thorough') people = await this.lookCloser(i, big, people);
    const least = (this.grid.w * this.grid.h) / 4000;
    people = people.filter((p) => area(p.patch) >= least && p.patch.h >= 3);
    const looks = new Map(people.map((p) => [p, this.fast
      ? describe(p.patch, small, this.flow.w, this.flow.h, this.grid)
      : describe(p.patch, found.rgba, whole, whole, this.grid)]));
    return { people, looks };
  }

  /**
   * The part of the picture the people are in, when a close look at only that is safe: nothing outside it has changed
   * since the network last saw everything. The same network sees them larger this way, or needs fewer pixels.
   */
  private region(i: number): Region | null {
    const { live } = this.tracker;
    const { wide } = this;
    if (!live.length || !wide || Math.abs(i - wide.frame) > this.fps) return null;
    let x0 = 1;
    let y0 = 1;
    let x1 = 0;
    let y1 = 0;
    for (const l of live) {
      const r = this.room(l.patch, 0.15);
      x0 = Math.min(x0, r.x0);
      y0 = Math.min(y0, r.y0);
      x1 = Math.max(x1, r.x1);
      y1 = Math.max(y1, r.y1);
    }
    // Never less than a third of the picture each way: the network needs to see where it is.
    const w = Math.max(x1 - x0, 0.36);
    const h = Math.max(y1 - y0, 0.5);
    const x = clamp((x0 + x1 - w) / 2, 0, 1 - w);
    const y = clamp((y0 + y1 - h) / 2, 0, 1 - h);
    if (w * h > 0.6) return null;
    const a = this.frames.get(i)!.small;
    const b = wide.small;
    const { w: fw, h: fh } = this.flow;
    for (let cy = 0; cy + CELL <= fh; cy += CELL) {
      for (let cx = 0; cx + CELL <= fw; cx += CELL) {
        if (cx >= x * fw && cx + CELL <= (x + w) * fw && cy >= y * fh && cy + CELL <= (y + h) * fh) continue;
        let sum = 0;
        for (let v = 0; v < CELL; v += 2) for (let u = 0; u < CELL; u += 2) sum += Math.abs(a[((cy + v) * fw + cx + u) * 4 + 1] - b[((cy + v) * fw + cx + u) * 4 + 1]);
        if (sum > 9 * (CELL * CELL) / 4) return null;
      }
    }
    return { x, y, w, h };
  }

  /** Does this outline run into an edge of the region that is not also the picture's edge? */
  private clipped(p: Patch, r: Region) {
    const { w, h } = this.grid;
    return (r.x > 0 && p.x <= r.x * w + 1) || (r.y > 0 && p.y <= r.y * h + 1)
      || (r.x + r.w < 1 && p.x + p.w >= (r.x + r.w) * w - 1) || (r.y + r.h < 1 && p.y + p.h >= (r.y + r.h) * h - 1);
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
      const { people: closer } = await this.infer(big, r, 0.3, this.pace.now.close);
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
        const { people: more } = await this.infer(big, r, 0.45, this.pace.now.close);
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
