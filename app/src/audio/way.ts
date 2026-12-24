// How long the way is from a flow to the outlet, through the air or a cable, and back into a flow (KT-47): a click goes
// out and is looked for in what comes in. What a browser says of its latency is only a part of that. Knows no browser.

/** Seconds of the click, and how loud it is. */
const CLICK = 0.001;
const LEVEL = 0.3;
/** Seconds in which it is waited for. A way there and back is far shorter. */
const KEPT = 0.6;

/** One turn of a sine: short, and as much above zero as below, so that no part of the way swallows it. */
export function click(sampleRate: number): Float32Array {
  const long = Math.max(8, Math.round(CLICK * sampleRate));
  return Float32Array.from({ length: long }, (_, i) => LEVEL * Math.sin((2 * Math.PI * i) / long));
}

/**
 * Where the click begins in what came in, also when it came back upside down. `undefined` when nothing stands out:
 * the cable is not there, or the level is too low.
 */
export function findClick(heard: Float32Array, shape: Float32Array): number | undefined {
  let [best, at, all] = [0, 0, 0];
  const places = heard.length - shape.length;
  for (let i = 0; i <= places; i++) {
    let sum = 0;
    for (let k = 0; k < shape.length; k++) sum += heard[i + k]! * shape[k]!;
    const size = Math.abs(sum);
    all += size;
    if (size > best) [best, at] = [size, i];
  }
  // A hum or a hiss is about as big everywhere.
  return best > 0 && best > 8 * (all / (places + 1)) ? at : undefined;
}

export function middle(numbers: readonly number[]): number {
  const sorted = [...numbers].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
}

/** Puts one click out, and keeps what comes in from its first sample on. */
export class Echo {
  readonly heard: Float32Array[] = [];
  readonly #shape: Float32Array;
  readonly #long: number;
  #at = 0;

  constructor(sampleRate: number) {
    this.#shape = click(sampleRate);
    this.#long = Math.round(KEPT * sampleRate);
  }

  /** False when all of it is there. `output` is silent when it comes. */
  block(incoming: readonly Float32Array[], output: readonly Float32Array[], frames: number): boolean {
    const at = this.#at;
    const part = this.#shape.subarray(at, at + frames);
    for (const side of output) side.set(part);
    incoming.forEach((side, c) => (this.heard[c] ??= new Float32Array(this.#long)).set(side.subarray(0, this.#long - at), at));
    this.#at += frames;
    return this.#at < this.#long;
  }

  /** Frames of the way, on the side where it came back first. */
  static way(heard: readonly Float32Array[], sampleRate: number): number | undefined {
    const shape = click(sampleRate);
    const found = heard.flatMap((side) => findClick(side, shape) ?? []);
    return found.length > 0 ? Math.min(...found) : undefined;
  }
}
