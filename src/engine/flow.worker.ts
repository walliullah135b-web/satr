import { computeFlow, pyramid, unexplained, type Flow, type Pyramid } from './flow';

export interface FlowRequest { id: number; w: number; h: number; a: Uint8ClampedArray; b: Uint8ClampedArray }
/** Motion both ways between two neighbouring frames, and how much of their difference it fails to explain. */
export interface FlowReply { id: number; ahead: Flow; back: Flow; left: number }

let last: { id: number; pyr: Pyramid } | null = null;

self.onmessage = ({ data: { id, w, h, a, b } }: MessageEvent<FlowRequest>) => {
  const p = last?.id === id ? last.pyr : pyramid(a, w, h);
  const q = pyramid(b, w, h);
  last = { id: id + 1, pyr: q };
  const ahead = computeFlow(p, q);
  const back = computeFlow(q, p);
  const reply: FlowReply = { id, ahead, back, left: unexplained(q, p, back) };
  (self as unknown as Worker).postMessage(reply, [ahead.d.buffer, back.d.buffer]);
};
