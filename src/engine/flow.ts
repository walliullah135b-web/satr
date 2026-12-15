/**
 * Dense motion between two small greyscale frames, by inverse patch search over an image pyramid
 * (the idea behind DIS optical flow). Runs in a few milliseconds on the CPU, so it keeps working
 * while the GPU is busy with the network.
 */
const PATCH = 8;
const STRIDE = 4;
const LEVELS = 4;
const STEPS = [12, 10, 8, 8];
/** Squared error of a patch that has not moved: about 1.2 grey levels of noise per pixel. */
const STILL = PATCH * PATCH * 1.5;

interface Level { w: number; h: number; px: Float32Array; gx: Float32Array; gy: Float32Array }
export type Pyramid = Level[];
/** For each pixel of the first frame, where it went: x then y offset, in pixels. */
export interface Flow { w: number; h: number; d: Float32Array }

export function pyramid(rgba: Uint8ClampedArray, w: number, h: number): Pyramid {
  let px = new Float32Array(w * h);
  for (let i = 0, j = 0; i < px.length; i++, j += 4) px[i] = rgba[j] * 0.299 + rgba[j + 1] * 0.587 + rgba[j + 2] * 0.114;
  const out: Pyramid = [];
  for (let l = 0; l < LEVELS; l++) {
    out.push(gradients(px, w, h));
    const nw = w >> 1;
    const nh = h >> 1;
    if (nw < PATCH * 2 || nh < PATCH) break;
    const next = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        const i = y * 2 * w + x * 2;
        next[y * nw + x] = (px[i] + px[i + 1] + px[i + w] + px[i + w + 1]) * 0.25;
      }
    }
    px = next;
    w = nw;
    h = nh;
  }
  return out;
}

function gradients(px: Float32Array, w: number, h: number): Level {
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const up = Math.max(0, y - 1) * w;
    const dn = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      gx[i] = (px[y * w + Math.min(w - 1, x + 1)] - px[y * w + Math.max(0, x - 1)]) * 0.5;
      gy[i] = (px[dn + x] - px[up + x]) * 0.5;
    }
  }
  return { w, h, px, gx, gy };
}

const diff = new Float32Array(PATCH * PATCH);

/** Squared error of one patch after moving it by (u, v), with overall brightness change removed. */
function compare(a: Level, b: Level, px: number, py: number, u: number, v: number): number {
  const { w, h } = b;
  let mean = 0;
  for (let y = 0, k = 0; y < PATCH; y++) {
    const fy = Math.min(h - 1.001, Math.max(0, py + y + v));
    const y0 = fy | 0;
    const ty = fy - y0;
    for (let x = 0; x < PATCH; x++, k++) {
      const fx = Math.min(w - 1.001, Math.max(0, px + x + u));
      const x0 = fx | 0;
      const tx = fx - x0;
      const i = y0 * w + x0;
      const top = b.px[i] + (b.px[i + 1] - b.px[i]) * tx;
      const bot = b.px[i + w] + (b.px[i + w + 1] - b.px[i + w]) * tx;
      const d = top + (bot - top) * ty - a.px[(py + y) * w + px + x];
      diff[k] = d;
      mean += d;
    }
  }
  mean /= diff.length;
  let err = 0;
  for (let k = 0; k < diff.length; k++) {
    const d = diff[k] - mean;
    diff[k] = d;
    err += d * d;
  }
  return err;
}

/** Side of one square of a Focus, in pixels. */
export const CELL = 8;
/** Where motion has to be exact: one value for each square of the picture, row by row. Elsewhere a rough answer will do. */
export interface Focus { w: number; on: Uint8Array }

export function computeFlow(from: Pyramid, to: Pyramid, focus: Focus | null = null): Flow {
  let prev: Flow | null = null;
  for (let l = from.length - 1; l >= 0; l--) prev = refine(from[l], to[l], prev, STEPS[l], l < 2 ? focus : null, l);
  return prev!;
}

function refine(a: Level, b: Level, coarse: Flow | null, steps: number, focus: Focus | null, level: number): Flow {
  const { w, h } = a;
  const cols = Math.floor((w - PATCH - 1) / STRIDE) + 1;
  const rows = Math.floor((h - PATCH - 1) / STRIDE) + 1;
  const us = new Float32Array(cols * rows);
  const vs = new Float32Array(cols * rows);

  const rough = new Uint8Array(cols * rows);
  if (focus && coarse) {
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const px = c * STRIDE + PATCH / 2;
        const py = r * STRIDE + PATCH / 2;
        if (focus.on[Math.floor((py << level) / CELL) * focus.w + Math.floor((px << level) / CELL)]) continue;
        const k = (Math.min(coarse.h - 1, py >> 1) * coarse.w + Math.min(coarse.w - 1, px >> 1)) * 2;
        rough[r * cols + c] = 1;
        us[r * cols + c] = coarse.d[k] * 2;
        vs[r * cols + c] = coarse.d[k + 1] * 2;
      }
    }
  }

  const search = (r: number, c: number, dir: number) => {
    if (rough[r * cols + c]) return;
    const px = c * STRIDE;
    const py = r * STRIDE;
    let u = 0;
    let v = 0;
    let best = Infinity;
    const attempt = (cu: number, cv: number) => {
      const e = compare(a, b, px, py, cu, cv);
      if (e < best) { best = e; u = cu; v = cv; }
    };
    const i = r * cols + c;
    if (dir > 0) {
      attempt(0, 0);
      // Already as close as camera noise allows. Most of a still background stops here.
      if (best < STILL) { us[i] = 0; vs[i] = 0; return; }
      if (coarse) {
        const cx = Math.min(coarse.w - 1, (px + PATCH / 2) >> 1);
        const cy = Math.min(coarse.h - 1, (py + PATCH / 2) >> 1);
        const k = (cy * coarse.w + cx) * 2;
        attempt(coarse.d[k] * 2, coarse.d[k + 1] * 2);
      }
      if (c > 0) attempt(us[i - 1], vs[i - 1]);
      if (r > 0) attempt(us[i - cols], vs[i - cols]);
    } else {
      if (!us[i] && !vs[i] && (c === cols - 1 || (!us[i + 1] && !vs[i + 1])) && (r === rows - 1 || (!us[i + cols] && !vs[i + cols]))) return;
      attempt(us[i], vs[i]);
      const kept = best;
      if (c < cols - 1) attempt(us[i + 1], vs[i + 1]);
      if (r < rows - 1) attempt(us[i + cols], vs[i + cols]);
      if (best >= kept) return;
    }

    let xx = 1e-3;
    let xy = 0;
    let yy = 1e-3;
    let sx = 0;
    let sy = 0;
    for (let y = 0; y < PATCH; y++) {
      for (let x = 0; x < PATCH; x++) {
        const k = (py + y) * w + px + x;
        xx += a.gx[k] * a.gx[k];
        xy += a.gx[k] * a.gy[k];
        yy += a.gy[k] * a.gy[k];
        sx += a.gx[k];
        sy += a.gy[k];
      }
    }
    const n = PATCH * PATCH;
    xx -= (sx * sx) / n;
    xy -= (sx * sy) / n;
    yy -= (sy * sy) / n;
    const det = xx * yy - xy * xy;
    if (det > 1) {
      let cu = u;
      let cv = v;
      for (let s = 0; s < steps; s++) {
        const e = compare(a, b, px, py, cu, cv);
        if (e < best) { best = e; u = cu; v = cv; } else if (s > 0) break;
        let bx = 0;
        let by = 0;
        for (let y = 0, k = 0; y < PATCH; y++) {
          for (let x = 0; x < PATCH; x++, k++) {
            const q = (py + y) * w + px + x;
            bx += a.gx[q] * diff[k];
            by += a.gy[q] * diff[k];
          }
        }
        const du = (yy * bx - xy * by) / det;
        const dv = (xx * by - xy * bx) / det;
        if (du * du + dv * dv > PATCH * PATCH) break;
        cu -= du;
        cv -= dv;
        if (du * du + dv * dv < 0.0025) {
          const last = compare(a, b, px, py, cu, cv);
          if (last < best) { best = last; u = cu; v = cv; }
          break;
        }
      }
    }
    us[i] = u;
    vs[i] = v;
  };

  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) search(r, c, 1);
  for (let r = rows - 1; r >= 0; r--) for (let c = cols - 1; c >= 0; c--) search(r, c, -1);

  // Every pixel averages the patches over it, trusting those that explain its brightness best.
  const d = new Float32Array(w * h * 2);
  const weight = new Float32Array(w * h);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const u = us[r * cols + c];
      const v = vs[r * cols + c];
      const px = c * STRIDE;
      const py = r * STRIDE;
      if (rough[r * cols + c]) diff.fill(0); else compare(a, b, px, py, u, v);
      for (let y = 0, k = 0; y < PATCH; y++) {
        for (let x = 0; x < PATCH; x++, k++) {
          const q = (py + y) * w + px + x;
          const m = 1 / Math.max(1, Math.abs(diff[k]));
          weight[q] += m;
          d[q * 2] += u * m;
          d[q * 2 + 1] += v * m;
        }
      }
    }
  }
  const lastX = (cols - 1) * STRIDE + PATCH - 1;
  const lastY = (rows - 1) * STRIDE + PATCH - 1;
  for (let y = 0; y <= lastY; y++) {
    for (let x = 0; x <= lastX; x++) {
      const q = y * w + x;
      d[q * 2] /= weight[q];
      d[q * 2 + 1] /= weight[q];
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x <= lastX && y <= lastY) continue;
      const q = (y * w + x) * 2;
      const s = (Math.min(y, lastY) * w + Math.min(x, lastX)) * 2;
      d[q] = d[s];
      d[q + 1] = d[s + 1];
    }
  }
  return { w, h, d };
}

/** Average brightness error left after following the motion. High across a cut, low across even a fast pan. */
export function unexplained(to: Pyramid, from: Pyramid, back: Flow): number {
  const { w, h, px: a } = to[0];
  const b = from[0].px;
  let left = 0;
  let n = 0;
  for (let y = 2; y < h - 2; y += 2) {
    for (let x = 2; x < w - 2; x += 2) {
      const i = y * w + x;
      const u = Math.min(w - 1, Math.max(0, Math.round(x + back.d[i * 2])));
      const v = Math.min(h - 1, Math.max(0, Math.round(y + back.d[i * 2 + 1])));
      left += Math.abs(a[i] - b[v * w + u]);
      n++;
    }
  }
  return left / n;
}
