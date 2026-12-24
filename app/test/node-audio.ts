// The audio port of the tests. The voices run in a thread of their own, as on a page, but time goes on
// only when a test asks for blocks.
import { once } from 'node:events';
import { MessageChannel, Worker } from 'node:worker_threads';
import type { Course, Moment } from '../src/audio/clock.ts';
import type { Score } from '../src/audio/notes.ts';
import type { FromVoice, VoicePort } from '../src/audio/voice.ts';
import { openVoice } from '../src/audio/voice.ts';
import type { Along, Audio, Output, Playing, Sound } from '../src/host/host.ts';

export class NodeAudio implements Audio {
  starts = 0;
  volume = NaN;
  /** All that was asked to sound, in order, also as the next version of what sounds. */
  readonly sounds: Sound[] = [];
  /** What each `swap` took along. */
  readonly along: (Along | undefined)[] = [];
  /** The notes, each time that they were others while a flow sounds. */
  readonly composed: Score[] = [];
  /** How many values are looked at, as asked last. */
  looked = 0;
  /** A swap waits for the next block, and for the end of the fade of the one before. When false, a test gives these blocks with `render`. */
  goesOn = true;
  #worker: Worker;
  #rate: number;
  #next = 0;
  /** All that the clock was told. */
  readonly courses: Course[] = [];
  #follower: ((at: Moment) => void) | undefined;

  constructor(sampleRate = 48000) {
    this.#rate = sampleRate;
    this.#worker = new Worker(new URL('audio-thread.mjs', import.meta.url), { workerData: { sampleRate } });
    const { port1, port2 } = new MessageChannel();
    port1.on('message', (at: Moment) => this.#follower?.(at));
    port1.unref();
    this.#worker.postMessage({ back: port2 }, [port2]);
  }

  conduct(course: Course): void {
    this.courses.push(course);
    this.#worker.postMessage({ course });
  }

  follow(heard: (at: Moment) => void): void {
    this.#follower = heard;
  }

  async start(): Promise<Output> {
    this.starts++;
    return { sampleRate: this.#rate, latency: 0 };
  }

  setVolume(gain: number): void {
    this.volume = gain;
  }

  async play(sound: Sound): Promise<Playing> {
    this.sounds.push(sound);
    const number = this.#next++;
    const voice = await openVoice(sound, (options) => {
      const { port1, port2 } = new MessageChannel();
      // Down on the one channel of the thread, so that `render` comes after what was sent before it.
      const port: VoicePort = { postMessage: (data) => this.#worker.postMessage({ voice: number, data }), onmessage: null };
      port1.on('message', (data: FromVoice) => port.onmessage?.({ data }));
      this.#worker.postMessage({ voice: number, options, back: port2 }, [port2]);
      return { port, close: () => port1.close() };
    });
    return {
      ...voice,
      get knobs() { return voice.knobs; },
      compose: (score, lines) => {
        this.composed.push(score);
        voice.compose(score, lines);
      },
      read: (readings, seen) => {
        this.looked = readings.length;
        voice.read(readings, seen);
      },
      swap: async (next, along) => {
        this.sounds.push(next);
        this.along.push(along);
        const done = voice.swap(next, along);
        if (this.goesOn) this.#worker.postMessage({ pass: 5 });
        return done;
      },
    };
  }

  /** Computes blocks of 128 for every voice that sounds: the left and the right by number of the voice. */
  async render(blocks: number): Promise<Map<number, [Float32Array, Float32Array]>> {
    this.#worker.postMessage({ render: blocks });
    const [out] = await once(this.#worker, 'message') as [Map<number, [Float32Array, Float32Array]>];
    return out;
  }

  close(): Promise<number> {
    return this.#worker.terminate();
  }
}

export const peak = (a: Float32Array): number => a.reduce((p, v) => Math.max(p, Math.abs(v)), 0);
