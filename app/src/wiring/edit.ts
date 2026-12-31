// What a hand does in the diagram, as a change of the code (KD-11, KD-15). Only the words that have to change
// do: an argument, a name, whole lines of `let`. The rest of the file and its comments stay as they are.
// The compiler says where everything is; what is read here from the text itself is only what stands between
// two of its places.
import { nameAt, toRange } from '../compiler/places.ts';
import { namesOf } from '../compiler/names.ts';
import type { ArgShape, At, FlowShape, PortShape, ReadShape, Tree, ValueShape } from '../compiler/protocol.ts';
import { DELAY_INLETS, diagramOf, idsOf, outletOf } from './diagram.ts';
import type { Box } from './diagram.ts';
import { callersOf } from './family.ts';
import type { Knob } from '../audio/table.ts';
import type { Enum } from './kinds.ts';
import { firstOf, insideOf, keysOf, kindOf, kindsOf, literal, withWord } from './kinds.ts';
import { attributeOf, headOf, numberOf, wordOf, written } from './knobs.ts';

export interface End {
  box: string;
  /** Of its outlets or of its inlets. */
  port: number;
}

export type Step =
  | { do: 'connect'; from: End; to: End }
  | { do: 'cut'; from: End; to: End }
  /** Other words for what goes into an inlet. */
  | { do: 'write'; to: End; text: string }
  /** Another value of one of the knobs that the code gives to an inlet. */
  | { do: 'turn'; to: End; knob: Knob; value: number }
  /** The number of a part becomes a knob of the flow itself. `called` is the flow of the part. */
  | { do: 'expose'; to: End; called: FlowShape }
  | { do: 'add'; what: FlowShape | Delay | 'expr' | 'playhead'; as?: As }
  /** A new input of the flow itself. */
  | { do: 'input'; kind: InputKind }
  /** What the `@param` of an input says, by its keys. */
  | { do: 'knob'; input: string; keys: Partial<Record<KnobKey, string>> }
  | { do: 'remove'; box: string }
  | { do: 'rename'; box: string; name: string };

/** How a new box of a flow begins, when not with the numbers of its knobs alone. */
export interface As {
  name?: string;
  /** By the name of an input: the box or the input of this flow that goes in, or a field of it. */
  given?: Readonly<Record<string, string>>;
  /** It stands before the `let` with this number, and not after all. */
  above?: number;
}

export type InputKind = 'knob' | 'switch' | 'on' | 'sound' | 'keys' | 'notes' | 'trigger';
export type KnobKey = 'min' | 'max' | 'default' | 'unit';

export type Delay = 'prev' | 'delay' | 'vdelay';

export interface Done {
  text: string;
  /** The box that is new or has another name now. */
  box?: string;
  /** The other files, where the calls of the flow got what its new inputs ask for. */
  others?: Tree;
  /** The flows that call it and have to be mended in the code: nothing here knows which events they should give. */
  open?: string[];
}

/** One more at the end, `undefined` when it cannot be known what it is, or one less. `of`: it is a variant of this one, which each file names in its own way. */
type NewArgs = { add: string | undefined; of?: Enum } | { remove: number };

/** Why a step cannot be written into the code, for the user to read. */
export class Trouble extends Error {}

/**
 * The text of the file of `shape` after the step. `files` are those that the shapes were made from. In `shapes` are
 * the flows that may call this one.
 */
export function edit(shape: FlowShape, files: Tree, step: Step, shapes: readonly FlowShape[] = []): Done {
  const draft = new Draft(shape, files);
  const box = draft.take(step);
  const { args } = draft;
  const changes = new Map([[shape.file, draft.changes()]]);
  const callers = args ? callersOf(shape.path, shapes) : [];
  const open = args && 'add' in args && args.add === undefined ? callers.map((s) => s.name) : [];
  if (args && open.length === 0) {
    for (const caller of callers) {
      const other = new Draft(caller, files);
      other.pass(shape.path, args);
      changes.set(caller.file, [...(changes.get(caller.file) ?? []), ...other.changes()]);
    }
  }
  const texts = Object.fromEntries([...changes].map(([file, edits]) => [file, apply(files[file]!, edits, 0, files[file]!.length)]));
  const { [shape.file]: text, ...others } = texts;
  return { text: text!, ...(box === undefined ? {} : { box }), ...(Object.keys(others).length > 0 && { others }), ...(open.length > 0 && { open }) };
}

type Kind = Omit<PortShape, 'name'>;

/** What an outlet gives. */
type Giver = Kind & { text: string; name: string; line: Line | undefined };

/** One argument, or the whole of an expression. */
interface Slot {
  from: number;
  to: number;
  text: string;
  label: string;
  reads: Reading[];
  port?: Kind | undefined;
  /** The first argument of a delay: a name from below can stand here, and the value must have a tick. */
  delayed: boolean;
}

interface Reading {
  name: string;
  back: boolean;
  /** Its place in the text of the slot, while the slot is as it was. */
  shape?: ReadShape;
  from: number;
  to: number;
}

/** A line of the body: a `let` that was there, or a new one. */
interface Line {
  id: string | undefined;
  names: string[];
  slots: Slot[];
  /** Of one that was there. */
  index?: number;
  /** Of a new one, without its indent. */
  text?: string;
  /** A new one stands right before the next one that was there, and not right after the one before. */
  leads?: boolean;
  moved?: boolean;
}

const ZERO: Record<string, string> = {
  F32: '0.0', F64: '0.0', Bool: 'false', ...Object.fromEntries(['I8', 'I16', 'I32', 'I64', 'U8', 'U16', 'U32', 'U64'].map((t) => [t, '0'])),
};
const numeric = (ty: string) => ty !== 'Bool' && ty in ZERO;
const DELAYS: Record<Delay, string> = { prev: 'prev~(0.0 at sample)', delay: 'delay~(0.0 at sample, 100)', vdelay: 'vdelay~(0.0 at sample, 0.0, 100)' };
/** What the language takes as the name of a flow or of a value. */
export const NAME = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

/** The module of std for the place of the song. */
const TRANSPORT = 'std.transport';
/** Written as the file names it. */
const MIDI = 'midi.Message';
/** The names are no words of C, for an exported flow gets a field with each of them. */
const INPUTS: Record<InputKind, { name: string; ty: string; clock: string; keys?: Record<string, string> }> = {
  knob: { name: 'knob', ty: 'F32', clock: 'param', keys: { min: '0.0', max: '1.0', default: '0.5' } },
  switch: { name: 'enabled', ty: 'Bool', clock: 'param', keys: { default: 'false' } },
  on: { name: 'on', ty: 'Bool', clock: 'param', keys: { default: 'true' } },
  sound: { name: 'sound', ty: 'F32', clock: 'sample' },
  keys: { name: 'm', ty: MIDI, clock: 'event' },
  notes: { name: 'notes', ty: MIDI, clock: 'event' },
  trigger: { name: 'trigger', ty: '()', clock: 'event' },
};
const byLetters = (a: string, b: string) => (a < b ? -1 : 1);
/** The last name of a path, and what is before it. */
const cut = (path: string): [string, string] => [path.slice(0, Math.max(0, path.lastIndexOf('.'))), path.slice(path.lastIndexOf('.') + 1)];
const moduleOf = (flow: FlowShape): string => cut(flow.path)[0];

/** The type of an input as it is written in the head of its flow. */
function typeWords(flow: FlowShape, index: number, source: string): string | undefined {
  const { span: [line, col, end_line, end_col] } = flow.inputs[index]!;
  const { to } = toRange(source, { line, col, end_line, end_col });
  return /^\s*:\s*([\w.]+|\(\))\s+at\s+\w/.exec(source.slice(to))?.[1];
}

/** What the `@host` of an input asks for. */
function hostOf(flow: FlowShape, input: number, files: Tree): string | undefined {
  const source = files[flow.file] ?? '';
  const at = ([line, col, end_line, end_col]: At) => toRange(source, { line, col, end_line, end_col });
  const before = source.slice(input === 0 ? at(flow.name_span).to : at(flow.inputs[input - 1]!.span).to, at(flow.inputs[input]!.span).from);
  return /@host\((\w+)\)\s*$/.exec(before.replace(/\/\/.*/g, ''))?.[1];
}

interface FullType {
  /** The same for the same type, whatever a file calls it. */
  path: string;
  module?: string;
  name: string;
  /** The module as the file names it: `midi` of `midi.Message`. */
  by?: string;
  /** It is not `pub`. */
  hidden?: boolean;
}

/** Which type the words mean in the file of the flow. */
function fullType(words: string, flow: FlowShape, files: Tree): FullType | undefined {
  const [by, name] = cut(words);
  const { items, uses } = namesOf(files[flow.file] ?? '');
  if (by !== '') {
    const used = uses.find((u) => u.names.includes(by));
    if (!used || by.includes('.')) return undefined;
    const module = used.module === '' ? by : `${used.module}.${by}`;
    return { path: `${module}.${name}`, module, name, by };
  }
  const own = items.find((i) => i.name === name);
  if (own) return { path: `${moduleOf(flow)}.${name}`, module: moduleOf(flow), name, hidden: own.visible === 'priv' };
  const used = uses.find((u) => u.names.includes(name));
  if (used) return { path: `${used.module}.${name}`, module: used.module, name };
  return name === '()' || name in ZERO ? { path: name, name } : undefined;
}

class Draft {
  args: NewArgs | undefined;
  #shape: FlowShape;
  #files: Tree;
  #source: string;
  #boxes: Map<string, Box>;
  #lines: Line[];
  #out: Slot[];
  /** Changes of the text outside of lines that move, in any order. */
  #edits: Edit[] = [];
  #before: Set<string>;
  /** What this file has to name now, by module. */
  #uses = new Map<string, string[]>();
  /** The event inputs that were made, by their type. */
  #made = new Map<string, string>();
  /** The new inputs of the flow, in order. */
  #heads: { attribute: string; words: string }[] = [];
  /** The `let _ = osc1` that were needed. */
  #keepers: Set<Line>;

  constructor(shape: FlowShape, files: Tree) {
    this.#shape = shape;
    this.#files = files;
    this.#source = files[shape.file] ?? '';
    if (!shape.read) throw new Trouble('構文の誤りを直してから、もう一度してください');
    this.#boxes = new Map(diagramOf(shape, this.#source).boxes.map((b) => [b.id, b]));
    const ids = idsOf(shape);
    this.#lines = shape.lets.map((l, index) => ({ id: ids[index], names: [...l.names], slots: this.#slots(l.value, l), index }));
    this.#out = shape.output ? this.#slots(shape.output, shape.out) : [];
    this.#before = this.#reached();
    this.#keepers = new Set(this.#lines.filter((l) => l.id === undefined && this.#reached(l).size < this.#before.size));
  }

  take(step: Step): string | undefined {
    const box = this.#take(step);
    this.#keep();
    return box;
  }

  /** The calls of a flow that has another input now, or one less. */
  pass(called: string, change: NewArgs): void {
    for (const { flow, span, args: spans } of this.#shape.calls) {
      if (flow !== called) continue;
      const args = spans.map((at) => this.#range(at));
      if ('remove' in change) {
        const gone = args[change.remove];
        if (!gone) continue;
        const [before, after] = [args[change.remove - 1], args[change.remove + 1]];
        this.#edits.push({ from: before ? before.to : gone.from, to: before || !after ? gone.to : after.from, insert: '' });
        for (const slot of [...this.#lines.flatMap((l) => l.slots), ...this.#out]) slot.reads = slot.reads.filter((r) => slot.from + r.from < gone.from || slot.from + r.to > gone.to);
      } else {
        const last = args.at(-1);
        const at = last ? last.to : this.#source.indexOf('(', this.#range(span).from) + 1;
        const word = change.of ? `${this.#named(change.of.module, change.of.name)}.${change.add}` : change.add;
        this.#edits.push({ from: at, to: at, insert: `${last ? ', ' : ''}${word}` });
      }
    }
    this.#keep();
  }

  #take(step: Step): string | undefined {
    switch (step.do) {
      case 'connect': return this.#connect(step.from, step.to);
      case 'cut': return this.#cut(step.from, step.to);
      case 'write': return this.#write(step.to, step.text);
      case 'turn': return this.#turn(step.to, step.knob, step.value);
      case 'expose': return this.#expose(step.to, step.called);
      case 'add': return this.#add(step.what, step.as);
      case 'input': return this.#newInput(step.kind);
      case 'knob': return this.#setKnob(step.input, step.keys);
      case 'remove': return this.#remove(step.box);
      case 'rename': return this.#rename(step.box, step.name);
    }
  }

  // ---- the steps ----

  #connect(from: End, to: End): string | undefined {
    const slot = this.#slot(to);
    const source = this.#giver(from);
    const target = this.#lineOf(to.box);
    const { port } = slot;
    if (slot.reads.some((r) => this.#isOf(r, from))) throw new Trouble('もうつながっています');
    if (port?.clock === 'param' && source.clock !== undefined && source.clock !== 'param' && source.clock !== 'init') {
      throw new Trouble(`${slot.label} はつまみ（at param）なので、音やイベントの線はつなげません。動かしたい時は、呼ばれる flow の側で ${slot.label} を at sample の入力にします`);
    }
    if (port?.clock === '') throw new Trouble(`${slot.label} は決まった数で書く所なので、線はつなげません`);
    if (port?.clock === 'init' && source.clock !== undefined && source.clock !== 'init') throw new Trouble(`${slot.label} は初めに一度だけ決まる値（at init）なので、線はつなげません`);
    if (port?.clock === 'event' && source.clock !== undefined && source.clock !== 'event') throw new Trouble(`${slot.label} はイベントの入力なので、音の線はつなげません`);
    const ticks = source.clock !== undefined && source.clock !== 'param' && source.clock !== 'init';
    // What goes through a loop has ticks too.
    const loop = source.line && target && this.#needs(source.line, target);
    const slow = (ticks || loop) && target && slot.label === '' ? this.#slow(target) : undefined;
    if (slow) throw new Trouble(`${target!.names[0]} の値はつまみ（${slow}）に入るので、音やイベントの線はつなげません`);
    const differs = port?.ty !== undefined && source.ty !== undefined && port.ty !== source.ty;
    if (differs && target && slot.reads.length === 0 && (slot.delayed || slot.label === '') && !this.#wanted(target)) {
      // Nothing reads it yet, so it can be of any type.
      this.#untype(target);
    } else if (differs) {
      throw new Trouble(source.fields ? `${source.text} は ${source.ty} なので、${port.ty} の口にはつなげません。欄の口（${source.fields.map(([n]) => n).join('、')}）からつないでください`
        : `型が違うので、つなげません（出す側は ${source.ty}、受ける側は ${port.ty}）`);
    }

    let term = source.text;
    let made: string | undefined;
    if (source.line && target) {
      const [s, t] = [this.#lines.indexOf(source.line), this.#lines.indexOf(target)];
      if (slot.delayed) {
        if (s >= t) term = this.#fromBelow(source, target);
      } else if (this.#needs(source.line, target)) {
        // A loop: it goes through a `prev~` that is a box of its own (KD-12).
        made = this.#fresh(`${source.name}_prev`);
        const below = this.#fromBelow(source, target);
        this.#insert({ id: made, names: [made], slots: [reading(source.name, true)], text: `let ${made} = prev~(${below})`, leads: true }, this.#lines.indexOf(target));
        term = made;
      } else if (s > t) {
        this.#reorder(source.line, target);
      }
    }
    const name = made ?? /^\^?(\w+)/.exec(term)![1]!;
    const reads = [{ name, back: slot.delayed, from: 0, to: 0 }];
    const ty = port?.ty ?? source.ty;
    if (slot.reads.length === 0) {
      // What reads the box may count on its samples (E0815).
      const counted = slot.label === '' || slot.delayed && target !== undefined && this.#wanted(target);
      const sampled = source.clock === 'event' && counted && /\bat sample$/.test(slot.text);
      this.#put(slot, sampled ? `${term} at sample` : term, reads);
    }
    else if (ty === undefined || numeric(ty)) {
      // A delay after it ticks with one clock: an event is read as it stands at each sample (E0815).
      const mixed = (slot.delayed || slot.label === '') && (source.clock === 'event') !== slot.reads.some((r) => this.#clockOf(r) === 'event');
      const [a, b] = mixed ? [slot.text, term].map((t, i) => ((i === 0) === (source.clock === 'event') || /\bat\b/.test(t) ? t : `(${sum(t)} at sample)`)) as [string, string] : [slot.text, term];
      this.#put(slot, `${sum(a)} + ${b}`, [...slot.reads, ...reads]);
    }
    else if (slot.reads.length === 1 && slot.reads[0]!.shape?.whole) this.#put(slot, term, reads);
    else throw new Trouble('ここには式が入っているので、コードで直してください');
    return made;
  }

  #cut(from: End, to: End): undefined {
    const slot = this.#slot(to);
    this.#unread(slot, slot.reads.filter((r) => this.#isOf(r, from)), this.#lineOf(to.box));
  }

  #write(to: End, text: string): undefined {
    const slot = this.#slot(to);
    const words = text.trim();
    if (words === '' || /\n|\/\//.test(words) || !balanced(words)) throw new Trouble('一つの値か式を、一行で書いてください');
    const names = new Set(this.#lines.flatMap((l) => l.names).concat(this.#shape.inputs.map((i) => i.name)));
    const read = [...words.replace(/"(?:[^"\\]|\\.)*"/g, (s) => ' '.repeat(s.length)).matchAll(/(?<![\w.]|\.\s)([a-z]\w*)/g)].map((m) => m[1]!).filter((n) => names.has(n));
    this.#put(slot, words, [...new Set(read)].map((name) => ({ name, back: slot.delayed, from: 0, to: 0 })));
    const line = this.#lineOf(to.box);
    if (!line) return;
    if (/^-?[\d_]+\.[\d_]+$/.test(words) && (slot.delayed || slot.label === '')) this.#annotate(line);
    if (slot.delayed) return;
    for (const name of read) {
      const source = this.#lines.find((l) => l.names.includes(name));
      if (source && this.#lines.indexOf(source) > this.#lines.indexOf(line) && !this.#needs(source, line)) this.#reorder(source, line);
    }
  }

  #turn(to: End, knob: Knob, value: number): undefined {
    const slot = this.#slot(to);
    const kind = kindsOf(this.#files).of(slot.port?.ty ?? '', moduleOf(this.#shape));
    const text = kind && withWord(slot.text, kind, knob.path.split('.').slice(1), (old, kind) => wordOf(knob, value, old, kind));
    if (text === undefined) throw new Trouble(`${knob.path} の値は、そのまま書かれていないので、コードで直してください`);
    // What it reads beside the value stays.
    this.#edits.push({ from: slot.from, to: slot.to, insert: text });
  }

  #expose(to: End, called: FlowShape): undefined {
    const slot = this.#slot(to);
    const ty = slot.port?.ty ?? '';
    const kind = kindsOf(this.#files).of(ty, moduleOf(this.#shape));
    const choice = kind?.is === 'enum' && kind.knob ? kind : undefined;
    if (slot.port?.clock !== 'param' || slot.reads.length > 0 || !(choice ? /^(?:\w+\.)+\w+$/ : /^(?:-?\d[\d_]*(?:\.[\d_]+)?|true|false)$/).test(slot.text) || !choice && !(ty in ZERO)) throw new Trouble('値がそのまま書いてあるつまみを、外に出せます');
    // The id stays with what was recorded for it, so another knob does not get it (E0809).
    const taken = this.#source.slice(this.#range(this.#shape.name_span).to, this.#range(this.#shape.body_span!).from);
    let id = `${to.box}.${slot.label}`;
    for (let n = 2; taken.includes(`"${id}"`); n++) id = `${to.box}.${slot.label}${n}`;
    const name = this.#fresh(`${to.box}_${slot.label}`.replace(/^_+/, '').replace(/_+/g, '_').replace(/_$/, ''));
    const { label } = keysOf(called, to.port, this.#files) ?? {};
    const keys = { ...(choice ? label?.startsWith('"') && { label } : attributeOf(called, to.port, this.#files)), default: slot.text, id: `"${id}"` } as Record<string, string>;
    if (!choice && ty !== 'Bool') {
      // The number that is there has to be in the range (E0809).
      const value = Number(slot.text.replaceAll('_', ''));
      const number = (key: string) => (keys[key] === undefined ? undefined : Number(keys[key].replaceAll('_', '')));
      const [min, max] = [number('min') ?? Math.min(0, value), number('max') ?? Math.max(1, 2 * value)];
      if (keys.min === undefined || value < min) keys.min = numberOf(Math.min(min, value), ty);
      if (keys.max === undefined || value > max) keys.max = numberOf(Math.max(max, value), ty);
      if (keys.scale === '"log"' && Number(keys.min) <= 0) delete keys.scale;
    }
    const order = ['min', 'max', 'default', 'step', 'unit', 'scale', 'label', 'id'];
    this.#input(written(Object.fromEntries(order.flatMap((k) => (keys[k] === undefined ? [] : [[k, keys[k]]])))), `${name}: ${choice ? cut(slot.text)[0] : ty} at param`);
    this.args = choice ? { add: cut(slot.text)[1], of: choice } : { add: slot.text };
    this.#put(slot, name, []);
  }

  /** A new last input of the flow. */
  /** Out of the head of the flow, with its attributes. What it gave to a knob or a sound is then a number: that of its `default`. */
  #removeInput(name: string): undefined {
    const index = this.#shape.inputs.findIndex((i) => i.name === name);
    const zero = (read: Reading) => this.#start(this.#shape, index, read.shape?.fields);
    const { from, to, first, comma } = this.#segment(name);
    for (const line of [...this.#lines]) {
      const gone = (slot: Slot) => slot.reads.filter((r) => r.name === name);
      if (line.id === undefined && gone(line.slots[0]!).length > 0) this.#drop(line);
      else for (const slot of line.slots) this.#unread(slot, gone(slot), line, zero);
    }
    for (const slot of this.#out) this.#unread(slot, slot.reads.filter((r) => r.name === name), undefined, zero);
    const text = this.#source;
    if (comma) {
      const rest = first ? /^(?:\s*(?=\))|[ \t]*(?!\n))/.exec(text.slice(to + 1))?.[0].length ?? 0 : 0;
      this.#edits.push({ from, to: to + 1 + rest, insert: '' });
    } else {
      // The last one takes the comma before it along.
      this.#edits.push({ from: first ? from : from - 1, to: first ? to : text.slice(0, to).trimEnd().length, insert: '' });
    }
    this.args = { remove: index };
  }

  /** Where an input stands in the head: after the comma or the bracket before it, up to the one after it. */
  #segment(name: string): { from: number; to: number; first: boolean; comma: boolean } {
    const text = this.#source;
    const trouble = new Trouble('flow の見出しを読めないので、コードで直してください');
    const open = headOf(text, this.#range(this.#shape.name_span).to);
    const input = this.#shape.inputs.find((i) => i.name === name);
    if (open === undefined || !input) throw trouble;
    const at = this.#range(input.span).from;
    let [from, depth] = [open, 0];
    for (let i = open; i < text.length; i++) {
      const c = text[i]!;
      if (text.startsWith('//', i)) throw new Trouble('見出しにコメントがあるので、コードで直してください');
      if (c === '"') while (++i < text.length && text[i] !== '"') { if (text[i] === '\\') i++; }
      else if ('([{'.includes(c)) depth++;
      else if (depth > 0 && ')]}'.includes(c)) depth--;
      else if (depth === 0 && (c === ',' || c === ')')) {
        if (i > at) return { from, to: i, first: from === open, comma: c === ',' };
        from = i + 1;
      }
    }
    throw trouble;
  }

  #newInput(kind: InputKind): string {
    const { name, ty, clock, keys } = INPUTS[kind];
    const fresh = this.#fresh(name);
    this.#input(keys ? written(keys) : '', `${fresh}: ${ty === MIDI ? `${this.#named('std', 'midi')}.Message` : ty} at ${clock}`);
    if (keys?.default !== undefined) this.args = { add: keys.default };
    else this.args = { add: clock === 'sample' ? '0.0' : undefined };
    return fresh;
  }

  /** Other words in the `@param` of an input. An empty one takes the key away. */
  #setKnob(name: string, words: Partial<Record<KnobKey, string>>): undefined {
    const index = this.#shape.inputs.findIndex((i) => i.name === name);
    const { ty = '', clock } = this.#shape.inputs[index] ?? {};
    const { from, to } = this.#segment(name);
    const old = /@param\((?:"(?:[^"\\]|\\.)*"|[^"()])*\)/.exec(this.#source.slice(from, to));
    const known = attributeOf(this.#shape, index, this.#files);
    if (clock !== 'param' || !numeric(ty) || old && !known) throw new Trouble('このつまみは、コードで直してください');
    const keys: Record<string, string> = { min: numberOf(0, ty), max: numberOf(1, ty), default: numberOf(0, ty), ...known };
    for (const [key, value] of Object.entries(words)) {
      const text = value.trim();
      if (key === 'unit') {
        if (text === '') delete keys.unit;
        else keys.unit = JSON.stringify(text);
      } else {
        const number = Number(text.replaceAll('_', ''));
        if (text === '' || !Number.isFinite(number) || !ty.startsWith('F') && !Number.isInteger(number)) throw new Trouble(`${ty.startsWith('F') ? '数' : '整数'}を書いてください`);
        keys[key] = numberOf(number, ty);
      }
    }
    const [min, max, start] = [keys.min, keys.max, keys.default].map((n) => Number(n!.replaceAll('_', ''))) as [number, number, number];
    if (min >= max) throw new Trouble('最小は、最大より小さくしてください');
    // The other number follows the one that was written.
    if (start < min || start > max) {
      if (words.default !== undefined) throw new Trouble('初めの値は、最小から最大の間にしてください');
      keys.default = start < min ? keys.min! : keys.max!;
    }
    if (keys.scale === '"log"' && min <= 0) throw new Trouble('対数のつまみ（scale: "log"）の最小は、0 より大きくしてください');
    const order = ['min', 'max', 'default', 'step', 'unit', 'scale', 'label', 'id'];
    const made = written(Object.fromEntries([...order, ...Object.keys(keys).filter((k) => !order.includes(k))].flatMap((k) => (keys[k] === undefined ? [] : [[k, keys[k]]]))));
    if (old) this.#edits.push({ from: from + old.index, to: from + old.index + old[0].length, insert: made });
    else this.#edits.push({ from: this.#range(this.#shape.inputs[index]!.span).from, to: this.#range(this.#shape.inputs[index]!.span).from, insert: `${made} ` });
  }

  #input(attribute: string, words: string): void {
    this.#heads.push({ attribute, words });
  }

  #writeInputs(): void {
    if (this.#heads.length === 0) return;
    const text = this.#source;
    const open = headOf(text, this.#range(this.#shape.name_span).to);
    if (open === undefined) throw new Trouble('flow の見出しを読めないので、コードで足してください');
    let last = open;
    let at = open;
    for (let depth = 0; at < text.length; at++) {
      const c = text[at]!;
      if (/\s/.test(c)) continue;
      if (text.startsWith('//', at)) {
        at = text.indexOf('\n', at);
        if (at < 0) break;
        continue;
      }
      if (c === ')' && depth === 0) break;
      if (c === '"') while (++at < text.length && text[at] !== '"') if (text[at] === '\\') at++;
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) depth--;
      last = at + 1;
    }
    const comma = last === open || text[last - 1] === ',' ? '' : ',';
    if (text.slice(open, at).includes('\n')) {
      const start = text.lastIndexOf('\n', at - 1) + 1;
      const indent = `${/^\s*/.exec(text.slice(start))![0]}  `;
      if (comma) this.#edits.push({ from: last, to: last, insert: comma });
      this.#edits.push({ from: start, to: start, insert: this.#heads.map(({ attribute, words }) => `${attribute && `${indent}${attribute}\n`}${indent}${words},\n`).join('') });
    } else {
      this.#edits.push({ from: last, to: last, insert: `${comma}${last === open ? '' : ' '}${this.#heads.map(({ attribute, words }) => `${attribute && `${attribute} `}${words}`).join(', ')}` });
    }
  }

  #add(what: FlowShape | Delay | 'expr' | 'playhead', { name: wanted, given = {}, above }: As = {}): string {
    let name: string;
    let text: string;
    const reads: string[] = [];
    if (what === 'expr') {
      name = this.#fresh('value', 1);
      text = `let ${name}: F32 = 0.0`;
    } else if (what === 'playhead') {
      // The part of std that says where the song is at each sample, from what the host gives (onsalang spec §11.11).
      name = this.#fresh(wanted ?? 'now');
      const event = { path: TRANSPORT + '.Event', module: TRANSPORT, name: 'Event', by: 'transport' };
      const args = [this.#eventOf(event, 't'), this.#hostInput('beat', 'beat'), this.#hostInput('tempo', 'tempo')];
      text = `let ${name} = ${this.#named(...cut(TRANSPORT))}.playhead~(${args.join(', ')})`;
    } else if (typeof what === 'string') {
      name = this.#fresh(what === 'prev' ? 'back' : 'echo', 1);
      text = `let ${name}: F32 = ${DELAYS[what]}`;
    } else {
      name = wanted === undefined ? this.#fresh(what.name, 1) : this.#fresh(wanted);
      const args = what.inputs.map((input, i) => {
        const word = given[input.name];
        if (word !== undefined) {
          reads.push(/^\w+/.exec(word)![0]);
          return word;
        }
        // There is no empty event: it comes from the outside, as it does for the flow that is called (KD-22).
        if (input.clock === 'event') return this.#eventInput(what, i);
        const host = hostOf(what, i, this.#files);
        if (host !== undefined) return this.#hostInput(host, input.name, input.ty);
        const value = this.#start(what, i) ?? ZERO[input.ty ?? ''];
        if (value === undefined) throw new Trouble(`${what.name} の ${input.name}（${input.ty ?? '型が不明'}）は、空のままでは書けません。コードで足してください`);
        return value;
      });
      text = `let ${name} = ${this.#import(what)}~(${args.join(', ')})`;
    }
    const under = above === undefined ? undefined : this.#lines.find((l) => l.index === above);
    for (const read of under ? reads : []) {
      const source = this.#lines.find((l) => l.names.includes(read));
      if (!source || this.#lines.indexOf(source) < this.#lines.indexOf(under!)) continue;
      if (this.#needs(source, under!)) throw new Trouble(`${read} は ${under!.names[0]} を受けているので、その中には足せません`);
      this.#reorder(source, under!);
    }
    const at = under ? this.#lines.indexOf(under) : -1;
    this.#insert({ id: name, names: [name], slots: reads.map((read) => reading(read, false)), text, ...(under && !under.moved && { leads: true }) }, at < 0 ? this.#lines.length : at);
    return name;
  }

  #remove(id: string): undefined {
    const box = this.#boxes.get(id);
    if (box?.kind === 'input') return this.#removeInput(id);
    if (box?.kind === 'output') throw new Trouble('出力の箱は消せません');
    const line = this.#lineOf(id);
    if (!line) throw new Trouble('この箱はもうありません');
    const gone = new Set(line.names);
    for (const other of [...this.#lines]) {
      if (other === line) continue;
      if (other.id === undefined && other.slots[0]!.reads.some((r) => gone.has(r.name))) this.#drop(other);
      else for (const slot of other.slots) this.#unread(slot, slot.reads.filter((r) => gone.has(r.name)), other);
    }
    for (const slot of this.#out) this.#unread(slot, slot.reads.filter((r) => gone.has(r.name)), undefined);
    this.#drop(line);
  }

  #rename(id: string, name: string): string {
    const line = this.#lineOf(id);
    const input = line ? undefined : this.#shape.inputs.find((i) => i.name === id);
    if (!line && !input) throw new Trouble('この箱の名前は、コードで変えてください');
    if (name === id) return id;
    if (line && line.names.length > 1) throw new Trouble('いくつもの名前に分けている箱です。コードで変えてください');
    if (!NAME.test(name)) throw new Trouble('名前は、英小文字で始め、英小文字と数字と _ で書いてください');
    if (this.#has(name)) throw new Trouble(`${name} は、もう使われています`);
    const { from, to } = this.#range(input ? input.span : this.#shape.lets[line!.index!]!.name_span);
    const [old] = input ? [id] : line!.names;
    if (this.#source.slice(from, to) !== (old ?? '_')) throw new Trouble('この箱の名前は、コードで変えてください');
    this.#edits.push({ from, to, insert: name });
    if (old !== undefined) {
      for (const read of [...this.#lines.flatMap((l) => l.slots), ...this.#out].flatMap((s) => s.reads.filter((r) => r.name === old).map((r) => s.from + r.from))) {
        const { from } = nameAt(this.#source, read);
        this.#edits.push({ from, to: from + old.length, insert: name });
      }
      for (const slot of [...this.#lines.flatMap((l) => l.slots), ...this.#out]) for (const r of slot.reads) if (r.name === old) r.name = name;
      if (this.#before.has(old)) this.#before.add(name);
    } else {
      this.#before.add(name);
    }
    if (line) line.names = [name];
    return name;
  }

  // ---- what the body has ----

  #range(at: At): { from: number; to: number } {
    const [line, col, end_line, end_col] = at;
    return toRange(this.#source, { line, col, end_line, end_col });
  }

  #slots(value: ValueShape, kind: Kind): Slot[] {
    const slot = (at: At, reads: ReadShape[], label: string, port: Kind | undefined, delayed: boolean): Slot => {
      const { from, to } = this.#range(at);
      return {
        from, to, text: this.#source.slice(from, to), label, port, delayed,
        reads: reads.map((shape) => {
          const r = this.#range(shape.span);
          return { name: shape.name, back: shape.back === true, shape, from: r.from - from, to: r.to - from };
        }),
      };
    };
    if (value.kind !== 'flow' && value.kind !== 'delay') {
      // The clock of an expression comes from what it reads, and asks nothing of it.
      return [slot(value.span, value.reads, '', kind.ty === undefined ? undefined : { ty: kind.ty }, false)];
    }
    const of = (a: ArgShape, i: number) => {
      if (value.kind === 'flow') return slot(a.span, a.reads, a.port?.name ?? `${i + 1} 番目`, a.port, false);
      const label = DELAY_INLETS[value.name]?.[i] ?? `${i + 1} 番目`;
      const own = kind.ty === undefined ? {} : { ty: kind.ty };
      return slot(a.span, a.reads, label, { x: own, init: { ...own, clock: 'init' }, d: { ty: 'F32' }, n: { ty: 'U32', clock: '' }, max: { ty: 'U32', clock: '' } }[label], i === 0);
    };
    return [...value.args.map(of), ...value.modifiers.flatMap((m) => m.args.map((a) => slot(a.span, a.reads, `.${m.name}~`, undefined, false)))];
  }

  #lineOf(id: string): Line | undefined {
    return this.#lines.find((l) => l.id === id);
  }

  #slot({ box, port }: End): Slot {
    const slot = (box === '_out' ? this.#out : this.#lineOf(box)?.slots)?.[port];
    if (!slot) throw new Trouble('この口はもうありません');
    return slot;
  }

  /** What an outlet gives, as words. */
  #giver({ box: id, port }: End): Giver {
    const box = this.#boxes.get(id);
    const line = this.#lineOf(id);
    const kind: Kind | undefined = line ? this.#shape.lets[line.index!]! : this.#shape.inputs.find((i) => i.name === id);
    const outlet = box?.outs[port];
    if (!kind || !outlet) throw new Trouble('この口はもうありません');
    const clock = outlet.clock === undefined ? {} : { clock: outlet.clock };
    if (line && line.names.length !== 1) {
      const name = line.names[port - 1];
      if (name === undefined) throw new Trouble(line.names.length ? `${line.names.join(' か ')} の口からつないでください` : '名前の無い箱です。先に名前を付けてください');
      return { text: name, name, line, ...clock };
    }
    const field = port === 0 ? undefined : kind.fields?.[port - 1];
    if (field) return { text: `${id}.${field[0]}`, name: id, line, ty: field[1], ...clock };
    return { text: id, name: id, line, ...clock, ...(kind.ty === undefined ? {} : { ty: kind.ty }), ...(kind.fields?.length ? { fields: kind.fields } : {}) };
  }

  #isOf(read: Reading, { box, port }: End): boolean {
    const names = this.#lineOf(box)?.names ?? [box];
    return read.shape !== undefined && names.includes(read.name) && outletOf(this.#boxes.get(box)?.outs ?? [], names, read.shape) === port;
  }

  /** Whether `a` cannot be there before `b` is: it reads it, or reads what does. A delay needs nothing. */
  #needs(a: Line, b: Line, seen = new Set<Line>()): boolean {
    if (a === b) return true;
    if (seen.has(a)) return false;
    seen.add(a);
    return a.slots.some((s) => s.reads.some((r) => {
      const line = r.back ? undefined : this.#lines.find((l) => l.names.includes(r.name));
      return line !== undefined && this.#needs(line, b, seen);
    }));
  }

  /** Whether it reads itself in the end, also through delays, and nothing else says its type then. */
  #loops(line: Line, slot: Slot, gone: readonly Reading[], seen = new Set<Line>()): boolean {
    return (seen.size === 0 ? slot.reads.filter((r) => !gone.includes(r)) : [...seen].at(-1)!.slots.flatMap((s) => s.reads)).some((r) => {
      const next = this.#lines.find((l) => l.names.includes(r.name));
      return next === line || next !== undefined && !seen.has(next) && this.#loops(line, slot, gone, seen.add(next));
    });
  }

  /** The names that the output, or a `let` without a name, reads in the end. `but` counts for nothing. */
  #reached(but?: Line): Set<string> {
    const reached = new Set<string>();
    const read = (slots: Slot[]) => {
      for (const { name } of slots.flatMap((s) => s.reads)) {
        if (reached.has(name)) continue;
        reached.add(name);
        read(this.#lines.find((l) => l.names.includes(name))?.slots ?? []);
      }
    };
    read(this.#out);
    for (const line of this.#lines) if (line.names.length === 0 && line !== but) read(line.slots);
    return reached;
  }

  /** The knob that takes its value in the end: the clock of all between has to be that of a knob. */
  #slow(line: Line, seen = new Set<Line>()): string | undefined {
    if (seen.has(line)) return undefined;
    seen.add(line);
    for (const other of this.#lines) for (const slot of other.slots) {
      if (!slot.reads.some((r) => !r.back && line.names.includes(r.name))) continue;
      if (slot.port?.clock === 'param' || slot.port?.clock === 'init') return `${other.names[0] ?? '_'} の ${slot.label}`;
      const further = slot.label === '' ? this.#slow(other, seen) : undefined;
      if (further) return further;
    }
    return undefined;
  }

  /** Whether anything but a `let _` reads it. */
  #wanted(line: Line): boolean {
    return [...this.#lines.filter((l) => l.id !== undefined && l !== line).flatMap((l) => l.slots), ...this.#out].some((s) => s.reads.some((r) => line.names.includes(r.name)));
  }

  /** A word of the file, also in a comment: it is not to mean two things. */
  #has(name: string): boolean {
    return new RegExp(`\\b${name}\\b`).test(this.#source) || this.#lines.some((l) => l.names.includes(name));
  }

  #fresh(base: string, from?: number): string {
    if (from === undefined && !this.#has(base)) return base;
    for (let i = from ?? 2; ; i++) {
      const name = /\d$/.test(base) ? `${base}_${i}` : `${base}${i}`;
      if (!this.#has(name)) return name;
    }
  }

  // ---- the changes ----

  #put(slot: Slot, text: string, reads: Reading[], ticks = slot.delayed): void {
    // What a delay takes needs a tick, which a number and a knob have none of (E0813).
    if (ticks && !/\bat\b/.test(text) && !reads.some((r) => this.#clockOf(r) !== undefined)) text = `${/^\^?[\w.]+$/.test(text) ? text : `(${text})`} at sample`;
    slot.text = text;
    slot.reads = reads.map(({ name, back }) => ({ name, back, from: 0, to: 0 }));
    this.#edits.push({ from: slot.from, to: slot.to, insert: text });
  }

  /** Takes reads out of an argument. What was added is gone; elsewhere zero stands for it, or `instead`. */
  #unread(slot: Slot, gone: Reading[], line: Line | undefined, instead?: (read: Reading) => string | undefined): void {
    if (gone.length === 0) return;
    let { text } = slot;
    let zeros = false;
    for (const read of [...gone].sort((a, b) => b.from - a.from)) {
      let [before, rest] = [text.slice(0, read.from), text.slice(read.to)];
      // `(note.level at sample)` goes as one.
      const [open, close] = [/(?<!\w)\(\s*$/.exec(before), /^\s+at\s+\w+\s*\)/.exec(rest)];
      if (open && close) [before, rest] = [before.slice(0, open.index), rest.slice(close[0].length)];
      const after = before.trim() === '' && /^\s+at\s+\w+$/.test(rest) ? '' : rest;
      const cut = /^\s*(?:$|[+\-)\],])/.test(after) ? /(?<=[\w)\]}])\s*[+-]\s*$/.exec(before) : null;
      const next = /^\s*\+\s*/.exec(after);
      if (cut) {
        text = before.slice(0, cut.index) + after;
      } else if (next && /(?:^|[(,[])\s*$/.test(before)) {
        text = before + after.slice(next[0].length);
      } else {
        const whole = before.trim() === '' && after.trim() === '';
        // In a condition or in a delay inside of the expression, a zero would mean something else.
        if (!whole && (!/^[\w.\s+\-*/^(),]*$/.test(slot.text) || /\b(?:if|match|par)\b/.test(slot.text))) {
          throw new Trouble(`${line?.names.join(', ') || (line ? '名前の無い箱' : '出力')} の式の中で使っているので、コードで直してください`);
        }
        const zero = instead?.(read) ?? ZERO[(whole ? slot.port?.ty : undefined) ?? this.#typeOfRead(read) ?? 'F32'];
        if (zero === undefined) throw new Trouble('外した後に渡す値が決まらないので、コードで直してください');
        if (whole && slot.port?.clock === 'event') throw new Trouble(`${slot.label} はイベントの入力で、空にはできません。ほかの線をつなぐか、箱を消してください`);
        text = before + zero + after;
        zeros = true;
      }
    }
    if (line && (slot.delayed || slot.label === '') && (zeros || gone.length === slot.reads.length || this.#loops(line, slot, gone))) this.#annotate(line);
    // A `let` keeps its clock, for those that read it.
    const l = line?.index === undefined || slot.label !== '' ? undefined : this.#shape.lets[line.index]!;
    this.#put(slot, text, slot.reads.filter((r) => !gone.includes(r)), slot.delayed || l?.clock === 'sample');
  }

  /** The clock of a read when it has ticks. `''`: it is not known. */
  #clockOf({ name }: Reading): string | undefined {
    const { lets, inputs } = this.#shape;
    const index = lets.findIndex(({ names }) => names.includes(name));
    const kind: Kind | undefined = lets[index] ?? inputs.find((i) => i.name === name);
    if (kind?.clock === undefined) return this.#constant(index) ? undefined : '';
    return kind.clock === 'param' || kind.clock === 'init' ? undefined : kind.clock;
  }

  /** A `let` of constants alone has no clock, and one of a flow with an error may only not be known. */
  #constant(index: number): boolean {
    const l = this.#shape.lets[index];
    if (!l || l.clock !== undefined || l.value.kind !== 'expr') return false;
    const { from, to } = this.#range(l.value.span);
    return !this.#source.slice(from, to).includes('~') && l.value.reads.every((r) => {
      const above = this.#shape.lets.findIndex(({ names }) => names.includes(r.name));
      return above >= 0 && above < index && this.#constant(above);
    });
  }

  #typeOfRead(read: Reading): string | undefined {
    const l = this.#shape.lets.find(({ names }) => names.includes(read.name));
    if (l && l.names.length > 1) return undefined;
    const kind: Kind | undefined = l ?? this.#shape.inputs.find((i) => i.name === read.name);
    const [field] = read.shape?.fields ?? [];
    return field === undefined ? kind?.ty : kind?.fields?.find(([n]) => n === field)?.[1];
  }

  /** Writes the type of a `let` that a number alone does not say (E0405). */
  #annotate(line: Line): boolean {
    if (line.index === undefined || line.names.length !== 1) return false;
    const l = this.#shape.lets[line.index]!;
    const [from, to] = [this.#range(l.name_span).to, this.#range(l.value.span).from];
    if (/^\s*:/.test(this.#source.slice(from, to))) return true;
    const { ty = 'F32' } = l;
    const words = ty in ZERO ? ty : this.#saying(ty);
    if (words === undefined) return false;
    if (!this.#edits.some((e) => e.from === from && e.to === from)) this.#edits.push({ from, to: from, insert: `: ${words}` });
    return true;
  }

  /** Takes the type off again. */
  #untype(line: Line): void {
    const l = this.#shape.lets[line.index!]!;
    const { to } = this.#range(l.name_span);
    const words = /^\s*:[^=]*?(?=\s*=)/.exec(this.#source.slice(to))?.[0] ?? '';
    this.#edits.push({ from: to, to: to + words.length, insert: '' });
  }

  /** How the file says a type that the compiler gives with the path of its module, when it can. */
  #saying(ty: string): string | undefined {
    const [module, name] = cut(ty);
    const { items, uses } = namesOf(this.#source);
    if (module === '') return items.some((i) => i.name === name) ? name : undefined;
    if (uses.some((u) => u.module === module && u.names.includes(name))) return name;
    const [above, last] = cut(module);
    return uses.some((u) => u.module === above && u.names.includes(last)) ? `${last}.${name}` : undefined;
  }

  /** `^name` for the first argument of a delay that stands above it. */
  #fromBelow(source: Giver, target: Line): string {
    const { text, name, line } = source;
    // The type of what is below is not known there unless it is written, and a field needs it (E0420).
    if (text === name || this.#annotate(line!)) return `^${text}`;
    if (line === target) throw new Trouble('この輪は、コードで書いてください');
    const part = this.#fresh(text.replace('.', '_'));
    this.#insert({ id: part, names: [part], slots: [reading(name, false)], text: `let ${part} = ${text}` }, this.#lines.indexOf(line!) + 1);
    source.name = part;
    return `^${part}`;
  }

  #insert(line: Line, at: number): void {
    this.#lines.splice(at, 0, line);
  }

  /** `source` comes to stand before `target`, with as few lines moved as can be. */
  #reorder(source: Line, target: Line): void {
    const [s, t] = [this.#lines.indexOf(source), this.#lines.indexOf(target)];
    const between = this.#lines.slice(t, s + 1);
    const up = between.filter((l) => this.#needs(source, l));
    const down = between.filter((l) => this.#needs(l, target));
    const rest = (move: Line[]) => between.filter((l) => !move.includes(l));
    const move = up.length <= down.length ? up : down;
    for (const l of move) l.moved = true;
    this.#lines.splice(t, between.length, ...(move === up ? [...up, ...rest(up)] : [...rest(down), ...down]));
  }

  /** Off the body, with the attribute above it. A comment above stays. */
  #drop(line: Line): void {
    this.#lines.splice(this.#lines.indexOf(line), 1);
    if (line.index === undefined) return;
    const { from, to } = this.#block(line.index, false);
    this.#edits.push({ from, to, insert: '' });
  }

  /** Every `let` has to be read in the end (E0309): `let _ = osc1` reads one that nothing does yet (KD-15). */
  #keep(): void {
    let reached = this.#reached();
    for (const line of [...this.#lines].reverse()) {
      for (const name of line.names) {
        if (reached.has(name) || line.index !== undefined && !this.#before.has(name)) continue;
        this.#insert({ id: undefined, names: [], slots: [reading(name, false)], text: `let _ = ${name}` }, this.#lines.indexOf(line) + 1);
        reached = this.#reached();
      }
    }
    for (const line of [...this.#lines]) {
      if (this.#keepers.has(line) && this.#reached(line).size === reached.size) this.#drop(line);
    }
  }

  /** The input of this flow with the same events as input `index` of `flow`. It is made when there is none. */
  #eventInput(flow: FlowShape, index: number): string {
    const input = flow.inputs[index]!;
    const trouble = new Trouble(`${flow.name} の ${input.name} はイベントの入力で、同じ型の入力をこの flow に作れません。コードで足してください`);
    const words = typeWords(flow, index, this.#files[flow.file] ?? '');
    const wanted = words === undefined ? undefined : fullType(words, flow, this.#files);
    if (words === undefined || !wanted) throw trouble;
    const own = this.#eventOf(wanted, input.name, words);
    if (own === undefined) throw trouble;
    return own;
  }

  /** The input with the events of this type. `words`: how the file of the type says one that has no module. `undefined`: this file cannot name it. */
  #eventOf(wanted: FullType, base: string, words = wanted.name): string | undefined {
    const own = this.#shape.inputs.find((mine, i) => {
      const its = mine.clock === 'event' ? typeWords(this.#shape, i, this.#source) : undefined;
      return its !== undefined && fullType(its, this.#shape, this.#files)?.path === wanted.path;
    });
    if (own) return own.name;
    const made = this.#made.get(wanted.path);
    if (made !== undefined) return made;
    if (wanted.hidden) return undefined;
    const { module, name, by } = wanted;
    const ty = module === undefined ? words : by === undefined ? this.#named(module, name) : `${this.#named(...cut(module))}.${name}`;
    const fresh = this.#fresh(base);
    this.#made.set(wanted.path, fresh);
    this.#input('', `${fresh}: ${ty} at event`);
    this.args = { add: undefined };
    return fresh;
  }

  /** The input of this flow that the host gives the same to: the place of the song, its tempo. It is made when there is none. */
  #hostInput(host: string, name: string, ty = 'F64'): string {
    const own = this.#shape.inputs.find((_, i) => hostOf(this.#shape, i, this.#files) === host);
    if (own) return own.name;
    const fresh = this.#fresh(name);
    this.#input(`@host(${host})`, `${fresh}: ${ty} at param`);
    this.args = { add: undefined };
    return fresh;
  }

  /** The way a call of the flow is written in this file. */
  #import(flow: FlowShape): string {
    return this.#named(moduleOf(flow), flow.name);
  }

  /** The way an item of a module is written in this file, which gets its `use` when it has none. */
  #named(module: string, name: string): string {
    if (module === moduleOf(this.#shape)) return name;
    const { items, uses } = namesOf(this.#source);
    const news = this.#uses.get(module) ?? [];
    if (news.includes(name) || uses.some((u) => u.module === module && u.names.includes(name))) return name;
    const last = module.split('.').at(-1)!;
    if (uses.some((u) => u.names.some((n) => (u.module === '' ? n : `${u.module}.${n}`) === module))) return `${last}.${name}`;
    if (items.some((i) => i.name === name) || uses.some((u) => u.names.includes(name)) || [...this.#uses.values()].flat().includes(name) || this.#lines.some((l) => l.names.includes(name)) || this.#shape.inputs.some((i) => i.name === name)) {
      throw new Trouble(`このファイルには、ほかの ${name} があります。コードで足してください`);
    }
    this.#uses.set(module, [...news, name]);
    return name;
  }

  #writeUses(): void {
    const { uses } = namesOf(this.#source);
    const lines: string[] = [];
    for (const [module, names] of this.#uses) {
      // Into the braces that are there, in the order of the alphabet when they are in it.
      const same = uses.find((u) => u.module === module && this.#source.slice(u.from, u.to).includes('{') && !/\n|\/\//.test(this.#source.slice(u.from, u.to)));
      if (same) {
        const [open, close] = [this.#source.indexOf('{', same.from) + 1, this.#source.indexOf('}', same.from)];
        const all = [...same.names, ...names];
        const inOrder = [...same.names].sort(byLetters).join() === same.names.join();
        this.#edits.push({ from: open, to: close, insert: (inOrder ? all.sort(byLetters) : all).join(', ') });
      } else {
        if (module === '') lines.push(...names.map((n) => `use ${n}`));
        else lines.push(`use ${module}.${names.length === 1 ? names[0] : `{${names.sort(byLetters).join(', ')}}`}`);
      }
    }
    if (lines.length === 0) return;
    const last = uses.at(-1);
    if (last) {
      const end = this.#source.indexOf('\n', last.to);
      const at = end < 0 ? this.#source.length : end;
      this.#edits.push({ from: at, to: at, insert: lines.map((l) => `\n${l}`).join('') });
    } else {
      // After the comment on the file.
      const at = /^(?:\/\/!.*\n|\s*\n)*/.exec(this.#source)![0].length;
      this.#edits.push({ from: at, to: at, insert: `${lines.join('\n')}\n\n` });
    }
  }

  /** What an input of a flow, or a field of it, begins with, as this file says it. */
  #start(flow: FlowShape, index: number, fields: readonly string[] = []): string | undefined {
    const whole = kindOf(flow, index, this.#files);
    const kind = whole && insideOf(whole, fields);
    if (!whole || !kind) return undefined;
    const keys = keysOf(flow, index, this.#files);
    return literal(kind, (module, name) => this.#named(module, name), (way) => firstOf(whole, keys, [...fields, ...way]));
  }

  // ---- the text ----

  /** The lines of a `let`, with the attributes above it and, to move it, its comments. */
  #block(index: number, comments: boolean): { from: number; to: number } {
    const span = this.#range(this.#shape.lets[index]!.span);
    let from = this.#source.lastIndexOf('\n', span.from - 1) + 1;
    const end = this.#source.indexOf('\n', span.to);
    if (this.#source.slice(from, span.from).trim() !== '' || end < 0 || !/^\s*(?:\/\/.*)?$/.test(this.#source.slice(span.to, end))) {
      throw new Trouble('一行に一つずつ書いてある所だけを直せます。整形（⇧⌥F）してから、もう一度してください');
    }
    for (;;) {
      const above = this.#source.lastIndexOf('\n', from - 2) + 1;
      const line = this.#source.slice(above, from).trim();
      if (from === 0 || !(line.startsWith('@') || comments && line.startsWith('//'))) break;
      from = above;
    }
    return { from, to: end + 1 };
  }

  /** All changes of the text, once the steps are done. */
  changes(): Edit[] {
    this.#feedback();
    this.#writeInputs();
    this.#writeUses();
    const { lets, output } = this.#shape;
    const first = lets[0]?.span ?? output?.span;
    if (!first) throw new Trouble('出力の式を書いてから、もう一度してください');
    const start = this.#range(first).from;
    const head = this.#source.slice(this.#source.lastIndexOf('\n', start - 1) + 1, start);
    const alone = head.trim() === '';
    const indent = alone ? head : `${/^\s*/.exec(head)![0]}  `;

    // Lines that move are cut out with the changes in them, and put in again elsewhere.
    const pieces = new Map<Line, string>();
    for (const line of this.#lines) {
      if (line.index === undefined) pieces.set(line, `${indent}${line.text!}\n`);
      if (!line.moved) continue;
      const { from, to } = this.#block(line.index!, true);
      const inside = this.#edits.filter((e) => e.from >= from && e.to <= to);
      this.#edits = this.#edits.filter((e) => !inside.includes(e));
      pieces.set(line, apply(this.#source, inside, from, to));
      this.#edits.push({ from, to, insert: '' });
    }
    let after: number | undefined;
    this.#lines.forEach((line, i) => {
      const piece = pieces.get(line);
      if (piece === undefined) {
        after = this.#block(line.index!, false).to;
        return;
      }
      const next = this.#lines.slice(i).find((l) => !pieces.has(l));
      const beside = line.leads && next ? this.#block(next.index!, true).from : after;
      if (beside !== undefined) {
        this.#edits.push({ from: beside, to: beside, insert: piece });
      } else if (next) {
        const at = this.#block(next.index!, true).from;
        this.#edits.push({ from: at, to: at, insert: piece });
      } else if (lets.length > 0) {
        const at = this.#block(lets.length - 1, false).to;
        this.#edits.push({ from: at, to: at, insert: piece });
      } else if (alone) {
        const at = start - head.length;
        this.#edits.push({ from: at, to: at, insert: piece });
      } else {
        this.#edits.push({ from: start, to: start, insert: piece });
      }
    });
    if (lets.length === 0 && !alone && pieces.size > 0) {
      // The body was on one line.
      const [open, close] = [this.#range(this.#shape.body_span!).from + 1, this.#range(this.#shape.body_span!).to - 1];
      const end = this.#range(output!.span).to;
      this.#edits.unshift({ from: open, to: start, insert: '\n' });
      this.#edits.push({ from: start, to: start, insert: indent }, { from: end, to: close, insert: `\n${/^\s*/.exec(head)![0]}` });
    }
    return this.#edits;
  }

  /** `^` stands before a name exactly while its `let` is not above. */
  #feedback(): void {
    if (!this.#lines.some((l) => l.moved)) return;
    this.#lines.forEach((line, i) => {
      for (const slot of line.slots) for (const read of slot.reads) {
        const from = this.#lines.findIndex((l) => l.names.includes(read.name));
        if (!read.back || !read.shape || from < 0) continue;
        const { from: at, caret } = nameAt(this.#source, slot.from + read.from);
        if (from >= i && caret === undefined) {
          if (read.shape.fields && !this.#annotate(this.#lines[from]!)) throw new Trouble(`${read.name} の let に型を書いてから、もう一度してください`);
          this.#edits.push({ from: at, to: at, insert: '^' });
        }
        if (from < i && caret !== undefined) this.#edits.push({ from: caret, to: caret + 1, insert: '' });
      }
    });
  }
}

const reading = (name: string, back: boolean): Slot => ({ from: 0, to: 0, text: '', label: '', delayed: back, reads: [{ name, back, from: 0, to: 0 }] });

/** Fit to stand before a `+`: in brackets when an operator in it binds less, or a block is in it. */
export function sum(text: string): string {
  let inner = text;
  for (let last = ''; last !== inner;) inner = (last = inner).replace(/\([^(){}]*\)|\[[^[\]{}]*\]/g, '');
  return /^[\w.\s+\-*/^~]*$/.test(inner) && !/\b(?:if|match|as|at|in|par)\b/.test(inner) ? text : `(${text})`;
}

function balanced(text: string): boolean {
  const open: string[] = [];
  for (const c of text.replace(/"(?:[^"\\]|\\.)*"/g, '')) {
    if ('([{'.includes(c)) open.push(')]}'['([{'.indexOf(c)]!);
    else if (')]}'.includes(c) && open.pop() !== c || c === ',' && open.length === 0 || c === '"') return false;
  }
  return open.length === 0;
}

/** The text from `from` to `to` with the changes in it. Those at one place go in the order they were made. */
interface Edit { from: number; to: number; insert: string }

function apply(source: string, edits: readonly Edit[], from: number, to: number): string {
  let text = '';
  let at = from;
  for (const e of edits.map((e, i) => ({ ...e, i })).sort((a, b) => a.from - b.from || a.to - b.to || a.i - b.i)) {
    // Inside of what an earlier one took away.
    if (e.from < at && e.to <= at && e.insert === '') continue;
    text += source.slice(at, Math.max(at, e.from)) + e.insert;
    at = Math.max(at, e.to);
  }
  return text + source.slice(at, to);
}
