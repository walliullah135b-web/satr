/**
 * The home page's own picture: people walking past one tiled screen that never moves.
 * The screen is only visible through the outlines of the people who are covered, so a cover always fits exactly.
 * Drawn here, by hand, in code. No faces, and nobody real.
 */
export const INK = '#0b1230';
export const FIELD = '#1a3cc2';
const PATH = '#15319f', SHADE = '#112784';
const RED = '#e5492f', PINK = '#f3a9b7', TEAL = '#2fb7ae', OCHRE = '#f4b942', LEAF = '#1f8a63', PALE = '#f7ede0', SKY = '#9cc4f5', BROWN = '#8d5a3b';

type Point = [number, number];
interface Brush {
  fill(p: Path2D | string, colour: string, x?: number, y?: number, turn?: number): void;
  line(points: Point[], width: number, colour: string): void;
}
interface Leg { knee: Point; ankle: Point; tilt: number }
interface Pose { near: Leg; far: Leg; lift: number; phase: number }

const shapes = new Map<string, Path2D>();
const shape = (d: string) => shapes.get(d) ?? (shapes.set(d, new Path2D(d)), shapes.get(d)!);
const disc = (r: number, ry = r) => `M${-r} 0A${r} ${ry} 0 1 1 ${r} 0A${r} ${ry} 0 1 1 ${-r} 0Z`;

const THIGH = 97, SHIN = 93, SWING = 0.4;
/** How far a walker travels for each radian of stride, so feet do not slide. */
const PACE = (2 * (THIGH + SHIN) * Math.sin(SWING)) / Math.PI;

function step(phase: number): Leg {
  const hip = SWING * Math.sin(phase);
  const bend = 0.1 + 0.85 * Math.max(0, Math.cos(phase + 0.35)) ** 2;
  const knee: Point = [THIGH * Math.sin(hip), THIGH * Math.cos(hip)];
  return { knee, ankle: [knee[0] + SHIN * Math.sin(hip - bend), knee[1] + SHIN * Math.cos(hip - bend)], tilt: Math.min(0.8, Math.max(-0.22, (bend - hip) * 0.8 - 0.12)) };
}
function pose(phase: number): Pose {
  const near = step(phase), far = step(phase + Math.PI);
  const hip = -(Math.max(near.ankle[1], far.ankle[1]) + 11);
  for (const l of [near, far]) { l.knee = [l.knee[0], l.knee[1] + hip]; l.ankle = [l.ankle[0], l.ankle[1] + hip]; }
  return { near, far, lift: hip + 201, phase };
}
/** Where a leg is, sideways, at a given height. */
const legAt = (l: Leg, y: number, hip: number) => (y < l.knee[1] ? (l.knee[0] * (y - hip)) / (l.knee[1] - hip) : l.knee[0] + ((l.ankle[0] - l.knee[0]) * (y - l.knee[1])) / (l.ankle[1] - l.knee[1]));

const SHOE = 'M-10-8C-13 4-13 11-8 11H25C31 11 27 2 14-2L8-9Z';
function leg(b: Brush, l: Leg, lift: number, colour: string, shoe: string, width = 27) {
  b.line([[0, lift - 201], l.knee, [l.ankle[0], l.ankle[1] - 8]], width, colour);
  b.fill(SHOE, shoe, l.ankle[0], l.ankle[1], l.tilt);
}
/** A coat, thobe or dress. Its hem follows the legs inside it. */
function coat(b: Brush, p: Pose, hem: number, colour: string, wide = 0) {
  const y = p.lift, hip = y - 201;
  const mid = (legAt(p.near, hem, hip) + legAt(p.far, hem, hip)) / 2, loose = hem > -60 ? 0.55 : 1;
  const at = [p.near, p.far].map((l) => mid + (legAt(l, hem, hip) - mid) * loose);
  const back = Math.min(...at) - 17 - wide, front = Math.max(...at) + 17 + wide;
  const c = new Path2D();
  c.moveTo(-12, y - 332);
  c.bezierCurveTo(-34, y - 326, -40, y - 308, -39, y - 280);
  c.bezierCurveTo(-37, y - 235, -34 - wide / 2, y - 190, back, hem);
  c.quadraticCurveTo((back + front) / 2, hem + 9, front, hem);
  c.bezierCurveTo(33 + wide / 2, y - 185, 36, y - 240, 38, y - 282);
  c.bezierCurveTo(38, y - 310, 32, y - 326, 12, y - 332);
  c.closePath();
  b.fill(c, colour);
}
/** An arm from the shoulder. `up` lifts it, `fold` bends the elbow. Gives back where the hand is. */
function arm(b: Brush, p: Pose, swing: number, colour: string, skin: string, up = 0, fold = 0.35, width = 25): Point {
  const s: Point = [0, p.lift - 306], a = swing * 0.5 + up;
  const e: Point = [s[0] + 68 * Math.sin(a), s[1] + 68 * Math.cos(a)];
  const h: Point = [e[0] + 60 * Math.sin(a + fold), e[1] + 60 * Math.cos(a + fold)];
  b.fill(disc(11), skin, h[0] + 7 * Math.sin(a + fold), h[1] + 7 * Math.cos(a + fold));
  b.line([s, e, h], width, colour);
  return h;
}
const HEAD = 'M-25-4C-26-26-10-36 4-35 20-34 27-22 27-10L34 3C35 6 32 7 28 7 28 22 20 31 6 31L4 44H-17L-16 20C-22 14-25 6-25-4Z';
const head = (b: Brush, p: Pose, skin: string) => b.fill(HEAD, skin, 4, p.lift - 366);
const HIJAB = 'M8-43C-18-46-36-28-36 0-37 22-46 40-50 66-30 84 26 84 44 62 42 48 34 40 30 30 40 20 37-6 32-18 28-34 20-42 8-43Z';
function hijab(b: Brush, p: Pose, cloth: string, skin: string) {
  b.fill('M-40 58C-58 90-56 112-48 128-34 116-26 90-20 70Z', cloth, 4, p.lift - 366, 0.1 + 0.07 * Math.sin(p.phase * 2));
  b.fill(HIJAB, cloth, 4, p.lift - 366);
  b.fill('M12-24C24-26 28-16 28-9L35 3C36 6 32 7 29 7 29 20 22 26 14 26 4 24 2 10 2 0 2-12 4-22 12-24Z', skin, 4, p.lift - 366);
}

interface Figure { kind: 'man' | 'woman' | 'child' | 'cat'; tall: number; draw(b: Brush, p: Pose): void }

const speaker: Figure = {
  kind: 'man', tall: 1, draw(b, p) {
    const s = Math.sin(p.phase), skin = '#c08457';
    arm(b, p, s, '#239a92', skin);
    leg(b, p.far, p.lift, PALE, INK); leg(b, p.near, p.lift, PALE, INK);
    coat(b, p, -44, TEAL, 5);
    head(b, p, skin);
    b.fill('M-22-2C-16 0-12 6-8 12 0 8 14 10 28 8 30 26 22 44 8 44-6 44-20 26-22-2Z', INK, 4, p.lift - 366);
    b.fill('M-27-8C-28-30-14-42 3-42 20-42 29-30 28-14Z', '#fff', 4, p.lift - 366);
    const h = arm(b, p, 0, '#29a69d', skin, 0.55, 1.75);
    b.line([[h[0] + 2, h[1] + 22], [h[0] + 12, h[1] - 18]], 11, INK);
    b.fill(disc(13, 16), RED, h[0] + 15, h[1] - 30, 0.25);
  },
};
const mother: Figure = {
  kind: 'woman', tall: 0.94, draw(b, p) {
    const s = Math.sin(p.phase), skin = '#9a6240';
    arm(b, p, s, '#c93c25', skin);
    leg(b, p.far, p.lift, INK, PALE); leg(b, p.near, p.lift, INK, PALE);
    coat(b, p, -24, RED, 12);
    hijab(b, p, PALE, skin);
    const h = arm(b, p, -s, '#d8412a', skin, 0, 0.2);
    b.line([[h[0], h[1] + 4], [h[0] - 14, h[1] + 34], [h[0] + 14, h[1] + 34], [h[0], h[1] + 4]], 5, INK);
    b.fill('M-32 30H32L27 92H-27Z', OCHRE, h[0], h[1], -0.08 * s);
  },
};
const student: Figure = {
  kind: 'man', tall: 1.02, draw(b, p) {
    const s = Math.sin(p.phase), skin = '#e0ae86';
    arm(b, p, s, '#e38fa0', skin);
    leg(b, p.far, p.lift, '#0f1a45', '#fff', 33); leg(b, p.near, p.lift, INK, '#fff', 33);
    b.fill('M-14-46C-52-46-60-30-60 10-60 46-54 58-20 58H8V-46Z', OCHRE, -18, p.lift - 268);
    b.fill('M-58 14C-60 44-54 58-20 58H-14V14Z', '#d99a22', -18, p.lift - 268);
    coat(b, p, -178, PINK, 2);
    head(b, p, skin);
    b.fill('M-26 10C-34-8-32-38-6-43 14-48 32-36 28-20 14-24 4-20-2-14-4-4-12 6-14 14Z', '#3a2318', 4, p.lift - 366);
    arm(b, p, -s, '#ec9bab', skin, 0.1, 0.5);
  },
};
const walkerInOchre: Figure = {
  kind: 'woman', tall: 0.97, draw(b, p) {
    const s = Math.sin(p.phase), skin = '#d9a077';
    arm(b, p, s, '#db9f2c', skin);
    leg(b, p.far, p.lift, PALE, RED, 34); leg(b, p.near, p.lift, PALE, RED, 34);
    coat(b, p, -96, OCHRE, 10);
    hijab(b, p, INK, skin);
    const h = arm(b, p, -s, '#e8ab33', skin, 0.35, 1.5);
    b.fill('M-7-15H7V13H-7Z', '#fff', h[0] + 12, h[1] - 8, 0.35);
  },
};
const child: Figure = {
  kind: 'child', tall: 0.6, draw(b, p) {
    const s = Math.sin(p.phase), skin = '#b57a50';
    arm(b, p, s * 1.4, '#7fabe2', skin, 0, 0.3, 32);
    leg(b, p.far, p.lift, INK, OCHRE, 36); leg(b, p.near, p.lift, '#121b45', OCHRE, 36);
    b.fill('M-10-52C-60-52-62-20-62 8-62 48-50 54-16 54H10V-52Z', RED, -20, p.lift - 258);
    coat(b, p, -160, SKY, 10);
    b.fill(disc(48), skin, 6, p.lift - 378); b.fill(disc(8), skin, 55, p.lift - 370);
    b.fill('M-50 8C-58-34-34-60 2-60 38-60 56-34 50-12 34-20 14-18 4-26-4-10-22-8-28 12-34 22-46 20-50 8Z', '#22140f', 6, p.lift - 378);
    arm(b, p, -s * 1.4, '#8db7ec', skin, 0.1, 0.4, 32);
  },
};
const elder: Figure = {
  kind: 'man', tall: 0.93, draw(b, p) {
    const s = Math.sin(p.phase), skin = '#d49a72';
    arm(b, p, s * 0.7, '#17704f', skin);
    leg(b, p.far, p.lift, PALE, BROWN); leg(b, p.near, p.lift, PALE, BROWN);
    coat(b, p, -112, LEAF, 6);
    head(b, p, skin);
    b.fill('M-20 0C-14 4-10 8-6 12 2 8 16 10 28 9 32 30 26 54 14 58-2 54-18 30-20 0Z', '#fff', 4, p.lift - 366);
    b.fill('M-30-6C-36-34-14-46 6-44 24-43 34-30 42-18 34-12 26-14 20-14Z', '#5b3a28', 4, p.lift - 366);
    const h = arm(b, p, -s * 0.4, '#1b7c59', skin, 0.35, 0.55);
    b.line([[h[0] - 8, h[1] - 6], [h[0] + 10, h[1] - 6], [h[0] + 14 + 22 * -s, -4]], 8, INK);
  },
};
const courier: Figure = {
  kind: 'man', tall: 1.04, draw(b, p) {
    const skin = '#7d4c30';
    arm(b, p, 0, '#c93c25', skin, 0.45, 1.05);
    leg(b, p.far, p.lift, '#dfd2bf', INK, 32); leg(b, p.near, p.lift, PALE, INK, 32);
    coat(b, p, -176, RED, 2);
    head(b, p, skin);
    b.fill('M-27-6C-28-30-14-41 3-41 18-41 27-32 29-20L50-14C52-10 50-8 46-8Z', PALE, 4, p.lift - 366);
    b.fill('M30-104H124V-14H30Z', '#c98f57', 0, p.lift - 206); b.fill('M68-104H86V-14H68Z', PALE, 0, p.lift - 206);
    b.fill('M42-164H112V-104H42Z', OCHRE, 0, p.lift - 206);
    arm(b, p, 0, '#d8412a', skin, 0.3, 1);
  },
};
const parent: Figure = {
  kind: 'woman', tall: 0.95, draw(b, p) {
    const skin = '#efc29c', roll = p.phase * 1.6;
    arm(b, p, 0, '#7fabe2', skin, 0.6, 0.65);
    b.line([[66, p.lift - 212], [104, -70], [184, -58]], 8, INK);
    b.fill('M0 0H92C96 46 72 66 46 66 18 66-2 46 0 0Z', PINK, 98, -138);
    b.fill('M46 0H92C98-44 66-62 34-56Z', '#e38fa0', 98, -138);
    for (const x of [112, 180]) { b.fill(disc(25), INK, x, -25); b.fill('M-14-3H14V3H-14ZM-3-14H3V14H-3Z', PALE, x, -25, roll); }
    leg(b, p.far, p.lift, INK, INK); leg(b, p.near, p.lift, INK, INK);
    coat(b, p, -26, SKY, 12);
    hijab(b, p, LEAF, skin);
    arm(b, p, 0, '#8db7ec', skin, 0.5, 0.7);
  },
};
/** Satr only covers people, so the cat always stays. */
const cat: Figure = {
  kind: 'cat', tall: 1, draw(b, p) {
    const c = OCHRE, s = p.phase * 1.6;
    b.line([[-52, -52], [-84, -76], [-80 + 6 * Math.sin(p.phase), -112]], 10, c);
    for (const [x, k, t] of [[-40, Math.PI, '#d99a22'], [34, 0, '#d99a22'], [-46, 0, c], [28, Math.PI, c]] as const) b.line([[x, -44], [x + 13 * Math.sin(s + k), -5 - 5 * Math.max(0, Math.cos(s + k))]], 12, t);
    b.fill('M-60-46C-62-70-40-72-20-70 6-68 24-74 44-66 56-58 50-34 36-32 10-28-34-28-50-32-58-34-60-40-60-46Z', c);
    b.fill('M-20-12L-19-34-4-22H8L22-34 24-10C26 6 16 16 2 16-14 16-22 4-20-12Z', c, 58, -76);
  },
};

export interface Person { figure: Figure; name: string; x: number; way: 1 | -1; pace: number; back: boolean; stride: number; /** How much of them is covered, from the head down. */ cover: number; covered: boolean }
const CAST: [Figure, string, number, 1 | -1, number, boolean][] = [
  [courier, 'Courier', 0.02, -1, 1.02, true], [elder, 'Man with a cane', 0.27, -1, 0.66, true], [parent, 'Woman with a pram', 0.56, -1, 0.84, true], [student, 'Student', 0.83, -1, 1.08, true],
  [mother, 'Woman in red', 0.13, 1, 0.86, false], [child, 'Child', 0.235, 1, 0.86, false], [speaker, 'Speaker', 0.45, 1, 0.8, false], [walkerInOchre, 'Woman in yellow', 0.68, 1, 0.95, false], [cat, 'Cat', 0.88, 1, 0.8, false],
];

export type Rule = 'everyone' | 'women' | 'men' | 'no one';
export const falls = (f: Figure, rule: Rule) => f.kind !== 'cat' && (rule === 'everyone' || (rule === 'women' && f.kind === 'woman') || (rule === 'men' && f.kind === 'man'));

export const crowd = (): Person[] => CAST.map(([figure, name, x, way, pace, back], i) => ({ figure, name, x, way, pace, back, stride: i * 1.7, cover: 0, covered: false }));

export class Street {
  people = crowd();
  /** What the page's scroll changes. drop: the screen comes down. tight: it draws in to the outlines. shrink: the picture becomes the player. */
  view = { drop: 0, tight: 1, shrink: 0, tall: 0.45 };
  /** Where the picture ends up when it shrinks, in page pixels. */
  slot: { x: number; y: number; w: number; h: number } | null = null;
  still = false;
  /** Nobody is drawn, because the owner's own photo is there. */
  empty = false;
  /** The picture moves along with this person, so they never walk out of it. */
  follow: string | null = null;
  /** How much of the top of the screen is left without pattern, for words. */
  bare = 0.46;
  outside = '#fff';
  private hole = document.createElement('canvas'); private sheet = document.createElement('canvas');
  private pen: CanvasRenderingContext2D;
  private screen: CanvasPattern | null = null; private whole: CanvasPattern | null = null;
  private w = 0; private h = 0; private dpr = 1; private most = 2; private slow = 0;

  constructor(readonly canvas: HTMLCanvasElement) { this.pen = canvas.getContext('2d', { alpha: false })!; this.resize(); }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h) return;
    this.dpr = Math.min(devicePixelRatio || 1, this.most, w * h > 1_600_000 ? 1.5 : 2);
    this.w = w; this.h = h;
    this.canvas.width = Math.round(w * this.dpr); this.canvas.height = Math.round(h * this.dpr);
    this.screen = this.weave(this.bare);
    this.whole = this.bare ? this.weave(0) : this.screen;
  }

  /** The tiled screen, drawn once. The pattern thins out towards the top, where the words sit. */
  private weave(bare: number) {
    const { width: w, height: h } = this.canvas, c = document.createElement('canvas'), t = Math.round((this.w < 700 ? 34 : 46) * this.dpr);
    c.width = w; c.height = h;
    const p = c.getContext('2d')!;
    p.fillStyle = '#fff'; p.fillRect(0, 0, w, h);
    const star = (x: number, y: number, r: number, turn = 0) => {
      p.beginPath();
      for (let i = 0; i < 16; i++) { const a = turn + (i * Math.PI) / 8, k = i % 2 ? r * 0.765 : r; p.lineTo(x + k * Math.cos(a), y + k * Math.sin(a)); }
      p.closePath();
    };
    for (let y = t / 2; y < h + t; y += t) {
      const full = Math.min(1, Math.max(0, (y / h - bare) / 0.16 + (bare ? 0 : 1)));
      if (!full) continue;
      for (let x = (w % t) / 2 - t / 2; x < w + t; x += t) {
        star(x, y, (t / 2) * full); p.fillStyle = '#8fb1fa'; p.fill();
        star(x, y, (t / 2) * 0.7 * full); p.fillStyle = '#fff'; p.fill();
        star(x, y, (t / 2) * 0.3 * full); p.fillStyle = FIELD; p.fill();
      }
    }
    return this.pen.createPattern(c, 'no-repeat');
  }

  /** The part of the canvas the picture fills right now, in canvas pixels. */
  private frame() {
    const k = this.view.shrink, s = this.slot, d = this.dpr;
    if (!k || !s) return { x: 0, y: 0, w: this.w * d, h: this.h * d };
    const mix = (a: number, b: number) => (a + (b - a) * k) * d;
    return { x: mix(0, s.x), y: mix(0, s.y), w: mix(this.w, s.w), h: mix(this.h, s.h) };
  }

  private place(p: Person) {
    const f = this.frame(), tall = this.view.tall + (0.74 - this.view.tall) * this.view.shrink;
    const base = (Math.min(f.h * tall, f.w * 1.05) / 400);
    const s = base * (p.back ? 0.9 : 1) * p.figure.tall, room = Math.max(f.w / base + 460, 2300);
    const x = f.x + ((((p.x * room) % room) + room) % room - 230) * base;
    return { s, base, room, x, y: f.y + f.h - f.h * (p.back ? 0.085 : 0.045) };
  }

  /** Moves everyone along together, so that one person is at this part of the picture. */
  gather(name: string, at: number, part = 1) {
    const p = this.people.find((x) => x.name === name)!, { base, room } = this.place(p);
    const by = (at * this.frame().w) / base / room + 230 / room - (((p.x % 1) + 1) % 1);
    for (const x of this.people) x.x += by * part;
  }
  private brush(p: Person, use: (path: Path2D, width: number, colour: string) => void): Brush {
    const { s, x, y } = this.place(p), m = new DOMMatrix([s * p.way, 0, 0, s, x, y]);
    const put = (path: Path2D, at: DOMMatrix) => { const out = new Path2D(); out.addPath(path, at); return out; };
    return {
      fill: (d, colour, px = 0, py = 0, turn = 0) => use(put(typeof d === 'string' ? shape(d) : d, px || py || turn ? m.translate(px, py).rotate((turn * 180) / Math.PI) : m), 0, colour),
      line: (points, width, colour) => { const l = new Path2D(); points.forEach(([a, b], i) => (i ? l.lineTo(x + a * s * p.way, y + b * s) : l.moveTo(x + a * s * p.way, y + b * s))); use(l, width * s, colour); },
    };
  }

  private paint(p: Person) {
    const c = this.pen, { s, x, y } = this.place(p);
    if (x < -260 * s || x > c.canvas.width + 260 * s) return;
    const stance = pose(p.stride);
    if (p.cover < 1) p.figure.draw(this.brush(p, (path, width, colour) => {
      if (width) { c.lineWidth = width; c.strokeStyle = colour; c.stroke(path); } else { c.fillStyle = colour; c.fill(path); }
    }), stance);
    if (p.cover > 0) {
      const all = p.cover >= 1;
      if (!all) { c.save(); c.beginPath(); c.rect(x - 260 * s, y - 440 * s, 520 * s, 460 * s * p.cover); c.clip(); }
      this.veil(p, stance);
      if (!all) c.restore();
    }
  }
  /** The screen, seen through one person's outline. */
  private veil(p: Person, stance: Pose) {
    const c = this.pen;
    c.fillStyle = c.strokeStyle = (this.view.shrink ? this.whole : this.screen)!;
    p.figure.draw(this.brush(p, (path, width) => { if (width) { c.lineWidth = width; c.stroke(path); } else c.fill(path); }), stance);
  }
  /**
   * The screen, seen through everyone's outline grown by `extra` pixels. Such thick lines are slow to draw,
   * so the opening is drawn small and enlarged. Only its edge is soft, never the pattern, and it is moving.
   */
  private loosen(extra: number) {
    const { width: w, height: h } = this.canvas, k = 1 / (2 * this.dpr), sheet = this.sheet, hole = this.hole;
    if (hole.width !== Math.ceil(w * k) || hole.height !== Math.ceil(h * k)) { hole.width = Math.ceil(w * k); hole.height = Math.ceil(h * k); }
    if (sheet.width !== w || sheet.height !== h) { sheet.width = w; sheet.height = h; }
    const m = hole.getContext('2d')!, c = sheet.getContext('2d')!;
    m.setTransform(1, 0, 0, 1, 0, 0); m.clearRect(0, 0, hole.width, hole.height); m.setTransform(k, 0, 0, k, 0, 0);
    m.lineCap = m.lineJoin = 'round';
    for (const p of this.people) {
      if (p.figure.kind === 'cat') continue;
      const { s, x, y } = this.place(p);
      if (x < -extra - 260 * s || x > w + extra + 260 * s) continue;
      m.lineWidth = extra * 2 + 60 * s;
      m.beginPath(); m.moveTo(x, y - 350 * s); m.lineTo(x, y - 40 * s); m.stroke();
      p.figure.draw(this.brush(p, (path, width) => { if (!width) m.fill(path); m.lineWidth = width + extra * 2; m.stroke(path); }), pose(p.stride));
    }
    c.globalCompositeOperation = 'copy'; c.drawImage(hole, 0, 0, hole.width / k, hole.height / k);
    c.globalCompositeOperation = 'source-in'; c.fillStyle = this.screen!; c.fillRect(0, 0, w, h);
    this.pen.drawImage(sheet, 0, 0);
  }

  draw(seconds: number) {
    const c = this.pen, f = this.frame(), v = this.view;
    if (!this.w || !this.screen) return;
    // A device that cannot keep up gets fewer pixels, not a slower street. Steady 30 a second is only a battery saver.
    this.slow = seconds > 0.042 && seconds < 0.2 ? this.slow + 1 : Math.max(0, this.slow - 1);
    if (this.slow > 40 && this.most > 1) { this.most = this.dpr > 1.25 ? 1.25 : 1; this.slow = 0; this.resize(); }
    if (!this.still) for (const p of this.people) {
      const go = Math.min(seconds, 0.05) * 3.1 * p.pace;
      p.stride += go / Math.sqrt(p.figure.tall);
      p.x += (p.way * go * PACE * Math.sqrt(p.figure.tall) * (p.figure.kind === 'cat' ? 0.9 : 1)) / this.place(p).room;
    }
    if (this.follow) this.gather(this.follow, 0.42, Math.min(1, seconds * 3));
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.lineCap = c.lineJoin = 'round';
    c.fillStyle = v.shrink ? this.outside : FIELD; c.fillRect(0, 0, c.canvas.width, c.canvas.height);
    c.save();
    if (v.shrink) { c.beginPath(); c.roundRect(f.x, f.y, f.w, f.h, 14 * this.dpr * v.shrink); c.clip(); }
    c.fillStyle = FIELD; c.fillRect(f.x, f.y, f.w, f.h);
    c.fillStyle = PATH; c.fillRect(f.x, f.y + f.h * 0.865, f.w, f.h);
    const drop = v.drop * (f.h + 90 * this.dpr);
    if (!this.empty && (v.drop < 1 || v.tight > 0)) {
      for (const p of this.people) { const { s, x, y } = this.place(p); c.fillStyle = SHADE; c.beginPath(); c.ellipse(x, y + 3 * s, (p.figure.kind === 'cat' ? 62 : 80) * s, 9 * s, 0, 0, 7); c.fill(); }
      for (const p of this.people) this.paint(p);
    }
    if (v.drop > 0 && v.tight < 1) {
      if (v.tight <= 0) {
        // The hem is a row of pointed arches.
        const a = 74 * this.dpr, deep = 62 * this.dpr, n = Math.ceil(c.canvas.width / a), y = drop - deep;
        c.fillStyle = this.screen; c.beginPath(); c.moveTo(0, 0); c.lineTo(0, y);
        for (let i = 0; i < n; i++) { const l = i * a; c.bezierCurveTo(l, y + deep * 0.55, l + a * 0.36, y + deep * 0.72, l + a / 2, y + deep); c.bezierCurveTo(l + a * 0.64, y + deep * 0.72, l + a, y + deep * 0.55, l + a, y); }
        c.lineTo(n * a, 0); c.closePath(); c.fill();
      } else {
        const extra = (1 - v.tight) ** 2.6 * Math.max(f.w, f.h) * 0.75;
        this.loosen(extra);
      }
    }
    c.restore();
  }

  sees() { const r = this.canvas.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }

  /** Who is under this point, by exact outline. Front row first. */
  at(x: number, y: number): Person | null {
    const c = this.pen, px = x * this.dpr, py = y * this.dpr;
    for (const p of [...this.people].reverse()) {
      if (p.figure.kind === 'cat') continue;
      let hit = false;
      // A little generous, so a fingertip does not have to be exact.
      p.figure.draw(this.brush(p, (path, width) => { if (hit) return; c.lineWidth = width + 14 * this.dpr; hit = (!width && c.isPointInPath(path, px, py)) || c.isPointInStroke(path, px, py); }), pose(p.stride));
      if (hit) return p;
    }
    return null;
  }
}
