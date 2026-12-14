import type { Box, Edits, Key, Person, Shape } from '../types';
import { guessHead, readRun, type Grid } from './masks';
import type { ScanResult } from './scan.worker';

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

/** Frame on screen at time t. */
export function frameAt(times: Float64Array, t: number): number {
  let lo = 0;
  let hi = times.length - 1;
  // Half a millisecond of slack: players and files round timestamps differently.
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= t + 0.0005) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** Anyone whose guess is unsure counts as a match, so doubt always ends in a cover. */
export function coveredByRule(p: Person, e: Edits): boolean {
  const own = e.overrides[p.id];
  if (own !== undefined) return own;
  switch (e.rule) {
    case 'everyone': return true;
    case 'women': return p.guess !== 'man';
    case 'men': return p.guess !== 'woman';
    case 'noone': return false;
  }
}

export function isCovered(p: Person, e: Edits, t: number): boolean {
  let on = coveredByRule(p, e);
  for (const c of e.cues[p.id] ?? []) { if (c.t > t + 1e-4) break; on = c.covered; }
  return on;
}

/** Every outline a person has on this frame. Around a disappearance, two stretches can briefly overlap. */
function* patchesAt(p: Person, frame: number) {
  for (const s of p.spans) {
    if (frame < s.from || frame > s.to) continue;
    for (const r of s.runs) { const hit = readRun(r, frame); if (hit) yield hit; }
  }
}

export function findPatch(p: Person, frame: number) {
  return patchesAt(p, frame).next().value ?? null;
}

export function boxOf(p: Person, frame: number, grid: Grid): Box | null {
  const hit = findPatch(p, frame);
  return hit && { x: hit.patch.x / grid.w, y: hit.patch.y / grid.h, w: hit.patch.w / grid.w, h: hit.patch.h / grid.h };
}

/**
 * Builds the mask for one frame: red is people to cover, green is people who stay visible.
 * The preview and the export both use this, so they always agree.
 */
export class Composer {
  readonly mask: Uint8Array;
  constructor(readonly scan: ScanResult) { this.mask = new Uint8Array(scan.grid.w * scan.grid.h * 2); }

  compose(frame: number, t: number, people: Person[], e: Edits): boolean {
    const { w: W } = this.scan.grid;
    const m = this.mask.fill(0);
    let any = false;
    for (const person of people) for (const hit of patchesAt(person, frame)) {
      const covered = isCovered(person, e, t);
      any ||= covered;
      const ch = covered ? 0 : 1;
      const { patch: p } = hit;
      const head = covered && e.look.area === 'face' ? hit.head ?? guessHead(p) : null;
      // A face box stops at brow and chin, so reach out to take in hair, ears and beard.
      const cx = head ? head.x + head.w / 2 : 0;
      const cy = head ? head.y + head.h * 0.42 : 0;
      const rx = head ? Math.max(2, head.w * 0.86) : 1;
      const ry = head ? Math.max(2.5, head.h * 0.9) : 1;
      for (let y = 0; y < p.h; y++) {
        let o = ((p.y + y) * W + p.x) * 2 + ch;
        for (let x = 0, i = y * p.w; x < p.w; x++, i++, o += 2) {
          let v = p.a[i];
          if (head && v) {
            const dx = (p.x + x + 0.5 - cx) / rx;
            const dy = (p.y + y + 0.5 - cy) / ry;
            v *= Math.min(1, Math.max(0, (1 - Math.sqrt(dx * dx + dy * dy)) * Math.min(rx, ry) + 0.5));
          }
          if (v > m[o]) m[o] = v;
        }
      }
    }
    if (any) {
      // Where a visible person overlaps a covered one, each pixel goes to whoever claims it more.
      for (let i = 0; i < m.length; i += 2) {
        const over = m[i + 1] - m[i];
        if (m[i] && over > 0) m[i] = Math.max(0, m[i] - over);
      }
    }
    return any;
  }
}

/** Where a drawn shape is at time t, or null when it is off. */
export function shapeAt(s: Shape, t: number, people: Person[], scan: ScanResult | null): Box | null {
  if (t < s.start - 1e-4 || t > s.end + 1e-4 || !s.keys.length) return null;
  const { keys } = s;
  let i = 0;
  while (i < keys.length - 1 && keys[i + 1].t <= t) i++;
  const a = keys[i];
  const b = keys[i + 1];
  const who = s.follow && scan ? people.find((p) => p.id === s.follow) : undefined;
  if (!who || !scan) {
    if (!b || t <= a.t) return a;
    const k = (t - a.t) / (b.t - a.t);
    return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), w: lerp(a.w, b.w, k), h: lerp(a.h, b.h, k) };
  }
  const now = boxOf(who, frameAt(scan.times, t), scan.grid);
  const from = (key: Key): Box => {
    const was = boxOf(who, frameAt(scan.times, key.t), scan.grid);
    if (!was || !now) return key;
    // Height is steadier than width, which changes with every step and swing of the arms.
    const z = now.h / was.h;
    const ax = was.x + was.w / 2;
    const bx = now.x + now.w / 2;
    return { x: bx + (key.x - ax) * z, y: now.y + (key.y - was.y) * z, w: key.w * z, h: key.h * z };
  };
  if (!b || t <= a.t) return from(a);
  const k = (t - a.t) / (b.t - a.t);
  const p = from(a);
  const q = from(b);
  return { x: lerp(p.x, q.x, k), y: lerp(p.y, q.y, k), w: lerp(p.w, q.w, k), h: lerp(p.h, q.h, k) };
}

type Ctx = OffscreenCanvasRenderingContext2D;

/** Draw hand-made shapes: red covers, green clears. Returns false when there are none right now. */
export function drawShapes(ctx: Ctx, t: number, e: Edits, people: Person[], scan: ScanResult | null): boolean {
  const here = e.shapes.filter((s) => e.overrides[s.id] !== false).flatMap((s) => { const b = shapeAt(s, t, people, scan); return b ? [{ s, b }] : []; });
  if (!here.length) return false;
  const { width: W, height: H } = ctx.canvas;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = 'lighter';
  for (const { s, b } of here) {
    ctx.fillStyle = s.does === 'cover' ? '#f00' : '#0f0';
    ctx.beginPath();
    const [x, y, w, h] = [b.x * W, b.y * H, b.w * W, b.h * H];
    if (s.kind === 'oval') ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    else if (s.kind === 'free' && s.points) s.points.forEach(([px, py], i) => (i ? ctx.lineTo(x + px * w, y + py * h) : ctx.moveTo(x + px * w, y + py * h)));
    else ctx.rect(x, y, w, h);
    ctx.fill();
  }
  return true;
}
