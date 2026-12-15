import type { Look } from '../types';
import type { Grid } from './masks';

/** What to do with the picture: the real result, the mask itself for checking, or everything hidden. */
export type View = 'result' | 'mask' | 'veil';
export interface PaintJob {
  /** Red: people to cover. Two bytes per cell. Null when nobody is. */
  mask: Uint8Array | null;
  grid: Grid | null;
  /** Hand-drawn shapes: red covers, green clears. */
  shapes: OffscreenCanvas | null;
  look: Look;
  view: View;
}
type Source = VideoFrame | HTMLVideoElement | OffscreenCanvas | HTMLCanvasElement;
type Target = { tex: WebGLTexture[]; fb: WebGLFramebuffer; w: number; h: number };

/** Long side of the picture outlines are refined on. A slow preview may use less; an export never does. */
const WORK = 640;
/** Small targets are not worth limiting to one part. */
const SMALL = 40000;

const HEAD = `#version 300 es
precision highp float; precision highp sampler2D;
in vec2 uv; `;
const VERT = `#version 300 es
out vec2 uv; uniform float flip;
void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); uv = p; gl_Position = vec4(p * 2. - 1., 0, 1); gl_Position.y *= flip; }`;

/** Guided filter, step 1: everything that needs averaging. The picture is centred on 0 to keep precision. */
const GATHER = `${HEAD}
uniform sampler2D src, mask; uniform vec2 cell;
layout(location=0) out vec4 a; layout(location=1) out vec4 b; layout(location=2) out vec4 c; layout(location=3) out vec4 d;
vec2 w0(float t){ return vec2(1.-t, t); }
float smoothMask(vec2 p){ // B-spline: removes the staircase of the coarse grid
  vec2 q = p / cell - .5, f = fract(q); q -= f;
  vec2 f2=f*f, f3=f2*f; vec2 A=(1.-3.*f+3.*f2-f3)/6., B=(4.-6.*f2+3.*f3)/6., C=(1.+3.*f+3.*f2-3.*f3)/6., D=f3/6.;
  vec2 s0=A+B, s1=C+D, o0=q-.5+B/s0, o1=q+1.5+D/s1; o0=(o0+0.)*cell; o1=(o1+0.)*cell;
  return s0.y*(s0.x*texture(mask,vec2(o0.x,o0.y)).r+s1.x*texture(mask,vec2(o1.x,o0.y)).r)+s1.y*(s0.x*texture(mask,vec2(o0.x,o1.y)).r+s1.x*texture(mask,vec2(o1.x,o1.y)).r);
}
void main(){ vec3 I = texture(src, uv).rgb - .5; float p = smoothMask(uv);
  a = vec4(I, p); b = vec4(I * p, 0); c = vec4(I.r*I.r, I.r*I.g, I.r*I.b, I.g*I.g); d = vec4(I.g*I.b, I.b*I.b, 0, 0); }`;

const BOX4 = `${HEAD}
uniform sampler2D t0,t1,t2,t3; uniform ivec2 dir; uniform int rad;
layout(location=0) out vec4 a; layout(location=1) out vec4 b; layout(location=2) out vec4 c; layout(location=3) out vec4 d;
void main(){ ivec2 p = ivec2(gl_FragCoord.xy), m = textureSize(t0,0)-1; a=b=c=d=vec4(0);
  for(int i=-rad;i<=rad;i++){ ivec2 q=clamp(p+dir*i, ivec2(0), m); a+=texelFetch(t0,q,0); b+=texelFetch(t1,q,0); c+=texelFetch(t2,q,0); d+=texelFetch(t3,q,0); }
  float n=float(2*rad+1); a/=n; b/=n; c/=n; d/=n; }`;

/** Step 2: the local colour-to-coverage line that best explains the mask around each point. */
const SOLVE = `${HEAD}
uniform sampler2D t0,t1,t2,t3; uniform float eps;
layout(location=0) out vec4 a; layout(location=1) out vec4 b;
void main(){ ivec2 p=ivec2(gl_FragCoord.xy); vec4 m=texelFetch(t0,p,0); vec3 ip=texelFetch(t1,p,0).rgb; vec4 c=texelFetch(t2,p,0); vec2 d=texelFetch(t3,p,0).rg;
  vec3 I=m.rgb; float rr=c.x-I.r*I.r+eps, rg=c.y-I.r*I.g, rb=c.z-I.r*I.b, gg=c.w-I.g*I.g+eps, gb=d.x-I.g*I.b, bb=d.y-I.b*I.b+eps;
  vec3 cov=ip-I*m.a; mat3 inv=mat3(gg*bb-gb*gb, gb*rb-rg*bb, rg*gb-gg*rb, gb*rb-rg*bb, rr*bb-rb*rb, rb*rg-rr*gb, rg*gb-gg*rb, rb*rg-rr*gb, rr*gg-rg*rg);
  float det=rr*inv[0][0]+rg*inv[0][1]+rb*inv[0][2]; vec3 k=inv*cov/det; a=vec4(k, m.a-dot(k,I)); b=vec4(m.a); }`;

const BOX2 = `${HEAD}
uniform sampler2D t0,t1; uniform ivec2 dir; uniform int rad; layout(location=0) out vec4 a; layout(location=1) out vec4 b;
void main(){ ivec2 p=ivec2(gl_FragCoord.xy), m=textureSize(t0,0)-1; a=b=vec4(0);
  for(int i=-rad;i<=rad;i++){ ivec2 q=clamp(p+dir*i, ivec2(0), m); a+=texelFetch(t0,q,0); b+=texelFetch(t1,q,0); } float n=float(2*rad+1); a/=n; b/=n; }`;

/** Step 3: apply that line to the full-size picture, so the outline snaps to real edges. */
const REFINE = `${HEAD}
uniform sampler2D src, line, rough, shapes; uniform bool people, drawn; out vec4 o;
void main(){ float m=0.;
  if(people){ vec4 l=texture(line,uv); float q=dot(l.rgb,texture(src,uv).rgb-.5)+l.a; float r=texture(rough,uv).r;
    m=smoothstep(.38,.5,q); m=mix(m,1.,smoothstep(.86,.97,r)); m*=smoothstep(.1,.25,r); }
  if(drawn){ vec2 s=texture(shapes,uv).rg; m=max(m,s.r)*(1.-s.g); } o=vec4(m); }`;

const BOX1 = `${HEAD}
uniform sampler2D t0; uniform vec2 dir; uniform float rad; out vec4 o;
void main(){ float s=texture(t0,uv).r, n=1.; for(float i=1.;i<=24.;i++){ if(i>rad) break; s+=texture(t0,uv+dir*i).r+texture(t0,uv-dir*i).r; n+=2.; } o=vec4(s/n); }`;

/** A box blur falls in a straight line across an edge, so a level on it is an exact distance from it. */
const EDGE = `${HEAD}
uniform sampler2D sharp, wide, shapes; uniform float lo, hi; uniform bool keep, drawn; out vec4 o;
void main(){ float m=smoothstep(lo,hi,texture(wide,uv).r); if(keep) m=max(m,texture(sharp,uv).r); if(drawn) m*=1.-texture(shapes,uv).g; o=vec4(m); }`;

/** Colours multiplied by the mask, so nothing from the background can ever mix into a cover. */
const LIFT = `${HEAD}
uniform sampler2D src, mask; uniform bool all; out vec4 o; void main(){ float m=all?1.:texture(mask,uv).r; m=m*m; o=vec4(texture(src,uv).rgb*m, m); }`;
const COPY = `${HEAD} uniform sampler2D t0; out vec4 o; void main(){ o=texture(t0,uv); }`;
const SOFT = `${HEAD}
uniform sampler2D t0; out vec4 o; void main(){ ivec2 p=ivec2(gl_FragCoord.xy), m=textureSize(t0,0)-1; vec4 s=vec4(0); float k[3]=float[3](6.,4.,1.);
  for(int y=-2;y<=2;y++) for(int x=-2;x<=2;x++) s+=texelFetch(t0,clamp(p+ivec2(x,y),ivec2(0),m),0)*k[abs(x)]*k[abs(y)]; o=s/256.; }`;
const FINISH = `${HEAD}
uniform sampler2D src, mask, cells; uniform int style; uniform bool all, show; uniform vec3 ink; uniform vec2 cell; out vec4 o;
vec4 wide(vec2 p){ vec2 q=p/cell-.5,f=fract(q); q-=f; vec2 f2=f*f,f3=f2*f; vec2 A=(1.-3.*f+3.*f2-f3)/6.,B=(4.-6.*f2+3.*f3)/6.,C=(1.+3.*f+3.*f2-3.*f3)/6.,D=f3/6.;
  vec2 s0=A+B,s1=C+D,o0=(q-.5+B/s0)*cell,o1=(q+1.5+D/s1)*cell;
  return s0.y*(s0.x*texture(cells,o0)+s1.x*texture(cells,vec2(o1.x,o0.y)))+s1.y*(s0.x*texture(cells,vec2(o0.x,o1.y))+s1.x*texture(cells,o1)); }
void main(){ vec3 c=texture(src,uv).rgb; float m=all?1.:texture(mask,uv).r;
  if(show){ o=vec4(mix(vec3(dot(c,vec3(.3,.59,.11)))*.55, vec3(.95,.7,.24), m*.82),1); return; }
  if(m<.004){ o=vec4(c,1); return; }
  vec4 k = style==1 ? texelFetch(cells, ivec2(uv/cell), 0) : wide(uv);
  vec3 cover = style==2 ? ink : k.rgb/max(k.a,1e-4);
  o=vec4(mix(c,cover,m),1); }`;

export class Painter {
  private gl: WebGL2RenderingContext;
  private progs = new Map<string, { p: WebGLProgram; u: Map<string, WebGLUniformLocation | null> }>();
  private targets = new Map<string, Target>();
  private src: WebGLTexture;
  private maskTex: WebGLTexture;
  private shapeTex: WebGLTexture;
  /** The part of the picture being drawn, as fractions: left, top, right, bottom. Null means all of it. */
  private part: [number, number, number, number] | null = null;
  private readonly float: number;
  work = WORK;

  constructor(readonly canvas: OffscreenCanvas | HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('This browser has graphics acceleration turned off, which Satr needs to draw covers.');
    // Full precision where there is any. Many cheap phones only have half, which is enough for a clean outline.
    if (gl.getExtension('EXT_color_buffer_float')) this.float = gl.RGBA32F;
    else if (gl.getExtension('EXT_color_buffer_half_float')) this.float = gl.RGBA16F;
    else throw new Error('This graphics card is too old to draw precise covers.');
    this.gl = gl;
    gl.bindVertexArray(gl.createVertexArray());
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.src = this.texture(gl.LINEAR);
    this.maskTex = this.texture(gl.LINEAR);
    this.shapeTex = this.texture(gl.LINEAR);
  }

  private texture(filter: number) {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  }

  private target(name: string, w: number, h: number, formats: number[]): Target {
    const gl = this.gl;
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    const old = this.targets.get(name);
    if (old && old.w === w && old.h === h) return old;
    if (old) { old.tex.forEach((t) => gl.deleteTexture(t)); gl.deleteFramebuffer(old.fb); }
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    const tex = formats.map((f, i) => {
      const t = this.texture(f === gl.RGBA32F ? gl.NEAREST : gl.LINEAR);
      gl.texStorage2D(gl.TEXTURE_2D, 1, f, w, h);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0);
      return t;
    });
    gl.drawBuffers(formats.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    const t = { tex, fb, w, h };
    this.targets.set(name, t);
    return t;
  }

  private draw(frag: string, to: Target | null, tex: Record<string, WebGLTexture>, num: Record<string, number | boolean | number[]> = {}, ints: string[] = []) {
    const gl = this.gl;
    let prog = this.progs.get(frag);
    if (!prog) {
      const p = gl.createProgram()!;
      for (const [type, text] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag]] as const) {
        const s = gl.createShader(type)!;
        gl.shaderSource(s, text);
        gl.compileShader(s);
        gl.attachShader(p, s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      }
      gl.linkProgram(p);
      prog = { p, u: new Map() };
      this.progs.set(frag, prog);
    }
    const { p, u } = prog;
    const at = (n: string) => { if (!u.has(n)) u.set(n, gl.getUniformLocation(p, n)); return u.get(n)!; };
    gl.useProgram(p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, to?.fb ?? null);
    gl.viewport(0, 0, to?.w ?? this.canvas.width, to?.h ?? this.canvas.height);
    gl.uniform1f(at('flip'), to ? 1 : -1);
    const part = to && to.w * to.h > SMALL ? this.part : null;
    if (part) {
      // Nothing is covered outside this part, so empty is already the right answer there.
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const x = Math.floor(part[0] * to!.w);
      const y = Math.floor(part[1] * to!.h);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(x, y, Math.ceil(part[2] * to!.w) - x, Math.ceil(part[3] * to!.h) - y);
    }
    Object.entries(tex).forEach(([n, t], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(at(n), i); });
    for (const [n, v] of Object.entries(num)) {
      if (typeof v === 'boolean' || (ints.includes(n) && typeof v === 'number')) gl.uniform1i(at(n), Number(v));
      else if (typeof v === 'number') gl.uniform1f(at(n), v);
      else if (v.length === 3) gl.uniform3fv(at(n), v);
      else if (ints.includes(n)) gl.uniform2iv(at(n), v);
      else gl.uniform2fv(at(n), v);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (part) gl.disable(gl.SCISSOR_TEST);
  }

  /** Paint one frame onto the canvas. Pixels outside every cover are copied straight through. */
  paint(source: Source, job: PaintJob) {
    const gl = this.gl;
    const { width: W, height: H } = this.canvas;
    const long = Math.max(W, H);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.src);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source as TexImageSource);

    const all = job.view === 'veil';
    const people = !all && !!job.mask && !!job.grid;
    const drawn = !all && !!job.shapes;
    if (!all && !people && !drawn) {
      this.draw(FINISH, null, { src: this.src, mask: this.src, cells: this.src }, { all: false, show: job.view === 'mask', style: 3, cell: [1, 1], ink: [0, 0, 0] }, ['style']);
      if (job.view !== 'mask') this.draw(COPY, null, { t0: this.src });
      else this.draw(FINISH, null, { src: this.src, mask: this.blank(), cells: this.src }, { all: false, show: true, style: 3, cell: [1, 1], ink: [0, 0, 0] }, ['style']);
      return;
    }

    this.part = people && !drawn ? this.reach(job, W, H) : null;
    let mask = this.src;
    if (!all) mask = this.outline(job, W, H, people, drawn);

    // Fewer cells means less detail survives. Solid colour needs none.
    const cells = Math.round(90 - job.look.strength * 66);
    const k = cells / long;
    let grid = this.target('cells', W * k, H * k, [gl.RGBA16F]);
    if (job.look.style !== 'solid' || all) {
      let from = this.target('lift0', W / 2, H / 2, [gl.RGBA16F]);
      this.draw(LIFT, from, { src: this.src, mask }, { all });
      for (let i = 1; from.w > grid.w * 2.5 && from.h > 4; i++) {
        const next = this.target(`lift${i}`, from.w / 2, from.h / 2, [gl.RGBA16F]);
        this.draw(COPY, next, { t0: from.tex[0] });
        from = next;
      }
      this.draw(COPY, grid, { t0: from.tex[0] });
      if (job.look.style === 'blur' || all) {
        const soft = this.target('soft', grid.w, grid.h, [gl.RGBA16F]);
        this.draw(SOFT, soft, { t0: grid.tex[0] });
        grid = soft;
      }
    }
    const n = parseInt(job.look.colour.slice(1), 16);
    this.draw(FINISH, null, { src: this.src, mask, cells: grid.tex[0] }, {
      style: all ? 0 : { blur: 0, pixels: 1, solid: 2 }[job.look.style], all, show: job.view === 'mask',
      ink: [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255], cell: [1 / grid.w, 1 / grid.h],
    }, ['style']);
  }

  private blank() {
    const t = this.target('blank', 1, 1, [this.gl.R8]);
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, t.fb);
    this.gl.clearColor(0, 0, 0, 0);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
    return t.tex[0];
  }

  /** Where covers can appear: the box round everyone covered, plus room for every filter that spreads from it. */
  private reach({ mask, grid, look }: PaintJob, W: number, H: number): [number, number, number, number] {
    const { w, h } = grid!;
    let [x0, y0, x1, y1] = [w, h, 0, 0];
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i += 2) {
        if (!mask![i]) continue;
        if (x < x0) x0 = x;
        if (x >= x1) x1 = x + 1;
        if (y < y0) y0 = y;
        y1 = y + 1;
      }
    }
    const long = Math.max(W, H);
    const px = (4 * this.radius(grid!) + 4) * Math.max(1, long / this.work) + (Math.abs(look.grow) * 14 + look.feather * 11 + 4) * (long / 1920);
    const mx = px / W + 3 / w;
    const my = px / H + 3 / h;
    return [Math.max(0, x0 / w - mx), Math.max(0, y0 / h - my), Math.min(1, x1 / w + mx), Math.min(1, y1 / h + my)];
  }

  private radius(grid: Grid) { return Math.max(2, Math.round((Math.max(grid.w, grid.h) > 200 ? 5 : 7) * (this.work / WORK))); }

  private outline(job: PaintJob, W: number, H: number, people: boolean, drawn: boolean) {
    const gl = this.gl;
    const long = Math.max(W, H);
    let line = this.src;
    let rough = this.src;
    if (people) {
      const { w, h } = job.grid!;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, w, h, 0, gl.RG, gl.UNSIGNED_BYTE, job.mask);
      const z = Math.min(1, this.work / long);
      const [ww, wh] = [W * z, H * z];
      const F = [this.float, this.float, this.float, this.float];
      const a = this.target('gather', ww, wh, F);
      const b = this.target('gather2', ww, wh, F);
      const names = (t: Target) => Object.fromEntries(t.tex.map((x, i) => [`t${i}`, x]));
      // Shrinking by more than half in one step would skip pixels and make the fine detail shimmer.
      let pic = this.src;
      if (z < 0.5) {
        const half = this.target('half', W / 2, H / 2, [gl.RGBA8]);
        this.draw(COPY, half, { t0: this.src });
        pic = half.tex[0];
      }
      const rad = this.radius(job.grid!);
      this.draw(GATHER, a, { src: pic, mask: this.maskTex }, { cell: [1 / w, 1 / h] });
      this.draw(BOX4, b, names(a), { dir: [1, 0], rad }, ['dir', 'rad']);
      this.draw(BOX4, a, names(b), { dir: [0, 1], rad }, ['dir', 'rad']);
      const s = this.target('solve', ww, wh, [this.float, gl.RGBA16F]);
      const s2 = this.target('solve2', ww, wh, [this.float, gl.RGBA16F]);
      const l = this.target('line', ww, wh, [gl.RGBA16F, gl.RGBA16F]);
      this.draw(SOLVE, s, names(a), { eps: 0.0004 });
      this.draw(BOX2, s2, names(s), { dir: [1, 0], rad }, ['dir', 'rad']);
      this.draw(BOX2, l, names(s2), { dir: [0, 1], rad }, ['dir', 'rad']);
      [line, rough] = l.tex;
    }
    if (drawn) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.shapeTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, job.shapes!);
    }
    const shapes = drawn ? this.shapeTex : this.src;
    const sharp = this.target('sharp', W, H, [gl.R8]);
    this.draw(REFINE, sharp, { src: this.src, line, rough, shapes }, { people, drawn });

    // Feather and grow are set against picture size, so a preview matches a 4K export.
    const unit = long / 1920;
    const soft = (1 + job.look.feather * 22) * unit;
    const out = job.look.grow * 14 * unit;
    const rad = Math.abs(out) + soft / 2 + unit;
    const step = Math.max(1, rad / 24);
    const x = this.target('edgeX', W, H, [gl.R8]);
    const y = this.target('edgeY', W, H, [gl.R8]);
    this.draw(BOX1, x, { t0: sharp.tex[0] }, { dir: [step / W, 0], rad: rad / step });
    this.draw(BOX1, y, { t0: x.tex[0] }, { dir: [0, step / H], rad: rad / step });
    const level = (d: number) => Math.min(0.98, Math.max(0.02, 0.5 - d / (2 * rad)));
    const final = this.target('final', W, H, [gl.R8]);
    // With no inward trim the sharp outline always stays fully covered; softness only spills outwards.
    const keep = out >= 0;
    const mid = keep ? out + soft / 2 : out;
    this.draw(EDGE, final, { sharp: sharp.tex[0], wide: y.tex[0], shapes }, { lo: level(mid + soft / 2), hi: level(mid - soft / 2), keep, drawn });
    return final.tex[0];
  }

  /** Free the graphics memory now rather than whenever the browser gets round to it. */
  dispose() { this.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}
