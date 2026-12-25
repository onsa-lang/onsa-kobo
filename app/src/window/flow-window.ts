// What a window of a flow holds: the sound, the values of the knobs, the signals. The faces only show it, so
// going from one face to the other changes nothing here (KT-8). There may be many of these at a time.
import type { Panic, Playing, Audio, Sound, Stroke } from '../host/host.ts';
import type { CompilerClient } from '../compiler/client.ts';
import { STD } from '../compiler/look.ts';
import type { Copied, FlowShape, Plan, Tree } from '../compiler/protocol.ts';
import type { Heard, Held, PartKnob } from '../wiring/knobs.ts';
import { isPart } from '../wiring/knobs.ts';
import type { FlowTable, Knob } from '../audio/table.ts';
import { MIDI_MESSAGE, fit, readKnobs, readTable, sameCode } from '../audio/table.ts';
import type { Signal } from '../audio/signals.ts';
import { SILENCE } from '../audio/signals.ts';
import type { Lines } from '../audio/lines.ts';
import { valueAt } from '../audio/lines.ts';
import type { Score } from '../audio/notes.ts';
import { renamed } from '../audio/notes.ts';
import { Scope } from '../audio/scope.ts';
import { keptFor } from '../audio/spectrogram.ts';
import { unplayable } from '../audio/runner.ts';
import type { Reading } from '../audio/watching.ts';
import type { Inside, Want } from '../wiring/probes.ts';
import { insideOf, keyOf, readingOf } from '../wiring/probes.ts';

interface Built {
  wasm: Uint8Array;
  module: WebAssembly.Module;
  table: FlowTable;
  knobs: Knob[];
  plan: Plan | undefined;
  /** The ids of the parts whose knobs are in it, in order. */
  parts: string;
  /** Where its signals are, when it was built to be looked into. */
  inside: Inside | undefined;
}

/** A number inside of the flow, as it was seen last. */
export interface Glimpse {
  scope: Scope;
  /** It was never computed. */
  unknown: boolean;
  /** The scope has every sample. Else only one now and then. */
  fine: boolean;
  /** Values in a second. */
  rate: number;
}

/** What the sound did not take along into its new version. */
export interface Anew {
  /** The boxes that begin anew, by their ids. Without them all of it does. */
  boxes?: string[];
}

/** What a window builds: the sources, with the knobs of the parts in them (src/wiring/knobs.ts). */
export type Source = Heard & {
  /** Of the same sources. Without them nobody can look into the flow. */
  shapes?: readonly FlowShape[];
  /** The text that a hand wrote, when what is built is a copy of it. */
  written?: Tree;
};

export type WindowFace = 'code' | 'diagram' | 'gui' | 'mixer' | 'timeline';
export const FACES: readonly WindowFace[] = ['code', 'diagram', 'gui', 'mixer', 'timeline'];

/** A line of the last moments, or which heights are in it. */
export type Eye = 'wave' | 'heights';

export class FlowWindow {
  /** `dsp.voice`. It changes with the name of its file. */
  flow: string;
  face: WindowFace = 'code';
  /** How what goes out is shown in the GUI face. */
  eye: Eye = 'wave';
  /** Hears which one was chosen by hand. */
  eyed: ((eye: Eye) => void) | undefined;
  #compiler: Pick<CompilerClient, 'request'>;
  #audio: Audio;
  #source: () => Promise<Source>;
  /** By id: the knobs of the parts, whose values are in the code. */
  #parts = new Map<string, PartKnob>();
  /** The columns of its mixer that are heard alone, by their boxes. It is kept nowhere (KD-28). */
  readonly alone = new Set<string>();
  /** By id: what is heard in the place of the value while others are heard alone. */
  #hushed: ReadonlyMap<string, number> = new Map();
  /** The number of the code that is an input in the newest build. */
  #held: Held | undefined;
  #from: Tree | undefined;
  /** The large copies in the newest build, and the text that their lines are of (KT-53). */
  copied: { files: Tree; copies: readonly Copied[] } | undefined;
  /** The newest build was asked for to be looked into. */
  #open = false;
  /** Sources that cannot be built so: the signals take room in the state. */
  #shut: Tree | undefined;
  #values = new Map<string, number>();
  #signals = new Map<string, Signal>();
  /** The input whose notes are shown: a hand that plays means that one. */
  played: string | undefined;
  /** The names that inputs of events had while they sounded: who pressed a key there lets it go under the old name. */
  #former = new Map<string, string>();
  /** What is played into its inputs. */
  #score: Score = new Map();
  /** By the id of the knob. One that is here follows its line, and the value that it was given waits for the line to go. */
  #lines: Lines = new Map();
  /** Where a hand has those knobs. The line has them back when the hand is off. */
  #hands = new Map<string, number>();
  /** Where the song is, for the eye. */
  place: () => number = () => 0;
  /** Hears when the inputs of events or the knobs have other names in the code, before the sound does. */
  renamed: ((inputs: ReadonlyMap<string, string>, knobs: ReadonlyMap<string, string>) => void) | undefined;
  #built: Built | undefined;
  #playing: { voice: Playing; built: Built } | undefined;
  /** The user wants sound, also while it is being made. */
  #wanted = false;
  #building: Promise<void> | undefined;
  #stale = false;
  /** Which of two versions sounds is not known. */
  #swapping = false;
  #heard = new Set<() => void>();
  #watched = false;
  #rate = 48000;
  /** What it puts out, for the eye: one for each side. Empty while it does not sound or nobody watches. */
  scopes: readonly Scope[] = [];
  #wants = new Map<string, Want>();
  /** Who asked for what: the lines of the code, the meters of the mixer. */
  #asked = new Map<string, readonly Want[]>();
  /** What `look` asked for, by `keyOf`, when what sounds has it. */
  glimpses: ReadonlyMap<string, Glimpse> = new Map();
  /** Why there is no sound or no new build. */
  problem: string | undefined;
  panic: Panic | undefined;
  /** Of the last change while it sounded. Another object for each. */
  anew: Anew | undefined;

  constructor(flow: string, compiler: Pick<CompilerClient, 'request'>, audio: Audio, source: () => Promise<Source>) {
    this.flow = flow;
    this.#compiler = compiler;
    this.#audio = audio;
    this.#source = source;
  }

  /** Hears every change but the values of knobs, which the one who turns them knows. */
  listen(heard: () => void): () => void {
    this.#heard.add(heard);
    return () => this.#heard.delete(heard);
  }

  get table(): FlowTable | undefined { return this.#built?.table; }
  /** Those of the flow itself. The build can still have the knob of a part that is gone from the code. */
  get knobs(): readonly Knob[] { return this.#built?.knobs.filter((k) => !this.#parts.has(k.id) && !isPart(k.id)) ?? []; }
  get wanted(): boolean { return this.#wanted; }
  get watched(): boolean { return this.#watched; }
  get sounding(): boolean { return this.#playing !== undefined; }
  /** The signals of what sounds. */
  get inside(): Inside | undefined { return this.#playing?.built.inside; }

  /** The knob of a part (`partId`), when the code has a number for it. */
  part(id: string): Knob | undefined {
    return this.#parts.get(id)?.knob;
  }

  /** The numbers that the code has now. One that is another than before is heard, also without a new build. */
  adopt(parts: readonly PartKnob[]): void {
    for (const part of parts) {
      if (this.#parts.get(part.id)?.value === part.value) continue;
      this.#values.set(part.id, part.value);
      this.#sound(part.id, part.value);
    }
    this.#parts = new Map(parts.map((p) => [p.id, p]));
  }

  /** The knobs of its parts that the code has a number for. */
  get inner(): readonly Knob[] { return [...this.#parts.values()].map((p) => p.knob); }

  /** Where the knob is now: in the hand, on its line, or where it was put. */
  value(knob: Knob): number {
    const line = this.#lines.get(knob.id);
    return line ? this.#hands.get(knob.id) ?? valueAt(line, knob, this.place()) : this.#own(knob);
  }

  get anyLine(): boolean { return this.#lines.size > 0; }

  lined(knob: Knob): boolean {
    return this.#lines.has(knob.id);
  }

  /** The hand is off the knob. True when it goes back to its line, and nothing is to be written. */
  letGo(knob: Knob): boolean {
    if (this.#hands.delete(knob.id)) this.#hold();
    if (!this.lined(knob)) return false;
    this.#tell();
    return true;
  }

  #own(knob: Knob): number {
    if (this.#held?.id === knob.id) return this.#held.value;
    const kept = this.#values.get(knob.id);
    if (this.#parts.has(knob.id)) return kept ?? knob.initial;
    return kept === undefined ? knob.initial : fit(knob, kept);
  }

  /** The knobs of the flow itself that do not stand at their `default`. */
  get turned(): Record<string, number> {
    // Seven figures are all that an F32 has.
    return Object.fromEntries(this.knobs.filter((k) => this.#own(k) !== k.initial).map((k) => [k.id, Number(this.#own(k).toPrecision(7))]));
  }

  /** The knobs stand as they were kept. */
  recall(values: Readonly<Record<string, number>>): void {
    for (const id of [...this.#values.keys()]) if (!this.#parts.has(id)) this.#values.delete(id);
    for (const [id, value] of Object.entries(values)) this.#values.set(id, value);
    for (const knob of this.knobs) this.#sound(knob.id, this.#own(knob));
    this.#tell();
  }

  turn(knob: Knob, value: number): void {
    const v = fit(knob, value);
    if (this.lined(knob)) {
      this.#hands.set(knob.id, v);
      return this.#hold();
    }
    this.#values.set(knob.id, v);
    this.#sound(knob.id, v);
  }

  /** To what sounds, unless it is hushed. */
  #sound(id: string, value: number): void {
    this.#playing?.voice.set(id, this.#hushed.get(id) ?? value);
  }

  /** While columns are heard alone, the others are told these values. What the code and the knobs say stays. */
  hush(values: ReadonlyMap<string, number>): void {
    const before = this.#hushed;
    this.#hushed = values;
    for (const id of new Set([...before.keys(), ...values.keys()])) {
      const knob = this.part(id) ?? this.knobs.find((k) => k.id === id);
      if (knob && before.get(id) !== values.get(id)) this.#sound(id, this.#own(knob));
    }
    this.#hold();
  }

  /** Another value of a number of the code. Nothing is heard of it while the build does not have it as an input. */
  turnHeld(held: Held): void {
    if (this.#held === held) this.#playing?.voice.set(held.id, held.value);
  }

  signal(input: string): Signal {
    return this.#signals.get(input) ?? SILENCE;
  }

  choose(input: string, signal: Signal): void {
    this.#signals.set(input, signal);
    this.#playing?.voice.signal(input, signal);
  }

  send(input: string, value: number, stroke?: Stroke): void {
    const there = this.table?.events?.inputs.some((e) => e.name === input);
    this.#playing?.voice.send(there ? input : this.#former.get(input) ?? input, value, stroke);
  }

  /** Where the keys of a device go: to the input whose notes are shown, or to the first one that takes them. */
  get keyed(): string | undefined {
    const inputs = this.keyInputs;
    return this.played !== undefined && inputs.includes(this.played) ? this.played : inputs[0];
  }

  /** All its inputs that take keys. */
  get keyInputs(): string[] {
    return (this.table?.events?.inputs ?? []).filter((e) => e.ty === MIDI_MESSAGE).map((e) => e.name);
  }

  /** The notes for its inputs of events, by their names, and the lines for its knobs, by their ids. */
  compose(score: Score, lines: Lines = new Map()): void {
    const before = this.#lines;
    this.#score = score;
    this.#lines = new Map([...lines].filter(([, points]) => points.length > 0));
    for (const id of this.#hands.keys()) if (!this.#lines.has(id)) this.#hands.delete(id);
    if (!this.#playing) return;
    this.#playing.voice.compose(score, this.#lines);
    for (const knob of this.#playing.built.knobs) if (before.has(knob.id) && !this.#lines.has(knob.id)) this.#sound(knob.id, this.#own(knob));
    if (before.size > 0 || this.#lines.size > 0) this.#hold();
  }

  /** All that is played and turned, for who looks ahead. */
  get standing(): { score: Score; lines: Lines; values: [string, number][] } {
    return { score: this.#score, lines: this.#lines, values: [...this.knobs, ...this.inner].map((k) => [k.id, this.#own(k)]) };
  }

  /** The knobs with a line that are elsewhere for now: hushed, or in a hand. */
  #elsewhere(): Map<string, number> {
    return new Map([...this.#hands, ...this.#hushed].filter(([id]) => this.#lines.has(id)));
  }

  #hold(): void {
    if (this.#lines.size > 0) this.#playing?.voice.hold(this.#elsewhere());
  }

  setFace(face: WindowFace): void {
    this.face = face;
    this.#tell();
  }

  setEye(eye: Eye): void {
    this.eye = eye;
    this.eyed?.(eye);
    this.#tell();
  }

  /** Whether what it puts out is wanted for the eye. */
  watch(on: boolean): void {
    if (on === this.#watched) return;
    this.#watched = on;
    if (this.#playing) this.#hearOut(this.#playing.voice);
    this.#tell();
    // The signals stay in the state only in a build that was asked for it.
    if (this.#wanted) void this.rebuild();
  }

  /** The numbers inside of it that are to be seen from now on. */
  look(wants: readonly Want[], who = 'lines'): void {
    this.#asked.set(who, wants);
    const next = new Map([...this.#asked.values()].flat().map((w) => [keyOf(w), w]));
    if (next.size === this.#wants.size && [...next.keys()].every((k) => this.#wants.has(k))) return;
    this.#wants = next;
    this.#lookIn();
  }

  /** Tells the voice where to read. The places are of the version that sounds, so this is done anew for each. */
  #lookIn(): void {
    if (!this.#playing || this.#swapping) return;
    const { voice, built: { inside } } = this.#playing;
    const found = !inside ? [] : [...this.#wants].flatMap(([key, want]): [string, Reading][] => {
      const reading = readingOf(inside, want);
      return reading ? [[key, reading]] : [];
    });
    if (found.length === 0 && this.glimpses.size === 0) return;
    const now = new Map(found.map(([key, { fine, count }]) => {
      const rate = fine ? this.#rate * count : this.#rate / 128;
      const before = this.glimpses.get(key);
      return [key, before?.rate === rate ? before : { scope: new Scope(rate), unknown: true, fine, rate }];
    }));
    this.glimpses = now;
    voice.read(found.map(([, reading]) => reading), (values, fine) => {
      if (this.#playing?.voice !== voice) return;
      found.forEach(([key, reading], i) => {
        const glimpse = now.get(key)!;
        const list = values[i];
        glimpse.unknown = list === undefined;
        glimpse.fine = reading.fine && fine;
        if (list) glimpse.scope.take(list);
      });
    });
  }

  #hearOut(voice: Playing): void {
    this.scopes = [];
    voice.watch(!this.#watched ? undefined : (sides) => {
      if (this.#playing?.voice !== voice) return;
      // The next version may have other sides.
      if (this.scopes.length !== sides.length) this.scopes = sides.map(() => new Scope(this.#rate, keptFor(this.#rate)));
      sides.forEach((samples, i) => this.scopes[i]!.take(samples));
    });
  }

  /** Call it from a click: the page may sound only after one. */
  async play(): Promise<void> {
    this.#wanted = true;
    this.panic = undefined;
    this.#tell();
    try {
      this.#rate = (await this.#audio.start()).sampleRate;
    } catch (e) {
      this.#wanted = false;
      this.problem = `音を出せません: ${text(e)}`;
      this.#tell();
      return;
    }
    await this.rebuild();
  }

  stop(): void {
    this.#wanted = false;
    this.#playing?.voice.stop();
    this.#playing = undefined;
    this.scopes = [];
    this.glimpses = new Map();
    this.#tell();
  }

  /**
   * Builds the flow from the text of now. When it sounds and the result differs, the sound goes on as the new one,
   * with the state of the old one as far as the compiler can match the two. When it cannot be built, the old one goes on.
   */
  rebuild(): Promise<void> {
    this.#stale = true;
    return this.#building ??= this.#builds();
  }

  /** Whether a build of these sources is to be looked into: only while it sounds and is watched. */
  #opens(files: Tree): boolean {
    return this.#watched && this.#wanted && !(this.#shut && sameTree(this.#shut, files));
  }

  async #builds(): Promise<void> {
    try {
      while (this.#stale) await this.#build();
    } finally {
      // At once: who asks between the last look at `#stale` and here would be forgotten.
      this.#building = undefined;
    }
  }

  async #build(): Promise<void> {
    while (this.#stale) {
      this.#stale = false;
      const source = await this.#source();
      const { files, parts, held } = source;
      const open = this.#opens(files);
      if (this.#stale) continue;
      this.adopt(parts);
      this.#held = held?.of;
      if (this.#built && this.#from && sameTree(this.#from, files) && open === this.#open && (!this.#wanted || this.#playing)) {
        // A number that is an input in the build may be another in the text.
        if (this.copied) this.copied = { ...this.copied, files: source.written ?? files };
        this.#tell();
        continue;
      }
      const answer = await this.#compiler.request({ cmd: 'audition', files, flow: this.flow, ...(open && { probes: true }) });
      if (this.#stale) continue;
      const [wasm] = Object.values(answer.files ?? {});
      if (!wasm && held) {
        // The number stands where no input can. What sounds goes on, and the code is built as it is.
        held.of.refused.add(this.flow);
        this.#stale = true;
        continue;
      }
      if (!wasm && open) {
        this.#shut = files;
        this.#stale = true;
        continue;
      }
      try {
        this.#from = wasm && files;
        this.#open = open;
        if (wasm) {
          this.copied = { files: source.written ?? files, copies: placed(answer.copies ?? [], files) };
          await this.#take(wasm, answer.plan, source, answer.probes && insideOf(answer.probes, source.shapes ?? []));
          this.#lookIn();
        } else {
          this.problem = answer.diagnostics ? '誤りがあるので、鳴らせる形にできません' : answer.error ?? `終了コード ${answer.exit}`;
          // Nothing sounds and nothing will: the button goes back.
          if (!this.#playing) this.#wanted = false;
        }
      } catch (e) {
        this.#wanted = false;
        this.problem = text(e);
      }
      this.#tell();
    }
  }

  async #take(wasm: Uint8Array, plan: Plan | undefined, { parts: own, held }: Source, inside: Inside | undefined): Promise<void> {
    /** By the ids in the build. */
    const ids = new Map([...own.map((p) => [p.built, p.id] as const), ...(held ? [[held.built, held.of.id] as const] : [])]);
    const parts = [...ids.values()].join();
    if (!this.#built || this.#built.parts !== parts || !same(this.#built.wasm, wasm)) {
      const module = await WebAssembly.compile(wasm as Uint8Array<ArrayBuffer>);
      const table = readTable(module).flows[0];
      if (!table) throw new Error('この .wasm には flow がありません');
      for (const { param } of table.params?.fields ?? []) if (param) param.id = ids.get(param.id) ?? param.id;
      const playing = this.#playing;
      const [names, others] = [renamed(eventsOf(this.#built?.table), eventsOf(table)), renamed(idsOf(this.#built?.table), idsOf(table))];
      this.#built = { wasm, module, table, knobs: readKnobs(table), plan, parts, inside };
      if (playing && sameCode(playing.built.wasm, wasm)) {
        // A box has another name, and its knobs with it. The sound itself need not hear of it.
        playing.built = this.#built;
        playing.voice.rename(table);
        for (const knob of this.#built.knobs) playing.voice.set(knob.id, this.#hushed.get(knob.id) ?? this.#own(knob));
      }
      for (const [old, now] of this.#former) this.#former.set(old, names.get(now) ?? now);
      for (const [old, now] of names) this.#former.set(old, now);
      if (names.size + others.size > 0) this.renamed?.(names, others);
      // From here on it follows the `default` of the code again.
      for (const k of this.knobs) if (this.#values.has(k.id) && this.#own(k) === k.initial) this.#values.delete(k.id);
    } else {
      // The same to the ear, but a box may have another name, by which the next version finds its state.
      this.#built.plan = plan;
      this.#built.inside = inside;
    }
    const built = this.#built;
    this.problem = unplayable(built.table);
    if (this.problem) {
      this.stop();
      return;
    }
    const old = this.#playing;
    if (!this.#wanted || old?.built === built) return;
    // It was asked for before it was to be played. `play` asks for the one to be looked into.
    if (!old && !this.#open && this.#opens(this.#from!)) return;
    if (old) return this.#swap(old, built);
    this.anew = undefined;
    const voice = await this.#audio.play(this.#soundOf(built));
    // Stopped, or turned, while it was made.
    if (!this.#wanted) return voice.stop();
    for (const knob of built.knobs) voice.set(knob.id, this.#hushed.get(knob.id) ?? this.#own(knob));
    for (const [input, signal] of this.#signals) voice.signal(input, signal);
    this.#playing = { voice, built };
    if (this.#watched) this.#hearOut(voice);
    void voice.ended.then((panic) => {
      if (this.#playing?.voice !== voice) return;
      this.#playing = undefined;
      this.scopes = [];
      this.glimpses = new Map();
      this.#wanted = false;
      this.panic = panic;
      this.#tell();
    });
  }

  #soundOf({ module, table, knobs }: Built): Sound {
    return { module, table, values: new Map(knobs.map((k) => [k.id, this.#hushed.get(k.id) ?? this.#own(k)])), signals: this.#signals, score: this.#score, lines: this.#lines, hands: this.#elsewhere() };
  }

  async #swap(playing: { voice: Playing; built: Built }, built: Built): Promise<void> {
    const [old, plan] = [playing.built.plan, built.plan];
    const mapOf = async (from: Plan, to: Plan) => (await this.#compiler.request({ cmd: 'map', old: from, new: to })).map ?? null;
    const map = old && plan ? await mapOf(old, plan) : null;
    // The way back says what the old one had that the new one has not. When all is there, the rest is only added.
    const lost = old && plan && map && map.init.length > 0 ? (await mapOf(plan, old))?.init : [];
    // Stopped while the compiler was asked. When it is to sound again, that has begun anew.
    if (this.#playing !== playing) return;
    this.#swapping = true;
    const done = await playing.voice.swap(this.#soundOf(built), old && plan && map ? { from: old.id, to: plan.id, map } : undefined);
    this.#swapping = false;
    if (done.how === 'ended' || this.#playing !== playing) return;
    if (done.how === 'refused') {
      const { message, file, line } = done.panic;
      this.problem = `新しい版を始められないので、前の版が鳴っています: ${message}${file && `（${file}:${line}）`}`;
      return;
    }
    this.#playing = { voice: playing.voice, built };
    if (done.how === 'anew') this.anew = {};
    else this.anew = lost?.length === 0 ? undefined : { boxes: [...new Set(map!.init.map((name) => name.split('.')[0]!))] };
  }

  #tell(): void {
    for (const heard of [...this.#heard]) heard();
  }
}

/** A file that is not of these is one of std. */
const placed = (copies: readonly Copied[], files: Tree): Copied[] =>
  copies.map((c) => (c.span.file in files ? c : { ...c, span: { ...c.span, file: STD + c.span.file } }));

const eventsOf = (table: FlowTable | undefined): string[] => (table?.events?.inputs ?? []).map((e) => e.name);

const idsOf = (table: FlowTable | undefined): string[] => (table ? readKnobs(table).map((k) => k.id) : []);

export function sameTree(a: Tree, b: Tree): boolean {
  const paths = Object.keys(a);
  return paths.length === Object.keys(b).length && paths.every((p) => a[p] === b[p]);
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

const text = (e: unknown): string => e instanceof Error ? e.message : String(e);
