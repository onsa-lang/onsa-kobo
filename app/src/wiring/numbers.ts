// The numbers in the code that a hand can turn (KT-29): which number is at a place, and between which ends it turns.
import { wordsOf } from '../compiler/names.ts';
import type { Knob } from '../audio/table.ts';
import { colours } from '../compiler/highlight.ts';
import { toRange } from '../compiler/places.ts';
import type { At, FlowShape, Tree } from '../compiler/protocol.ts';
import { defaultAt, firstOf, keysOf, kindOf, leavesOf, placesIn } from './kinds.ts';
import { knobOf, partsIn } from './knobs.ts';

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
    ({ file, from: place.from, to: place.to, value: Number(text.slice(place.from, place.to).replaceAll('_', '')), knob, kind, ...(flow && { flow: flow.path }) });
  /** One without a range turns as any other number does. */
  const boundless = (knob: Knob, { from, to }: { from: number; to: number }): Knob => ({ ...ends(Number(text.slice(from, to).replaceAll('_', '')), knob.ty), id: knob.id, label: knob.label, input: knob.input, path: knob.path });
  const own = shapes.filter((s) => s.file === file);

  for (const flow of own) {
    if (!has({ from: range(flow.name_span).to, to: flow.body_span ? range(flow.body_span).from : text.length })) continue;
    // The ends of a range are not heard, so only the `default` turns.
    for (const [i, { name }] of flow.inputs.entries()) {
      const all = defaultAt(flow, i, files);
      const kind = all && has(all) ? kindOf(flow, i, files) : undefined;
      const place = kind && placesIn(text.slice(all!.from, all!.to), kind, all!.from, [name]).find(has);
      if (!place) continue;
      const keys = keysOf(flow, i, files);
      const path = place.way.join('.');
      const knob = knobOf(path, leavesOf(kind, name, keys).find((leaf) => leaf.way.join('.') === path)!, firstOf(kind, keys, place.way.slice(1)));
      return made(place, knob.ranged ? knob : boundless(knob, place), 'default', flow);
    }
    if (flow.body_span) return undefined;
  }

  const flow = own.find((s) => s.body_span && has(range(s.body_span)));
  if (flow) {
    const part = partsIn(flow, shapes, files).find(has);
    if (part) return made(part, part.knob.ranged ? part.knob : boundless(part.knob, part), 'part', flow);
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
    id: '', label: '', group: '', path: '', unit: '', kind, ranged: true, min: value < 0 ? -end : 0, max: value < 0 ? 0 : end, initial: value,
    ...(kind === 'integer' && { step: 1 }), scale: 'linear', ty, offset: 0, input: '',
  };
}

