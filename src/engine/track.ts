import type { Flow } from './flow';
import {
  area, blend, carry, drift, join, overlap, pack, RunWriter, shared,
  type Grid, type Head, type MaskRun, type Patch,
} from './masks';
import type { Sighting } from './net';

export type Guess = 'woman' | 'man' | 'unsure';

/** A stretch of frames where one person stays in view. */
export interface Span {
  id: string;
  /** Which person this belongs to, as far as Satr can tell. */
  person: string;
  from: number;
  to: number;
  runs: MaskRun[];
  thumb: string;
  guess: Guess;
}

/** A span whose picture has not been turned into an image file yet. */
export type RawSpan = Omit<Span, 'thumb'> & { thumb: OffscreenCanvas | null };

interface Votes { woman: number; man: number; count: number }

export interface Live {
  id: number;
  shot: number;
  patch: Patch;
  head: Head | null;
  /** Last frame a head position was read from a face, to know when to look again. */
  faceAt: number;
  /** When to try reading a face again. Waits longer each time nothing is found. */
  faceNext: number;
  misses: number;
  look: Float32Array;
  votes: Votes;
  print: Float32Array | null;
  prints: number;
  best: number;
  thumb: OffscreenCanvas | null;
  peak: number;
  hits: number;
  seen: number;
  size: number;
  /** Their outline when last seen in full. What was left as they went behind something says little. */
  whole: Patch;
  /** And when first seen in full, with the frame of the very first look. */
  early: Patch;
  born: number;
  /** Usual size lately, fading so that someone walking away still counts as whole. */
  usual: number;
  runs: RunWriter[];
  /** The last look was doubted. */
  doubt: boolean;
  /** Masks guessed while nobody saw this person. Kept only if they turn up again soon. */
  coast: { frame: number; patch: Patch; head: Head | null }[];
}

/** Clothing colours: one histogram for the upper half of the body and one for the lower. */
export function describe(p: Patch, rgba: Uint8ClampedArray, w: number, rows: number, grid: Grid): Float32Array {
  const h = new Float32Array(128);
  for (let y = 0; y < p.h; y++) {
    const iy = Math.min(rows - 1, ((p.y + y + 0.5) / grid.h) * rows | 0);
    const half = y * 2 < p.h ? 0 : 64;
    for (let x = 0; x < p.w; x++) {
      if (p.a[y * p.w + x] < 200) continue;
      const i = (iy * w + Math.min(w - 1, ((p.x + x + 0.5) / grid.w) * w | 0)) * 4;
      h[half + ((rgba[i] >> 6) << 4 | (rgba[i + 1] >> 6) << 2 | rgba[i + 2] >> 6)]++;
    }
  }
  for (const o of [0, 64]) {
    let n = 0;
    for (let i = 0; i < 64; i++) n += h[o + i];
    if (n) for (let i = 0; i < 64; i++) h[o + i] /= n;
  }
  return h;
}

/** How much of one outline's box lies inside another's, once that one is given some extra room. */
function within(a: Patch, b: Patch, room: number) {
  const w = Math.min(a.x + a.w, b.x + b.w + room) - Math.max(a.x, b.x - room);
  const h = Math.min(a.y + a.h, b.y + b.h + room) - Math.max(a.y, b.y - room);
  return w > 0 && h > 0 ? (w * h) / (a.w * a.h) : 0;
}

/** 0 = nothing alike, 1 = identical. */
export function alike(a: Float32Array, b: Float32Array) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.sqrt(a[i] * b[i]);
  return s / 2;
}

/** Best overall pairing, maximising the total score. Pairs scoring 0 are left apart. */
export function pair(score: number[][], rows: number, cols: number): number[] {
  const n = Math.max(rows, cols);
  const u = new Array(n + 1).fill(0);
  const v = new Array(n + 1).fill(0);
  const p = new Array(n + 1).fill(0);
  const way = new Array(n + 1).fill(0);
  const cost = (i: number, j: number) => -(score[i]?.[j] ?? 0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const min = new Array(n + 1).fill(Infinity);
    const used = new Array(n + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const c = cost(i0 - 1, j - 1) - u[i0] - v[j];
        if (c < min[j]) { min[j] = c; way[j] = j0; }
        if (min[j] < delta) { delta = min[j]; j1 = j; }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else min[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const out = new Array(rows).fill(-1);
  for (let j = 1; j <= n; j++) if (p[j] <= rows && j <= cols && score[p[j] - 1][j - 1] > 0) out[p[j] - 1] = j - 1;
  return out;
}

/** Motion between neighbouring frames i and i + 1, both ways. */
export interface Step { ahead: Flow; back: Flow }

export interface Plan {
  /** Lowest agreement between carried and fresh masks; low means motion was too fast to fill in. */
  agree: number;
  carried: Map<Live, Patch[]>;
  match: Map<Live, Sighting>;
  fresh: Sighting[];
}

/** Share of the picture above which someone is prominent enough to demand an exact look. */
const PROMINENT = 0.004;
const SURE = 0.5;
/** Seconds to keep covering where someone was last seen. */
const LINGER = 0.25;
const START = 0.35;
const REJOIN = 4;

/** Follows people by their outline, not a box, so two people crossing do not swap. */
export class Tracker {
  live: Live[] = [];
  private lost: Live[] = [];
  private done: Live[] = [];
  private shot = 0;
  /** First frame of this shot. */
  private since = 0;
  private nextId = 1;

  /** `steady` doubts a look that suddenly shows much less of someone, until a second one agrees. */
  constructor(private grid: Grid, private fps: number, private steady = false) {}

  get count() { return this.done.length + this.lost.length + this.live.length; }

  /** Work out what would happen if frame `to` were the next one committed. Changes nothing. */
  plan(seen: Sighting[], looks: Float32Array[], steps: Step[]): Plan {
    const carried = new Map<Live, Patch[]>();
    for (const l of this.live) {
      const path: Patch[] = [];
      let p: Patch | null = l.patch;
      for (const s of steps) {
        p = p && carry(p, s.back, this.grid);
        if (!p) break;
        path.push(p);
      }
      carried.set(l, path);
    }
    const score = this.live.map((l) => {
      const path = carried.get(l)!;
      const at = path.length === steps.length ? path[path.length - 1] ?? l.patch : null;
      return seen.map((s, i) => {
        if (!at) return 0;
        const o = overlap(at, s.patch);
        const a = alike(l.look, looks[i]);
        // Outline does most of the work. Looks settle ties, and rescue very fast movement.
        if (o > 0.2) return o + a * 0.35;
        const reach = Math.max(at.w, at.h, s.patch.w, s.patch.h) * 0.6;
        const dx = at.x + at.w / 2 - s.patch.x - s.patch.w / 2;
        const dy = at.y + at.h / 2 - s.patch.y - s.patch.h / 2;
        return Math.hypot(dx, dy) < reach && a > 0.8 ? a * 0.2 : 0;
      });
    });
    const to = pair(score, this.live.length, seen.length);
    const match = new Map<Live, Sighting>();
    const taken = new Set<number>();
    let agree = 1;
    const large = this.grid.w * this.grid.h * PROMINENT;
    this.live.forEach((l, i) => {
      const s = seen[to[i]];
      const path = carried.get(l)!;
      const end = path[path.length - 1];
      if (s) {
        match.set(l, s);
        taken.add(to[i]);
        // People far in the background wobble by a cell or two whatever we do. Carrying covers them fine.
        if (s.score > SURE && end && area(s.patch) > large) agree = Math.min(agree, forgiving(end, s.patch));
      } else if (l.peak > SURE && l.coast.length === 0 && end && area(end) > large && !this.hidden(end, seen)) agree = 0;
    });
    const fresh = seen.filter((_, i) => !taken.has(i));
    if (fresh.some((s) => s.score > SURE && area(s.patch) > large)) agree = 0;
    return { agree, carried, match, fresh };
  }

  private hidden(p: Patch, seen: Sighting[]) {
    const n = area(p) || 1;
    return seen.some((s) => shared(p, s.patch) / n > 0.5);
  }

  /** Accept a plan covering frames from + 1 to `to`. Returns each sighting's track. */
  commit(plan: Plan, from: number, to: number, steps: Step[], looks: Map<Sighting, Float32Array>): Map<Sighting, Live> {
    if (from === to) this.since = to;
    const owner = new Map<Sighting, Live>();
    const still: Live[] = [];
    for (const l of this.live) {
      const path = plan.carried.get(l)!;
      const s = plan.match.get(l);
      if (!s) { if (this.coast(l, path, from, steps)) still.push(l); else this.lose(l); continue; }

      this.settleCoast(l);
      const end = path[path.length - 1];
      // Nobody shrinks by a fifth in a moment, but the small network now and then misses an arm or a leg for one look.
      l.doubt = this.steady && !l.doubt && path.length === steps.length && area(s.patch) < area(end) * 0.8 && shared(s.patch, end) > area(s.patch) * 0.6;
      if (l.doubt) s.patch = join(s.patch, end, 60);
      // Meet in the middle: carried forward from the last look, and backward from this one.
      const back: (Patch | null)[] = new Array(steps.length).fill(null);
      back[steps.length - 1] = s.patch;
      for (let k = steps.length - 1; k > 0; k--) {
        const q = back[k];
        back[k - 1] = q && carry(q, steps[k].ahead, this.grid);
      }
      for (let k = 0; k < steps.length; k++) {
        const t = (k + 1) / steps.length;
        const f = path[k];
        const b = back[k];
        const p: Patch | null = k === steps.length - 1 ? s.patch : f && b ? blend(f, b, t) : b ?? f ?? null;
        this.moveHead(l, steps[k]);
        this.write(l, from + 1 + k, p ?? l.patch);
      }
      this.see(l, s, looks.get(s)!, to);
      owner.set(s, l);
      still.push(l);
    }

    for (const s of plan.fresh) {
      if (s.score < START) continue;
      const look = looks.get(s)!;
      let l = this.recall(s, look, to);
      // They turned up somewhere inside this gap. Cover them from its start rather than a few frames late.
      const before: Patch[] = [];
      for (let k = steps.length - 1, p: Patch | null = s.patch; k > 0 && p; k--) {
        p = carry(p, steps[k].ahead, this.grid);
        if (p) before.unshift(p);
      }
      // Nobody arrives large: they were half hidden or fading in already, so reach a little further back.
      if (s.score > SURE && area(s.patch) > this.grid.w * this.grid.h * PROMINENT * 4) {
        const reach = Math.min(Math.ceil(this.fps * LINGER), to - before.length - this.since);
        const p = before[0] ?? s.patch;
        for (let k = 0; k < reach; k++) before.unshift(p);
      }
      const first = to - before.length;
      if (!l) {
        l = {
          id: this.nextId++, shot: this.shot, patch: s.patch, head: null, faceAt: -1e9, faceNext: 0, misses: 0, look, votes: { woman: 0, man: 0, count: 0 },
          print: null, prints: 0, best: 0, thumb: null, peak: 0, hits: 0, seen: to, size: 0, whole: s.patch, early: s.patch, born: to, usual: 0, runs: [new RunWriter(first)], coast: [], doubt: false,
        };
      } else if (l.runs[l.runs.length - 1].next < first) l.runs.push(new RunWriter(first));
      before.forEach((p, k) => this.write(l, first + k, p));
      this.write(l, to, s.patch);
      this.see(l, s, look, to);
      owner.set(s, l);
      still.push(l);
    }
    this.live = still;
    this.lost = this.lost.filter((l) => {
      const keep = (to - l.seen) / this.fps < REJOIN;
      if (!keep) this.done.push(l);
      return keep;
    });
    return owner;
  }

  private see(l: Live, s: Sighting, look: Float32Array, frame: number) {
    l.patch = s.patch;
    l.peak = Math.max(l.peak, s.score);
    l.hits++;
    l.seen = frame;
    const n = area(s.patch);
    if (n > l.size * 1.25 && frame - l.born < this.fps * 1.5) {
      // Still coming into view. What showed until now was only part of them.
      l.early = s.patch;
      l.look = look.slice();
    }
    l.size = Math.max(l.size, n);
    l.usual = Math.max(n, l.usual * 0.96);
    if (n < l.usual * 0.6) return;
    l.whole = s.patch;
    if (s.score > SURE) for (let i = 0; i < look.length; i++) l.look[i] += (look[i] - l.look[i]) * 0.15;
  }

  private write(l: Live, frame: number, p: Patch) {
    // A head nobody has confirmed lately has probably turned or drifted. The outline gives a safer estimate.
    if (frame - l.faceAt > this.fps * 1.5) l.head = null;
    const run = l.runs[l.runs.length - 1];
    while (run.next < frame) run.push(null);
    if (run.next === frame) run.push(pack(p, l.head));
  }

  /** A face was read. Frames just before it, written without one, learn where the head was too. */
  setHead(l: Live, head: Head, frame: number) {
    if (!l.head) l.runs[l.runs.length - 1].fillHeads(l.patch, head, Math.round(this.fps * 0.7));
    l.head = head;
    l.faceAt = frame;
  }

  private moveHead(l: Live, s: Step) {
    if (!l.head) return;
    const [u, v] = drift(s.ahead, this.grid, l.head.x, l.head.y, l.head.w, l.head.h);
    l.head = { ...l.head, x: l.head.x + u, y: l.head.y + v };
  }

  /** Nobody matched: carry the mask on for a moment, unless the person walked out of the picture. */
  private coast(l: Live, path: Patch[], from: number, steps: Step[]) {
    path.forEach((p, k) => {
      this.moveHead(l, steps[k]);
      l.coast.push({ frame: from + 1 + k, patch: p, head: l.head });
    });
    const end = path[path.length - 1];
    if (path.length < steps.length || !end) return false;
    l.patch = end;
    return l.coast.length < this.fps * 0.7 && area(end) > l.size * 0.02;
  }

  private settleCoast(l: Live) {
    const head = l.head;
    for (const c of l.coast) { l.head = c.head; this.write(l, c.frame, c.patch); }
    l.head = head;
    l.coast = [];
  }

  /**
   * Lost sight of them. The last sliver of someone slipping out of view is the easiest thing to miss,
   * so the carried mask stays for a moment whether or not they come back.
   */
  private lose(l: Live) {
    const until = l.seen + Math.ceil(this.fps * LINGER);
    const head = l.head;
    for (const c of l.coast) if (c.frame <= until) { l.head = c.head; this.write(l, c.frame, c.patch); }
    l.head = head;
    this.lost.push(l);
  }

  /** Is this someone who was here a moment ago, in this same shot? */
  private recall(s: Sighting, look: Float32Array, frame: number): Live | null {
    const ranked = this.lost
      .filter((l) => l.shot === this.shot)
      .map((l) => {
        const dt = (frame - l.seen) / this.fps;
        const dx = (l.patch.x + l.patch.w / 2 - s.patch.x - s.patch.w / 2) / this.grid.w;
        const dy = (l.patch.y + l.patch.h / 2 - s.patch.y - s.patch.h / 2) / this.grid.h;
        const size = Math.min(l.patch.h, s.patch.h) / Math.max(l.patch.h, s.patch.h);
        const near = Math.hypot(dx, dy) < 0.12 + 0.18 * dt && size > 0.45;
        // Coming out from behind something, only part of them shows, but it shows where they were.
        const room = (0.1 + 0.2 * dt) * Math.max(l.whole.w, l.whole.h);
        const back = within(s.patch, l.whole, room) > 0.8 && s.patch.h < l.whole.h * 1.35;
        const a = alike(l.look, look);
        return { l, a: a > (back ? 0.6 : near ? 0.82 : 2) ? a : 0 };
      })
      .sort((a, b) => b.a - a.a);
    const top = ranked[0];
    if (!top?.a || (ranked[1] && top.a - ranked[1].a < 0.04)) return null;
    this.lost.splice(this.lost.indexOf(top.l), 1);
    if (frame - top.l.seen <= this.fps * 0.7) this.settleCoast(top.l);
    else top.l.coast = [];
    top.l.head = null;
    top.l.faceAt = -1e9;
    top.l.faceNext = 0;
    top.l.misses = 0;
    return top.l;
  }

  /** A hard cut: nobody's mask may cross it. */
  cut() {
    this.done.push(...this.live, ...this.lost);
    this.live = [];
    this.lost = [];
    this.shot++;
  }

  finish(): RawSpan[] {
    this.cut();
    const real = this.done
      // One weak glimpse is noise. Someone briefly in view is still kept if the network was sure.
      .filter((l) => (l.hits >= 2 && l.peak > 0.55) || l.peak > 0.8)
      .sort((a, b) => a.runs[0].first - b.runs[0].first || a.id - b.id);
    const person = reunite(real, this.grid, this.fps);
    return real.map((l, i) => ({
      id: `s${i + 1}`,
      person: person.get(l)!,
      from: l.runs[0].first,
      to: l.runs[l.runs.length - 1].next - 1,
      runs: l.runs.map((r) => r.finish()),
      thumb: l.thumb,
      guess: settle(l.votes),
    }));
  }
}

/** Agreement that ignores one cell of edge wobble, which matters for small people. */
function forgiving(p: Patch, q: Patch) {
  const n = shared(p, q);
  const a = area(p);
  const b = area(q);
  const slack = Math.sqrt(Math.min(a, b)) * 0.6;
  return Math.min(1, (n + slack) / Math.max(1, a + b - n));
}

/** How alike two face prints are, or null without two clear readings of each. */
function sameFace(a: Live, b: Live) {
  if (!a.print || !b.print || a.prints < 2 || b.prints < 2) return null;
  let f = 0;
  for (let i = 0; i < a.print.length; i++) f += a.print[i] * b.print[i];
  return f;
}

/**
 * Did b step out from behind whatever a went behind? Judged once both have been seen in full,
 * which says far more than the sliver that shows first.
 */
function returned(a: Live, b: Live, grid: Grid, fps: number) {
  const gap = (b.born - a.seen) / fps;
  if (a.shot !== b.shot || gap <= 0 || gap > REJOIN) return 0;
  const face = sameFace(a, b);
  if (face !== null && face < 0.5) return 0;
  const p = a.whole;
  const q = b.early;
  const far = Math.hypot((p.x + p.w / 2 - q.x - q.w / 2) / grid.w, (p.y - q.y) / grid.h);
  const size = Math.min(p.h, q.h) / Math.max(p.h, q.h);
  const c = alike(a.look, b.look);
  return far < 0.08 + 0.15 * gap && size > 0.55 && c > 0.7 ? 1 + c - far * 2 : 0;
}

/**
 * Says which tracks are the same person. Within a shot, place, size and clothes together decide. Across a cut,
 * only two clear readings of matching faces do: two strangers in black look the same, and a wrong join could
 * reveal someone, so doubt keeps people apart.
 */
function reunite(all: Live[], grid: Grid, fps: number): Map<Live, string> {
  const groups: Live[][] = [];
  const likeness = (g: Live[], b: Live) => {
    const a = g[g.length - 1];
    if (a.shot === b.shot) return returned(a, b, grid, fps);
    if (a.seen >= b.born) return 0;
    return Math.min(...g.map((m) => {
      const f = sameFace(m, b) ?? 0;
      const c = alike(m.look, b.look);
      return f > 0.85 && c > 0.65 ? f + c : 0;
    }));
  };
  for (const l of [...all].sort((a, b) => a.born - b.born)) {
    const scored = groups.map((g) => ({ g, s: likeness(g, l) })).sort((a, b) => b.s - a.s);
    const clear = scored[0]?.s > 0 && (!scored[1] || scored[0].s - scored[1].s > 0.05);
    // Two newcomers must not both claim the same person.
    const rival = clear && all.some((o) => o !== l && o.shot === l.shot && !scored[0].g.includes(o) && o.born < l.seen && l.born < o.seen
      && likeness(scored[0].g, o) >= scored[0].s - 0.05);
    if (clear && !rival) scored[0].g.push(l); else groups.push([l]);
  }
  const out = new Map<Live, string>();
  groups.forEach((g, i) => g.forEach((l) => out.set(l, `p${i + 1}`)));
  return out;
}

/** Needs at least two confident looks at a face before it says anything. */
function settle(v: Votes): Guess {
  const total = v.woman + v.man;
  if (total < 1.05) return 'unsure';
  if (v.woman / total > 0.75) return 'woman';
  if (v.man / total > 0.75) return 'man';
  return 'unsure';
}
