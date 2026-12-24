// What the rules in the code of a flow will play (KT-40), and the ways between them and the notes of a hand. It knows
// no screen (KD-23).
import type { Ahead } from '../audio/ahead.ts';
import { lookAhead } from '../audio/ahead.ts';
import type { Note } from '../audio/notes.ts';
import { readTable } from '../audio/table.ts';
import { SONG } from '../host/paths.ts';
import type { CompilerClient } from '../compiler/client.ts';
import type { FlowShape, Tree } from '../compiler/protocol.ts';
import { shapesOf } from '../compiler/shapes.ts';
import { Trouble } from '../wiring/edit.ts';
import { withKnobs } from '../wiring/knobs.ts';
import { aheadOf, ruleBoxes, toCode, toInput } from '../wiring/turn.ts';
import type { Composer } from './composer.ts';
import type { FlowWindow } from './flow-window.ts';
import { sameTree } from './flow-window.ts';
import type { Desk, Written } from './pen.ts';
import { rewrite } from './pen.ts';

export interface Pages extends Desk {
  compiler: Pick<CompilerClient, 'request'>;
  tempo(): { tempo: number; meter: readonly [number, number] };
}

export class Foresight {
  #model: FlowWindow;
  #composer: Composer;
  #pages: Pages;
  #known = new Map<string, Ahead>();
  #heard = new Set<() => void>();
  #seen: { files: Tree; form: string } | undefined;
  #round = 0;

  constructor(model: FlowWindow, composer: Composer, pages: Pages) {
    this.#model = model;
    this.#composer = composer;
    this.#pages = pages;
  }

  listen(heard: () => void): () => void {
    this.#heard.add(heard);
    return () => this.#heard.delete(heard);
  }

  get #shape(): FlowShape | undefined {
    const shape = this.#pages.check().shapes.find((s) => s.path === this.#model.flow);
    return shape?.read ? shape : undefined;
  }

  /** The boxes that play by a rule. */
  rules(): string[] {
    const shape = this.#shape;
    return shape ? ruleBoxes(shape) : [];
  }

  /** What a box will play, as far as it is known yet. While it is computed anew, what was known stays. */
  notes(box: string): readonly Note[] {
    return this.#known.get(box)?.notes ?? [];
  }

  /** From the head of the song to here. Nothing is computed when nothing is another since the last time. */
  look(beats: number): void {
    const { files, diagnostics, failure } = this.#pages.check();
    const shape = this.#shape;
    const rules = this.rules();
    if (!shape || rules.length === 0 || diagnostics.length > 0 || failure !== undefined) return;
    const { score, lines, values } = this.#model.standing;
    const time = this.#pages.tempo();
    const form = JSON.stringify([rules, beats, [...score], [...lines], values, time]);
    if (this.#seen && this.#seen.form === form && sameTree(this.#seen.files, files)) return;
    this.#seen = { files, form };
    void this.#all(shape, files, rules, beats, time, ++this.#round);
  }

  async #all(shape: FlowShape, files: Tree, rules: readonly string[], beats: number, time: ReturnType<Pages['tempo']>, round: number): Promise<void> {
    for (const box of [...this.#known.keys()]) if (!rules.includes(box)) this.#known.delete(box);
    for (const box of rules) {
      try {
        const known = await this.#ahead(shape, files, box, beats, time, () => round === this.#round);
        if (!known) return;
        this.#known.set(box, known);
      } catch {
        // What cannot be played by itself is not seen ahead, and all else goes on.
        if (round !== this.#round) return;
        this.#known.delete(box);
      }
      for (const heard of [...this.#heard]) heard();
    }
  }

  async #ahead(shape: FlowShape, files: Tree, box: string, beats: number, time: ReturnType<Pages['tempo']>, goesOn: () => boolean): Promise<Ahead | undefined> {
    const { compiler } = this.#pages;
    const made = aheadOf(shape, files, box);
    const { flows } = await compiler.request({ cmd: 'check', files: made.files, flows: true });
    if (!goesOn() || !flows) return undefined;
    const shapes = shapesOf(flows, made.files);
    const own = shapes.find((s) => s.path === made.flow);
    if (!own) return undefined;
    // The numbers of its boxes are inputs, as in what is heard: a line may move them.
    const { files: heard, parts } = withKnobs(own, shapes, made.files);
    const answer = await compiler.request({ cmd: 'audition', files: heard, flow: made.flow });
    const [wasm] = Object.values(answer.files ?? {});
    if (!wasm) throw new Error(answer.error ?? answer.diagnostics?.[0]?.message);
    const module = await WebAssembly.compile(wasm as Uint8Array<ArrayBuffer>);
    const table = readTable(module).flows[0]!;
    const ids = new Map(parts.map((p) => [p.built, p.id]));
    for (const { param } of table.params?.fields ?? []) if (param) param.id = ids.get(param.id) ?? param.id;
    const { score, lines, values } = this.#model.standing;
    const steps = lookAhead({ module, table, values: [...values], signals: [], score: [...score], lines: [...lines], hands: [] }, time, beats);
    for (;;) {
      const { done, value } = steps.next();
      if (done) return value;
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (!goesOn()) return undefined;
    }
  }

  /** The rule goes out of the code, and what it plays up to here are notes of a hand. */
  toNotes(box: string, beats: number): Promise<void> {
    return this.#turn('ノートに写せません', async (shape, files, shapes) => {
      const known = await this.#ahead(shape, files, box, beats, this.#pages.tempo(), () => true);
      if (!known || known.notes.length === 0) throw new Trouble(`${box} は、この間に一音も出しません`);
      const others = { [SONG]: this.#composer.textWith({ ...this.#composer.notes, [box]: known.notes }) };
      return { files: { [shape.file]: toInput(shape, files, box, shapes) }, along: others, ...(known.others > 0 && { told: `ノートでない物（ペダルなど）が ${known.others} 個あり、写していません` }) };
    });
  }

  /** The notes of an input become a part in a file of its own, and the input goes. */
  toCode(input: string): Promise<void> {
    return this.#turn('コードにできません', async (shape, files, shapes) => {
      const made = toCode(shape, files, input, this.#composer.of(input), shapes);
      const { [input]: _, ...notes } = this.#composer.notes;
      return { files: { [shape.file]: made.text, [made.file]: made.clip }, along: { [SONG]: this.#composer.textWith(notes) } };
    });
  }

  async #turn(what: string, make: (shape: FlowShape, files: Tree, shapes: readonly FlowShape[]) => Promise<Written>): Promise<void> {
    await rewrite(this.#pages, this.#model.flow, what, make);
  }
}
