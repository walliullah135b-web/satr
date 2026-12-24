import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { boxOf, frameAt, isCovered, shapeAt } from './engine/compose';
import { exportClip, readClip, scan as runScanJob } from './engine/jobs';
import type { Mode } from './engine/pace';
import type { View } from './engine/paint';
import type { ScanResult } from './engine/scan.worker';
import { Icon } from './Icon';
import { MODES } from './modes';
import { handover } from './motion';
import { Panel } from './Panel';
import { buildPeople } from './people';
import { loadSaved, saveEdits, saveScan } from './saved';
import { Screen, Star } from './Screen';
import { Home } from './site/Home';
import { Stage, type Tool } from './Stage';
import { Slider } from './Slider';
import { Timeline, clock } from './Timeline';
import type { Box, Clip, Key, Shape } from './types';
import { freshEdits, useEdits } from './useEdits';
import './editor.css';

type Job =
  | { kind: 'scan'; loading: boolean; done: number; found: number; accelerated: boolean; easing: boolean; since: number; mode: Mode }
  | { kind: 'export'; done: number; fps: number }
  | null;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const aborted = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const TOOLS: [Shape['kind'], string][] = [['box', 'Box'], ['oval', 'Oval'], ['free', 'Freehand']];

function remaining(job: Extract<Job, { kind: 'scan' }>) {
  const spent = (performance.now() - job.since) / 1000;
  if (job.done < 0.04 || spent < 4) return '';
  const left = (spent / job.done) * (1 - job.done);
  return left < 60 ? `About ${Math.max(5, Math.round(left / 5) * 5)} seconds left.` : `About ${Math.round(left / 60)} min left.`;
}

export function App() {
  const [clip, setClip] = useState<Clip | null>(null);
  const [scan, setScan] = useState<ScanResult | null>(null);
  const [mode, setMode] = useState<Mode>('fast');
  const [job, setJob] = useState<Job>(null);
  const [error, setError] = useState<string | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>(null);
  const [does, setDoes] = useState<Shape['does']>('cover');
  const [view, setView] = useState<View>('result');
  const [zoom, setZoom] = useState(1);
  const [result, setResult] = useState<{ url: string; name: string } | null>(null);
  const { edits, change, undo, redo, reset, canUndo, canRedo } = useEdits();
  const video = useRef<HTMLVideoElement>(null);
  const work = useRef<AbortController>(null);
  const atHome = useRef(true);
  atHome.current = !clip;

  const people = useMemo(() => buildPeople(scan, edits.regroup, edits.names), [scan, edits.regroup, edits.names]);
  const exporting = job?.kind === 'export';

  const runScan = useCallback(async (c: Clip, mode: Mode) => {
    work.current?.abort();
    const ctl = (work.current = new AbortController());
    setError(null);
    setScan(null);
    setSelected(null);
    const since = performance.now();
    let begun = since;
    const start = { kind: 'scan' as const, loading: true, done: 0, found: 0, accelerated: true, easing: false, since, mode };
    setJob(start);
    try {
      const found = await runScanJob({ file: c.file, mode }, ctl.signal, (m) => {
        if (m.type === 'loading') setJob({ ...start, done: m.part });
        if (m.type === 'progress') {
          if (begun === since) begun = performance.now();
          setJob({ ...start, loading: false, done: m.done, found: m.found, accelerated: m.accelerated, easing: m.easing, since: begun });
        }
      });
      if (ctl.signal.aborted) return;
      setScan(found);
      setJob(null);
      void saveScan(c.file, found);
    } catch (e) {
      if (aborted(e) || ctl.signal.aborted) return;
      setJob(null);
      setError(`The scan stopped: ${message(e)}`);
    }
  }, []);

  const openFile = useCallback(async (file: File | undefined, mode: Mode) => {
    if (!file) return;
    work.current?.abort();
    setError(null);
    try {
      const next = await readClip(file);
      const saved = await loadSaved(file);
      const show = () => {
        setClip((old) => { if (old) URL.revokeObjectURL(old.url); return next; });
        setTime(0);
        setPlaying(false);
        setTool(null);
        setView('result');
        setZoom(1);
        setSelected(null);
        reset(saved?.edits ?? freshEdits);
        if (saved) { setScan(saved.scan); setJob(null); } else void runScan(next, mode);
      };
      if (atHome.current) handover('open', show); else show();
    } catch (e) {
      setJob(null);
      setError(message(e));
    }
  }, [reset, runScan]);

  useEffect(() => {
    if (!clip || !scan) return;
    const id = setTimeout(() => void saveEdits(clip.file, edits), 400);
    return () => clearTimeout(id);
  }, [clip, scan, edits]);
  // Any edit makes the finished file out of date.
  useEffect(() => { setResult((r) => { if (r) URL.revokeObjectURL(r.url); return null; }); }, [edits, scan, clip]);

  const seek = useCallback((t: number) => {
    const v = video.current;
    if (!v) return;
    v.currentTime = clamp(t, 0, Math.max(0, (v.duration || 0) - 0.001));
    setTime(v.currentTime);
  }, []);
  /** Land in the middle of a frame, so rounding can never show its neighbour. */
  const stepFrame = useCallback((by: number) => {
    const v = video.current;
    if (!v) return;
    v.pause();
    if (!scan) return seek(v.currentTime + by / 30);
    const i = clamp(frameAt(scan.times, v.currentTime) + by, 0, scan.times.length - 1);
    const next = scan.times[i + 1] ?? scan.times[i] + 0.02;
    seek((scan.times[i] + next) / 2);
  }, [scan, seek]);
  const playPause = useCallback(() => {
    const v = video.current;
    if (v) void (v.paused ? v.play() : v.pause());
  }, []);
  useEffect(() => { if (video.current) video.current.playbackRate = rate; }, [rate, clip]);

  const toggle = useCallback((id: string) => change((e) => {
    const p = people.find((x) => x.id === id);
    if (!p) return e.shapes.some((s) => s.id === id) ? { ...e, overrides: { ...e.overrides, [id]: e.overrides[id] === false } } : e;
    const now = video.current?.currentTime ?? 0;
    const on = isCovered(p, e, now >= p.start && now < p.end ? now : p.start);
    // The main switch decides the whole video, so it also clears any changes part way through.
    return { ...e, overrides: { ...e.overrides, [id]: !on }, cues: { ...e.cues, [id]: [] } };
  }), [change, people]);

  const select = useCallback((id: string | null, jump = false) => {
    setSelected(id);
    const p = jump && scan && people.find((x) => x.id === id);
    if (p && !boxOf(p, frameAt(scan.times, video.current?.currentTime ?? 0), scan.grid)) seek(scan.times[p.spans[0].from] + 0.001);
  }, [people, scan, seek]);

  const splitHere = (id: string) => change((e) => {
    const p = people.find((x) => x.id === id);
    if (!p || !scan) return e;
    // Switch exactly on a frame, so the preview and the export change on the same picture.
    const t = scan.times[frameAt(scan.times, video.current?.currentTime ?? time)];
    const covered = !isCovered(p, e, t);
    const cues = [...(e.cues[id] ?? []).filter((c) => Math.abs(c.t - t) > 0.001), { t, covered }].sort((a, b) => a.t - b.t);
    return { ...e, cues: { ...e.cues, [id]: cues } };
  });
  const flip = (id: string, cue: number) => !exporting && change((e) => {
    if (cue >= 0) return { ...e, cues: { ...e.cues, [id]: e.cues[id].map((c, i) => (i === cue ? { ...c, covered: !c.covered } : c)) } };
    const p = people.find((x) => x.id === id);
    return p ? { ...e, overrides: { ...e.overrides, [id]: !isCovered(p, { ...e, cues: {} }, 0) } } : e;
  });
  const moveCue = (id: string, i: number, t: number) => change((e) => {
    const list = e.cues[id];
    const at = scan ? scan.times[frameAt(scan.times, t)] : t;
    const ok = at > (list[i - 1]?.t ?? 0) && at < (list[i + 1]?.t ?? Infinity);
    return ok ? { ...e, cues: { ...e.cues, [id]: list.map((c, k) => (k === i ? { ...c, t: at } : c)) } } : e;
  }, `cue-${id}-${i}`);

  const addShape = (box: Box, points?: [number, number][]) => {
    if (!clip || !tool) return;
    const n = Math.max(0, ...edits.shapes.map((m) => +m.id.slice(1))) + 1;
    const id = `m${n}`;
    // Begin on the frame in view, not part way through it, or that frame would go out uncovered.
    const t = scan ? scan.times[frameAt(scan.times, video.current?.currentTime ?? time)] : time;
    const start = Math.min(t, Math.max(0, clip.duration - 0.5));
    const shape: Shape = {
      id, kind: tool.kind, does: tool.does, name: `${tool.does === 'cover' ? 'Cover' : 'Clear'} ${n}`,
      start, end: Math.min(clip.duration, start + 3), keys: [{ t: start, ...box }], points,
    };
    change((e) => ({ ...e, shapes: [...e.shapes, shape] }));
    setSelected(id);
    setTool(null);
  };
  const patchShape = (id: string, fn: (s: Shape) => Shape, tag: string) =>
    change((e) => ({ ...e, shapes: e.shapes.map((m) => (m.id === id ? fn(m) : m)) }), tag);
  const moveShape = (id: string, box: Box) => {
    video.current?.pause();
    if (exporting) return;
    const t = video.current?.currentTime ?? time;
    patchShape(id, (m) => {
      const key: Key = { t, x: box.x, y: box.y, w: box.w, h: box.h };
      return { ...m, keys: [...m.keys.filter((k) => Math.abs(k.t - t) > 0.02), key].sort((a, b) => a.t - b.t) };
    }, `move-${id}`);
  };
  /** Drop a keyframe holding the shape where it is now. */
  const holdShape = (s: Shape) => { const b = shapeAt(s, time, people, scan); if (b) moveShape(s.id, b); };
  const removeShape = useCallback((id: string) => {
    change((e) => {
      const { [id]: _, ...overrides } = e.overrides;
      return { ...e, overrides, shapes: e.shapes.filter((m) => m.id !== id) };
    });
    setSelected(null);
  }, [change]);

  const runExport = async () => {
    if (!clip || !scan) return;
    video.current?.pause();
    const ctl = (work.current = new AbortController());
    setError(null);
    setTool(null);
    setJob({ kind: 'export', done: 0, fps: 0 });
    try {
      const blob = await exportClip({ file: clip.file, scan, people, edits }, ctl.signal, (done, fps) => setJob({ kind: 'export', done, fps }));
      if (ctl.signal.aborted) return;
      setResult({ url: URL.createObjectURL(blob), name: `${clip.file.name.replace(/\.[^.]+$/, '')}-covered.mp4` });
      setJob(null);
    } catch (e) {
      if (aborted(e)) return;
      setJob(null);
      setError(`The export stopped: ${message(e)}`);
    }
  };
  const cancel = () => { work.current?.abort(); setJob(null); };
  /** Back to the home page. Finished scans and edits are already saved on this device. */
  const leave = () => {
    work.current?.abort();
    handover('leave', () => {
      if (clip) URL.revokeObjectURL(clip.url);
      setClip(null);
      setScan(null);
      setJob(null);
      setError(null);
      setPlaying(false);
    });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!clip) return;
      const el = e.target as HTMLElement;
      const typing = el.closest('input:not([type=range]):not([type=radio]):not([type=checkbox]), select');
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !typing) {
        e.preventDefault();
        if (!exporting) (e.shiftKey ? redo : undo)();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || typing) return;
      if (e.key === ' ' && !el.closest('button, a')) { e.preventDefault(); playPause(); }
      else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !el.closest('input')) {
        e.preventDefault();
        const by = e.key === 'ArrowLeft' ? -1 : 1;
        if (e.shiftKey) seek((video.current?.currentTime ?? 0) + by); else stepFrame(by);
      } else if (e.key === 'Escape') { setTool(null); setSelected(null); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selected?.startsWith('m') && !exporting) removeShape(selected);
      else if (e.key.toLowerCase() === 'm') setView((v) => (v === 'mask' ? 'result' : 'mask'));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [clip, exporting, selected, undo, redo, playPause, seek, stepFrame, removeShape]);

  const picker = (label: string, className: string) => (
    <label className={className} title={label}>
      <Icon name="open" /><span>{label}</span>
      <input type="file" accept="video/*,.mkv" onChange={(e) => { void openFile(e.target.files?.[0], mode); e.target.value = ''; }} />
    </label>
  );
  const dropProps = {
    onDragOver: (e: React.DragEvent) => e.preventDefault(),
    onDrop: (e: React.DragEvent) => { e.preventDefault(); if (!exporting) void openFile(e.dataTransfer.files[0], mode); },
  };
  if (!clip) return <Home mode={mode} onMode={setMode} picker={picker} error={error} drop={dropProps} />;

  const shape = edits.shapes.find((s) => s.id === selected);
  /** The tiled screen stays down until Satr has looked, and goes up as far as it has got. */
  const lift = scan ? 1 : job?.kind === 'scan' && !job.loading ? job.done * 0.92 : 0;
  return (
    <div className="editor" {...dropProps}>
      <header>
        <button className="brand" onClick={leave} disabled={exporting} title="Back to the home page"><Star /><span>Satr</span></button>
        <span className="file" title={clip.file.name}>{clip.file.name}</span>
        {result && <p className="ready" role="status">Ready. Watch it through before you publish.</p>}
        <div className="actions">
          <button className="plain" onClick={undo} disabled={!canUndo || exporting} aria-label="Undo" title="Undo"><Icon name="undo" /></button>
          <button className="plain" onClick={redo} disabled={!canRedo || exporting} aria-label="Redo" title="Redo"><Icon name="redo" /></button>
          {!exporting && picker('Open another', 'secondary')}
          {result
            ? <a className="primary" href={result.url} download={result.name}>Save video</a>
            : <button className="primary" onClick={() => void runExport()} disabled={!scan || !!job}>Export</button>}
        </div>
      </header>

      {error && <p className="error" role="alert">{error}{!scan && <button onClick={() => void runScan(clip, mode)}>Scan again</button>}</p>}

      <div className="middle">
        <section className="viewer">
          <div className="tools">
            <div className="seg" role="group" aria-label="What a drawn shape does">
              {([['cover', 'Draw a cover'], ['clear', 'Keep clear']] as const).map(([d, label]) => (
                <button key={d} aria-pressed={does === d} disabled={!scan || exporting} onClick={() => { setDoes(d); if (tool) setTool({ ...tool, does: d }); }}>{label}</button>
              ))}
            </div>
            {TOOLS.map(([kind, label]) => (
              <button
                key={kind} className={`plain${tool?.kind === kind ? ' active' : ''}`} aria-pressed={tool?.kind === kind} aria-label={label} title={label} disabled={!scan || exporting}
                onClick={() => { video.current?.pause(); setTool(tool?.kind === kind ? null : { kind, does }); }}
              ><Icon name={kind} /></button>
            ))}
            {shape && <button className="secondary" disabled={exporting || time < shape.start || time > shape.end} onClick={() => holdShape(shape)}>Add keyframe</button>}
            <button className={`secondary check${view === 'mask' ? ' active' : ''}`} aria-pressed={view === 'mask'} disabled={!scan} onClick={() => setView(view === 'mask' ? 'result' : 'mask')} title="See exactly what is covered">Check mask</button>
          </div>
          <video ref={video} src={clip.url} playsInline preload="auto" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
          <div className="room">
          <Stage
            key={clip.url} clip={clip} video={video} scan={scan} people={people} edits={edits} time={time} view={view} selected={selected} tool={tool}
            onTime={setTime} onSelect={select} onToggle={(id) => !exporting && toggle(id)} onDraw={addShape} onMove={moveShape} onError={setError}
          />
          <Screen lift={lift} />
          </div>
          <div className="transport">
            <span className="time">{clock(time, 2)} <small>of {clock(clip.duration, 2)}{scan && <span>, frame {frameAt(scan.times, time) + 1}</span>}</small></span>
            <div className="keys">
              <button className="plain" onClick={() => stepFrame(-1)} aria-label="Back one frame" title="Back one frame"><Icon name="back" /></button>
              <button className="play" onClick={playPause} aria-label={playing ? 'Pause' : 'Play'}><Icon name={playing ? 'pause' : 'play'} /></button>
              <button className="plain" onClick={() => stepFrame(1)} aria-label="Forward one frame" title="Forward one frame"><Icon name="next" /></button>
            </div>
            <select className="speed" aria-label="Playback speed" value={rate} onChange={(e) => setRate(+e.target.value)}>
              {[0.1, 0.25, 0.5, 1, 2].map((r) => <option key={r} value={r}>{r}x</option>)}
            </select>
          </div>
        </section>

        {scan && !exporting && (
          <Panel scan={scan} people={people} edits={edits} time={time} selected={selected} change={change} onSelect={select} onToggle={toggle} onSplit={splitHere} onRemove={removeShape} />
        )}
        {job && (
          <aside className="panel working" role="status">
            {job.kind === 'scan' ? (
              <>
                <h2>{job.loading ? 'Getting ready' : 'Finding people'}</h2>
                {!job.loading && <strong className="percent">{Math.round(job.done * 100)}<small>%</small></strong>}
                {job.loading && <progress value={job.done || undefined} />}
                <p>{job.loading ? 'Loading the detector. It is kept on this computer, so this only takes a while once.' : remaining(job) || 'Looking at every frame.'}</p>
                {!job.loading && !job.accelerated && <p className="note">This browser isn’t using your graphics card, so scanning is several times slower. {job.mode === 'fast' ? 'An up-to-date Chrome or Edge may fix that.' : 'Fast is the better choice here, or try Chrome or Edge.'}</p>}
                {job.easing && <p className="note">This device is busy or getting warm, so the scan has slowed down to let it keep up.</p>}
                <p className="note">The screen goes up as Satr looks. The picture stays blurred until it is done.</p>
              </>
            ) : (
              <>
                <h2>Making your video</h2>
                <strong className="percent">{Math.round(job.done * 100)}<small>%</small></strong>
                <progress value={job.done} />
                <p>{job.fps ? `${Math.round(job.fps)} frames a second. ` : ''}Keep this tab open.</p>
                <button className="secondary" onClick={cancel}>Cancel</button>
              </>
            )}
          </aside>
        )}
      </div>

      <div className="deck">
      <div className="zoom">
        {scan && !exporting && (
          <label>Scan again
            <select value="" onChange={(e) => { const m = e.target.value as Mode; setMode(m); void runScan(clip, m); }}>
              <option value="" disabled>{scan.mode ? `This was ${MODES.find((m) => m.mode === scan.mode)?.name}` : 'Choose a scan'}</option>
              {MODES.map((m) => <option key={m.mode} value={m.mode}>{m.name}</option>)}
            </select>
          </label>
        )}
        <label>Zoom timeline<Slider min={0} max={1} step={0.01} value={Math.log(zoom) / Math.log(60)} onValue={(v) => setZoom(60 ** v)} /></label>
      </div>
      <Timeline
        duration={clip.duration} time={time} scan={scan} people={people} edits={edits} selected={selected} zoom={zoom} locked={exporting}
        onSeek={seek} onSelect={select} onFlip={flip} onCue={moveCue}
        onTrim={(id, start, end) => patchShape(id, (m) => ({ ...m, start, end }), `trim-${id}`)}
      />
      </div>
    </div>
  );
}
