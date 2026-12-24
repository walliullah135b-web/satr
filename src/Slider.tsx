import type { CSSProperties } from 'react';

/** A range input that knows how far along it is, so its track can be drawn filled up to the handle in every browser. */
export const Slider = ({ min, max, step, value, title, onValue }: { min: number; max: number; step: number; value: number; title?: string; onValue: (v: number) => void }) => (
  <input type="range" min={min} max={max} step={step} value={value} title={title} style={{ '--v': (value - min) / (max - min) } as CSSProperties} onChange={(e) => onValue(+e.target.value)} />
);
