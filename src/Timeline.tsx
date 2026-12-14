import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { coveredByRule } from './engine/compose';
import type { ScanResult } from './engine/scan.worker';
import type { Edits, Person } from './types';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 1:05 or 1:02:05, with tenths or hundredths when asked. */
export function clock(t: number, digits = 0) {
  const u = 10 ** digits;
  const n = Math.floor(t * u + 1e-6);
  const s = Math.floor(n / u);
  const h = Math.floor(s / 3600);
  const pad = (v: number, l = 2) => String(v).padStart(l, '0');
  const m = Math.floor(s / 60) % 60;
  return `${h ? `${h}:${pad(m)}` : m}:${pad(s % 60)}${digits ? `.${pad(n % u, digits)}` : ''}`;
}

const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];

/** Stretches of one person's timeline that share a state. `cue` is which cue began it, -1 for the first. */
export interface Stretch { from: number; to: number; covered: boolean; cue: number }
export function stretches(p: Person, e: Edits): Stretch[] {
  const cues = (e.cues[p.id] ?? []).map((c, cue) => ({ ...c, cue })).filter((c) => c.t < p.end);
  const list = [{ t: p.start, covered: coveredByRule(p, e), cue: -1 }, ...cues];
  return list.map((c, i) => ({ from: Math.max(p.start, c.t), to: list[i + 1]?.t ?? p.end, covered: c.covered, cue: c.cue })).filter((s) => s.to > s.from);
}

interface Props {
  duration: number;
  time: number;
  scan: ScanResult | null;
  people: Person[];
  edits: Edits;
  selected: string | null;
  zoom: number;
  locked: boolean;
  onSeek: (t: number) => void;
  onSelect: (id: string) => void;
  onFlip: (id: string, cue: number) => void;
  onCue: (id: string, cue: number, t: number) => void;
  onTrim: (id: string, start: number, end: number) => void;
}

export function Timeline(p: Props) {
  const { duration, time, scan, people, edits, selected, zoom } = p;
  const ruler = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const held = useRef(false);
  const [width, setWidth] = useState(900);

  useEffect(() => {
    const o = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);

  // When zoomed in, keep the playhead in sight.
  useEffect(() => {
    const el = box.current!;
    if (zoom === 1 || held.current) return;
    const name = 96;
    const x = (el.scrollWidth - name) * (time / duration);
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - name - 24) el.scrollLeft = x - (el.clientWidth - name) * 0.3;
  }, [time, zoom, duration]);

  const timeAt = (e: PointerEvent) => {
    const r = ruler.current!.getBoundingClientRect();
    return clamp((e.clientX - r.left) / r.width, 0, 1) * duration;
  };
  const pc = (t: number) => `${(t / duration) * 100}%`;
  const step = STEPS.find((s) => (duration / s) * 74 <= (width - 96) * zoom) ?? 3600;
  const ticks = useMemo(() => Array.from({ length: Math.floor(duration / step) + 1 }, (_, i) => i * step), [duration, step]);
  const scrub = {
    onPointerDown: (e: PointerEvent<HTMLElement>) => { held.current = true; e.currentTarget.setPointerCapture(e.pointerId); p.onSeek(timeAt(e)); },
    onPointerMove: (e: PointerEvent<HTMLElement>) => { if (held.current) p.onSeek(timeAt(e)); },
    onPointerUp: () => { held.current = false; },
    onPointerCancel: () => { held.current = false; },
  };
  const handle = (on: (t: number) => void) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => { e.stopPropagation(); if (!p.locked) e.currentTarget.setPointerCapture(e.pointerId); },
    onPointerMove: (e: PointerEvent<HTMLElement>) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) on(timeAt(e)); },
  });

  return (
    <div className="timeline" ref={box}>
      <div className="track-area" style={{ width: `calc(var(--name) + (100% - var(--name)) * ${zoom})`, ['--at' as string]: time / duration }}>
        <div className="row head">
          <span className="label" />
          <div
            ref={ruler} className="ruler" role="slider" tabIndex={0} aria-label="Position in video"
            aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(time)} aria-valuetext={clock(time, 1)} {...scrub}
          >
            {ticks.map((t) => <b key={t} style={{ left: pc(t) }}>{t / duration < 1 - 60 / ((width - 96) * zoom) && clock(t, step < 1 ? 1 : 0)}</b>)}
            <i className="head-mark" />
          </div>
        </div>
        {edits.shapes.map((s) => (
          <div key={s.id} className={`row${selected === s.id ? ' on' : ''}`}>
            <button className="label" onClick={() => p.onSelect(s.id)}>{s.name}</button>
            <div className="lane" {...scrub}>
              <button
                className={`bar ${s.does === 'clear' ? 'clear' : edits.overrides[s.id] === false ? 'shown' : 'covered'}`} style={{ left: pc(s.start), width: pc(s.end - s.start) }}
                aria-label={`${s.name}, ${clock(s.start, 1)} to ${clock(s.end, 1)}`} onClick={() => p.onSelect(s.id)}
              />
              {s.keys.map((key) => <button key={key.t} className="key" style={{ left: pc(key.t) }} aria-label={`Keyframe at ${clock(key.t, 1)}`} title="Keyframe" onPointerDown={(e) => e.stopPropagation()} onClick={() => { p.onSelect(s.id); p.onSeek(key.t); }} />)}
              <i className="trim" style={{ left: pc(s.start) }} title="Drag to change the start" {...handle((t) => p.onTrim(s.id, Math.min(t, s.end - 0.04), s.end))} />
              <i className="trim" style={{ left: pc(s.end) }} title="Drag to change the end" {...handle((t) => p.onTrim(s.id, s.start, Math.max(t, s.start + 0.04)))} />
            </div>
          </div>
        ))}
        {people.map((q) => (
          <div key={q.id} className={`row${selected === q.id ? ' on' : ''}`}>
            <button className="label" onClick={() => p.onSelect(q.id)}>{q.name}</button>
            <div className="lane" {...scrub}>
              {stretches(q, edits).flatMap((s) => q.spans.map((sp) => {
                // A bar per stretch, clipped to when this person is really on screen.
                const t0 = scan!.times[sp.from];
                const t1 = sp.to + 1 < scan!.times.length ? scan!.times[sp.to + 1] : duration;
                const a = Math.max(s.from, t0);
                const b = Math.min(s.to, t1);
                return b > a && (
                  <button
                    key={`${s.cue}:${sp.id}`} className={`bar ${s.covered ? 'covered' : 'shown'}`} style={{ left: pc(a), width: pc(b - a) }}
                    aria-label={`${q.name}, ${s.covered ? 'covered' : 'shown'}, ${clock(a, 1)} to ${clock(b, 1)}`} title="Double-click to cover or show"
                    onClick={() => p.onSelect(q.id)} onDoubleClick={() => p.onFlip(q.id, s.cue)}
                  />
                );
              }))}
              {(edits.cues[q.id] ?? []).map((c, i) => <i key={i} className="trim" style={{ left: pc(c.t) }} title="Drag to change when this switches" {...handle((t) => p.onCue(q.id, i, t))} />)}
            </div>
          </div>
        ))}
        <i className="playhead" />
      </div>
    </div>
  );
}
