// What a hand can have written for it, and what it is told, in the timeline and the mixer of one flow (KT-44, KT-46).
// It knows no screen (KD-23).
import type { CompilerClient } from '../compiler/client.ts';
import type { FlowShape, Tree } from '../compiler/protocol.ts';
import { shapesOf } from '../compiler/shapes.ts';
import type { Craft } from '../wiring/craft.ts';
import { craft, freeSounds, looseIn, soundersFor } from '../wiring/craft.ts';
import { Trouble } from '../wiring/edit.ts';
import { idsOf } from '../wiring/diagram.ts';
import type { Column } from '../wiring/mixer.ts';
import type { Hint } from '../wiring/near.ts';
import { hintOf, otherEvents } from '../wiring/near.ts';
import type { OddTable } from '../wiring/tables.ts';
import { nameOfTable, oddTablesOf } from '../wiring/tables.ts';
import type { Desk } from './pen.ts';
import { rewrite } from './pen.ts';

export interface Tools extends Desk {
  compiler: Pick<CompilerClient, 'request'>;
  /** The files of the example of a song, which a project can take over. */
  ready(): Tree;
  hear(): Promise<void>;
  /** The tables that a hand has put out of sight, as `seq.ROOTS`. */
  unseen: { all(): readonly string[]; set(all: readonly string[]): void };
}

export class Workshop {
  #flow: () => string;
  #tools: Tools;
  /** What is on its way into the code, and those that wait for it. */
  #asked: { form: string; done: Promise<string | undefined> }[] = [];
  /** The faces ask with every drawing, and the answers are others only after a check. */
  #known = new Map<string, unknown>();
  #of: readonly FlowShape[] | undefined;

  constructor(flow: () => string, tools: Tools) {
    this.#flow = flow;
    this.#tools = tools;
  }

  #once<T>(key: string, make: () => T): T {
    const { shapes } = this.#tools.check();
    if (this.#of !== shapes) this.#known.clear();
    this.#of = shapes;
    if (!this.#known.has(key)) this.#known.set(key, make());
    return this.#known.get(key) as T;
  }

  get #shape(): FlowShape | undefined {
    const shape = this.#tools.check().shapes.find((s) => s.path === this.#flow());
    return shape?.read ? shape : undefined;
  }

  /** Writes it into the code. The name of what there is now, or `undefined` when nothing was written. */
  make(what: Craft): Promise<string | undefined> {
    const form = JSON.stringify(what);
    const last = this.#asked.at(-1);
    // A second press before the first one is seen means the same.
    if (last?.form === form) return last.done;
    const done = (last?.done ?? Promise.resolve()).catch(() => {}).then(() => this.#write(what));
    const asked = { form, done };
    this.#asked.push(asked);
    const over = () => { this.#asked = this.#asked.filter((a) => a !== asked); };
    void done.then(over, over);
    return done;
  }

  async #write(what: Craft): Promise<string | undefined> {
    let made: string | undefined;
    const { compiler, ready, hear } = this.#tools;
    const look = async (files: Tree) => {
      const { flows, error, exit } = await compiler.request({ cmd: 'check', files, flows: true });
      if (!flows) throw new Trouble(error ?? `終了コード ${exit}`);
      return shapesOf(flows, files);
    };
    const done = await rewrite(this.#tools, this.#flow(), WHAT[what.do], async (_, files, shapes) => {
      const { made: name, files: written } = await craft(this.#flow(), what, files, shapes, look, ready());
      made = name;
      return { files: written };
    });
    if (!done) return undefined;
    // What waits needs the text, and not the sound.
    void hear();
    await this.#tools.recheck();
    return made;
  }

  /** The flows that could play what this input or box puts out, when nobody hears it yet. */
  sounders(name: string | undefined): FlowShape[] | undefined {
    return this.#once(`sounders ${name}`, () => {
      const shape = this.#shape;
      if (!shape || name === undefined || !looseIn(shape).includes(name)) return undefined;
      const { shapes, files } = this.#tools.check();
      return soundersFor(shape, name, shapes, files);
    });
  }

  /** The box of this flow that calls another one. */
  boxOf(flow: string): string | undefined {
    const shape = this.#shape;
    const at = shape?.lets.findIndex((l) => l.value.kind === 'flow' && l.value.flow === flow) ?? -1;
    return at < 0 ? undefined : idsOf(shape!)[at];
  }

  /** What could get a column. */
  sounds(): string[] {
    return this.#once('sounds', () => {
      const { shapes, files } = this.#tools.check();
      const shape = this.#shape;
      return shape ? freeSounds(shape, shapes, files) : [];
    });
  }

  hint(column: Column): Hint | undefined {
    return this.#once(`hint ${column.id}`, () => {
      const { shapes, files } = this.#tools.check();
      const shape = this.#shape;
      return shape && hintOf(column, shape, shapes, files);
    });
  }

  /** What is nearly in the timeline. */
  others(): { events: { name: string; text: string }[]; tables: OddTable[] } {
    return this.#once('others', () => {
      const { shapes, files } = this.#tools.check();
      const shape = this.#shape;
      return shape ? { events: otherEvents(shape), tables: oddTablesOf(shape.path, shapes, files) } : { events: [], tables: [] };
    });
  }

  get unseen(): readonly string[] { return this.#tools.unseen.all(); }

  hide(table: { file: string; name: string }): void {
    const { unseen } = this.#tools;
    unseen.set([...new Set([...unseen.all(), nameOfTable(table)])].sort());
  }

  show(name: string): void {
    const { unseen } = this.#tools;
    unseen.set(unseen.all().filter((n) => n !== name));
  }
}

const WHAT: Record<Craft['do'], string> = {
  notes: 'ノートの入力を足せません', grid: '升目を足せません', source: '音源をつなげません',
  column: 'ミキサーの列を足せません', mute: 'on を足せません', unit: '単位を書けません',
};
