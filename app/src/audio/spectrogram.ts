// Which heights are in a sound, and how they move (KT-52): a column of strengths for each hundredth of a second, from
// low to high by octaves. It is told where the samples are (`Scope`) and draws nothing: `src/ui/spectrogram-view.ts` does.
import type { Scope } from './scope.ts';

/** Columns in a second, at every rate of the sound. */
export const PER_SECOND = 100;
/** Columns that are kept: five seconds. */
export const COLUMNS = 500;
/** Ten octaves, all that is heard, with three rows for a semitone. */
export const LOWEST = 20;
export const OCTAVES = 10;
const PER_OCTAVE = 36;
export const ROWS = OCTAVES * PER_OCTAVE;
/** Decibels of the weakest that is seen. 0 dB is a sine that goes from -1 to 1. */
export const FLOOR = -90;

/**
 * Seconds that a column looks at. No single length does for all: the long one tells low notes from each other but smears
 * a hit, the short one is the other way round. In between, the one goes over into the other.
 */
const LONG = 0.17;
const SHORT = LONG / 4;
const LONG_TO = 400;
const SHORT_FROM = 1600;

/** Columns made at a time, so that a page that was busy does not get busier. A screen at 60 frames needs two. */
const AT_ONCE = 8;

/** Of the lowest row, 0, to the highest. */
export const hertzOf = (row: number): number => LOWEST * 2 ** ((row + 0.5) / PER_OCTAVE);
/** Where a frequency stands: 0 at the lower edge and 1 at the upper one. */
export const heightOfHertz = (hertz: number): number => Math.log2(hertz / LOWEST) / OCTAVES;
/** The decibels of a cell. The weakest one stands for all that is weaker. */
export const decibelsOf = (cell: number): number => FLOOR * (1 - cell / 255);

const powerOfTwo = (n: number) => 2 ** Math.round(Math.log2(n));
/** Samples that a scope keeps for this: a page may be busy for half a second and lose nothing. */
export const keptFor = (rate: number): number => powerOfTwo(LONG * rate) + Math.round(rate / 2);

export class Spectrogram {
  /** Column after column, each from its lowest row up. */
  #cells = new Uint8Array(COLUMNS * ROWS);
  /** Columns of this sound so far. */
  #count = 0;
  #scopes: readonly Scope[] | undefined;
  #views: { rate: number; long: View; short: View; share: Float64Array } | undefined;

  /** Goes on with what came since the last time. Another list of scopes is another sound. Returns the number of new columns. */
  follow(scopes: readonly Scope[]): number {
    const [first] = scopes;
    if (!first) return 0;
    const { rate, count } = first;
    if (this.#views?.rate !== rate) this.#views = viewsAt(rate);
    const { long } = this.#views;
    // The middle of column k is at sample k / 100 s, and half of the longest look is after it.
    const middle = (k: number) => Math.round(k * rate / PER_SECOND);
    const half = long.size / 2;
    const oldest = count <= first.kept ? 0 : Math.ceil((count - first.kept + half) * PER_SECOND / rate);
    const another = scopes !== this.#scopes;
    if (another) {
      this.#scopes = scopes;
      this.#cells.fill(0);
      this.#count = oldest;
    }
    const before = this.#count;
    // Nobody looked for a while, and the samples are gone: that time stays empty.
    for (let k = Math.max(this.#count, oldest - COLUMNS); k < oldest; k++) this.#cells.fill(0, (k % COLUMNS) * ROWS, (k % COLUMNS + 1) * ROWS);
    this.#count = Math.max(this.#count, oldest);
    for (let i = 0; i < AT_ONCE && middle(this.#count) + half <= count; i++) this.#make(scopes, middle(this.#count));
    return another ? COLUMNS : Math.min(COLUMNS, this.#count - before);
  }

  /** The column `back` before the newest, which is 0. */
  column(back: number): Uint8Array {
    const at = (((this.#count - 1 - back) % COLUMNS) + COLUMNS) % COLUMNS;
    return this.#cells.subarray(at * ROWS, (at + 1) * ROWS);
  }

  #make(scopes: readonly Scope[], middle: number): void {
    const { long, short, share } = this.#views!;
    const cells = this.#cells.subarray((this.#count % COLUMNS) * ROWS, (this.#count % COLUMNS + 1) * ROWS);
    this.#count++;
    const [a, b] = [long.look(scopes, middle), short.look(scopes, middle)];
    for (let row = 0; row < ROWS; row++) {
      const s = share[row]!;
      // Both say the same of a steady tone, so the sum of the parts does too.
      const power = s * (s > 0 ? a[row]! : 0) ** 2 + (1 - s) * (s < 1 ? b[row]! : 0) ** 2;
      cells[row] = power > 0 ? Math.min(255, Math.max(0, Math.round(255 * (1 - 10 * Math.log10(power) / FLOOR)))) : 0;
    }
  }
}

function viewsAt(rate: number) {
  /** How much of a row is from the long look. */
  const share = Float64Array.from({ length: ROWS }, (_, row) => {
    const part = Math.min(1, Math.max(0, Math.log2(SHORT_FROM / hertzOf(row)) / Math.log2(SHORT_FROM / LONG_TO)));
    return part * part * (3 - 2 * part);
  });
  const rows = (kind: (share: number) => boolean) => [...share.keys()].filter((row) => kind(share[row]!));
  return { rate, share, long: new View(powerOfTwo(LONG * rate), rate, rows((s) => s > 0)), short: new View(powerOfTwo(SHORT * rate), rate, rows((s) => s < 1)) };
}

/** What a number of samples say about some of the rows. */
class View {
  readonly size: number;
  #window: Float64Array;
  #turn: FourierTransform;
  #re: Float64Array;
  #im: Float64Array;
  /** The size of each bin: of a sine that stands on it, how far that goes. */
  #bins: Float64Array;
  #last: number;
  /** For each of the rows: where its middle and its edges are among the bins. */
  #places: { row: number; at: number; from: number; to: number }[];
  #out = new Float64Array(ROWS);

  constructor(size: number, rate: number, rows: readonly number[]) {
    this.size = size;
    this.#turn = new FourierTransform(size);
    [this.#re, this.#im] = [new Float64Array(size), new Float64Array(size)];
    // Blackman: a loud tone leaves nothing far from itself, where Hann would show it at -80 dB. A sine has half of its size on each side.
    this.#window = Float64Array.from({ length: size }, (_, i) => (0.42 - 0.5 * Math.cos(2 * Math.PI * i / size) + 0.08 * Math.cos(4 * Math.PI * i / size)) * 2 / 0.42 / size);
    const bin = (hertz: number) => hertz * size / rate;
    // What is over half of the rate is not there.
    this.#places = rows.filter((row) => hertzOf(row) < rate / 2)
      .map((row) => ({ row, at: bin(hertzOf(row)), from: Math.ceil(bin(hertzOf(row - 0.5))), to: Math.min(size / 2, Math.floor(bin(hertzOf(row + 0.5)))) }));
    this.#last = this.#places.reduce((last, { at, to }) => Math.min(size / 2, Math.max(last, to, Math.ceil(at) + 2)), 0);
    this.#bins = new Float64Array(size / 2 + 3);
  }

  /** The size of each row, of the louder one of the sides. */
  look(scopes: readonly Scope[], middle: number): Float64Array {
    const from = middle - this.size / 2;
    // Two sides in one: the left is the real part, and the right the other one.
    scopes[0]!.copy(from, this.#re);
    if (scopes[1]) scopes[1].copy(from, this.#im);
    else this.#im.fill(0);
    weigh(this.#re, this.#window);
    weigh(this.#im, this.#window);
    louder(...this.#turn.run(this.#re, this.#im), this.#bins, this.#last);
    const bins = this.#bins;
    for (const { row, at, from: low, to } of this.#places) {
      let most = this.#between(at);
      // High up, many bins are in a row, and none of them may be missed.
      for (let k = low; k <= to; k++) if (bins[k]! > most) most = bins[k]!;
      this.#out[row] = most;
    }
    return this.#out;
  }

  /** Low down, many rows are between two bins. The curve through four of them is within 1 dB of the top of a tone. */
  #between(at: number): number {
    const k = Math.floor(at);
    const t = at - k;
    const bins = this.#bins;
    const [a, b, c, d] = [bins[Math.abs(k - 1)]!, bins[k]!, bins[k + 1]!, bins[k + 2]!];
    return Math.max(0, b + t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a))) / 2);
  }
}

/** Of a size that is a power of two. Four at a time, and into another place at each step: three times as fast as by two in one place. */
export class FourierTransform {
  #size: number;
  /** What each step turns by, for its three later parts. */
  #steps: Float64Array[] = [];
  #re: Float64Array;
  #im: Float64Array;

  constructor(size: number) {
    this.#size = size;
    [this.#re, this.#im] = [new Float64Array(size), new Float64Array(size)];
    for (let rest = size; rest > 2; rest /= 4) {
      const turns = new Float64Array(rest / 4 * 6);
      for (let p = 0; p < rest / 4; p++) {
        for (const k of [1, 2, 3]) {
          turns[6 * p + 2 * k - 2] = Math.cos(2 * Math.PI * k * p / rest);
          turns[6 * p + 2 * k - 1] = -Math.sin(2 * Math.PI * k * p / rest);
        }
      }
      this.#steps.push(turns);
    }
  }

  /** Writes over what it is given. The result is there or in a list of its own, until the next time. */
  run(re: Float64Array, im: Float64Array): [Float64Array, Float64Array] {
    let from: [Float64Array, Float64Array] = [re, im];
    let to: [Float64Array, Float64Array] = [this.#re, this.#im];
    let run = 1;
    for (const turns of this.#steps) {
      byFour(...from, ...to, turns, run);
      [from, to] = [to, from];
      run *= 4;
    }
    // The size may be twice a power of four: then one step by two is left.
    if (run === this.#size) return from;
    byTwo(...from, ...to);
    return to;
  }
}

// These two run some ten thousand times for each column. With only plain names in them, WebKit makes them 15 times as fast.
function byFour(xr: Float64Array, xi: Float64Array, yr: Float64Array, yi: Float64Array, turns: Float64Array, run: number): void {
  const quarter = xr.length / 4;
  const parts = quarter / run;
  for (let p = 0; p < parts; p++) {
    const c1 = turns[6 * p]!;
    const s1 = turns[6 * p + 1]!;
    const c2 = turns[6 * p + 2]!;
    const s2 = turns[6 * p + 3]!;
    const c3 = turns[6 * p + 4]!;
    const s3 = turns[6 * p + 5]!;
    const from = run * p;
    for (let i = from; i < from + run; i++) {
      const ar = xr[i]!;
      const ai = xi[i]!;
      const br = xr[i + quarter]!;
      const bi = xi[i + quarter]!;
      const cr = xr[i + 2 * quarter]!;
      const ci = xi[i + 2 * quarter]!;
      const dr = xr[i + 3 * quarter]!;
      const di = xi[i + 3 * quarter]!;
      const o = i + 3 * from;
      yr[o] = ar + cr + (br + dr);
      yi[o] = ai + ci + (bi + di);
      const r1 = ar - cr + (bi - di);
      const i1 = ai - ci - (br - dr);
      yr[o + run] = r1 * c1 - i1 * s1;
      yi[o + run] = r1 * s1 + i1 * c1;
      const r2 = ar + cr - (br + dr);
      const i2 = ai + ci - (bi + di);
      yr[o + 2 * run] = r2 * c2 - i2 * s2;
      yi[o + 2 * run] = r2 * s2 + i2 * c2;
      const r3 = ar - cr - (bi - di);
      const i3 = ai - ci + (br - dr);
      yr[o + 3 * run] = r3 * c3 - i3 * s3;
      yi[o + 3 * run] = r3 * s3 + i3 * c3;
    }
  }
}

function byTwo(xr: Float64Array, xi: Float64Array, yr: Float64Array, yi: Float64Array): void {
  const half = xr.length / 2;
  for (let i = 0; i < half; i++) {
    yr[i] = xr[i]! + xr[i + half]!;
    yi[i] = xi[i]! + xi[i + half]!;
    yr[i + half] = xr[i]! - xr[i + half]!;
    yi[i + half] = xi[i]! - xi[i + half]!;
  }
}

function weigh(samples: Float64Array, by: Float64Array): void {
  for (let i = 0; i < samples.length; i++) samples[i]! *= by[i]!;
}

/** The transform of two sides in one, taken apart: the size of each bin up to `last`, of the louder side. */
function louder(re: Float64Array, im: Float64Array, bins: Float64Array, last: number): void {
  const size = re.length;
  for (let k = 0; k <= last; k++) {
    const m = (size - k) % size;
    const a = re[k]! + re[m]!;
    const b = im[k]! - im[m]!;
    const c = im[k]! + im[m]!;
    const d = re[m]! - re[k]!;
    bins[k] = Math.sqrt(Math.max(a * a + b * b, c * c + d * d)) / 2;
  }
}
