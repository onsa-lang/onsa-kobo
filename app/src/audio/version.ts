// One version of a flow, as it goes along the song: the knobs, the lines, the events and the time come to it at their
// own frames. The audio thread plays it, and the page looks ahead with it (ahead.ts). Knows nothing of the browser.
import type { Clock, Span } from './clock.ts';
import type { Lines } from './lines.ts';
import { LineRunner } from './lines.ts';
import type { Coming } from './notes.ts';
import { FlowRunner, HOST_REST } from './runner.ts';
import type { SignalSource } from './signals.ts';
import type { FlowTable, Knob } from './table.ts';
import { MIDI_MESSAGE, TRANSPORT_EVENT, fit, readKnobs } from './table.ts';
import type { VoiceOptions } from './voice.ts';
import type { Watching } from './watching.ts';

/** What an input of sound hears. It goes on when the version changes. */
export interface Heard {
  source: SignalSource;
  buffer: Float32Array;
  /** The second channel, when it is not the same as the first. */
  second: Float32Array;
}

/** The numbers of `std.transport.Event` (onsalang spec §11.11). */
const [STOP, START, CONTINUE] = [0, 1, 2];

/** One version of the flow. */
export class Version {
  readonly runner: FlowRunner;
  readonly left: Float32Array;
  readonly right: Float32Array;
  watching: Watching | undefined;
  #knobs = new Map<string, Knob>();
  /** The names of the inputs of events. */
  events: readonly string[] = [];
  /** Those that take keys. */
  keyed: ReadonlySet<string> = new Set();
  /** The inputs that hear of the clock: those of `@host` with what they hold, and those of the state of the play. */
  #hosts: { ty: string; offset: number; kind: string; value: number }[];
  #transports: number[];
  /** What the flow has been told of the state of the play. */
  playing = false;
  /** For each channel of the inputs. */
  #inputs: { heard: Heard; channel: number }[];
  /** The knobs that go along a line. */
  #lines: LineRunner[] = [];
  /** The next of the events of this block. */
  #next = 0;

  constructor({ module, table, values, lines }: Pick<VoiceOptions, 'module' | 'table' | 'values' | 'lines'>, heard: (input: string) => Heard, sampleRate: number, frames: number) {
    this.left = new Float32Array(frames);
    this.right = new Float32Array(frames);
    this.rename(table);
    this.#transports = (table.events?.inputs ?? []).flatMap((e, i) => (e.ty === TRANSPORT_EVENT ? [i] : []));
    this.#hosts = (table.params?.fields ?? []).flatMap(({ ty, offset, host }) => (host === undefined ? [] : [{ ty, offset, kind: host, value: HOST_REST[host] ?? 0 }]));
    this.#inputs = (table.input?.signals ?? []).flatMap((s) => Array.from({ length: s.channels ?? 1 }, (_, channel) => ({ heard: heard(s.name), channel })));
    this.runner = new FlowRunner(module, table, sampleRate, frames);
    for (const [knob, value] of values) this.set(knob, value);
    this.follow(new Map(lines));
  }

  follow(lines: Lines): void {
    this.#lines = [...lines].flatMap(([id, points]) => {
      const knob = this.#knobs.get(id);
      return knob && points.length > 0 ? [new LineRunner(knob, points)] : [];
    });
  }

  rename(table: FlowTable): void {
    this.events = (table.events?.inputs ?? []).map((e) => e.name);
    this.keyed = new Set((table.events?.inputs ?? []).filter((e) => e.ty === MIDI_MESSAGE).map((e) => e.name));
    this.#knobs = new Map(readKnobs(table).map((k) => [k.id, k]));
  }

  set(id: string, value: number): void {
    const knob = this.#knobs.get(id);
    // One with a line hears of this when the line is gone.
    if (knob && !this.#lines.some((l) => l.knob.id === id)) this.runner.set(knob.ty, knob.offset, fit(knob, value));
  }

  #send({ input, value }: Coming, frame: number): void {
    const at = this.events.indexOf(input);
    if (at >= 0) this.runner.send({ input: at, value }, frame);
  }

  /** Writes only what changed: a flow computes its numbers anew when it is told one. */
  #place({ tempo, meter }: Clock, beat: number, bar: number): void {
    for (const host of this.#hosts) {
      const { kind } = host;
      const value = kind === 'tempo' ? tempo : kind === 'beat' ? beat : kind === 'bar_start' ? bar : kind === 'sig_num' ? meter[0] : kind === 'sig_den' ? meter[1] : host.value;
      if (value === host.value) continue;
      host.value = value;
      this.runner.set(host.ty, host.offset, value);
    }
  }

  /** `done` hears of each piece that was computed, with the frame where it began. The events in the order of their frames. One channel goes to both sides. Of more than two, the first two are heard. False after a panic. */
  process(frames: number, clock: Clock, events: readonly Coming[], hands: ReadonlyMap<string, number>, done?: (from: number) => void): boolean {
    const { runner, left, right } = this;
    for (let c = 0; c < this.#inputs.length; c++) {
      const { heard: { source, buffer, second }, channel } = this.#inputs[c]!;
      runner.writeInput(c, channel === 1 && source.signal.kind === 'sides' ? second : buffer, frames);
    }
    if (this.playing !== clock.playing) {
      this.playing = clock.playing;
      const value = !clock.playing ? STOP : clock.spans[0]!.beat === 0 ? START : CONTINUE;
      for (const input of this.#transports) runner.send({ input, value });
    }
    this.#next = 0;
    for (let k = 0; k < clock.count; k++) {
      const span = clock.spans[k]!;
      this.#place(clock, span.beat, span.bar);
      for (let at = 0; at < span.frames;) {
        const to = Math.min(span.frames, this.#along(clock, span, at, hands));
        if (!this.#piece(span.from + at, to - at, events)) return false;
        done?.(span.from + at);
        at = to;
      }
    }
    const channels = runner.outputs.length;
    if (channels === 0) return true;
    runner.readOutput(0, left, frames);
    if (channels === 1) right.set(left);
    else runner.readOutput(1, right, frames);
    return true;
  }

  /** The knobs that have a line are where it is, or where a hand holds them. Returns up to which frame of the span that is so. */
  #along(clock: Clock, span: Span, frame: number, hands: ReadonlyMap<string, number>): number {
    let until = Infinity;
    for (const line of this.#lines) {
      const { knob } = line;
      const held = hands.get(knob.id);
      const value = held === undefined ? line.at(clock, span, frame) : fit(knob, held);
      if (held === undefined) until = Math.min(until, line.until);
      if (value === line.value) continue;
      line.value = value;
      this.runner.set(knob.ty, knob.offset, value);
    }
    return until;
  }

  #piece(from: number, long: number, events: readonly Coming[]): boolean {
    const { runner } = this;
    if (this.watching?.fine) {
      // The same to the bit as in one piece (onsalang spec §11.6).
      for (let i = from; i < from + long; i++) {
        for (; this.#next < events.length && events[this.#next]!.frame <= i; this.#next++) this.#send(events[this.#next]!, 0);
        if (!runner.process(1, i)) return false;
        this.watching.sample(runner, i);
      }
      return true;
    }
    for (; this.#next < events.length && events[this.#next]!.frame < from + long; this.#next++) this.#send(events[this.#next]!, events[this.#next]!.frame - from);
    return runner.process(long, from);
  }
}
