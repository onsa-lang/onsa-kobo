// The half of a sounding flow that runs on the audio thread. One processor holds one instance of a flow, and its
// next version while the one goes over into the other. It only reads the tables it is given (onsalang spec §14.4),
// so it plays any flow.
import type { Along } from '../host/host.ts';
import type { RawPanic } from './runner.ts';
import { FlowRunner, RunnerPanic } from './runner.ts';
import type { Signal } from './signals.ts';
import { SignalSource } from './signals.ts';
import { moveState } from './state.ts';
import type { FlowTable, Knob } from './table.ts';
import { fit, readKnobs } from './table.ts';
import type { Reading } from './watching.ts';
import type { FromVoice, ToVoice, VoiceOptions } from './voice.ts';
import { Watching } from './watching.ts';

declare const sampleRate: number;
declare const renderQuantumSize: number | undefined;
declare class AudioWorkletProcessor {
  readonly port: { postMessage(message: FromVoice): void; onmessage: ((e: { data: ToVoice }) => void) | null };
}
declare function registerProcessor(name: string, processor: new (options: { processorOptions: VoiceOptions }) => object): void;

const FRAMES = (typeof renderQuantumSize === 'number' && renderQuantumSize) || 128;
/** Seconds of the fades at the start and at the stop. */
const FADE = 0.01;
/** Seconds of the fade from a version to the next: a step in the sound would click. */
const SWAP = 0.01;

/** Samples that are told at a time to who watches: more often than a screen draws. */
const TOLD = FRAMES * Math.max(1, Math.ceil(512 / FRAMES));
/** The part of the time that a flow may take while it is looked into sample by sample. With more, it is read once a block. */
const SHARE = 0.4;
/** Blocks until that is known: the clock here counts whole milliseconds. */
const TIMED = Math.ceil(sampleRate / 2 / FRAMES);

/** What an input of sound hears. It goes on when the version changes. */
interface Heard {
  source: SignalSource;
  buffer: Float32Array;
}

interface Told {
  left: Float32Array;
  right: Float32Array;
  count: number;
}

/** One version of the flow. */
class Version {
  readonly runner: FlowRunner;
  readonly left = new Float32Array(FRAMES);
  readonly right = new Float32Array(FRAMES);
  watching: Watching | undefined;
  #knobs = new Map<string, Knob>();
  #events: string[];
  /** For each channel of the inputs. */
  #inputs: Heard[];

  constructor({ module, table, values }: VoiceOptions, heard: (input: string) => Heard) {
    this.rename(table);
    this.#events = (table.events?.inputs ?? []).map((e) => e.name);
    this.#inputs = (table.input?.signals ?? []).flatMap((s) => Array.from({ length: s.channels ?? 1 }, () => heard(s.name)));
    this.runner = new FlowRunner(module, table, sampleRate, FRAMES);
    for (const [knob, value] of values) this.set(knob, value);
  }

  rename(table: FlowTable): void {
    this.#knobs = new Map(readKnobs(table).map((k) => [k.id, k]));
  }

  set(id: string, value: number): void {
    const knob = this.#knobs.get(id);
    if (knob) this.runner.set(knob.ty, knob.offset, fit(knob, value));
  }

  /** False when the block has no more room. */
  send(input: string, value: number): boolean {
    const at = this.#events.indexOf(input);
    return at < 0 || this.runner.send({ input: at, value });
  }

  /** One channel goes to both sides. Of more than two, the first two are heard. False after a panic. */
  process(frames: number): boolean {
    const { runner, left, right } = this;
    for (let c = 0; c < this.#inputs.length; c++) runner.writeInput(c, this.#inputs[c]!.buffer, frames);
    if (this.watching?.fine) {
      // The same to the bit as in one piece (onsalang spec §11.6).
      for (let i = 0; i < frames; i++) {
        if (!runner.process(1, i)) return false;
        this.watching.sample(runner, i);
      }
    } else if (!runner.process(frames)) return false;
    const channels = runner.outputs.length;
    if (channels === 0) return true;
    runner.readOutput(0, left, frames);
    if (channels === 1) right.set(left);
    else runner.readOutput(1, right, frames);
    return true;
  }
}

class Voice extends AudioWorkletProcessor {
  #now: Version | undefined;
  /** Made, and waiting for the head of a block. */
  #next: { version: Version; along: Along | undefined } | undefined;
  /** It fades out under the one that sounds now. */
  #old: Version | undefined;
  /** How much of the old one is heard. */
  #rest = 0;
  /** The last block had what is no number: a state that is lost for good. */
  #lost = false;
  #heard = new Map<string, Heard>();
  /** Not yet given to the flow. */
  #events: { input: string; value: number }[] = [];
  /** While someone watches: what the flow put out since the last time it was told. */
  #told: Told | undefined;
  /** What was asked for last, to begin it anew when it turns out to take too long. */
  #asked: { serial: number; readings: readonly Reading[] } | undefined;
  #timed = { blocks: 0, spent: 0 };
  #rough = false;
  #gain = 0;
  #goal = 1;

  constructor({ processorOptions }: { processorOptions: VoiceOptions }) {
    super();
    try {
      this.#now = this.#make(processorOptions);
    } catch (e) {
      this.port.postMessage({ type: 'ended', panic: panicOf(e) });
      return;
    }
    this.port.onmessage = ({ data }) => {
      const newest = this.#next?.version ?? this.#now;
      if (data.type === 'set') newest?.set(data.id, data.value);
      else if (data.type === 'rename') newest?.rename(data.table);
      else if (data.type === 'watch') this.#told = data.on ? { left: new Float32Array(TOLD), right: new Float32Array(TOLD), count: 0 } : undefined;
      else if (data.type === 'read') {
        this.#asked = data;
        this.#watch();
      } else if (data.type === 'event') this.#events.push(data);
      else if (data.type === 'signal') {
        const heard = this.#heard.get(data.input);
        if (heard) heard.source.signal = data.signal;
      } else if (data.type === 'swap') {
        // All that takes long is done here, between two blocks: the instance, its memory and its `_init`.
        try {
          this.#next = { version: this.#make(data.to), along: data.along };
        } catch (e) {
          this.port.postMessage({ type: 'refused', panic: panicOf(e) });
        }
      } else this.#goal = 0;
    };
  }

  #make(options: VoiceOptions): Version {
    const signals = new Map<string, Signal>(options.signals);
    return new Version(options, (input) => {
      let heard = this.#heard.get(input);
      if (!heard) this.#heard.set(input, heard = { source: new SignalSource(signals.get(input)!, sampleRate), buffer: new Float32Array(FRAMES) });
      return heard;
    });
  }

  /** The next version takes over at the head of a block, with the state of the block before. */
  #swap(): void {
    const { version, along } = this.#next!;
    const old = this.#now!;
    const moved = !this.#lost && along !== undefined
      && moveState({ ...old.runner.place, id: along.from }, { ...version.runner.place, id: along.to }, along.map);
    this.#next = undefined;
    // The places are other ones now, and the page will tell them.
    old.watching = undefined;
    this.#asked = undefined;
    this.#rough = false;
    this.#old = old;
    this.#now = version;
    this.#rest = 1;
    this.port.postMessage({ type: 'swapped', moved });
  }

  #watch(): void {
    const { serial, readings } = this.#asked!;
    this.#timed = { blocks: 0, spent: 0 };
    if (this.#now) this.#now.watching = readings.length > 0 ? new Watching(serial, readings, FRAMES, TOLD / FRAMES, this.#rough) : undefined;
  }

  process(_inputs: Float32Array[][], [output]: Float32Array[][]): boolean {
    if (!this.#now || !output) return false;
    if (this.#next && !this.#old) this.#swap();
    const now = this.#now;
    const [left, right] = output as [Float32Array, Float32Array];
    const frames = left.length;
    for (const { source, buffer } of this.#heard.values()) source.fill(buffer, frames);
    if (this.#events.length > 0) {
      let sent = 0;
      while (sent < this.#events.length && now.send(this.#events[sent]!.input, this.#events[sent]!.value)) sent++;
      this.#events.splice(0, sent);
    }
    const begun = Date.now();
    if (!now.process(frames)) {
      this.#now = undefined;
      this.port.postMessage({ type: 'ended', panic: now.runner.panic() });
      return false;
    }
    if (now.watching) this.#look(now, now.watching, Date.now() - begun);
    left.set(now.left);
    right.set(now.right);
    if (this.#old) this.#under(this.#old, left, right, frames);
    if (this.#told) this.#tell(this.#told, left, right, frames, now.runner.outputs.length);
    this.#lost = !Number.isFinite(left[frames - 1]!) || !Number.isFinite(right[frames - 1]!);
    return this.#fade(output, frames);
  }

  #look({ runner }: Version, watching: Watching, spent: number): void {
    // A message copies the lists.
    if (watching.block(runner)) this.port.postMessage({ type: 'seen', serial: watching.serial, fine: !this.#rough, ...watching.seen });
    if (!watching.fine) return;
    this.#timed.spent += spent;
    if (++this.#timed.blocks < TIMED) return;
    this.#rough = this.#timed.spent > SHARE * 1000 * TIMED * FRAMES / sampleRate;
    if (this.#rough) this.#watch();
    this.#timed = { blocks: 0, spent: 0 };
  }

  /** As the flow puts it out, before the fades of this processor and with what is no number. A message copies the lists. */
  #tell(told: Told, left: Float32Array, right: Float32Array, frames: number, channels: number): void {
    if (channels === 0) return;
    if (told.count + frames > TOLD) told.count = 0;
    told.left.set(left, told.count);
    told.right.set(right, told.count);
    told.count += frames;
    if (told.count < TOLD) return;
    told.count = 0;
    this.port.postMessage({ type: 'heard', sides: channels === 1 ? [told.left] : [told.left, told.right] });
  }

  /** The old version goes on under the new one for a moment. Where both say the same, the sum is that to the bit. */
  #under(old: Version, left: Float32Array, right: Float32Array, frames: number): void {
    const step = 1 / (SWAP * sampleRate);
    // A panic in it is of no interest any more.
    if (!old.process(frames)) this.#rest = 0;
    for (let i = 0; i < frames && this.#rest > 0; i++) {
      this.#rest = Math.max(0, this.#rest - step);
      // Without a corner at either end.
      const share = this.#rest * this.#rest * (3 - 2 * this.#rest);
      const [l, r] = [left[i]!, right[i]!];
      const [dl, dr] = [old.left[i]! - l, old.right[i]! - r];
      if (Number.isFinite(dl)) left[i] = l + dl * share;
      if (Number.isFinite(dr)) right[i] = r + dr * share;
    }
    if (this.#rest === 0) this.#old = undefined;
  }

  #fade(output: Float32Array[], frames: number): boolean {
    const step = 1 / (FADE * sampleRate);
    for (let i = 0; i < frames; i++) {
      if (this.#gain !== this.#goal) {
        this.#gain = this.#gain < this.#goal ? Math.min(1, this.#gain + step) : Math.max(0, this.#gain - step);
      }
      for (const channel of output) {
        const v = channel[i]! * this.#gain;
        // NaN and the infinities would stop the filters after this node for good.
        channel[i] = Number.isFinite(v) ? v : 0;
      }
    }
    if (this.#goal === 0 && this.#gain === 0) {
      this.#now = undefined;
      this.port.postMessage({ type: 'ended' });
      return false;
    }
    return true;
  }
}

function panicOf(e: unknown): RawPanic {
  if (e instanceof RunnerPanic) return e.raw;
  // This is for what should not happen. An AudioWorklet has no TextEncoder either.
  const message = e instanceof Error ? e.message : String(e);
  return { message: Uint8Array.from(message, (c) => Math.min(c.charCodeAt(0), 127)), file: new Uint8Array(), line: 0 };
}

registerProcessor('onsa-voice', Voice);
