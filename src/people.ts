import type { ScanResult } from './engine/scan.worker';
import type { Edits, Guess, Person, Span } from './types';

/** Who is in the video, after applying the user's corrections to Satr's grouping. */
export function buildPeople(scan: ScanResult | null, regroup: Edits['regroup'], names: Edits['names']): Person[] {
  if (!scan) return [];
  const groups = new Map<string, Span[]>();
  for (const s of scan.spans) {
    const id = regroup[s.id] ?? s.person;
    groups.set(id, [...(groups.get(id) ?? []), s]);
  }
  const t = (i: number) => scan.times[Math.min(i, scan.times.length - 1)];
  const last = scan.times.length - 1;
  const tail = last > 0 ? scan.times[last] - scan.times[last - 1] : 0.04;
  return [...groups].map(([id, spans]) => {
    const guesses = new Set(spans.map((s) => s.guess).filter((g) => g !== 'unsure'));
    const longest = spans.reduce((a, b) => (b.to - b.from > a.to - a.from ? b : a));
    const end = Math.max(...spans.map((s) => s.to));
    return {
      id,
      name: names[id] ?? '',
      spans,
      // Spans that disagree tell us nothing, and nothing means covered.
      guess: (guesses.size === 1 ? [...guesses][0] : 'unsure') as Guess,
      thumb: longest.thumb,
      start: t(Math.min(...spans.map((s) => s.from))),
      end: end >= last ? t(last) + tail : t(end + 1),
    };
  }).sort((a, b) => a.start - b.start || Number(a.id.slice(1)) - Number(b.id.slice(1)))
    .map((p, i) => ({ ...p, name: p.name || `Person ${i + 1}` }));
}
