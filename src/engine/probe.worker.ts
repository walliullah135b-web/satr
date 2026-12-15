/** Answers once, to show that threads sharing memory really start in this browser. */
self.onmessage = ({ data }: MessageEvent<SharedArrayBuffer>) => (self as unknown as Worker).postMessage(Atomics.add(new Int32Array(data), 0, 1));
