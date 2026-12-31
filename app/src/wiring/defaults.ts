// The value of a knob becomes its `default` in the code (KD-6). Where it is one of many in a struct or an array, the
// `default` that says it may be of a field, and then all who have that struct would hear of it. The outermost one is the
// one that counts (onsalang spec §11.7), so it goes to the input, with all the others as they stand.
import type { Knob } from '../audio/table.ts';
import { toRange } from '../compiler/places.ts';
import type { FlowShape, Tree } from '../compiler/protocol.ts';
import { withUses } from './gather.ts';
import type { Named } from './gather.ts';
import { defaultAt, firstOf, insideOf, keysOf, kindOf, literal, nameIn, paramAt, withWord, wordIn } from './kinds.ts';
import { valueOf, wordOf } from './knobs.ts';

/** The code with another `default` for a knob, and the value that is written. `undefined`: what is there is not written out. */
export function withDefault(flow: FlowShape, knob: Knob, files: Tree, value: number): { text: string; value: number } | undefined {
  const source = files[flow.file] ?? '';
  const input = flow.inputs.findIndex((i) => i.name === knob.input);
  const kind = input < 0 ? undefined : kindOf(flow, input, files);
  if (!kind) return undefined;
  const way = knob.path.split('.').slice(1);
  const last = insideOf(kind, way);
  if (!last || last.is === 'struct' || last.is === 'array') return undefined;
  const done = (text: string, word: string) => ({ text, value: knob.kind === 'float' || knob.kind === 'integer' ? valueOf(word, last) : value });

  const at = defaultAt(flow, input, files);
  if (at) {
    const words = withWord(source.slice(at.from, at.to), kind, way, (old, kind) => wordOf(knob, value, old, kind));
    return words === undefined ? undefined : done(source.slice(0, at.from) + words + source.slice(at.to), wordIn(words, kind, way)!);
  }
  // A plain input without one has no range either.
  if (way.length === 0 && kind.is !== 'enum') return undefined;
  const wanted: Named[] = [];
  let shut = false;
  const say = (module: string, name: string) => {
    const named = nameIn(flow.file, { module, name }, files);
    if (!named) shut = true;
    if (named?.use) wanted.push(named.use);
    return named?.words ?? name;
  };
  const keys = keysOf(flow, input, files);
  const path = way.join('.');
  const word = wordOf(knob, value, last.is === 'enum' ? last.variants[0]!.name : '', last);
  const words = `default: ${literal(kind, say, (to) => (to.join('.') === path ? word : firstOf(kind, keys, to)))}`;
  if (shut) return undefined;
  const there = paramAt(flow, input, files);
  if (there) {
    const inside = source.slice(there.from, there.to);
    const text = inside.trim() === '' ? words : `${inside.trimEnd().replace(/,$/, '')}, ${words}${/\s*$/.exec(inside)![0]}`;
    return done(withUses(source.slice(0, there.from) + text + source.slice(there.to), wanted), word);
  }
  const [line, col, end_line, end_col] = flow.inputs[input]!.span;
  const { from } = toRange(source, { line, col, end_line, end_col });
  const indent = /(?<=\n)[ \t]*$/.exec(source.slice(0, from))?.[0];
  return done(withUses(`${source.slice(0, from)}@param(${words})${indent === undefined ? ' ' : `\n${indent}`}${source.slice(from)}`, wanted), word);
}
