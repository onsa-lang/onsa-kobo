// The audio thread of the trial (KT-47). It tells what comes in on each channel, and puts nothing out but the short
// sounds that a button asks for: what comes in never goes out, so it cannot howl.
import { click } from '../audio/way.ts';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: { postMessage(message: FromEar): void; onmessage: ((e: { data: ToEar }) => void) | null };
}
declare function registerProcessor(name: string, processor: new () => object): void;

/** `click`: one click, and what comes in for a while from its first sample on. `tone`: half a second. Both on one channel, from 0. */
export type ToEar = { type: 'click' | 'tone'; channel: number };
/** `peaks`: of each channel that came in, about ten times a second. `outs`: channels that go out. */
export type FromEar =
  | { type: 'peaks'; peaks: number[]; outs: number }
  | { type: 'heard'; sides: Float32Array[] };

const TOLD = 0.1;
const TONE = { seconds: 0.5, hertz: 440, level: 0.1, fade: 0.01 };
/** Seconds that are kept after a click. A way there and back is far shorter. */
const KEPT = 0.6;

class Ear extends AudioWorkletProcessor {
  #peaks: number[] = [];
  #count = 0;
  #out: { samples: Float32Array; channel: number; at: number } | undefined;
  #kept: { sides: Float32Array[]; at: number } | undefined;

  constructor() {
    super();
    this.port.onmessage = ({ data: { type, channel } }) => {
      if (this.#out || this.#kept) return;
      this.#out = { samples: type === 'click' ? click(sampleRate) : tone(), channel, at: 0 };
      if (type === 'click') this.#kept = { sides: [], at: 0 };
    };
  }

  process([input = []]: Float32Array[][], [output = []]: Float32Array[][]): boolean {
    const frames = output[0]?.length ?? 128;
    if (input.length !== this.#peaks.length) this.#peaks = input.map(() => 0);
    input.forEach((side, c) => {
      for (const v of side) this.#peaks[c] = Math.max(this.#peaks[c]!, Math.abs(v));
    });
    if (this.#kept) this.#keep(this.#kept, input, frames);
    if (this.#out) this.#sound(this.#out, output, frames);
    this.#count += frames;
    if (this.#count >= TOLD * sampleRate) {
      this.port.postMessage({ type: 'peaks', peaks: this.#peaks, outs: output.length });
      this.#count = 0;
      this.#peaks = input.map(() => 0);
    }
    return true;
  }

  #sound(out: { samples: Float32Array; channel: number; at: number }, output: Float32Array[], frames: number): void {
    const part = out.samples.subarray(out.at, out.at + frames);
    output[out.channel]?.set(part);
    out.at += frames;
    if (out.at >= out.samples.length) this.#out = undefined;
  }

  #keep(kept: { sides: Float32Array[]; at: number }, input: Float32Array[], frames: number): void {
    const long = Math.round(KEPT * sampleRate);
    input.forEach((side, c) => {
      const all = kept.sides[c] ??= new Float32Array(long);
      all.set(side.subarray(0, Math.max(0, long - kept.at)), Math.min(kept.at, long));
    });
    kept.at += frames;
    if (kept.at < long) return;
    this.#kept = undefined;
    this.port.postMessage({ type: 'heard', sides: kept.sides });
  }
}

function tone(): Float32Array {
  const { seconds, hertz, level, fade } = TONE;
  const long = Math.round(seconds * sampleRate);
  return Float32Array.from({ length: long }, (_, i) => {
    const edge = Math.min(1, i / (fade * sampleRate), (long - i) / (fade * sampleRate));
    return level * edge * Math.sin((2 * Math.PI * hertz * i) / sampleRate);
  });
}

registerProcessor('trial-ear', Ear);
