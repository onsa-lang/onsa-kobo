// The half of a sounding flow that runs on the audio thread. One processor holds one instance of a flow.
// It only reads the table it is given (onsalang spec §14.4), so it plays any flow.
import { FlowRunner, RunnerPanic } from './runner.ts';
import { SignalSource } from './signals.ts';
import type { FromVoice, ToVoice, VoiceOptions } from './voice.ts';

declare const sampleRate: number;
declare const renderQuantumSize: number | undefined;
declare class AudioWorkletProcessor {
  readonly port: { postMessage(message: FromVoice): void; onmessage: ((e: { data: ToVoice }) => void) | null };
}
declare function registerProcessor(name: string, processor: new (options: { processorOptions: VoiceOptions }) => object): void;

const FRAMES = (typeof renderQuantumSize === 'number' && renderQuantumSize) || 128;
/** Seconds of the fades at the start and at the stop, which keep a restart from clicking. */
const FADE = 0.01;

class Voice extends AudioWorkletProcessor {
  #runner: FlowRunner | undefined;
  /** For each channel of the inputs, which source it hears. */
  #channels: number[] = [];
  #sources: SignalSource[] = [];
  #buffer = new Float32Array(FRAMES);
  #gain = 0;
  #goal = 1;

  constructor({ processorOptions }: { processorOptions: VoiceOptions }) {
    super();
    const { module, table, values, signals } = processorOptions;
    this.#sources = signals.map((signal) => new SignalSource(signal, sampleRate));
    this.#channels = (table.input?.signals ?? []).flatMap((s, i) => Array.from({ length: s.channels ?? 1 }, () => i));
    try {
      this.#runner = new FlowRunner(module, table, sampleRate, FRAMES);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.port.postMessage({
        type: 'ended',
        // An AudioWorklet has no TextEncoder either. This branch is for what should not happen.
        panic: e instanceof RunnerPanic ? e.raw : { message: Uint8Array.from(message, (c) => Math.min(c.charCodeAt(0), 127)), file: new Uint8Array(), line: 0 },
      });
      return;
    }
    for (const { ty, offset, value } of values) this.#runner.set(ty, offset, value);
    this.port.onmessage = ({ data }) => {
      if (data.type === 'set') this.#runner?.set(data.ty, data.offset, data.value);
      else if (data.type === 'event') this.#runner?.send(data);
      else if (data.type === 'signal') {
        const source = this.#sources[data.input];
        if (source) source.signal = data.signal;
      } else this.#goal = 0;
    };
  }

  process(_inputs: Float32Array[][], [output]: Float32Array[][]): boolean {
    const runner = this.#runner;
    if (!runner || !output) return false;
    const [left, right] = output as [Float32Array, Float32Array];
    const frames = left.length;
    this.#sources.forEach((source, i) => {
      source.fill(this.#buffer, frames);
      this.#channels.forEach((from, c) => { if (from === i) runner.writeInput(c, this.#buffer, frames); });
    });
    if (!runner.process(frames)) {
      this.#runner = undefined;
      this.port.postMessage({ type: 'ended', panic: runner.panic() });
      return false;
    }
    // One channel goes to both sides. Of more than two, the first two are heard.
    const channels = runner.outputs.length;
    if (channels === 0) return this.#fade([], frames);
    runner.readOutput(0, left, frames);
    if (channels === 1) right.set(left);
    else runner.readOutput(1, right, frames);
    return this.#fade(output, frames);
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
      this.#runner = undefined;
      this.port.postMessage({ type: 'ended' });
      return false;
    }
    return true;
  }
}

registerProcessor('onsa-voice', Voice);
