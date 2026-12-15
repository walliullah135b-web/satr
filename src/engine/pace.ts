/** Fast is the default. Standard and Thorough always run the exact network at full strength. */
export type Mode = 'fast' | 'standard' | 'thorough';

/** How one scan spends the device's time. */
export interface Effort {
  /** Longest stretch between two looks, in seconds. */
  gap: number;
  /** Gaps shorter than this many seconds are never split. */
  finest: number;
  /** Below this agreement a gap is split and the network looks again in the middle. */
  agree: number;
  /** A gap that is nearly the shortest is the easiest to fill, so it needs less. */
  agreeShort: number;
  /** Input size for the whole picture, and for a close look at just the people. */
  whole: number;
  close: number;
  /** Share of each look's time to rest afterwards, so the device can cool and the page stays smooth. */
  rest: number;
  /** Largest share of the time the face reader may be busy. */
  faces: number;
}

/** What is fixed when a scan starts, because everything after depends on it. */
export interface Setup {
  /** Long side of the pictures motion is measured on, and of the ones the network and face reader see. */
  flow: number;
  big: number;
  /** Frames decoded before they are needed. Each holds a picture in memory. */
  ahead: number;
  /** Work on at most this many frames a second and fill in the ones between. */
  rate: number;
}

const GEARS: Effort[] = [
  { gap: 0.4, finest: 1 / 12, agree: 0.8, agreeShort: 0.65, whole: 240, close: 240, rest: 0, faces: 1 },
  { gap: 0.4, finest: 1 / 10, agree: 0.78, agreeShort: 0.62, whole: 240, close: 240, rest: 0, faces: 0.5 },
  { gap: 0.5, finest: 1 / 7, agree: 0.74, agreeShort: 0.6, whole: 240, close: 192, rest: 0, faces: 0.3 },
  { gap: 0.5, finest: 1 / 4, agree: 0.7, agreeShort: 0.55, whole: 240, close: 192, rest: 0, faces: 0.15 },
];
/** How often the pace may be eased, and the rest each step adds. Once the lightest gear is reached, resting is all that is left. */
const EASES = 3;
const REST = 0.2;

const EXACT: Effort = { gap: 0.2, finest: 0, agree: 0.85, agreeShort: 0.7, whole: 384, close: 384, rest: 0, faces: 1 };

/** Where a device starts, from the milliseconds one look takes it. */
const startGear = (cost: number) => (cost < 60 ? 0 : cost < 200 ? 1 : cost < 900 ? 2 : 3);

/**
 * Fast Mode's controller. It starts in the gear that suits the device, drops to a lighter one when looks take clearly
 * longer than this device managed at first, or when the system reports strain, and climbs back once that passes.
 */
export class Pace {
  readonly setup: Setup;
  /** Times the pace was eased, for the scan's statistics. */
  eased = 0;
  private gear: number;
  private readonly first: number;
  private strained = false;
  /** What a look takes when all is well, from the first few of this scan. The figure from loading leaves out the decoder's share. */
  private usual = 0;
  private early: number[] = [];
  private slow = 0;
  private fine = 0;

  constructor(private mode: Mode, cost: number) {
    this.first = this.gear = startGear(cost);
    const light = this.gear > 1;
    this.setup = mode === 'fast'
      ? { flow: light ? 144 : 192, big: light ? 640 : 960, ahead: light ? 6 : 10, rate: 30 }
      : { flow: 192, big: mode === 'thorough' ? 1600 : 960, ahead: 12, rate: Infinity };
  }

  get now(): Effort {
    if (this.mode !== 'fast') return EXACT;
    const eased = this.gear - this.first;
    const gear = GEARS[Math.min(GEARS.length - 1, this.gear)];
    return eased ? { ...gear, rest: eased * REST } : gear;
  }
  get easing() { return this.gear > this.first; }

  /** A look at `size` pixels took this long. */
  took(ms: number, size: number) {
    if (this.mode !== 'fast') return;
    // Work grows with the number of pixels.
    const same = ms / (size / 240) ** 2;
    if (!this.usual) {
      this.early.push(same);
      if (this.early.length === 9) this.usual = this.early.sort((a, b) => a - b)[4];
      return;
    }
    if (same < this.usual) this.usual += (same - this.usual) * 0.1;
    if (same > this.usual * 1.7) { this.slow++; this.fine = 0; } else if (same < this.usual * 1.35) { this.fine++; this.slow = Math.max(0, this.slow - 1); }
    if (this.slow >= 5) this.shift(1);
    else if (this.fine >= 12 && !this.strained) this.shift(-1);
  }

  /** The system says the processor is overloaded or throttled for heat, or no longer is. */
  strain(yes: boolean) {
    this.strained = yes;
    if (yes) this.shift(1);
  }

  private shift(by: number) {
    this.slow = this.fine = 0;
    const to = Math.min(this.first + EASES, Math.max(this.first, this.gear + by));
    if (to > this.gear) this.eased++;
    this.gear = to;
  }
}

/** Some browsers report processor strain, heat included. Where they do, listen. Returns a way to stop. */
export function watchStrain(tell: (strained: boolean) => void): () => void {
  type Observer = { observe(source: string, o: object): Promise<void>; disconnect(): void };
  const Pressure = (self as { PressureObserver?: new (f: (r: { state: string }[]) => void) => Observer }).PressureObserver;
  if (!Pressure) return () => {};
  let bad = 0;
  const o = new Pressure((records) => {
    const { state } = records[records.length - 1];
    // A scan is meant to keep the processor busy. Only the top level, or "serious" that does not pass, means trouble.
    bad = state === 'critical' ? bad + 2 : state === 'serious' ? bad + 1 : 0;
    if (bad >= 4) { bad = 0; tell(true); } else if (!bad) tell(false);
  });
  o.observe('cpu', { sampleInterval: 2000 }).catch(() => {});
  return () => o.disconnect();
}
