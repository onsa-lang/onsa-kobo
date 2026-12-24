// The numbers in the code that a hand can turn (KT-29): which number is at a place, and between which ends it turns.
import type { Knob } from '../audio/table.ts';
import { colours } from '../compiler/highlight.ts';
import { toRange } from '../compiler/places.ts';
import type { At, FlowShape, Tree, ValueShape } from '../compiler/protocol.ts';
import { idsOf } from './diagram.ts';
import { attributeOf, defaultAt, knobOf, partId, wordsOf } from './knobs.ts';

export interface CodeNumber {
  file: string;
  from: number;
  to: number;
  value: number;
  /** The ends, the scale and the unit for the hand. */
  knob: Knob;
  /** Which kind it is. `part`: the code gives it to a knob of a part. `default`: of an input of the flow. `body`: any other in a flow. `other`: outside of the flows. */
  kind: 'part' | 'default' | 'body' | 'other';
  /** The flow that it is in. */
  flow?: string;
}

const FLOAT = /^\d[\d_]*\.\d[\d_]*$/;
const PLAIN = /^-?\d[\d_]*(?:\.[\d_]+)?$/;

/** Whether the words at a place are a number that can be turned. It does not need the compiler. */
export function wordAt(text: string, at: number): { from: number; to: number } | undefined {
  const start = text.lastIndexOf('\n', at - 1) + 1;
  const end = text.indexOf('\n', at);
  const line = text.slice(start, end < 0 ? text.length : end);
  const word = colours(line).find((c) => c.colour === 'number' && start + c.from <= at && at <= start + c.to);
  return word && PLAIN.test(line.slice(word.from, word.to)) ? { from: start + word.from, to: start + word.to } : undefined;
}

/** `files` are those that the shapes were made from. */
export function numberAt(shapes: readonly FlowShape[], files: Tree, file: string, at: number): CodeNumber | undefined {
  const text = files[file];
  const word = text === undefined || !file.endsWith('.onsa') ? undefined : wordAt(text, at);
  if (!word || text === undefined) return undefined;
  const range = ([line, col, end_line, end_col]: At) => toRange(text, { line, col, end_line, end_col });
  const has = (outer: { from: number; to: number }) => outer.from <= word.from && word.to <= outer.to;
  const made = (place: { from: number; to: number }, knob: Knob, kind: CodeNumber['kind'], flow?: FlowShape): CodeNumber =>
    ({ file, ...place, value: Number(text.slice(place.from, place.to).replaceAll('_', '')), knob, kind, ...(flow && { flow: flow.path }) });
  const own = shapes.filter((s) => s.file === file);

  for (const flow of own) {
    if (!has({ from: range(flow.name_span).to, to: flow.body_span ? range(flow.body_span).from : text.length })) continue;
    // The ends of a range are not heard, so only the `default` turns.
    for (const [i, { name, ty = '' }] of flow.inputs.entries()) {
      const place = defaultAt(flow, i, files);
      const keys = place && has(place) ? attributeOf(flow, i, files) : undefined;
      if (keys) return made(place!, knobOf(name, name, ty, keys), 'default', flow);
    }
    if (flow.body_span) return undefined;
  }

  const flow = own.find((s) => s.body_span && has(range(s.body_span)));
  if (flow) {
    const ids = idsOf(flow);
    const values: [string | undefined, ValueShape][] = [...flow.lets.map((l, i): [string | undefined, ValueShape] => [ids[i], l.value]), ...(flow.output ? [['_out', flow.output] as [string, ValueShape]] : [])];
    for (const [id, value] of values) {
      if (value.kind !== 'flow' || id === undefined) continue;
      const index = value.args.findIndex((a) => has(range(a.span)));
      const { port, span } = value.args[index] ?? {};
      if (port?.clock !== 'param' || !span || !PLAIN.test(text.slice(range(span).from, range(span).to))) continue;
      const called = shapes.find((s) => s.path === value.flow);
      const knob = knobOf(partId(id, port.name), port.name, port.ty ?? 'F32', called && attributeOf(called, index, files));
      const place = range(span);
      const now = Number(text.slice(place.from, place.to).replaceAll('_', ''));
      return made(place, knob.ranged ? knob : { ...ends(now, port.ty ?? 'F32'), id: knob.id, label: knob.label, input: knob.input }, 'part', flow);
    }
  }
  const literal = text.slice(word.from, word.to);
  // A whole number says how many or which one, far more often than how much.
  if (!FLOAT.test(literal) || /@\w+\([^()\n]*$/.test(wordsOf(text.slice(text.lastIndexOf('\n', word.from - 1) + 1, word.from)))) return undefined;
  return made(word, ends(Number(literal.replaceAll('_', '')), 'F32'), flow ? 'body' : 'other', flow);
}

/** From 0 to at least twice the number, to a round end: a number that no `@param` speaks of has no ends of its own. The sign stays. */
function ends(value: number, ty: string): Knob {
  const size = 2 * Math.abs(value) || 1;
  const ten = 10 ** Math.floor(Math.log10(size) + 1e-9);
  const end = Number((ten * [1, 2, 5, 10].find((n) => n * ten >= size * (1 - 1e-9))!).toPrecision(1));
  const kind = ty.startsWith('F') ? 'float' : 'integer';
  return {
    id: '', label: '', unit: '', kind, ranged: true, min: value < 0 ? -end : 0, max: value < 0 ? 0 : end, initial: value,
    ...(kind === 'integer' && { step: 1 }), scale: 'linear', ty, offset: 0, input: '',
  };
}

