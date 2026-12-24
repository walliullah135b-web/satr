import { useMemo, useState } from 'react';
import { isCovered } from './engine/compose';
import type { ScanResult } from './engine/scan.worker';
import type { Area, CoverStyle, Edits, Look, Person, Rule } from './types';
import type { Change } from './useEdits';
import { Icon } from './Icon';
import { Slider } from './Slider';
import { clock } from './Timeline';

const RULES: [Rule, string][] = [['everyone', 'Everyone'], ['women', 'Women'], ['men', 'Men'], ['noone', 'No one']];
const STYLES: [CoverStyle, string][] = [['blur', 'Blur'], ['pixels', 'Pixels'], ['solid', 'Solid']];
const AREAS: [Area, string][] = [['body', 'Whole body'], ['face', 'Face only']];

function Choice<T extends string>({ name, label, value, options, onPick }: {
  name: string; label: string; value: T; options: [T, string][]; onPick: (v: T) => void;
}) {
  return (
    <div className={`choice ${name}`} role="radiogroup" aria-label={label}>
      <span className="name">{label}</span>
      <div>
        {options.map(([v, text]) => (
          <label key={v}>
            <input type="radio" name={name} checked={v === value} onChange={() => onPick(v)} />
            <span>{text}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

const GUESS = { woman: 'Looks like a woman', man: 'Looks like a man', unsure: 'Not sure' };

interface Props {
  scan: ScanResult;
  people: Person[];
  edits: Edits;
  time: number;
  selected: string | null;
  change: Change;
  onSelect: (id: string, jump?: boolean) => void;
  onToggle: (id: string) => void;
  onSplit: (id: string) => void;
  onRemove: (id: string) => void;
}

export function Panel({ scan, people, edits, time, selected, change, onSelect, onToggle, onSplit, onRemove }: Props) {
  const [showAll, setShowAll] = useState(false);
  const look = (patch: Partial<Look>, tag = '') => change((e) => ({ ...e, look: { ...e.look, ...patch } }), tag);
  const guessing = edits.rule === 'women' || edits.rule === 'men';

  // In a crowd, the people who matter are the big ones on screen for longest. The rest fold into one row.
  const [main, crowd] = useMemo(() => {
    const weight = (p: Person) => p.spans.reduce((n, s) => {
      const r = s.runs[0];
      const v = new DataView(r.bytes.buffer, r.bytes.byteOffset);
      return n + (s.to - s.from + 1) * v.getInt16(4, true) * v.getInt16(6, true);
    }, 0);
    if (people.length <= 8) return [people, []];
    const ranked = people.map((p) => ({ p, w: weight(p) })).sort((a, b) => b.w - a.w);
    const keep = new Set(ranked.filter((r, i) => i < 6 || r.w > ranked[0].w * 0.15).map((r) => r.p.id));
    return [people.filter((p) => keep.has(p.id)), people.filter((p) => !keep.has(p.id))];
  }, [people]);

  const crowdCovered = crowd.filter((p) => isCovered(p, edits, p.start)).length;
  const listed = showAll ? people : [...main, ...crowd.filter((p) => p.id === selected)];
  const person = people.find((p) => p.id === selected);
  const shape = edits.shapes.find((s) => s.id === selected);

  const rename = (id: string, name: string) => change((e) => ({ ...e, names: { ...e.names, [id]: name } }), `name-${id}`);
  /** Say that two entries are one person. Spans that share a moment cannot be. */
  const merge = (from: Person, into: Person) => {
    change((e) => ({ ...e, regroup: { ...e.regroup, ...Object.fromEntries(from.spans.map((s) => [s.id, into.id])) } }));
    onSelect(into.id);
  };
  const couldBe = person ? people.filter((q) => q !== person && q.spans.every((a) => person.spans.every((b) => a.to < b.from || b.to < a.from))) : [];
  const separate = (p: Person) => change((e) => {
    const taken = new Set([...scan.spans.map((s) => s.person), ...Object.values(e.regroup)].map((s) => Number(s.slice(1))));
    let next = Math.max(0, ...taken) + 1;
    return { ...e, regroup: { ...e.regroup, ...Object.fromEntries(p.spans.slice(1).map((s) => [s.id, `p${next++}`])) } };
  });

  return (
    <aside className="panel">
      <Choice
        name="rule" label="Who to cover" value={edits.rule} options={RULES}
        // A new rule is a fresh start for people; drawn shapes keep their own state.
        onPick={(rule) => change((e) => ({ ...e, rule, cues: {}, overrides: Object.fromEntries(Object.entries(e.overrides).filter(([id]) => id.startsWith('m'))) }))}
      />
      {guessing && <p className="note">This is a guess from faces and can be wrong. Anyone it isn’t sure about stays covered.</p>}

      <ul className="people">
        {listed.map((p, i) => {
          const here = time >= p.start && time < p.end;
          const covered = isCovered(p, edits, here ? time : p.start);
          const mixed = (edits.cues[p.id] ?? []).length > 0;
          return (
            <li key={p.id} className={selected === p.id ? 'on' : ''} style={{ animationDelay: `${Math.min(i, 8) * 50}ms` }}>
              <button className="who" onClick={() => onSelect(p.id, true)}>
                <span className={`thumb${covered ? ' covered' : ''}`}>{p.thumb && <img src={p.thumb} alt="" />}</span>
                <span>
                  <strong>{p.name}</strong>
                  <small>{guessing ? GUESS[p.guess] : mixed ? 'Changes over time' : `${clock(p.start)} to ${clock(p.end)}`}</small>
                </span>
              </button>
              <button className="toggle" role="switch" aria-checked={covered} aria-label={`Cover ${p.name}`} onClick={() => onToggle(p.id)}>
                {covered ? 'Covered' : 'Shown'}
              </button>
            </li>
          );
        })}
        {crowd.length > 0 && (
          <li className="crowd">
            <button className="who" onClick={() => setShowAll(!showAll)} aria-expanded={showAll}>
              <span><strong>{showAll ? 'Hide background people' : `${crowd.length} more in the background`}</strong><small>{crowdCovered} covered</small></span>
            </button>
            <button
              className="toggle" role="switch" aria-checked={crowdCovered === crowd.length} aria-label="Cover everyone in the background"
              onClick={() => { const on = crowdCovered < crowd.length; change((e) => ({ ...e, overrides: { ...e.overrides, ...Object.fromEntries(crowd.map((p) => [p.id, on])) } })); }}
            >{crowdCovered === crowd.length ? 'Covered' : crowdCovered ? 'Some' : 'Shown'}</button>
          </li>
        )}
      </ul>
      {!people.length && <p className="note">No people found. If someone was missed, draw a cover over them.</p>}

      {person && (
        <div className="detail">
          <input aria-label="Name" value={edits.names[person.id] ?? person.name} onChange={(e) => rename(person.id, e.target.value)} maxLength={40} />
          <div className="acts">
            <button className="secondary" disabled={time <= person.start || time >= person.end} onClick={() => onSplit(person.id)} title="Cover or show this person differently from here on">
              <Icon name="split" />{isCovered(person, edits, time) ? 'Show from here' : 'Cover from here'}
            </button>
            {(edits.cues[person.id]?.length ?? 0) > 0 && <button className="link" onClick={() => change((e) => ({ ...e, cues: { ...e.cues, [person.id]: [] } }))}>Clear changes</button>}
          </div>
          {couldBe.length > 0 && (
            <label className="same">Same person as
              <select value="" onChange={(e) => { const q = people.find((x) => x.id === e.target.value); if (q) merge(person, q); }}>
                <option value="">Choose</option>
                {couldBe.map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}
              </select>
            </label>
          )}
          {person.spans.length > 1 && <button className="link" onClick={() => separate(person)}>Not all the same person? Separate them</button>}
        </div>
      )}

      {shape && (
        <div className="detail">
          <div className="acts"><strong>{shape.name}</strong>
            <button className="plain" aria-label={`Delete ${shape.name}`} title="Delete" onClick={() => onRemove(shape.id)}><Icon name="trash" /></button>
          </div>
          <label className="same">Follow
            <select value={shape.follow ?? ''} onChange={(e) => change((x) => ({ ...x, shapes: x.shapes.map((s) => (s.id === shape.id ? { ...s, follow: e.target.value || undefined } : s)) }))}>
              <option value="">Nobody, use keyframes</option>
              {people.filter((p) => p.end > shape.start && p.start < shape.end).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <p className="note">Go to another moment and drag the shape to add a keyframe. It moves smoothly between them.</p>
          {shape.keys.length > 1 && <button className="link" onClick={() => {
            const near = shape.keys.reduce((a, b) => (Math.abs(b.t - time) < Math.abs(a.t - time) ? b : a));
            change((x) => ({ ...x, shapes: x.shapes.map((s) => (s.id === shape.id ? { ...s, keys: s.keys.filter((q) => q !== near) } : s)) }));
          }}>Remove nearest keyframe</button>}
        </div>
      )}

      <div className="look">
        <Choice name="area" label="How much" value={edits.look.area} options={AREAS} onPick={(area) => look({ area })} />
        <Choice name="style" label="Cover with" value={edits.look.style} options={STYLES} onPick={(style) => look({ style })} />
        {edits.look.style === 'solid'
          ? <label className="slide">Colour<input type="color" value={edits.look.colour} onChange={(e) => look({ colour: e.target.value }, 'colour')} /></label>
          : <label className="slide">Strength<Slider min={0} max={1} step={0.05} value={edits.look.strength} onValue={(strength) => look({ strength }, 'strength')} /></label>}
        <label className="slide">Soft edge<Slider min={0} max={1} step={0.05} value={edits.look.feather} onValue={(feather) => look({ feather }, 'feather')} /></label>
        <label className="slide">Outline<Slider min={-1} max={1} step={0.05} value={edits.look.grow} title="Left: tighter. Right: looser." onValue={(grow) => look({ grow }, 'grow')} /></label>
      </div>
    </aside>
  );
}
