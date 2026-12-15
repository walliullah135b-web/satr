import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { boxOf, Composer, drawShapes, findPatch, frameAt, shapeAt } from './engine/compose';
import { Painter, type View } from './engine/paint';
import { Smooth } from './engine/smooth';
import type { ScanResult } from './engine/scan.worker';
import type { Box, Clip, Edits, Person, Shape, ShapeKind } from './types';

export type Tool = { kind: ShapeKind; does: Shape['does'] } | null;

interface Props {
  clip: Clip;
  video: RefObject<HTMLVideoElement | null>;
  scan: ScanResult | null;
  people: Person[];
  edits: Edits;
  time: number;
  view: View;
  selected: string | null;
  tool: Tool;
  onTime: (t: number) => void;
  onSelect: (id: string | null) => void;
  onToggle: (id: string) => void;
  onDraw: (box: Box, points?: [number, number][]) => void;
  onMove: (id: string, box: Box) => void;
  onError: (message: string) => void;
}

type Drag =
  | { mode: 'draw'; ax: number; ay: number; trail: [number, number][] }
  | { mode: 'move' | 'size'; id: string; ax: number; ay: number; from: Box };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function Stage(p: Props) {
  const { clip, video, scan, people, edits, view } = p;
  const canvas = useRef<HTMLCanvasElement>(null);
  const painter = useRef<Painter>(null);
  const drag = useRef<Drag>(null);
  const [draft, setDraft] = useState<{ box: Box; trail: [number, number][] } | null>(null);
  const [hover, setHover] = useState<string | null>(null);

  const smooth = useRef<Smooth>(null);
  smooth.current ??= new Smooth();
  const k = Math.min(1, 1280 / Math.max(clip.width, clip.height));
  const W = Math.round(clip.width * k);
  const H = Math.round(clip.height * k);
  const composer = useMemo(() => (scan ? new Composer(scan) : null), [scan]);
  const shapes = useMemo(() => new OffscreenCanvas(Math.round(W * 0.75), Math.round(H * 0.75)).getContext('2d')!, [W, H]);

  const { onTime, onError } = p;
  const draw = useCallback((t: number) => {
    const v = video.current;
    if (!v || !canvas.current || v.readyState < 2) return;
    try {
      // Never draw more pixels than the screen shows, and while playing, no more than this device keeps up with.
      const { long, work } = smooth.current!.size(v.paused);
      const shown = canvas.current.parentElement!;
      const most = Math.max(480, Math.max(shown.clientWidth, shown.clientHeight) * Math.min(2, window.devicePixelRatio || 1));
      const z = Math.min(1, long / Math.max(W, H), most / Math.max(W, H));
      const w = Math.round(W * z);
      const h = Math.round(H * z);
      if (canvas.current.width !== w || canvas.current.height !== h) { canvas.current.width = w; canvas.current.height = h; }
      painter.current ??= new Painter(canvas.current);
      painter.current.work = work;
      const any = composer?.compose(frameAt(composer.scan.times, t), t, people, edits);
      const drawn = composer && drawShapes(shapes, t, edits, people, scan);
      painter.current.paint(v, {
        mask: any ? composer!.mask : null,
        grid: composer?.scan.grid ?? null,
        shapes: drawn ? shapes.canvas : null,
        look: composer ? edits.look : { ...edits.look, strength: 0.85 },
        view: composer ? view : 'veil',
      });
    } catch (e) { onError(e instanceof Error ? e.message : String(e)); }
  }, [video, composer, people, edits, scan, shapes, view, onError, W, H]);

  // The rest of the page follows at a calmer rate than the picture, unless something drawn over it has to keep up.
  const pace = useRef(0);
  pace.current = hover || p.selected || edits.shapes.length ? 30 : 100;

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    let id = 0;
    let told = 0;
    // mediaTime is the exact time of the frame being shown, so covers never lag behind the picture.
    const onFrame = (now: number, meta: VideoFrameCallbackMetadata) => {
      if (!v.paused && composer) smooth.current!.saw(now, frameAt(composer.scan.times, meta.mediaTime), v.playbackRate);
      draw(meta.mediaTime);
      if (v.paused || now - told >= pace.current) { told = now; onTime(v.paused ? v.currentTime : meta.mediaTime); }
      id = v.requestVideoFrameCallback(onFrame);
    };
    id = v.requestVideoFrameCallback(onFrame);
    const start = () => smooth.current!.restart();
    const still = () => { draw(v.currentTime); onTime(v.currentTime); };
    v.addEventListener('seeked', still);
    v.addEventListener('loadeddata', still);
    v.addEventListener('pause', still);
    v.addEventListener('play', start);
    draw(v.currentTime);
    return () => {
      v.cancelVideoFrameCallback(id);
      v.removeEventListener('seeked', still);
      v.removeEventListener('loadeddata', still);
      v.removeEventListener('pause', still);
      v.removeEventListener('play', start);
    };
  }, [draw, video, onTime, composer]);

  const at = (e: { clientX: number; clientY: number }) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) };
  };

  const frame = scan ? frameAt(scan.times, p.time) : 0;
  /** Who is under the pointer, by real outline. The smaller person wins where two overlap. */
  const personAt = (x: number, y: number) => {
    if (!scan) return null;
    const gx = Math.floor(x * scan.grid.w);
    const gy = Math.floor(y * scan.grid.h);
    let best: { id: string; n: number } | null = null;
    for (const q of people) {
      const m = findPatch(q, frame)?.patch;
      if (!m || gx < m.x || gy < m.y || gx >= m.x + m.w || gy >= m.y + m.h || m.a[(gy - m.y) * m.w + gx - m.x] < 100) continue;
      if (!best || m.w * m.h < best.n) best = { id: q.id, n: m.w * m.h };
    }
    return best?.id ?? null;
  };

  const bounds = (trail: [number, number][]): Box => {
    const xs = trail.map((q) => q[0]);
    const ys = trail.map((q) => q[1]);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  };

  const move = (e: PointerEvent) => {
    const { x, y } = at(e);
    const d = drag.current;
    if (!d) { if (!p.tool) setHover(personAt(x, y)); return; }
    if (d.mode === 'draw') {
      d.trail.push([x, y]);
      const box = p.tool?.kind === 'free' ? bounds(d.trail) : { x: Math.min(x, d.ax), y: Math.min(y, d.ay), w: Math.abs(x - d.ax), h: Math.abs(y - d.ay) };
      setDraft({ box, trail: [...d.trail] });
    } else if (d.mode === 'move') {
      p.onMove(d.id, { ...d.from, x: d.from.x + x - d.ax, y: d.from.y + y - d.ay });
    } else {
      p.onMove(d.id, { ...d.from, w: Math.max(0.01, d.from.w + x - d.ax), h: Math.max(0.01, d.from.h + y - d.ay) });
    }
  };
  const up = () => {
    const d = drag.current;
    if (d?.mode === 'draw') {
      if (draft && draft.box.w > 0.008 && draft.box.h > 0.008) {
        const { box: b } = draft;
        p.onDraw(b, p.tool?.kind === 'free' ? draft.trail.map(([x, y]) => [(x - b.x) / b.w, (y - b.y) / b.h]) : undefined);
      }
      setDraft(null);
    }
    drag.current = null;
  };

  const css = (b: Box) => ({ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` });
  const lit = scan ? people.filter((q) => q.id === hover || q.id === p.selected) : [];
  const grab = (mode: 'move' | 'size', s: Shape, from: Box) => (e: PointerEvent<HTMLElement>) => {
    const { x, y } = at(e);
    p.onSelect(s.id);
    drag.current = { mode, id: s.id, ax: x, ay: y, from };
    e.currentTarget.closest('.screen')!.setPointerCapture(e.pointerId);
    e.stopPropagation();
  };

  return (
    <div className="stage">
      <div
        className={`screen${p.tool ? ' drawing' : hover ? ' over' : ''}`}
        style={{ aspectRatio: `${W} / ${H}`, ['--ar' as string]: W / H }}
        onPointerDown={(e) => {
          const { x, y } = at(e);
          if (p.tool) {
            drag.current = { mode: 'draw', ax: x, ay: y, trail: [[x, y]] };
            e.currentTarget.setPointerCapture(e.pointerId);
          } else p.onSelect(personAt(x, y));
        }}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onPointerLeave={() => setHover(null)}
        onDoubleClick={(e) => { const { x, y } = at(e); const id = !p.tool && personAt(x, y); if (id) p.onToggle(id); }}
      >
        <canvas ref={canvas} aria-label="Preview of the covered video" role="img" />
        {lit.map((q) => {
          const b = boxOf(q, frame, scan!.grid);
          return b && <div key={q.id} className={`tag${q.id === p.selected ? ' on' : ''}`} style={css(b)}><span>{q.name}</span></div>;
        })}
        {!p.tool && edits.shapes.map((s) => {
          const b = shapeAt(s, p.time, people, scan);
          if (!b) return null;
          const on = p.selected === s.id;
          return (
            <div key={s.id} className={`shape ${s.kind} ${s.does}${on ? ' on' : ''}`} style={css(b)} title={`${s.name}: drag to move`} onPointerDown={grab('move', s, b)} onDoubleClick={(e) => e.stopPropagation()}>
              {s.points && <svg viewBox="0 0 1 1" preserveAspectRatio="none"><polygon points={s.points.map((q) => q.join(',')).join(' ')} vectorEffect="non-scaling-stroke" /></svg>}
              {on && <i className="grip" onPointerDown={grab('size', s, b)} />}
            </div>
          );
        })}
        {draft && (p.tool?.kind === 'free'
          ? <svg className="trail" viewBox="0 0 1 1" preserveAspectRatio="none"><polygon points={draft.trail.map((q) => q.join(',')).join(' ')} vectorEffect="non-scaling-stroke" /></svg>
          : <div className={`shape ${p.tool?.kind} ${p.tool?.does} on`} style={css(draft.box)} />)}
      </div>
    </div>
  );
}
