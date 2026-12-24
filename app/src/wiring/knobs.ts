// The knobs of the parts of a flow. In the code a part has a number, `filter~(osc1, 800.0)`, and the flow has no
// knob for it. To turn it while the flow sounds, the copy that is built for the ear gets an input for each such
// number. The code itself stays: the number goes there when the knob is let go.
import type { Knob } from '../audio/table.ts';
import { toRange } from '../compiler/places.ts';
import type { At, FlowShape, Tree } from '../compiler/protocol.ts';
import { namesOf } from '../compiler/names.ts';
import { idsOf } from './diagram.ts';

/** The knob of a part, by its box and input. With a dot in front: the flow may have a knob with the id `filter1.cutoff` itself. */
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

interface Edit { from: number; to: number; insert: string }

/** The same program for the ear. The numbers of the code are not in it, so that another number needs no new build. */
export function withKnobs(shape: FlowShape, shapes: readonly FlowShape[], files: Tree, held?: Held): Heard {
  const source = files[shape.file];
  if (source === undefined || !shape.read) return { files, parts: [] };
  const range = rangesOf(source);
  const open = headOf(source, range(shape.name_span).to);
  if (open === undefined) return { files, parts: [] };
  const parts: PartKnob[] = [];
  const edits: Edit[] = [];
  const inputs: string[] = [];
  /** Of those that are for a part. */
  const names: string[] = [];
  /** For who else calls it: a value for each input that it gets. */
  const blank: string[] = [];
  const ids = idsOf(shape);
  const values = [...shape.lets.map((l, i) => [ids[i], l.value] as const), ...(shape.output ? [['_out', shape.output] as const] : [])];
  for (const [box, value] of values) {
    if (box === undefined || value.kind !== 'flow') continue;
    const called = shapes.find((s) => s.path === value.flow);
    value.args.forEach((arg, i) => {
      const { ty = '', clock, name = '' } = arg.port ?? {};
      const { from, to } = range(arg.span);
      const text = source.slice(from, to);
      if (clock !== 'param' || !(ty === 'Bool' ? /^(?:true|false)$/ : NUMBER).test(text) || ty !== 'Bool' && !LIMITS[ty]) return;
      const id = partId(box, name);
      const built = `.${parts.length}`;
      let own = `${box}_${name}`.replace(/^_+/, 'part_').replace(/_+/g, '_').replace(/_$/, '');
      while (new RegExp(`\\b${own}\\b`).test(source) || inputs.some((n) => n.includes(` ${own}:`))) own += '_x';
      inputs.push(`${written(widest(ty, built))} ${own}: ${ty} at param`);
      names.push(own);
      edits.push({ from, to, insert: own });
      blank.push(widest(ty, built).default!);
      parts.push({ id, built, value: ty === 'Bool' ? Number(text === 'true') : Number(text.replaceAll('_', '')), knob: knobOf(id, name, ty, called && attributeOf(called, i, files)) });
    });
  }
  const all = new Map([[shape.file, edits]]);
  const built = `.${parts.length}`;
  const own = held && !edits.some((e) => held.file === shape.file && e.from <= held.from && held.to <= e.to) ? passHeld(shape, shapes, files, held, all) : undefined;
  if (held && own !== undefined) inputs.push(`${written(widest(held.knob.ty, built))} ${own}: ${held.knob.ty} at param`);
  if (inputs.length === 0) return { files, parts };
  // After what `passHeld` put there, and so in front of it.
  if (blank.length > 0) {
    for (const { file, at, none } of callsOf(shape, files)) {
      const list = editsOf(all, file);
      list.push({ from: at, to: at, insert: blank.join(', ') + (none && !list.some((e) => e.from === at && e.to === at) ? '' : ', ') });
    }
    const fields = names.map((own, i) => `${own}: ${blank[i]}`);
    for (const { file, at } of literalsOf(shape, files)) editsOf(all, file).push({ from: at, to: at, insert: `${fields.join(', ')}, ` });
  }
  // On the line of the bracket, so that a panic tells the same lines.
  edits.push({ from: open, to: open, insert: inputs.join(', ') + (shape.inputs.length > 0 ? ', ' : '') });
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

/** The text without the letters of its comments and strings, which keep their length. */
export const wordsOf = (text: string): string => text.replace(/"(?:[^"\\\n]|\\.)*"|\/\/[^\n]*/g, (m) => ' '.repeat(m.length));

export function knobOf(id: string, name: string, ty: string, keys: Record<string, string> | undefined): Knob {
  const number = (key: string, other: number) => (keys?.[key] === undefined ? other : Number(keys[key].replaceAll('_', '')));
  const words = (key: string) => (keys?.[key] ? JSON.parse(keys[key]) as string : '');
  const kind = ty === 'Bool' ? 'bool' : ty.startsWith('F') ? 'float' : 'integer';
  const step = number('step', kind === 'float' ? NaN : 1);
  return {
    id, label: words('label') || name, unit: words('unit'), kind, ranged: keys !== undefined || kind === 'bool', ty, offset: 0, input: name,
    min: number('min', 0), max: number('max', 1), initial: kind === 'bool' ? Number(keys?.default === 'true') : number('default', 0),
    ...(Number.isNaN(step) ? {} : { step }), scale: words('scale') === 'log' ? 'log' : 'linear',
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

/** Where the `default` of an input stands in the code, when it is written out as a number. */
export function defaultAt(flow: FlowShape, input: number, files: Tree): { from: number; to: number } | undefined {
  const source = files[flow.file] ?? '';
  const at = rangesOf(source);
  const from = input === 0 ? at(flow.name_span).to : at(flow.inputs[input - 1]!.span).to;
  // Comments and strings may have the same words.
  const words = wordsOf(source.slice(from, at(flow.inputs[input]!.span).from));
  const found = /@param\([^]*?\bdefault\s*:\s*(-?\d[\d_]*(?:\.[\d_]+)?|true|false)\s*(?=[,)])/.exec(words);
  if (!found) return undefined;
  const start = from + found.index + found[0].lastIndexOf(found[1]!);
  return { from: start, to: start + found[1]!.length };
}

/** The code with another `default` for an input, and the number that is written. `undefined`: there is no number to change. */
export function withDefault(flow: FlowShape, knob: Knob, files: Tree, value: number): { text: string; value: number } | undefined {
  const source = files[flow.file] ?? '';
  const input = flow.inputs.findIndex((i) => i.name === knob.input);
  const found = input < 0 ? undefined : defaultAt(flow, input, files);
  if (!found) return undefined;
  const text = inRange(knob, value);
  return { text: source.slice(0, found.from) + text + source.slice(found.to), value: knob.kind === 'bool' ? value : Number(text) };
}

/** A value of a knob as the code writes it. */
export function inRange(knob: Knob, value: number): string {
  const rough = numberOf(value, knob.ty);
  // The few figures may be over the end of the range (E0809).
  return knob.kind === 'float' && knob.ranged && (Number(rough) < knob.min || Number(rough) > knob.max) ? exact(value) : rough;
}

const exact = (value: number): string => Number(value.toPrecision(7)).toFixed(10).replace(/(\.\d+?)0+$/, '$1');

/** A value as the code writes it: four figures say all that an ear can tell. */
export function numberOf(value: number, ty: string): string {
  if (ty === 'Bool') return value ? 'true' : 'false';
  if (!ty.startsWith('F')) return String(Math.round(value));
  const text = Number(value.toPrecision(4)).toFixed(Math.max(1, Math.min(8, 4 - Math.ceil(Math.log10(Math.abs(value) || 1)))));
  return text.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '.0');
}
