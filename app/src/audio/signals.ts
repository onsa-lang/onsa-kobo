// Signals to try a flow that takes sound: they stand in for an audio input.

export const SIGNALS = ['silence', 'constant', 'impulse', 'noise', 'saw'] as const;
export type SignalKind = (typeof SIGNALS)[number];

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

  fill(out: Float32Array, frames: number): void {
    const { kind, value } = this.signal;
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
