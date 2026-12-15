/** Sizes a playing preview can use: long side of the picture, and of the one outlines are refined on. */
const STEPS = [
  { long: 1280, work: 640 },
  { long: 960, work: 480 },
  { long: 720, work: 320 },
  { long: 480, work: 256 },
];

/**
 * Keeps playback smooth. Counts the video frames the preview missed and uses a smaller picture when there are too many.
 * Paused, the preview always has full quality, and exports have nothing to do with any of this.
 */
export class Smooth {
  private step: number;
  private since = 0;
  private frames = 0;
  private drawn = 0;
  private good = 0;
  /** Never climb back to a size that already proved too much. */
  private best = 0;

  constructor() {
    const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 8;
    this.step = (navigator.hardwareConcurrency || 4) <= 4 || memory <= 4 ? 1 : 0;
  }

  size(paused: boolean) { return paused ? STEPS[0] : STEPS[this.step]; }

  restart() { this.since = 0; }

  /** Frame number `frame` of the video is about to be drawn. Frames that never got here were missed, whatever the reason. */
  saw(now: number, frame: number, rate: number) {
    const spent = now - this.since;
    // Just started, jumped, or back from another tab.
    if (!this.since || frame < this.frames || spent > 2500) { this.since = now; this.frames = frame; this.drawn = 0; return; }
    this.drawn++;
    if (spent < 1000) return;
    // Most screens show 60 pictures a second. More than that is not missed.
    const due = Math.min(frame - this.frames, (spent / 1000) * 57);
    const slow = due >= 5 && this.drawn < due * 0.88;
    this.since = now;
    this.frames = frame;
    this.drawn = 0;
    // Faster than real time, every device skips frames. That says nothing about this one.
    if (rate > 1) return;
    if (slow) {
      this.good = 0;
      if (this.step < STEPS.length - 1) this.best = ++this.step;
    } else if (++this.good >= 8 && this.step > this.best) { this.step--; this.good = 0; }
  }
}
