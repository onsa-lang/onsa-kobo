// The knobs of the parts of a flow. In the code a part has a number, `filter~(osc1, 800.0)`, and the flow has no
// knob for it. To turn it while the flow sounds, the copy that is built for the ear gets an input for each such
// number. The code itself stays: the number goes there when the knob is let go. The same goes for a switch, for the
// variant of an enum, and for each of them in a struct or an array.
import type { Knob } from '../audio/table.ts';
import { namesOf, wordsOf } from '../compiler/names.ts';
import { toRange } from '../compiler/places.ts';
import type { At, FlowShape, Tree } from '../compiler/protocol.ts';
import { idsOf } from './diagram.ts';
import type { End, Leaf } from './kinds.ts';
import { firstOf, keysOf, kindsOf, leavesOf, moduleOf, nameIn, placesIn, textOf } from './kinds.ts';

/** The knob of a part, by its box and the way from its input on. With a dot in front: the flow may have a knob with the id `filter1.cutoff` itself. */
export const partId = (box: string, input: string): string => `.${box}.${input}`;
export const isPart = (id: string): boolean => id.startsWith('.');

export interface PartKnob {
  id: string;
  /** Its id in the build, which is only a number: the code of a build has the ids in it, and stays the same when a box gets another name. */
  built: string;
  /** The value that the code has. It may be out of the range. */
  value: number;
  /** As the `@param` of the part says, for the eye and the hand. */
  knob: Knob;
}

/** A number in the body of a flow while a hand has it (numbers.ts). There is one at a time. */
export interface Held {
  id: string;
  file: string;
  /** Where the number is in the file, also after another one was written there. */
  from: number;
  to: number;
  knob: Knob;
  value: number;
  /** The flows that cannot be built with an input in its place: they get it when it is in the code. */
  refused: Set<string>;
}

export interface Heard {
  files: Tree;
  parts: PartKnob[];
  /** What is an input in these files too, by the id that it has there. */
  held?: { built: string; of: Held };
}

const LIMITS: Record<string, [string, string]> = {
  F32: ['-1000000000.0', '1000000000.0'], F64: ['-1000000000.0', '1000000000.0'],
  I8: ['-128', '127'], I16: ['-32768', '32767'], I32: ['-2147483648', '2147483647'], U8: ['0', '255'], U16: ['0', '65535'], U32: ['0', '4294967295'],
};
const NUMBER = /^-?\d[\d_]*(?:\.[\d_]+)?$/;

/** The `@param` of an input of the copy. Without the range of the part: the code may have a number out of it, and that is what has to be heard. */
const widest = (ty: string, id: string): Record<string, string> =>
  ({ ...(ty === 'Bool' ? { default: 'false' } : { min: LIMITS[ty]![0], max: LIMITS[ty]![1], default: ty.startsWith('F') ? '0.0' : '0' }), id: `"${id}"` });

/** One of the many numbers of a large array is a matter of the code. A flow has at most 1024 knobs (E0809). */
const MOST = 256;

interface Edit { from: number; to: number; insert: string }

/** One value that the code gives to a part: an argument `at param`, or what is in it. */
export interface PartPlace {
  id: string;
  box: string;
  /** Of the argument. */
  index: number;
  from: number;
  to: number;
  kind: End;
  /** As the part says it. */
  knob: Knob;
}

/** Those of all the boxes of a flow, in the order of the code. */
export function partsIn(shape: FlowShape, shapes: readonly FlowShape[], files: Tree): PartPlace[] {
  const source = files[shape.file] ?? '';
  const range = rangesOf(source);
  const ids = idsOf(shape);
  const values = [...shape.lets.map((l, i) => [ids[i], l.value] as const), ...(shape.output ? [['_out', shape.output] as const] : [])];
  return values.flatMap(([box, value]) => {
    if (box === undefined || value.kind !== 'flow') return [];
    const called = shapes.find((s) => s.path === value.flow);
    return value.args.flatMap(({ port, span }, index): PartPlace[] => {
      const kind = port?.clock === 'param' ? kindsOf(files).of(port.ty ?? '', moduleOf(shape)) : undefined;
      if (!port || !kind) return [];
      const { from, to } = range(span);
      const places = placesIn(source.slice(from, to), kind, from, [port.name]);
      if (places.length === 0 || places.length > MOST) return [];
      const keys = called && keysOf(called, index, files);
      const leaves = new Map(leavesOf(kind, port.name, keys).map((leaf) => [leaf.way.join('.'), leaf]));
      return places.map(({ way, ...place }) => {
        const path = way.join('.');
        const id = partId(box, path);
        return { id, box, index, ...place, knob: knobOf(id, leaves.get(path)!, firstOf(kind, keys, way.slice(1))) };
      });
    });
  });
}

/** What the word of the code is as the value of its knob. */
export const valueOf = (word: string, kind: End): number =>
  (kind.is === 'enum' ? kind.variants.findIndex((v) => v.name === word.replace(/^.*\./, '')) : kind.is === 'bool' ? Number(word === 'true') : Number(word.replaceAll('_', '')));

/** The same program for the ear. The numbers of the code are not in it, so that another number needs no new build. */
export function withKnobs(shape: FlowShape, shapes: readonly FlowShape[], files: Tree, held?: Held): Heard {
  const source = files[shape.file];
  if (source === undefined || !shape.read) return { files, parts: [] };
  const open = headOf(source, rangesOf(source)(shape.name_span).to);
  if (open === undefined) return { files, parts: [] };
  const parts: PartKnob[] = [];
  const edits: Edit[] = [];
  const inputs: string[] = [];
  /** Of those that are for a part. */
  const names: string[] = [];
  /** For who else calls it: a value for each input that it gets, as that file says it. */
  const blank: ((file: string) => string)[] = [];
  /** What a file has to name for that. */
  const wanted = new Map<string, Set<string>>();
  let sites: { calls: ReturnType<typeof callsOf>; literals: ReturnType<typeof literalsOf> } | undefined;
  const others = () => sites ??= { calls: callsOf(shape, files), literals: literalsOf(shape, files) };
  for (const { id, box, from, to, kind, knob } of partsIn(shape, shapes, files)) {
    const text = source.slice(from, to);
    const built = `.${parts.length}`;
    let own = `${box}_${knob.path.replaceAll('.', '_')}`.replace(/^_+/, 'part_').replace(/_+/g, '_').replace(/_$/, '');
    while (new RegExp(`\\b${own}\\b`).test(source) || inputs.some((n) => n.includes(` ${own}:`))) own += '_x';
    if (kind.is === 'enum') {
      if (!kind.knob || [...others().calls, ...others().literals].some(({ file }) => !nameIn(file, kind, files))) continue;
      const [ty, first] = [text.replace(/\.\w+$/, ''), kind.variants[0]!.name];
      inputs.push(`${written({ default: `${ty}.${first}`, id: `"${built}"` })} ${own}: ${ty} at param`);
      blank.push((file) => {
        const { words, use } = nameIn(file, kind, files)!;
        if (use) wanted.set(file, (wanted.get(file) ?? new Set()).add(`use ${use.module}.${use.name}`));
        return `${words}.${first}`;
      });
    } else {
      inputs.push(`${written(widest(kind.ty, built))} ${own}: ${kind.ty} at param`);
      blank.push(() => widest(kind.ty, built).default!);
    }
    names.push(own);
    edits.push({ from, to, insert: own });
    parts.push({ id, built, value: valueOf(text, kind), knob });
  }
  const all = new Map([[shape.file, edits]]);
  const built = `.${parts.length}`;
  const own = held && !edits.some((e) => held.file === shape.file && e.from <= held.from && held.to <= e.to) ? passHeld(shape, shapes, files, held, all) : undefined;
  if (held && own !== undefined) inputs.push(`${written(widest(held.knob.ty, built))} ${own}: ${held.knob.ty} at param`);
  if (inputs.length === 0) return { files, parts };
  // After what `passHeld` put there, and so in front of it.
  if (blank.length > 0) {
    for (const { file, at, none } of others().calls) {
      const list = editsOf(all, file);
      list.push({ from: at, to: at, insert: blank.map((b) => b(file)).join(', ') + (none && !list.some((e) => e.from === at && e.to === at) ? '' : ', ') });
    }
    for (const { file, at } of others().literals) editsOf(all, file).push({ from: at, to: at, insert: `${names.map((own, i) => `${own}: ${blank[i]!(file)}`).join(', ')}, ` });
  }
  // On the line of the bracket, so that a panic tells the same lines. For that a `use` comes last of all.
  edits.push({ from: open, to: open, insert: inputs.join(', ') + (shape.inputs.length > 0 ? ', ' : '') });
  for (const [file, uses] of wanted) editsOf(all, file).push({ from: files[file]!.length, to: files[file]!.length, insert: `\n${[...uses].join('\n')}\n` });
  const changed = Object.fromEntries([...all].map(([file, list]) => [file, applied(files[file]!, list)]));
  return { files: { ...files, ...changed }, parts, ...(held && own !== undefined && { held: { built, of: held } }) };
}

/**
 * Where the arguments of each call of the flow begin. `none`: it has none. What the compiler tells of a body has only
 * the boxes, so the words are looked at.
 */
function callsOf(callee: FlowShape, files: Tree): { file: string; at: number; none: boolean }[] {
  return namesIn(callee, '~\\s*\\(', files).map(({ file, at }) => ({ file, at, none: /^\s*\)/.test(wordsOf(files[file]!).slice(at)) }));
}

/** After the bracket of each `tone.Params { … }`, which names all the inputs: the tests have such. Not a body after a type. */
function literalsOf(callee: FlowShape, files: Tree): { file: string; at: number }[] {
  return namesIn(callee, '\\.Params\\s*\\{', files).filter(({ before }) => !/->\s*$/.test(before));
}

/** Where the text goes on after the name of the flow and what follows it, and what stands before them. */
function namesIn(callee: FlowShape, then: string, files: Tree): { file: string; at: number; before: string }[] {
  const module = callee.path.slice(0, -callee.name.length - 1);
  return Object.entries(files).filter(([file]) => file.endsWith('.onsa')).flatMap(([file, text]) => {
    const plain = file === callee.file || namesOf(text).uses.some((u) => u.module === module && u.names.includes(callee.name));
    const words = wordsOf(text);
    return [...words.matchAll(new RegExp(`(?<![\\w.])((?:\\w+\\.)*)${callee.name}${then}`, 'g'))].flatMap((m) => {
      if (m[1] ? !`.${module}.`.endsWith(`.${m[1]}`) : !plain) return [];
      return [{ file, at: m.index + m[0].length, before: words.slice(0, m.index) }];
    });
  });
}

const editsOf = (all: Map<string, Edit[]>, file: string): Edit[] => {
  const list = all.get(file) ?? [];
  all.set(file, list);
  return list;
};

const rangesOf = (source: string) => ([line, col, end_line, end_col]: At) => toRange(source, { line, col, end_line, end_col });

/** Where two begin at one place, what is put in comes before what is put in the place of something. */
const applied = (text: string, edits: Edit[]): string =>
  edits.sort((a, b) => b.from - a.from || b.to - a.to).reduce((all, e) => all.slice(0, e.from) + e.insert + all.slice(e.to), text);

/**
 * Puts a name in the place of the number, and hands its value down from the flow that sounds to the flow that has it:
 * each flow between the two gets an input, and each call one more argument. Returns the name. `undefined`: the flow
 * that sounds does not have the number in it. Only the words are looked at; what is wrong then does not compile, and
 * the number is heard when it is in the code.
 */
function passHeld(top: FlowShape, shapes: readonly FlowShape[], files: Tree, held: Held, all: Map<string, Edit[]>): string | undefined {
  const bodies = shapes.flatMap((flow) => {
    const text = files[flow.file];
    return text === undefined || !flow.body_span ? [] : [{ flow, text, ...rangesOf(text)(flow.body_span) }];
  });
  const owner = bodies.find((b) => b.flow.file === held.file && b.from <= held.from && held.to <= b.to);
  if (!owner || !LIMITS[held.knob.ty]) return undefined;
  const calls = ({ text, from, to }: typeof owner, names: string) => [...wordsOf(text).slice(from, to).matchAll(new RegExp(`\\b(?:${names})~\\s*\\(`, 'g'))].map((m) => from + m.index + m[0].length);
  const between = new Set([owner]);
  const names = () => [...between].map((b) => b.flow.name).join('|');
  for (let size = 0; size < between.size;) {
    size = between.size;
    for (const body of bodies) if (calls(body, names()).length > 0) between.add(body);
  }
  if (![...between].some((b) => b.flow === top)) return undefined;
  let own = 'in_hand';
  while (Object.values(files).some((text) => text.includes(own))) own += '_x';
  const heads = new Map([...between].map(({ flow, text }) => [flow, headOf(text, rangesOf(text)(flow.name_span).to)]));
  if ([...heads.values()].includes(undefined)) return undefined;
  for (const body of between) {
    const { flow, text } = body;
    const edits = editsOf(all, flow.file);
    for (const { file, at } of literalsOf(flow, files)) editsOf(all, file).push({ from: at, to: at, insert: `${own}: ${widest(held.knob.ty, '').default}, ` });
    if (flow !== top) {
      // What is exported has no input at `param` without its attribute.
      const head = heads.get(flow)!;
      edits.push({ from: head, to: head, insert: `${flow.export ? `${written(widest(held.knob.ty, '.0'))} ` : ''}${own}: ${held.knob.ty} at param${flow.inputs.length > 0 ? ', ' : ''}` });
    }
    for (const at of calls(body, names())) edits.push({ from: at, to: at, insert: /^\s*\)/.test(text.slice(at)) ? own : `${own}, ` });
  }
  all.get(held.file)!.push({ from: held.from, to: held.to, insert: own });
  return own;
}

/** A knob as the code says it. `first`: the word of the code that it begins with. */
export function knobOf(id: string, { way, kind, keys, label, group }: Leaf, first: string): Knob {
  const number = (key: string) => (NUMBER.test(keys?.[key] ?? '') ? Number(keys![key]!.replaceAll('_', '')) : undefined);
  const own = { id, label, group, unit: textOf(keys?.['unit']), input: way[0]!, path: way.join('.'), offset: 0, initial: valueOf(first, kind) };
  if (kind.is === 'enum') {
    const choices = kind.variants.map(({ label }, value) => ({ value, label }));
    return { ...own, kind: 'choice', choices, ranged: true, ty: 'U32', min: 0, max: choices.length - 1, step: 1, scale: 'linear' };
  }
  const { ty } = kind;
  if (kind.is === 'bool') return { ...own, kind: 'bool', ranged: true, ty, min: 0, max: 1, step: 1, scale: 'linear' };
  const [min, max, step] = [number('min'), number('max'), number('step') ?? (ty.startsWith('F') ? undefined : 1)];
  return {
    ...own, kind: ty.startsWith('F') ? 'float' : 'integer', ranged: min !== undefined && max !== undefined, ty, min: min ?? 0, max: max ?? 1,
    ...(step === undefined ? {} : { step }), scale: textOf(keys?.['scale']) === 'log' ? 'log' : 'linear',
  };
}

/** Right after the `(` of the inputs. */
export function headOf(source: string, from: number): number | undefined {
  const found = /^\s*\(/.exec(source.slice(from));
  return found ? from + found[0].length : undefined;
}

export const written = (keys: Record<string, string>): string => `@param(${Object.entries(keys).map(([k, v]) => `${k}: ${v}`).join(', ')})`;

/** The `@param` of an input, when all in it is written out: a name in it would mean nothing in another file. */
export function attributeOf(flow: FlowShape, input: number, files: Tree): Record<string, string> | undefined {
  const source = files[flow.file] ?? '';
  const at = ([line, col, end_line, end_col]: At) => toRange(source, { line, col, end_line, end_col });
  const before = source.slice(input === 0 ? at(flow.name_span).to : at(flow.inputs[input - 1]!.span).to, at(flow.inputs[input]!.span).from).replace(/(^|\s)\/\/.*/g, '');
  const body = /@param\(((?:"(?:[^"\\]|\\.)*"|[^"()])*)\)\s*$/.exec(before)?.[1];
  if (body === undefined) return undefined;
  const keys: Record<string, string> = {};
  const one = /\s*(\w+)\s*:\s*("(?:[^"\\]|\\.)*"|-?\d[\d_]*(?:\.[\d_]+)?|true|false)\s*(?:,|$)/y;
  while (one.lastIndex < body.trimEnd().length) {
    const m = one.exec(body);
    if (!m) return undefined;
    if (m[1] !== 'id') keys[m[1]!] = m[2]!;
  }
  return 'default' in keys ? keys : undefined;
}

/** A value of a knob as the code writes it. */
export function inRange(knob: Knob, value: number): string {
  const rough = numberOf(value, knob.ty);
  // The few figures may be over the end of the range (E0809).
  return knob.kind === 'float' && knob.ranged && (Number(rough) < knob.min || Number(rough) > knob.max) ? exact(value) : rough;
}

/** A value of a knob in the place of the word `old` of the code. */
export const wordOf = (knob: Knob, value: number, old: string, kind: End): string =>
  (kind.is === 'enum' ? old.replace(/\w+$/, (name) => kind.variants[value]?.name ?? name) : inRange(knob, value));

const exact = (value: number): string => Number(value.toPrecision(7)).toFixed(10).replace(/(\.\d+?)0+$/, '$1');

/** A value as the code writes it: four figures say all that an ear can tell. */
export function numberOf(value: number, ty: string): string {
  if (ty === 'Bool') return value ? 'true' : 'false';
  if (!ty.startsWith('F')) return String(Math.round(value));
  const text = Number(value.toPrecision(4)).toFixed(Math.max(1, Math.min(8, 4 - Math.ceil(Math.log10(Math.abs(value) || 1)))));
  return text.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '.0');
}
