// What goes into an input of sound: what comes in from the device (KT-47), or a signal to try the flow with.

export const SIGNALS = ['silence', 'constant', 'impulse', 'noise', 'saw'] as const;
/** From the device: one of its two sides, both in one, or each side in a channel of its own. */
export const SIDES = ['left', 'right', 'sum', 'sides'] as const;
export type SignalKind = (typeof SIGNALS)[number] | (typeof SIDES)[number];

export const ofDevice = (kind: SignalKind): boolean => (SIDES as readonly string[]).includes(kind);

/** One block from the device: two channels, one, or none while it is not connected. */
export type Incoming = readonly Float32Array[];

export interface Signal {
  kind: SignalKind;
  /** What a constant holds: for an input that is moved by a value and not by a sound. */
  value: number;
}

export const SILENCE: Signal = { kind: 'silence', value: 0 };

const LEVEL = 0.25;

/** One source per input. The clock goes on when the signal changes. */
export class SignalSource {
  signal: Signal;
  #rate: number;
  #frame = 0;
  #phase = 0;
  #seed = 0x9e3779b9;

  constructor(signal: Signal, sampleRate: number) {
    this.signal = signal;
    this.#rate = sampleRate;
  }

  /** `second`: the second channel, for `sides`. Of all the others, both channels of an input hear the same. */
  fill(out: Float32Array, second: Float32Array, frames: number, incoming: Incoming = []): void {
    const { kind, value } = this.signal;
    if (ofDevice(kind)) {
      this.#frame = (this.#frame + frames) % Math.round(this.#rate);
      return take(kind, out, second, frames, incoming);
    }
    const period = Math.round(this.#rate);
    for (let i = 0; i < frames; i++) {
      let v = 0;
      if (kind === 'constant') v = value;
      else if (kind === 'impulse') v = this.#frame === 0 ? 1 : 0;
      else if (kind === 'saw') v = LEVEL * (2 * this.#phase - 1);
      else if (kind === 'noise') {
        // xorshift32: the same noise every time, so that two runs can be compared.
        let s = this.#seed;
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        this.#seed = s;
        v = LEVEL * (s / 0x80000000);
      }
      out[i] = v;
      if (++this.#frame >= period) this.#frame = 0;
      this.#phase += 110 / this.#rate;
      if (this.#phase >= 1) this.#phase -= 1;
    }
  }
}

/** A device with one channel has it on both sides. */
function take(kind: SignalKind, out: Float32Array, second: Float32Array, frames: number, [left, right = left]: Incoming): void {
  out.fill(0, 0, frames);
  second.fill(0, 0, frames);
  if (!left || !right) return;
  out.set(kind === 'right' ? right : left);
  second.set(right);
  if (kind === 'sum' && right !== left) for (let i = 0; i < frames; i++) out[i]! += right[i]!;
}
