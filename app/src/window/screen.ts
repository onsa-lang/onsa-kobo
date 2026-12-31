// Runs the screen of a flow that is a flow itself (KD-23): one sample of it is one frame. It gets the hand, the knobs
// as they stand and the sound, and gives a picture. It turns no knob: it says the values that it would have, and they
// are turned here, as by any other hand. What draws the picture is told only numbers (docs/design/screen.md).
import type { CompilerClient } from '../compiler/client.ts';
import type { FlowShape, Plan, Tree } from '../compiler/protocol.ts';
import { FlowRunner, HOST_REST, RunnerPanic } from '../audio/runner.ts';
import { moveState } from '../audio/state.ts';
import type { FlowTable, Knob } from '../audio/table.ts';
import { readTable } from '../audio/table.ts';
import { panicOf } from '../audio/voice.ts';
import type { NearScreen } from '../wiring/screen.ts';
import { edgeOf, nearScreens, outOf, pathOf, screenOf } from '../wiring/screen.ts';
import type { FlowWindow } from './flow-window.ts';
import { sameTree } from './flow-window.ts';

/** Frames in a second, whatever the screen has: a time in the code is then a time, and a fast screen loses none. */
const RATE = 120;
/** After a longer rest the time in between is left out. */
const MOST = 8;
/** Samples of the sound that the wave shows. */
const SPAN = 1024;

export type Touch = 'move' | 'down' | 'up';

export interface Eye {
  /** There is another screen, or none, or a trouble. */
  changed(): void;
  /** It turned knobs. */
  turned(): void;
  /** The hand is off the knobs that it turned. */
  kept(): void;
}

interface Built {
  wasm: Uint8Array;
  plan: Plan | undefined;
  runner: FlowRunner;
  table: FlowTable;
  /** By the number that a picture says a knob with. */
  rows: Row[];
  /** Where each output begins. */
  outs: Outs;
}

type Outs = Map<string, { at: number; count: number }>;

/** One value of `Params`: an input of the sound, or what is in one. */
interface Row {
  /** `eq.0.freq` */
  path: string;
  ty: string;
  offset: number;
  /** The channel of the output that turns it. */
  out?: number;
}

function rowsOf(table: FlowTable, fields: readonly string[], outs: Outs): Row[] {
  const seen = new Map<string, number>();
  return (table.params?.fields ?? []).map(({ name, ty, offset }) => {
    const path = pathOf(name, fields);
    const out = outOf(path);
    // Those of an array come one after another, as in the field.
    const place = seen.get(out) ?? 0;
    seen.set(out, place + 1);
    const own = outs.get(out);
    return { path, ty, offset, ...(own && place < own.count && { out: own.at + place }) };
  });
}

export class Screen {
  #model: FlowWindow;
  #compiler: Pick<CompilerClient, 'request'>;
  #source: () => { shapes: readonly FlowShape[]; files: Tree } | undefined;
  #eye: Eye | undefined;
  #built: Built | undefined;
  #from: Tree | undefined;
  #building = false;
  #touches: number[] = [];
  #down = false;
  #turned = new Set<Knob>();
  /** Frames that are due. */
  #owed = 0;
  #last = NaN;
  #cell = new Float32Array(1);
  #picture = new Float32Array(0);
  /** What the build was told last, by the number of the row. */
  #told: number[] = [];
  problem: string | undefined;
  /** What is no screen, or turns nothing, and why. */
  near: readonly NearScreen[] = [];
  /** The first one is being built. */
  coming = false;

  /** `source`: the program as it was checked last. `undefined`: it has errors, and what is shown stays. */
  constructor(model: FlowWindow, compiler: Pick<CompilerClient, 'request'>, source: () => { shapes: readonly FlowShape[]; files: Tree } | undefined) {
    this.#model = model;
    this.#compiler = compiler;
    this.#source = source;
  }

  /** Whether there is anything to show. */
  get there(): boolean { return this.#built !== undefined; }

  /** The knob at this place among the inputs `at param` of the sound, as its code has them. A struct and an array count as all that is in them. */
  knob(at: number): Knob | undefined {
    const path = this.#built?.rows[at]?.path;
    return this.#model.knobs.find((k) => k.path === path);
  }

  /** Whether a hand on it can turn this knob. */
  turns(knob: Knob): boolean {
    return this.#built?.rows.some((row) => row.path === knob.path && row.out !== undefined) ?? false;
  }

  /** It is built only while someone looks. */
  open(eye: Eye): void {
    this.#eye = eye;
    void this.follow();
  }

  /** The hand is off, too. */
  close(): void {
    if (this.#down) {
      this.touch('up', 0, 0);
      this.#tick(this.#touches.splice(0));
    }
    this.#eye = undefined;
  }

  /** The code was checked anew. */
  async follow(): Promise<void> {
    if (this.#building || !this.#eye) return;
    this.#building = true;
    try {
      for (;;) {
        const now = this.#source();
        if (!now || this.#from && sameTree(this.#from, now.files)) return;
        this.#from = now.files;
        this.near = nearScreens(this.#model.flow, now.shapes, now.files);
        this.coming = !this.there && screenOf(this.#model.flow, now.shapes) !== undefined;
        if (this.coming) this.#eye.changed();
        await this.#build(now);
        this.coming = false;
        this.#eye?.changed();
      }
    } finally {
      this.#building = false;
    }
  }

  async #build({ shapes, files }: { shapes: readonly FlowShape[]; files: Tree }): Promise<void> {
    const face = screenOf(this.#model.flow, shapes);
    this.problem = undefined;
    if (!face) return void (this.#built = undefined);
    const edge = edgeOf(face, this.#model.flow, files);
    if (typeof edge === 'string') return void (this.problem = `画面の flow を使えません: ${edge}`);
    const answer = await this.#compiler.request({ cmd: 'audition', files: edge.files, flow: edge.flow });
    const [wasm] = Object.values(answer.files ?? {});
    if (!wasm) return void (this.problem = `画面の flow を使えません: ${answer.diagnostics?.[0]?.message ?? answer.error ?? `終了コード ${answer.exit}`}`);
    const old = this.#built;
    if (old && old.wasm.length === wasm.length && old.wasm.every((v, i) => v === wasm[i])) {
      Object.assign(old, { plan: answer.plan, rows: rowsOf(old.table, edge.fields, old.outs) });
      return;
    }
    try {
      const module = await WebAssembly.compile(wasm);
      const table = readTable(module).flows[0]!;
      const runner = new FlowRunner(module, table, RATE, 1);
      // What is in the hand stays there.
      const map = old?.plan && answer.plan && (await this.#compiler.request({ cmd: 'map', old: old.plan, new: answer.plan })).map;
      if (map) moveState({ ...old.runner.place, id: old.plan!.id }, { ...runner.place, id: answer.plan!.id }, map);
      let at = 0;
      const outs: Outs = new Map((table.output?.signals ?? []).map(({ name, channels: count = 1 }) => [name, { at: (at += count) - count, count }]));
      this.#built = { wasm, plan: answer.plan, runner, table, rows: rowsOf(table, edge.fields, outs), outs };
      this.#told = [];
    } catch (e) {
      this.#fall(e instanceof RunnerPanic ? e : undefined, e);
    }
  }

  #fall(panic: RunnerPanic | undefined, e?: unknown): void {
    this.#built = undefined;
    const { message, file, line } = panic ? panicOf(panic.raw) : { message: String(e), file: '', line: 0 };
    this.problem = `画面の flow が止まりました: ${message}${file && `（${file}:${line}）`}`;
  }

  /** The hand, in the points of the picture. One number for each move, as `hand.after` of examples/face reads it. */
  touch(kind: Touch, x: number, y: number): void {
    const quarter = (v: number) => Math.min(32767, Math.max(0, Math.round(v * 4)));
    this.#down = kind === 'down' || kind === 'move' && this.#down;
    this.#touches.push(((['move', 'down', 'up'].indexOf(kind) << 30) | (quarter(x) << 15) | quarter(y)) >>> 0);
  }

  /** Goes on to this time, in seconds, and gives the picture of then. The next one is written over it. */
  frame(now: number): Float32Array | undefined {
    if (!this.#built || !this.#model.table) return undefined;
    this.#owed = Math.min(MOST, this.#owed + (Number.isNaN(this.#last) ? 1 : (now - this.#last) * RATE));
    this.#last = now;
    // The hand is not to wait for a frame that is due only later.
    const due = Math.max(Math.floor(this.#owed), this.#touches.length > 0 ? 1 : 0);
    this.#owed = Math.max(0, this.#owed - due);
    for (let i = 0; i < due; i++) if (!this.#tick(this.#touches.splice(0))) return undefined;
    const { at, count } = this.#built.outs.get('picture')!;
    if (this.#picture.length !== count) this.#picture = new Float32Array(count);
    this.#built.runner.readAcross(at, this.#picture);
    return this.#picture;
  }

  #tick(touches: number[]): boolean {
    const built = this.#built;
    if (!built) return false;
    const { runner, rows } = built;
    const own = this.#model.table?.params?.fields;
    const knobs = new Map(this.#model.knobs.map((k) => [k.path, k]));
    const given = rows.map(({ path, ty, offset, out }, i) => {
      const knob = knobs.get(path);
      const host = knob ? undefined : own?.find((f) => f.name === path)?.host;
      const value = knob ? this.#model.value(knob) : host === 'beat' ? this.#model.place() : HOST_REST[host ?? ''] ?? 0;
      if (this.#told[i] !== value) runner.set(ty, offset, this.#told[i] = value);
      return { out, knob, value: Math.fround(value) };
    });
    const wave = runner.inputs.length;
    if (wave > 0) {
      const seen = this.#model.scopes[0]?.trace(wave, SPAN);
      for (let i = 0; i < wave; i++) {
        // Of the samples that it stands for, the one that is farthest out.
        const [low, high] = [seen?.low[i] ?? 0, seen?.high[i] ?? 0];
        this.#cell[0] = -low > high ? low : high;
        runner.writeInput(i, this.#cell, 1);
      }
    }
    for (const value of touches) runner.send({ input: 0, value });
    if (!runner.process(1)) {
      this.#fall(new RunnerPanic(runner.panic()));
      this.#eye?.changed();
      return false;
    }
    let turned = false;
    for (const { out, knob, value } of given) {
      const next = out === undefined ? undefined : this.#read(out);
      if (!knob || next === undefined || !Number.isFinite(next) || next === value) continue;
      this.#model.turn(knob, next);
      this.#turned.add(knob);
      turned = true;
    }
    if (turned) this.#eye?.turned();
    if (!this.#down && this.#turned.size > 0) {
      const kept = [...this.#turned].filter((knob) => !this.#model.letGo(knob));
      this.#turned.clear();
      if (kept.length > 0) this.#eye?.kept();
    }
    return true;
  }

  #read(channel: number): number {
    this.#built!.runner.readAcross(channel, this.#cell);
    return this.#cell[0]!;
  }
}
