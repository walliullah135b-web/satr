import { computeFlow, pyramid, unexplained, type Flow, type Focus, type Pyramid } from './flow';

export interface FlowRequest { id: number; w: number; h: number; a: Uint8ClampedArray; b: Uint8ClampedArray; focus: Focus | null }
/** Motion both ways between two neighbouring frames, and how much of their difference it fails to explain. */
export interface FlowReply { id: number; ahead: Flow; back: Flow; left: number }

let last: { id: number; pyr: Pyramid } | null = null;

/** The page starts this worker and hands it one end of a line to the scanner. */
self.onmessage = ({ ports: [scanner] }) => {
  scanner.onmessage = ({ data }: MessageEvent<FlowRequest>) => answer(scanner, data);
};

function answer(scanner: MessagePort, { id, w, h, a, b, focus }: FlowRequest) {
  const p = last?.id === id ? last.pyr : pyramid(a, w, h);
  const q = pyramid(b, w, h);
  last = { id: id + 1, pyr: q };
  const ahead = computeFlow(p, q, focus);
  const back = computeFlow(q, p, focus);
  const reply: FlowReply = { id, ahead, back, left: unexplained(q, p, back) };
  scanner.postMessage(reply, [ahead.d.buffer, back.d.buffer]);
}
