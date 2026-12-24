// The knobs of the parts of a flow. In the code a part has a number, `filter~(osc1, 800.0)`, and the flow has no
// knob for it. To turn it while the flow sounds, the copy that is built for the ear gets an input for each such
// number. The code itself stays: the number goes there when the knob is let go.
import type { Knob } from '../audio/table.ts';
import { toRange } from '../compiler/places.ts';
import type { At, FlowShape, Tree } from '../compiler/protocol.ts';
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

export interface Heard {
  files: Tree;
  parts: PartKnob[];
}

const LIMITS: Record<string, [string, string]> = {
  F32: ['-1000000000.0', '1000000000.0'], F64: ['-1000000000.0', '1000000000.0'],
  I8: ['-128', '127'], I16: ['-32768', '32767'], I32: ['-2147483648', '2147483647'], U8: ['0', '255'], U16: ['0', '65535'], U32: ['0', '4294967295'],
};
const NUMBER = /^-?\d[\d_]*(?:\.[\d_]+)?$/;

/** The same program for the ear. The numbers of the code are not in it, so that another number needs no new build. */
export function withKnobs(shape: FlowShape, shapes: readonly FlowShape[], files: Tree): Heard {
  const source = files[shape.file];
  if (source === undefined || !shape.read) return { files, parts: [] };
  const range = ([line, col, end_line, end_col]: At) => toRange(source, { line, col, end_line, end_col });
  const open = headOf(source, range(shape.name_span).to);
  if (open === undefined) return { files, parts: [] };
  const parts: PartKnob[] = [];
  const edits: { from: number; to: number; insert: string }[] = [];
  const inputs: string[] = [];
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
      // Without the range of the part: the code may have a number out of it, and that is what has to be heard.
      const keys = { ...(ty === 'Bool' ? { default: 'false' } : { min: LIMITS[ty]![0], max: LIMITS[ty]![1], default: ty.startsWith('F') ? '0.0' : '0' }), id: `"${built}"` };
      let own = `${box}_${name}`.replace(/^_+/, 'part_').replace(/_+/g, '_').replace(/_$/, '');
      while (new RegExp(`\\b${own}\\b`).test(source) || inputs.some((n) => n.includes(` ${own}:`))) own += '_x';
      inputs.push(`${written(keys)} ${own}: ${ty} at param`);
      edits.push({ from, to, insert: own });
      parts.push({ id, built, value: ty === 'Bool' ? Number(text === 'true') : Number(text.replaceAll('_', '')), knob: knobOf(id, name, ty, called && attributeOf(called, i, files)) });
    });
  }
  if (parts.length === 0) return { files, parts };
  // On the line of the bracket, so that a panic tells the same lines.
  edits.push({ from: open, to: open, insert: inputs.join(', ') + (shape.inputs.length > 0 ? ', ' : '') });
  const text = edits.sort((a, b) => b.from - a.from).reduce((all, e) => all.slice(0, e.from) + e.insert + all.slice(e.to), source);
  return { files: { ...files, [shape.file]: text }, parts };
}

function knobOf(id: string, name: string, ty: string, keys: Record<string, string> | undefined): Knob {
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

/** The code with another `default` for an input, and the number that is written. `undefined`: there is no number to change. */
export function withDefault(flow: FlowShape, knob: Knob, files: Tree, value: number): { text: string; value: number } | undefined {
  const source = files[flow.file] ?? '';
  const at = ([line, col, end_line, end_col]: At) => toRange(source, { line, col, end_line, end_col });
  const input = flow.inputs.findIndex((i) => i.name === knob.input);
  if (input < 0) return undefined;
  const from = input === 0 ? at(flow.name_span).to : at(flow.inputs[input - 1]!.span).to;
  // Comments and strings may have the same words: they keep their length and lose their letters.
  const words = source.slice(from, at(flow.inputs[input]!.span).from).replace(/"(?:[^"\\\n]|\\.)*"|\/\/[^\n]*/g, (m) => ' '.repeat(m.length));
  const found = /@param\([^]*?\bdefault\s*:\s*(-?\d[\d_]*(?:\.[\d_]+)?|true|false)\s*(?=[,)])/.exec(words);
  if (!found) return undefined;
  const rough = numberOf(value, knob.ty);
  // The few figures may be over the end of the range (E0809).
  const text = knob.kind === 'float' && (Number(rough) < knob.min || Number(rough) > knob.max) ? exact(value) : rough;
  const start = from + found.index + found[0].lastIndexOf(found[1]!);
  return { text: source.slice(0, start) + text + source.slice(start + found[1]!.length), value: knob.kind === 'bool' ? value : Number(text) };
}

const exact = (value: number): string => Number(value.toPrecision(7)).toFixed(10).replace(/(\.\d+?)0+$/, '$1');

/** A value as the code writes it: four figures say all that an ear can tell. */
export function numberOf(value: number, ty: string): string {
  if (ty === 'Bool') return value ? 'true' : 'false';
  if (!ty.startsWith('F')) return String(Math.round(value));
  const text = Number(value.toPrecision(4)).toFixed(Math.max(1, Math.min(8, 4 - Math.ceil(Math.log10(Math.abs(value) || 1)))));
  return text.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '.0');
}
