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
import type { Project } from '../project/project.ts';
import { KnobFile } from '../project/knob-file.ts';
import { withDefault, withKnobs } from '../wiring/knobs.ts';
import type { Source } from './flow-window.ts';
import { FlowWindow, sameTree } from './flow-window.ts';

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
  /** When the text was changed last. */
  #changed = 0;
  #swap: ReturnType<typeof setTimeout> | undefined;
  /** Counts the texts and their checks: what was begun for an older one is not gone on with. */
  #round = 0;

  constructor(compiler: Pick<CompilerClient, 'request'>, audio: Audio, eye: Eye) {
    this.#compiler = compiler;
    this.#audio = audio;
    this.#eye = eye;
    this.#checker = new Checker(compiler, () => this.#project?.tree() ?? {}, (result) => this.#checked(result));
  }

  /** Milliseconds from the last change to the check. */
  get wait(): number { return this.#checker.wait; }
  set wait(wait: number) { this.#checker.wait = wait; }

  /** Another project: nothing of the old one stays. Resolves after its first check. The page then calls `rebuild`. */
  async open(project: Project): Promise<void> {
    this.#round++;
    clearTimeout(this.#swap);
    this.#models.clear();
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
      made.recall(this.#knobs?.of(flow) ?? {});
    }
    return model;
  }

  /** The file of the flows has another name: they go on, with their knobs. */
  move(moved: (flow: string) => string): void {
    const models = [...this.#models.values()];
    this.#models.clear();
    for (const model of models) {
      model.flow = moved(model.flow);
      this.#models.set(model.flow, model);
    }
    this.#knobs?.move(moved);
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
    return shape && diagnostics.length === 0 && failure === undefined ? withKnobs(shape, shapes, files) : undefined;
  }

  #shown(): FlowWindow[] {
    return this.#eye.shown().map((flow) => this.model(flow));
  }

  // ---- the times ----

  #checked(result: CheckResult): void {
    const before = this.check;
    this.check = result;
    this.#eye.checked(before);
    // Any change of the package may change any window: its flow may use the part that was edited.
    if (result.diagnostics.length > 0 || result.failure) return;
    // A number that changed is heard at once: it needs no new build.
    for (const model of this.#shown()) model.adopt(this.#heardOf(model.flow)?.parts ?? []);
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
    if (!made) return `${knob.input} の default は数で書かれていないので、コードで直してください`;
    model.turn(knob, made.value);
    write(made.text);
    await this.hear();
    await model.rebuild();
    this.keepKnobs(model);
    return undefined;
  }
}
