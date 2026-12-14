import { useCallback, useReducer } from 'react';
import type { Edits } from './types';

export const freshEdits: Edits = {
  rule: 'everyone',
  look: { style: 'blur', strength: 0.6, area: 'body', feather: 0.15, grow: 0.15, colour: '#173a33' },
  overrides: {},
  cues: {},
  regroup: {},
  names: {},
  shapes: [],
};

interface State { past: Edits[]; now: Edits; future: Edits[]; tag: string; at: number }
type Action =
  | { type: 'set'; fn: (e: Edits) => Edits; tag: string; at: number }
  | { type: 'undo' } | { type: 'redo' } | { type: 'reset'; to: Edits };

function reduce(s: State, a: Action): State {
  switch (a.type) {
    case 'set': {
      const now = a.fn(s.now);
      if (now === s.now) return s;
      // A drag fires many small changes with one tag; they collapse into a single undo step.
      const merge = a.tag !== '' && a.tag === s.tag && a.at - s.at < 800;
      return { past: merge ? s.past : [...s.past.slice(-99), s.now], now, future: [], tag: a.tag, at: a.at };
    }
    case 'undo':
      if (!s.past.length) return s;
      return { past: s.past.slice(0, -1), now: s.past[s.past.length - 1], future: [s.now, ...s.future], tag: '', at: 0 };
    case 'redo':
      if (!s.future.length) return s;
      return { past: [...s.past, s.now], now: s.future[0], future: s.future.slice(1), tag: '', at: 0 };
    case 'reset':
      return { past: [], now: a.to, future: [], tag: '', at: 0 };
  }
}

export function useEdits() {
  const [s, send] = useReducer(reduce, { past: [], now: freshEdits, future: [], tag: '', at: 0 });
  const change = useCallback((fn: (e: Edits) => Edits, tag = '') => send({ type: 'set', fn, tag, at: Date.now() }), []);
  const undo = useCallback(() => send({ type: 'undo' }), []);
  const redo = useCallback(() => send({ type: 'redo' }), []);
  const reset = useCallback((to: Edits) => send({ type: 'reset', to }), []);
  return { edits: s.now, change, undo, redo, reset, canUndo: s.past.length > 0, canRedo: s.future.length > 0 };
}
export type Change = ReturnType<typeof useEdits>['change'];
