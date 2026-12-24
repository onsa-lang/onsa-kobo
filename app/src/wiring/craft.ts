// What a hand asks for in the timeline or in the mixer, as code that Kobo writes (KT-44): an input for notes, a grid, a
// column, a part that sounds. After each step the compiler says anew what is where, for the next one is of that text.
// Whether the result is a program is for the compiler to say too.
import { namesOf } from '../compiler/names.ts';
import type { FlowShape, PortShape, Tree } from '../compiler/protocol.ts';
import { flowAt } from '../compiler/protocol.ts';
import { MIDI_MESSAGE } from '../audio/table.ts';
import { diagramOf, idsOf } from './diagram.ts';
import type { Step } from './edit.ts';
import { Trouble, edit } from './edit.ts';
import { childrenIn, isIn } from './family.ts';
import { Page, fresh, readsOf, withUses } from './gather.ts';
import { attributeOf } from './knobs.ts';
import { columnsOf } from './mixer.ts';
import { hushedCode, intoOutput, outletsOf, soundOf } from './outlet.ts';
import type { Starter } from './starters.ts';
import { starterText } from './starters.ts';

export type Craft =
  /** An input that takes the notes of a hand. */
  | { do: 'notes' }
  /** A table with a flow that reads it at the beat: pulses, or keys. */
  | { do: 'grid'; kind: 'steps' | 'melody' }
  /** What an input or a box puts out goes into a flow that sounds, and that goes out. `null`: a small one is written for it. */
  | { do: 'source'; from: string; into: string | null }
  /** The sound goes through a part with a fader. */
  | { do: 'column'; box: string }
  /** A part gets an input that silences it. */
  | { do: 'mute'; flow: string }
  /** The number is one of decibels. */
  | { do: 'unit'; flow: string; input: string };

export interface Crafted {
  /** The files that are others now, or new. */
  files: Tree;
  /** What there is now that was not there: a box, or an input. */
  made: string;
}

/** What the compiler makes of these files. */
export type Look = (files: Tree) => Promise<readonly FlowShape[]>;

class Bench {
  files: Tree;
  shapes: readonly FlowShape[];
  #before: Tree;
  #look: Look;
  #flow: string;

  constructor(flow: string, files: Tree, shapes: readonly FlowShape[], look: Look) {
    [this.#flow, this.files, this.#before, this.shapes, this.#look] = [flow, files, files, shapes, look];
  }

  get shape(): FlowShape { return this.of(this.#flow); }

  of(path: string): FlowShape {
    const shape = this.shapes.find((s) => s.path === path);
    if (!shape?.read) throw new Trouble(`${flowAt(path).name} を読めません。先に、コードの誤りを直してください`);
    return shape;
  }

  async put(files: Tree): Promise<void> {
    this.files = { ...this.files, ...files };
    this.shapes = await this.#look(this.files);
  }

  async step(shape: FlowShape, step: Step): Promise<string> {
    const { text, others, box, open } = edit(shape, this.files, step, this.shapes);
    if (open) throw new Trouble(`${open.join('、')} がこの flow を呼んでいて、入力が増えると、そちらも直すことになります。${open[0]} の側に作ってください`);
    await this.put({ [shape.file]: text, ...others });
    return box ?? '';
  }

  /**
   * A part of Kobo's own, in a new file. One that is there and was not changed is taken again: a file stays when the
   * step that made it is taken back. `once`: it is a part that each place has its own of.
   */
  async start(kind: Starter, once = false): Promise<FlowShape> {
    const called = (flow: string) => this.shapes.some((s) => [...s.lets.map((l) => l.value), ...(s.output ? [s.output] : [])].some((v) => v.kind === 'flow' && v.flow === flow));
    const free = (n: string) => this.files[`${n}.onsa`] === starterText(kind, n) && !(once && called(`${n}.${n}`));
    const name = fresh(kind, (n) => this.files[`${n}.onsa`] !== undefined && !free(n));
    if (free(name)) return this.of(`${name}.${name}`);
    await this.put({ [`${name}.onsa`]: starterText(kind, name) });
    return this.of(`${name}.${name}`);
  }

  get changed(): Tree {
    return Object.fromEntries(Object.entries(this.files).filter(([path, text]) => this.#before[path] !== text));
  }
}

export async function craft(flow: string, what: Craft, files: Tree, shapes: readonly FlowShape[], look: Look, ready: Tree): Promise<Crafted> {
  const bench = new Bench(flow, files, shapes, look);
  const made = await make(bench, what, ready);
  return { files: bench.changed, made };
}

async function make(bench: Bench, what: Craft, ready: Tree): Promise<string> {
  switch (what.do) {
    case 'notes': return bench.step(bench.shape, { do: 'input', kind: 'notes' });
    case 'grid': return grid(bench, what.kind, ready);
    case 'source': return source(bench, what.from, what.into);
    case 'column': return column(bench, what.box);
    case 'mute': {
      const on = await bench.step(bench.of(what.flow), { do: 'input', kind: 'on' });
      const part = bench.of(what.flow);
      const name = fresh('heard', (n) => new RegExp(`\\b${n}\\b`).test(bench.files[part.file]!));
      await bench.put({ [part.file]: withUses(hushedCode(part, bench.files, on, name), [{ module: 'std.dsp', name: 'smooth' }]) });
      return on;
    }
    case 'unit':
      await bench.step(bench.of(what.flow), { do: 'knob', input: what.input, keys: { unit: 'dB' } });
      return what.input;
  }
}

const has = (fields: readonly [string, string][] | undefined, name: string, ty: string) => fields?.some(([n, t]) => n === name && t === ty) === true;
const isHead = (fields: readonly [string, string][] | undefined) => has(fields, 'beat', 'F64') && has(fields, 'playing', 'Bool');

async function grid(bench: Bench, kind: 'steps' | 'melody', ready: Tree): Promise<string> {
  const head = () => idsOf(bench.shape).find((id, i) => id !== undefined && !id.startsWith('_') && isHead(bench.shape.lets[i]!.fields));
  let now = head();
  if (now === undefined) {
    const reader = () => bench.shapes.find((s) => isHead(s.out.fields) && s.out.clock === 'sample' && s.path !== bench.shape.path && isOpen(s, bench.shape, bench.files));
    if (!reader()) {
      const text = ready['time.onsa'];
      if (text === undefined || bench.files['time.onsa'] !== undefined) throw new Trouble('拍を読む部品がありません。「曲の見本」の time.onsa を足してから、もう一度してください');
      await bench.put({ 'time.onsa': text });
    }
    now = await bench.step(bench.shape, { do: 'add', what: reader()!, as: { name: 'now' } });
  }
  const part = await bench.start(kind, true);
  return bench.step(bench.shape, { do: 'add', what: part, as: { given: { beat: `${now}.beat`, playing: `${now}.playing` } } });
}

async function source(bench: Bench, from: string, into: string | null): Promise<string> {
  const giver = giverOf(bench.shape, from);
  if (!giver) throw new Trouble(`${from} がありません`);
  const target = into === null ? await bench.start(giver.ty === MIDI_MESSAGE ? 'tone' : 'hit') : bench.of(into);
  const input = target.inputs.find((i) => i.ty === giver.ty && i.clock === giver.clock);
  if (!input) throw new Trouble(`${target.name} には、${from} を受ける入力がありません`);
  const box = await bench.step(bench.shape, { do: 'add', what: target, as: { given: { [input.name]: from }, ...above(bench.shape, bench.files) } });
  await bench.put({ [bench.shape.file]: intoOutput(bench.shape, bench.files, box) });
  return box;
}

async function column(bench: Bench, box: string): Promise<string> {
  const { shape } = bench;
  const strip = stripFor(shape, bench.shapes, bench.files) ?? await bench.start('strip');
  const name = `${box.replace(/_*\d+$/, '') || box}_ch`;
  const own = await bench.step(bench.shape, { do: 'add', what: strip, as: { name, given: { [soundIn(strip)!]: box }, ...above(shape, bench.files) } });
  await bench.put({ [shape.file]: intoOutput(bench.shape, bench.files, own, box) });
  return own;
}

/** Before the `let` that has the sum in it. */
function above(shape: FlowShape, files: Tree): { above?: number } {
  const { index } = outletsOf(new Page(shape, files));
  return index === undefined ? {} : { above: index };
}

function giverOf(shape: FlowShape, name: string): Omit<PortShape, 'name'> | undefined {
  return shape.inputs.find((i) => i.name === name) ?? shape.lets.find((l) => l.names.length === 1 && l.names[0] === name);
}

/** Whether a flow can be called from the file of another one, and is not around it. */
function isOpen(flow: FlowShape, from: FlowShape, files: Tree): boolean {
  return flow.file === from.file || namesOf(files[flow.file] ?? '').items.some((i) => i.name === flow.name && i.visible === 'pub');
}

/** The one input that takes a sound. */
function soundIn(flow: FlowShape): string | undefined {
  const [first, ...more] = flow.inputs.filter((i) => i.clock !== 'param' && i.clock !== 'init');
  return first && more.length === 0 && first.ty === 'F32' && first.clock === 'sample' ? first.name : undefined;
}

/** A part of the project that can be a column of this flow: one sound goes in, a number in decibels, and what goes out fits. */
export function stripFor(shape: FlowShape, shapes: readonly FlowShape[], files: Tree): FlowShape | undefined {
  const out = soundOf(shape.out);
  if (!out) return undefined;
  const children = childrenIn(shapes);
  const fit = shapes.filter((s) => {
    const own = soundOf(s.out);
    return own && (own.length === 0 || out.length > 0 && out.every((f) => own.includes(f))) && soundIn(s) !== undefined && isOpen(s, shape, files) && !isIn(shape.path, s.path, children)
      && s.inputs.some((i, k) => i.clock === 'param' && i.ty !== 'Bool' && /^"dB/i.test(attributeOf(s, k, files)?.unit ?? ''));
  });
  const muted = (s: FlowShape) => s.inputs.some((i) => i.clock === 'param' && i.ty === 'Bool');
  const rank = (s: FlowShape) => (soundOf(s.out)!.length > 0 === out.length > 0 ? 0 : 2) + (muted(s) ? 0 : 1);
  return fit.sort((a, b) => rank(a) - rank(b))[0];
}

/** The flows that make a sound of what this input or box puts out. */
export function soundersFor(shape: FlowShape, from: string, shapes: readonly FlowShape[], files: Tree): FlowShape[] {
  const giver = giverOf(shape, from);
  const out = soundOf(shape.out);
  if (!giver || !out) return [];
  const children = childrenIn(shapes);
  return shapes.filter((s) => {
    const own = soundOf(s.out);
    const takes = s.inputs.filter((i) => i.ty === giver.ty && i.clock === giver.clock);
    return own && (own.length === 0 || out.length === 0 || out.every((f) => own.includes(f))) && takes.length > 0 && isOpen(s, shape, files) && !isIn(shape.path, s.path, children)
      // A sound that goes in is no source, and another event would come from nowhere.
      && s.inputs.every((i) => i === takes[0] || i.clock === 'param' || i.clock === 'sample' && i.ty === giver.ty);
  });
}

/** What makes notes or pulses that nobody hears: an input or a box by its name. */
export function looseIn(shape: FlowShape): string[] {
  const read = new Set([...shape.lets.filter((l) => l.names.length > 0).map((l) => l.value), ...(shape.output ? [shape.output] : [])].flatMap(readsOf).map((r) => r.name));
  const plays = ({ ty, clock }: Omit<PortShape, 'name'>) => ty === MIDI_MESSAGE && clock === 'event' || ty === 'Bool' && clock === 'sample';
  return [
    ...shape.inputs.filter((i) => plays(i) && i.clock === 'event').map((i) => i.name),
    ...shape.lets.flatMap((l) => (l.names.length === 1 && l.value.kind === 'flow' && plays(l) ? l.names : [])),
  ].filter((name) => !read.has(name));
}

/** The boxes and the inputs that make a sound and have no fader yet, those that go straight out first. */
export function freeSounds(shape: FlowShape, shapes: readonly FlowShape[], files: Tree): string[] {
  const { boxes, wires } = diagramOf(shape, files[shape.file] ?? '');
  const columns = columnsOf(shape, shapes, files);
  const faders = new Set(columns.filter((c) => c.level !== undefined).map((c) => c.id));
  // Also what only gets to a fader through a sum.
  const covered = new Set<string>();
  const cover = (id: string) => {
    for (const w of wires) {
      if (w.to !== id || covered.has(w.from) || w.back) continue;
      covered.add(w.from);
      if (boxes.find((b) => b.id === w.from)?.kind === 'expr') cover(w.from);
    }
  };
  for (const id of faders) cover(id);
  const straight = columns.map((c) => c.id);
  const mono = [...shape.inputs.map((i) => ({ ...i, id: i.name })), ...shape.lets.flatMap((l) => (l.names.length === 1 ? [{ ...l, id: l.names[0]! }] : []))]
    .filter((p) => p.ty === 'F32' && p.clock === 'sample' && !faders.has(p.id) && !covered.has(p.id)).map((p) => p.id);
  return mono.sort((a, b) => Number(straight.includes(b)) - Number(straight.includes(a)));
}
