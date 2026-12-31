// From the code that is typed to the sound: when it is checked, when a flow is built anew, in which order, and what
// it is built from. The page shows what this says and tells it what a hand does; nothing here knows a screen (KD-23).
import type { CheckResult } from '../compiler/checker.ts';
import { Checker } from '../compiler/checker.ts';
import type { CompilerClient } from '../compiler/client.ts';
import type { Tree } from '../compiler/protocol.ts';
import { flowAt } from '../compiler/protocol.ts';
import type { Audio } from '../host/host.ts';
import { isOwnFile } from '../host/paths.ts';
import type { Knob } from '../audio/table.ts';
import { fit } from '../audio/table.ts';
import type { Project } from '../project/project.ts';
import { KnobFile } from '../project/knob-file.ts';
import type { SongFile } from '../project/song-file.ts';
import type { Held } from '../wiring/knobs.ts';
import { withDefault } from '../wiring/defaults.ts';
import { inRange, withKnobs } from '../wiring/knobs.ts';
import type { Column } from '../wiring/mixer.ts';
import { columnsOf, hushedBy } from '../wiring/mixer.ts';
import { numberAt } from '../wiring/numbers.ts';
import type { Source } from './flow-window.ts';
import { FlowWindow, sameTree } from './flow-window.ts';
import { Composer } from './composer.ts';
import { Screen } from './screen.ts';

/** Milliseconds from the last change to the change of the sound. Longer than the wait for the errors, so that a half-written flow is not heard (KD-17). */
export const SOUND_WAIT = 2000;

/** What this asks and tells the page. */
export interface Eye {
  /** The flows that are on the screen, the nearest first. The others are not built. */
  shown(): readonly string[];
  /** Another result of the check, before anything is built from it. */
  checked(before: CheckResult): void;
  /** The knobs stand elsewhere: someone else wrote their file. */
  recalled(): void;
}

/** A number of the code under a hand. The code itself stays as it is until `write`. */
export interface Turning {
  /** Where it is in the text that was checked. */
  readonly from: number;
  readonly to: number;
  readonly knob: Knob;
  readonly value: number;
  /** The value as the code would write it. */
  readonly text: string;
  /** It is only heard when it is in the code. `undefined`: nothing that sounds has it, or it is not known yet. */
  readonly late: boolean | undefined;
  turn(value: number): void;
  /** The hand is off. `put` writes the text into the file, at the place where the number is now. */
  write(from: number, put: (text: string) => void): Promise<void>;
}

const NONE: CheckResult = { diagnostics: [], flows: [], shapes: [], failure: undefined, files: {}, took: 0 };

export class Live {
  /** The last check that has an answer. */
  check: CheckResult = NONE;
  #compiler: Pick<CompilerClient, 'request'>;
  #audio: Audio;
  #eye: Eye;
  #checker: Checker;
  #project: Project | undefined;
  #knobs: KnobFile | undefined;
  /** By flow: the values of the knobs stay when a window is closed and opened again. */
  #models = new Map<string, FlowWindow>();
  #song: SongFile | undefined;
  #place: () => number;
  /** The notes of each of them. */
  #composers = new Map<FlowWindow, Composer>();
  #screens = new Map<FlowWindow, Screen>();
  #held: Held | undefined;
  #hands = 0;
  /** The text is changed by `write` of a number. */
  #writing = false;
  /** When the text was changed last. */
  #changed = 0;
  #swap: ReturnType<typeof setTimeout> | undefined;
  /** Counts the texts and their checks: what was begun for an older one is not gone on with. */
  #round = 0;

  /** `place`: where the song is, in quarter notes. */
  constructor(compiler: Pick<CompilerClient, 'request'>, audio: Audio, eye: Eye, place: () => number = () => 0) {
    this.#place = place;
    this.#compiler = compiler;
    this.#audio = audio;
    this.#eye = eye;
    this.#checker = new Checker(compiler, () => this.#project?.tree() ?? {}, (result) => this.#checked(result));
  }

  /** Milliseconds from the last change to the check. */
  get wait(): number { return this.#checker.wait; }
  set wait(wait: number) { this.#checker.wait = wait; }

  /** Another project: nothing of the old one stays. Resolves after its first check. The page then calls `rebuild`. */
  async open(project: Project, song: SongFile): Promise<void> {
    this.#round++;
    clearTimeout(this.#swap);
    this.#models.clear();
    this.#composers.clear();
    this.#screens.clear();
    this.#song = song;
    song.listen(() => { if (this.#song === song) for (const composer of this.#composers.values()) composer.recall(); });
    this.#held = undefined;
    this.#project = project;
    this.#knobs = new KnobFile(project, () => {
      if (this.#project !== project) return;
      for (const [flow, model] of this.#models) model.recall(this.#knobs!.of(flow));
      this.#eye.recalled();
    });
    const sources = () => Object.keys(project.tree()).join('\n');
    let had = sources();
    project.listen((e) => {
      if (this.#project !== project) return;
      // Nothing to the compiler: the places of the windows, the knobs, and which files are unsaved.
      if (e.type === 'text' ? isOwnFile(e.path) : had === (had = sources())) return;
      this.#round++;
      // Its place may be another now. The next build is of the code as it is, and sounds the same.
      if (!this.#writing) this.#held = undefined;
      this.#changed = performance.now();
      clearTimeout(this.#swap);
      this.#checker.changed();
    });
    this.#checker.reset();
    await this.#checker.now();
  }

  /** Resolves when the text of now has been checked. */
  recheck(): Promise<void> {
    return this.#checker.now();
  }

  /** Checks and plays at once: this is the text to hear. */
  async hear(): Promise<void> {
    this.#changed = -Infinity;
    await this.#checker.now();
  }

  // ---- the flows ----

  model(flow: string): FlowWindow {
    let model = this.#models.get(flow);
    if (!model) {
      const made: FlowWindow = new FlowWindow(flow, this.#compiler, this.#audio, () => this.#sourceOf(made.flow));
      this.#models.set(flow, model = made);
      made.place = this.#place;
      made.recall(this.#knobs?.of(flow) ?? {});
      if (this.#song) this.#composers.set(made, new Composer(this.#song, made));
    }
    return model;
  }

  /** The notes that are placed for a flow. */
  composer(model: FlowWindow): Composer {
    return this.#composers.get(model)!;
  }

  /** The screen that the code has for a flow. */
  screen(model: FlowWindow): Screen {
    let screen = this.#screens.get(model);
    if (!screen) this.#screens.set(model, screen = new Screen(model, this.#compiler, () => (this.check.diagnostics.length > 0 || this.check.failure !== undefined ? undefined : this.check)));
    return screen;
  }

  /** The ids of the knobs of a flow that a line moves. */
  linesOf(flow: string): string[] {
    return Object.entries(this.#song?.points(flow) ?? {}).filter(([, points]) => points.length > 0).map(([id]) => id);
  }

  /** The file of the flows has another name: they go on, with their knobs and notes. */
  move(moved: (flow: string) => string): void {
    const models = [...this.#models.values()];
    this.#models.clear();
    for (const model of models) {
      model.flow = moved(model.flow);
      this.#models.set(model.flow, model);
    }
    this.#knobs?.move(moved);
    this.#song?.move(moved);
  }

  /** An error of the syntax can hide a flow from the compiler, so this looks for the words too. */
  has(path: string): boolean {
    const { file, name } = flowAt(path);
    const text = this.#project?.file(file)?.text;
    if (text === undefined) return false;
    return this.check.flows.some((f) => f.path === path) || [...text.matchAll(/\bflow\s+(\w+)/g)].some((m) => m[1] === name);
  }

  /** What a flow is built from: the text that was checked last, for the knobs of its parts are found by the places in it. */
  async #sourceOf(flow: string): Promise<Source> {
    const now = (): Tree => this.#project?.tree() ?? {};
    if (!sameTree(now(), this.check.files)) await this.#checker.now();
    return this.#heardOf(flow) ?? { files: now(), parts: [] };
  }

  #heardOf(flow: string): Source | undefined {
    const { shapes, files, diagnostics, failure } = this.check;
    const shape = shapes.find((s) => s.path === flow);
    if (!shape || diagnostics.length > 0 || failure !== undefined) return undefined;
    return { ...withKnobs(shape, shapes, files, this.#held?.refused.has(flow) ? undefined : this.#held), shapes, written: files };
  }

  #shown(): FlowWindow[] {
    return this.#eye.shown().map((flow) => this.model(flow));
  }

  /** The columns of the mixer of a flow, as the code was checked last. */
  columns(flow: string): Column[] {
    const { shapes, files } = this.check;
    const shape = shapes.find((s) => s.path === flow);
    return shape?.read ? columnsOf(shape, shapes, files) : [];
  }

  /** Only this column and the others that were chosen so are heard, for as long as the window is open. */
  hearAlone(model: FlowWindow, box: string, on: boolean): void {
    if (on) model.alone.add(box);
    else model.alone.delete(box);
    this.#hush(model);
  }

  #hush(model: FlowWindow): void {
    const columns = this.columns(model.flow);
    // A box that is gone would keep all the others silent.
    for (const id of [...model.alone]) if (!columns.some((c) => c.id === id)) model.alone.delete(id);
    model.hush(hushedBy(model.alone, columns));
  }

  // ---- the times ----

  #checked(result: CheckResult): void {
    const before = this.check;
    this.check = result;
    this.#eye.checked(before);
    // Any change of the package may change any window: its flow may use the part that was edited.
    if (result.diagnostics.length > 0 || result.failure) return;
    // A number that changed is heard at once: it needs no new build.
    for (const model of this.#shown()) {
      model.adopt(this.#heardOf(model.flow)?.parts ?? []);
      if (model.alone.size > 0) this.#hush(model);
      void this.#screens.get(model)?.follow();
    }
    clearTimeout(this.#swap);
    this.#round++;
    const rest = this.#changed + SOUND_WAIT - performance.now();
    if (rest > 0) this.#swap = setTimeout(() => void this.#rebuild(true), rest);
    else void this.#rebuild(true);
    void this.#rebuild(false);
  }

  /** Builds the flows that are shown and do not sound: their knobs are seen before they play. */
  rebuild(): Promise<void> {
    return this.#rebuild(false);
  }

  /**
   * Builds the flows that sound, or the others. One after another, so that a change of the text waits in the
   * compiler for one of them and not for all: the check after it begins this anew.
   */
  async #rebuild(sounding: boolean): Promise<void> {
    const round = this.#round;
    const models = this.#shown().filter((m) => m.wanted === sounding);
    for (const model of models) {
      if (round !== this.#round) return;
      await model.rebuild();
    }
  }

  // ---- the numbers of the code ----

  /**
   * The number at a place of a file, to be turned while the flows sound (KT-29). At the first turn, each flow that
   * sounds and has the number in it goes on as a build with an input in its place; the turns after it need no build.
   */
  async number(path: string, at: number): Promise<Turning | undefined> {
    const whole = () => this.#project?.file(path)?.text === this.check.files[path];
    if (!whole()) await this.#checker.now();
    const found = whole() ? numberAt(this.check.shapes, this.check.files, path, at) : undefined;
    if (!found) return undefined;
    const { knob, kind, flow } = found;
    let { value } = found;
    let held: Held | undefined;
    const known = this.#held;
    // The hand is back at the one of before: it is an input already.
    if (known && known.file === path && known.from === found.from && known.to === found.to) held = known;
    const own = () => this.#shown().find((m) => m.flow === flow);
    const live = this;
    return {
      from: found.from, to: found.to, knob,
      get value() { return value; },
      get text() { return inRange(knob, value); },
      get late() {
        const heard = live.#shown().filter((m) => m.sounding);
        if (heard.length === 0 || kind === 'default' || kind === 'part' && own()?.sounding) return undefined;
        if (kind === 'other') return true;
        return held !== undefined && heard.some((m) => held!.refused.has(m.flow)) || undefined;
      },
      turn: (to) => {
        // What is heard is what will be written.
        value = Number(inRange(knob, fit(knob, to)));
        const model = own();
        if (kind === 'default') {
          const input = model?.knobs.find((k) => k.path === knob.path);
          if (input && !model!.lined(input)) model!.turn(input, value);
          return;
        }
        const part = kind === 'part' ? model?.part(knob.id) : undefined;
        // What has a line is heard from the line, and the number of the code waits.
        if (part && !model!.lined(part)) model!.turn(part, value);
        if (kind === 'other') return;
        if (!held) {
          held = { id: `.in_hand${this.#hands++}`, file: path, from: found.from, to: found.to, knob, value, refused: new Set() };
          this.#held = held;
          void this.#rebuild(true);
        }
        held.value = value;
        for (const m of this.#shown()) m.turnHeld(held);
      },
      write: async (from, put) => {
        const text = inRange(knob, value);
        if (held) Object.assign(held, { from, to: from + text.length });
        this.#writing = held !== undefined && this.#held === held;
        try {
          put(text);
        } finally {
          this.#writing = false;
        }
        await this.hear();
        if (kind !== 'default') return;
        await own()?.rebuild();
        if (own()) this.keepKnobs(own()!);
      },
    };
  }

  // ---- the knobs that are kept ----

  /** Why their file cannot be read. While it is so, it is not written either. */
  get knobTrouble(): string | undefined {
    return this.#knobs?.trouble;
  }

  /** Into the file of the knobs, which is written with the others at a save. */
  keepKnobs(model: FlowWindow): void {
    this.#knobs?.write(model.flow, model.turned, (flow) => this.has(flow));
  }

  /** The value of a knob becomes the `default` in the code, which `write` puts into the file. Returns why it cannot be. */
  async asDefault(model: FlowWindow, knob: Knob, write: (text: string) => void): Promise<string | undefined> {
    const { file } = flowAt(model.flow);
    const whole = () => this.#project?.file(file)?.text === this.check.files[file];
    if (!whole()) await this.#checker.now();
    const shape = this.check.shapes.find((s) => s.path === model.flow);
    if (!shape || !whole()) return undefined;
    const made = withDefault(shape, knob, this.check.files, model.value(knob));
    if (!made) return `${knob.path} の default は、値がそのまま書かれていないので、コードで直してください`;
    model.turn(knob, made.value);
    write(made.text);
    await this.hear();
    await model.rebuild();
    this.keepKnobs(model);
    return undefined;
  }
}
