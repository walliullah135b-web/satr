import type { Flow } from './flow';

/** One person's outline on one frame: coverage 0..255 inside a rectangle of the mask grid. */
export interface Patch { x: number; y: number; w: number; h: number; a: Uint8Array }
export interface Grid { w: number; h: number }

const ON = 128;

export function trim(p: Patch): Patch | null {
  let x0 = p.w;
  let y0 = p.h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < p.h; y++) {
    for (let x = 0; x < p.w; x++) {
      if (p.a[y * p.w + x] < 8) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  if (x1 < 0) return null;
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  if (w === p.w && h === p.h) return p;
  const a = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) a.set(p.a.subarray((y0 + y) * p.w + x0, (y0 + y) * p.w + x0 + w), y * w);
  return { x: p.x + x0, y: p.y + y0, w, h, a };
}

export function area(p: Patch) {
  let n = 0;
  for (let i = 0; i < p.a.length; i++) if (p.a[i] >= ON) n++;
  return n;
}

export function shared(p: Patch, q: Patch) {
  const x0 = Math.max(p.x, q.x);
  const x1 = Math.min(p.x + p.w, q.x + q.w);
  const y0 = Math.max(p.y, q.y);
  const y1 = Math.min(p.y + p.h, q.y + q.h);
  let n = 0;
  for (let y = y0; y < y1; y++) {
    let i = (y - p.y) * p.w + x0 - p.x;
    let j = (y - q.y) * q.w + x0 - q.x;
    for (let x = x0; x < x1; x++, i++, j++) if (p.a[i] >= ON && q.a[j] >= ON) n++;
  }
  return n;
}

export function overlap(p: Patch, q: Patch) {
  const n = shared(p, q);
  return n ? n / (area(p) + area(q) - n) : 0;
}

/**
 * Carry a mask to a neighbouring frame. `back` is the motion from the new frame to the one the mask
 * belongs to, so each new pixel asks where it came from and nothing tears open.
 */
export function carry(p: Patch, back: Flow, grid: Grid): Patch | null {
  const sx = back.w / grid.w;
  const sy = back.h / grid.h;
  // How far can this mask travel? Look at the motion in and around it.
  const look = 24;
  let reach = 0;
  const fx0 = Math.max(0, Math.floor((p.x - look) * sx));
  const fx1 = Math.min(back.w - 1, Math.ceil((p.x + p.w + look) * sx));
  const fy0 = Math.max(0, Math.floor((p.y - look) * sy));
  const fy1 = Math.min(back.h - 1, Math.ceil((p.y + p.h + look) * sy));
  for (let y = fy0; y <= fy1; y += 2) {
    for (let x = fx0; x <= fx1; x += 2) {
      const i = (y * back.w + x) * 2;
      reach = Math.max(reach, Math.abs(back.d[i]) / sx, Math.abs(back.d[i + 1]) / sy);
    }
  }
  const m = Math.min(64, Math.ceil(reach) + 1);
  const x0 = Math.max(0, p.x - m);
  const y0 = Math.max(0, p.y - m);
  const w = Math.min(grid.w, p.x + p.w + m) - x0;
  const h = Math.min(grid.h, p.y + p.h + m) - y0;
  const a = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(back.h - 1, ((y0 + y + 0.5) * sy) | 0) * back.w;
    for (let x = 0; x < w; x++) {
      const i = (fy + Math.min(back.w - 1, ((x0 + x + 0.5) * sx) | 0)) * 2;
      let u = x0 + x + back.d[i] / sx;
      let v = y0 + y + back.d[i + 1] / sy;
      // Beyond the picture edge there is nothing to ask, so people leaving the frame keep their outline.
      u = Math.min(grid.w - 1, Math.max(0, u)) - p.x;
      v = Math.min(grid.h - 1, Math.max(0, v)) - p.y;
      if (u <= -1 || v <= -1 || u >= p.w || v >= p.h) continue;
      const ux = Math.floor(u);
      const vy = Math.floor(v);
      const tx = u - ux;
      const ty = v - vy;
      const at = (xx: number, yy: number) => (xx < 0 || yy < 0 || xx >= p.w || yy >= p.h ? 0 : p.a[yy * p.w + xx]);
      a[y * w + x] = (at(ux, vy) * (1 - tx) + at(ux + 1, vy) * tx) * (1 - ty) + (at(ux, vy + 1) * (1 - tx) + at(ux + 1, vy + 1) * tx) * ty + 0.5;
    }
  }
  return trim({ x: x0, y: y0, w, h, a });
}

/** Mix two estimates of the same mask. t = 0 is all p, 1 is all q. */
export function blend(p: Patch, q: Patch, t: number): Patch | null {
  const x = Math.min(p.x, q.x);
  const y = Math.min(p.y, q.y);
  const w = Math.max(p.x + p.w, q.x + q.w) - x;
  const h = Math.max(p.y + p.h, q.y + q.h) - y;
  const sum = new Float32Array(w * h);
  for (const [s, k] of [[p, 1 - t], [q, t]] as const) {
    for (let r = 0; r < s.h; r++) {
      let i = (s.y - y + r) * w + s.x - x;
      for (let c = 0, j = r * s.w; c < s.w; c++, i++, j++) sum[i] += s.a[j] * k;
    }
  }
  const a = new Uint8Array(w * h);
  for (let i = 0; i < a.length; i++) a[i] = sum[i] + 0.5;
  return trim({ x, y, w, h, a });
}

/** Average motion under a rectangle, in grid cells. */
export function drift(f: Flow, grid: Grid, x: number, y: number, w: number, h: number): [number, number] {
  const sx = f.w / grid.w;
  const sy = f.h / grid.h;
  let u = 0;
  let v = 0;
  let n = 0;
  for (let j = Math.max(0, Math.floor(y * sy)); j < Math.min(f.h, (y + h) * sy); j++) {
    for (let i = Math.max(0, Math.floor(x * sx)); i < Math.min(f.w, (x + w) * sx); i++) {
      u += f.d[(j * f.w + i) * 2];
      v += f.d[(j * f.w + i) * 2 + 1];
      n++;
    }
  }
  return n ? [u / n / sx, v / n / sy] : [0, 0];
}

/** Two outlines of one person, joined. From b, only what is at least `sure` (0 to 255) counts, rising to full above it. */
export function join(a: Patch, b: Patch, sure = 0): Patch {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const w = Math.max(a.x + a.w, b.x + b.w) - x;
  const h = Math.max(a.y + a.h, b.y + b.h) - y;
  const out = new Uint8Array(w * h);
  for (let r = 0; r < a.h; r++) out.set(a.a.subarray(r * a.w, (r + 1) * a.w), (a.y - y + r) * w + a.x - x);
  for (let r = 0; r < b.h; r++) {
    for (let c = 0, o = (b.y - y + r) * w + b.x - x; c < b.w; c++, o++) {
      const v = ((b.a[r * b.w + c] - sure) * 255) / (255 - sure);
      if (v > out[o]) out[o] = v;
    }
  }
  return { x, y, w, h, a: out };
}

export interface Head { x: number; y: number; w: number; h: number }

/**
 * Where the head most likely is when no face could be read, such as from behind. Looks for the highest part
 * of the outline that is about as wide as a head, which a raised arm is not. Errs large.
 */
export function guessHead(p: Patch): Head {
  const top = new Float32Array(p.w).fill(p.h);
  let size = 0;
  for (let y = 0; y < p.h; y++) {
    for (let x = 0; x < p.w; x++) {
      if (p.a[y * p.w + x] < 128) continue;
      size++;
      if (top[x] > y) top[x] = y;
    }
  }
  const unit = Math.sqrt(size);
  const span = Math.max(1, Math.min(p.w, Math.round(unit * 0.26)));
  let sum = 0;
  let low = Infinity;
  let at = 0;
  for (let x = 0; x < p.w; x++) {
    sum += top[x] - (x >= span ? top[x - span] : 0);
    if (x >= span - 1 && sum < low) { low = sum; at = x - span + 1; }
  }
  const cx = at + span / 2;
  const y0 = Math.min(...top.subarray(at, at + span));
  // Walk down from the crown. A head is about a third taller than it is wide, so stop once that is reached.
  let wide = span;
  let y = y0;
  const most = y0 + unit * 0.95;
  for (; y < p.h && y < most && y - y0 < wide * 1.4; y++) {
    let l = Math.floor(cx);
    let r = l;
    if (p.a[y * p.w + l] < 128) continue;
    while (l > 0 && p.a[y * p.w + l - 1] >= 128) l--;
    while (r < p.w - 1 && p.a[y * p.w + r + 1] >= 128) r++;
    // A sudden jump in width is the shoulders, not the head.
    if (y - y0 > wide * 0.9 && r - l + 1 > wide * 1.35) break;
    wide = Math.max(wide, Math.min(r - l + 1, unit * 0.62));
  }
  const tall = Math.max(y - y0, unit * 0.36);
  // Sized so that the oval drawn round a face box takes in the whole head.
  const w = (wide * 1.15) / 1.72;
  const h = (tall * 1.15) / 1.8;
  return { x: p.x + cx - w / 2, y: p.y + y0 + tall / 2 - h * 0.42, w, h };
}

/*
 * Stored form, one record per frame:
 *   8 x int16: patch x, y, w, h, then the head box (w = 0 when unknown)
 *   runs: level in the high 4 bits, length - 1 in the low 4; length 15 is followed by a byte of extra length
 * Outlines are mostly empty or full, so a person costs well under a kilobyte a frame.
 */
const HEADER = 16;
let scratch = new Uint8Array(1 << 16);

export function pack(p: Patch, head: Head | null): Uint8Array {
  const worst = HEADER + p.a.length * 2;
  if (scratch.length < worst) scratch = new Uint8Array(worst * 2);
  const view = new DataView(scratch.buffer);
  const r = Math.round;
  [p.x, p.y, p.w, p.h, r(head?.x ?? 0), r(head?.y ?? 0), r(head?.w ?? 0), r(head?.h ?? 0)].forEach((v, i) => view.setInt16(i * 2, v, true));
  let o = HEADER;
  for (let i = 0; i < p.a.length;) {
    const level = (p.a[i] * 15 + 127) / 255 | 0;
    let n = 1;
    while (n < 270 && i + n < p.a.length && ((p.a[i + n] * 15 + 127) / 255 | 0) === level) n++;
    if (n < 16) scratch[o++] = (level << 4) | (n - 1);
    else { scratch[o++] = (level << 4) | 15; scratch[o++] = n - 16; }
    i += n;
  }
  return scratch.slice(0, o);
}

export function unpack(b: Uint8Array): { patch: Patch; head: Head | null } {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const g = (i: number) => v.getInt16(i * 2, true);
  const w = g(2);
  const h = g(3);
  const a = new Uint8Array(w * h);
  for (let o = HEADER, i = 0; o < b.length; o++) {
    const level = (b[o] >> 4) * 17;
    let n = (b[o] & 15) + 1;
    if (n === 16) n += b[++o];
    if (level) a.fill(level, i, i + n);
    i += n;
  }
  return { patch: { x: g(0), y: g(1), w, h, a }, head: g(6) ? { x: g(4), y: g(5), w: g(6), h: g(7) } : null };
}

/** A run of consecutive frames for one person, packed end to end. */
export interface MaskRun { first: number; offsets: Uint32Array; bytes: Uint8Array }

export class RunWriter {
  private parts: Uint8Array[] = [];
  private sizes: number[] = [];
  constructor(readonly first: number) {}
  get next() { return this.first + this.sizes.length; }
  push(b: Uint8Array | null) { this.sizes.push(b?.length ?? 0); if (b) this.parts.push(b); }
  fillHeads(ref: Patch, head: Head, frames: number) {
    for (let i = this.parts.length - 1; i >= Math.max(0, this.parts.length - frames); i--) {
      const b = this.parts[i];
      const v = new DataView(b.buffer, b.byteOffset, HEADER);
      if (v.getInt16(12, true)) break;
      // Measure from the top middle of the outline, which follows the head best.
      const dx = v.getInt16(0, true) + v.getInt16(4, true) / 2 - ref.x - ref.w / 2;
      const dy = v.getInt16(2, true) - ref.y;
      [head.x + dx, head.y + dy, head.w, head.h].forEach((n, k) => v.setInt16(8 + k * 2, Math.round(n), true));
    }
  }
  finish(): MaskRun {
    const offsets = new Uint32Array(this.sizes.length + 1);
    this.sizes.forEach((s, i) => { offsets[i + 1] = offsets[i] + s; });
    const bytes = new Uint8Array(offsets[this.sizes.length]);
    let o = 0;
    for (const p of this.parts) { bytes.set(p, o); o += p.length; }
    return { first: this.first, offsets, bytes };
  }
}

export function readRun(r: MaskRun, frame: number) {
  const i = frame - r.first;
  if (i < 0 || i >= r.offsets.length - 1 || r.offsets[i] === r.offsets[i + 1]) return null;
  return unpack(r.bytes.subarray(r.offsets[i], r.offsets[i + 1]));
}

/**
 * Spread a run worked out on every `stride`th frame over all of them. Frames between two outlines get the halfway
 * shape at the halfway place. The ends reach out to the frames nobody checked, so a cover is never late.
 */
export function spread(r: MaskRun, stride: number, total: number): MaskRun {
  if (stride === 1) return r;
  const n = r.offsets.length - 1;
  const from = Math.max(0, r.first * stride - stride + 1);
  const to = Math.min(total - 1, (r.first + n - 1) * stride + stride - 1);
  const out = new RunWriter(from);
  type Found = ReturnType<typeof readRun>;
  let at = -1;
  let a: Found = null;
  let b: Found = null;
  for (let f = from; f <= to; f++) {
    const i = Math.floor(f / stride);
    const t = f / stride - i;
    if (i !== at) { a = i === at + 1 && at >= 0 ? b : readRun(r, i); b = readRun(r, i + 1); at = i; }
    if (!t || !b) out.push(a && pack(a.patch, a.head));
    else if (!a) out.push(pack(b.patch, b.head));
    else {
      const p = a.patch;
      const q = b.patch;
      const dx = q.x + q.w / 2 - p.x - p.w / 2;
      const dy = q.y + q.h / 2 - p.y - p.h / 2;
      const shape = blend(
        { ...p, x: p.x + Math.round(dx * t), y: p.y + Math.round(dy * t) },
        { ...q, x: q.x - Math.round(dx * (1 - t)), y: q.y - Math.round(dy * (1 - t)) }, t) ?? p;
      const g = a.head;
      const h = b.head;
      const mix = (u: number, v: number) => u + (v - u) * t;
      out.push(pack(shape, g && h ? { x: mix(g.x, h.x), y: mix(g.y, h.y), w: mix(g.w, h.w), h: mix(g.h, h.h) } : g ?? h));
    }
  }
  return out.finish();
}
