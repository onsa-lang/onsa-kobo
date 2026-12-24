// Looks into the state of a flow that was built to be looked into (KT-32): the values of its lines, sample by sample.
// Runs on the audio thread, so that all it needs is made once.
import type { FlowRunner } from './runner.ts';

/** Where a value of the state is. The page finds it in the table of the build (src/wiring/probes.ts). */
export interface Reading {
  ty: string;
  offset: number;
  /** A byte that is not 0 once the value has been computed. */
  mark: number;
  /** Several of a frame, for what is computed more often than the sound (`sample * N`): how many, and the bytes from one to the next. */
  count: number;
  stride: number;
  /** It is another one with each sample. The others are read once a block. */
  fine: boolean;
}

/** What was read since the last time. */
export interface Seen {
  /** By the order of the readings: all of one, and then all of the next. */
  values: Float32Array;
  /** Where those of each one begin, and at last where all end. */
  begins: Uint32Array;
  /** Whether each one was ever computed. */
  known: Uint8Array;
}

export class Watching {
  /** Of the list that was asked for: the page may have asked for another one since. */
  readonly serial: number;
  /** Some have to be read with each sample, for which the flow has to be computed one sample at a time. */
  readonly fine: boolean;
  readonly seen: Seen;
  /** With the place where its values begin, and how many there are. */
  #all: (Reading & { at: number; room: number })[] = [];
  #blocks: number;
  #block = 0;

  /** `rough`: to compute one sample at a time takes too long here, so all are read once a block. */
  constructor(serial: number, readings: readonly Reading[], frames: number, blocks: number, rough: boolean) {
    this.serial = serial;
    this.#blocks = blocks;
    let size = 0;
    for (const r of readings) {
      const fine = r.fine && !rough;
      const room = fine ? frames * r.count : 1;
      // Of several of a frame, the last one says what it is.
      const one = r.fine && rough ? { ...r, offset: r.offset + r.stride * (r.count - 1), count: 1, fine } : r;
      this.#all.push({ ...one, at: size, room });
      size += room * blocks;
    }
    this.fine = this.#all.some((r) => r.fine);
    this.seen = { values: new Float32Array(size), begins: Uint32Array.from([...this.#all.map((r) => r.at), size]), known: new Uint8Array(readings.length) };
  }

  /** After the sample `frame` of a block. */
  sample(runner: FlowRunner, frame: number): void {
    const { values } = this.seen;
    for (let i = 0; i < this.#all.length; i++) {
      const r = this.#all[i]!;
      if (!r.fine) continue;
      const at = r.at + this.#block * r.room + frame * r.count;
      for (let k = 0; k < r.count; k++) values[at + k] = runner.peek(r.ty, r.offset + k * r.stride);
    }
  }

  /** After a block. True when there is enough to be told. */
  block(runner: FlowRunner): boolean {
    for (let i = 0; i < this.#all.length; i++) {
      const r = this.#all[i]!;
      if (!r.fine) this.seen.values[r.at + this.#block] = runner.peek(r.ty, r.offset);
      this.seen.known[i] = runner.peek('Bool', r.mark);
    }
    this.#block = (this.#block + 1) % this.#blocks;
    return this.#block === 0;
  }
}
