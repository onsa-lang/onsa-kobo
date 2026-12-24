// What an eye gets of a signal (KT-31): its last moments as a line that stands still, and how high it goes. It is
// told the samples and draws nothing; the same will do for the signals inside of a flow (KT-32).

/** Samples that are kept for a line. */
const KEPT = 4096;
/** Decibels that the level falls in a second. */
const FALL = 24;
/** Seconds that a trouble is said after its last sample. */
const SAID = 1;

export class Scope {
  readonly rate: number;
  /** Samples that are kept. */
  readonly kept: number;
  #ring: Float32Array;
  /** All that was ever told. */
  #count = 0;
  /** Samples since one was over 1, and since one was no number. */
  #over = Infinity;
  #broken = Infinity;
  /** The newest one, also when it is no number. */
  last = 0;
  /** The highest peak, which falls slowly. 1 is the most that a speaker takes. */
  level = 0;

  constructor(sampleRate: number, kept = KEPT) {
    this.rate = sampleRate;
    this.kept = kept;
    this.#ring = new Float32Array(kept);
  }

  get count(): number { return this.#count; }

  get over(): boolean { return this.#over < SAID * this.rate; }
  /** NaN or an infinity came: what is heard is then silence. */
  get broken(): boolean { return this.#broken < SAID * this.rate; }

  take(samples: Float32Array): void {
    let peak = 0;
    for (const v of samples) {
      const size = Math.abs(v);
      const broken = !(size < Infinity);
      this.#ring[this.#count++ % this.kept] = broken ? 0 : v;
      this.#broken = broken ? 0 : this.#broken + 1;
      this.#over = size > 1 && !broken ? 0 : this.#over + 1;
      if (!broken && size > peak) peak = size;
    }
    if (samples.length > 0) this.last = samples[samples.length - 1]!;
    this.level = Math.max(peak, this.level * 10 ** (-FALL * samples.length / this.rate / 20));
  }

  /**
   * The lowest and the highest value of each column, for a line `columns` wide that shows `span` samples. It begins
   * where the signal goes up through its middle, so that a steady tone stands still. `moving`: it ends at the newest one.
   */
  trace(columns: number, span: number, moving = false): { low: Float32Array; high: Float32Array } {
    const [low, high] = [new Float32Array(columns), new Float32Array(columns)];
    const from = moving ? this.#count - span - 1 : this.#begin(Math.min(span, this.kept / 2));
    for (let c = 0; c < columns; c++) {
      // One more than its own, so that the columns meet.
      const [a, b] = [Math.floor(c * span / columns), Math.max(Math.floor((c + 1) * span / columns), Math.floor(c * span / columns) + 1)];
      let [least, most] = [Infinity, -Infinity];
      for (let i = a; i <= b; i++) {
        const v = this.#at(from + i);
        if (v < least) least = v;
        if (v > most) most = v;
      }
      low[c] = least;
      high[c] = most;
    }
    return { low, high };
  }

  /** Fills `into` with the samples from this one on, 0 for those before the first. Those older than `kept` are lost. */
  copy(from: number, into: Float64Array): void {
    const before = Math.min(into.length, Math.max(0, -from));
    into.fill(0, 0, before);
    for (let i = before, at = (from + before) % this.kept; i < into.length; i++) {
      into[i] = this.#ring[at]!;
      if (++at === this.kept) at = 0;
    }
  }

  #at(index: number): number {
    // Before the first one it stood where that one is, so that a line does not begin with a step.
    const at = Math.max(index, 0);
    return at >= this.#count ? 0 : this.#ring[at % this.kept]!;
  }

  /** The newest place to begin at, with `span` samples after it. */
  #begin(span: number): number {
    const last = this.#count - span - 1;
    const first = Math.max(0, last - span);
    let [least, most] = [Infinity, -Infinity];
    for (let i = first; i <= last + span; i++) {
      const v = this.#at(i);
      if (v < least) least = v;
      if (v > most) most = v;
    }
    const middle = (least + most) / 2;
    // It has to come from well below: noise on a slow line crosses the middle many times.
    const below = middle - (most - least) / 8;
    let found = last;
    let armed = false;
    for (let i = first; i <= last; i++) {
      const v = this.#at(i);
      if (v < below) armed = true;
      else if (armed && v >= middle) {
        found = i;
        armed = false;
      }
    }
    return found;
  }
}

/** 0 to 1 for the eye: from -60 dB to the most that a speaker takes. */
export const heightOf = (level: number): number => Math.min(1, Math.max(0, 1 + Math.log10(level || 1e-9) / 3));

/** `-12.3 dB`. */
export const decibels = (level: number): string => (level < 1e-5 ? '無音' : `${(20 * Math.log10(level)).toFixed(1).replace(/^-/, '−')} dB`);
