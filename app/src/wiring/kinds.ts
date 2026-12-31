// What a type of the project is made of, as its declaration says: a knob may be of an enum, and an input may hold many
// knobs in a struct or an array (onsalang spec §11.7). And the values of such a type, as the code writes them. The
// compiler tells only the name of a type. std has none that a knob could be of.
import type { Module } from '../compiler/names.ts';
import { inBrackets, namesOf, split, wordsOf } from '../compiler/names.ts';
import { toRange } from '../compiler/places.ts';
import type { At, FlowShape, Tree } from '../compiler/protocol.ts';

/** What a `@param` says, by its keys, in the words of the code. */
export type Keys = Readonly<Record<string, string>>;

export interface Enum {
  is: 'enum';
  module: string;
  name: string;
  /** Those that hold nothing. */
  variants: { name: string; label: string }[];
  /** Whether a knob can be of it. */
  knob: boolean;
}
export type End = { is: 'number' | 'bool'; ty: string } | Enum;
export interface Struct { is: 'struct'; module: string; name: string; fields: { name: string; kind: Kind; keys?: Keys }[] }
export type Kind = End | Struct | { is: 'array'; of: Kind; count: number };

/** One value in a type: the way to it, and what the names on the way say. */
export interface Leaf {
  /** `['eq', '0', 'freq']` */
  way: string[];
  kind: End;
  keys?: Keys;
  label: string;
  group: string;
}

const SCALAR = /^(?:F32|F64|Bool|[IU](?:8|16|32))$/;
const NUMBER = /^-?\d[\d_]*(?:\.[\d_]+)?$/;
const cut = (path: string): [string, string] => [path.slice(0, Math.max(0, path.lastIndexOf('.'))), path.slice(path.lastIndexOf('.') + 1)];
const fileOf = (module: string): string => `${module.replaceAll('.', '/')}.onsa`;
export const moduleOf = (flow: FlowShape): string => cut(flow.path)[0];

export class Kinds {
  #files: Tree;
  #read = new Map<string, Module | undefined>();
  constructor(files: Tree) { this.#files = files; }

  /** `ty` as the compiler says it in a module: a type of another module has the path of that one in front. */
  of(ty: string, module: string): Kind | undefined {
    const [by, name] = cut(ty);
    // The compiler says the path of a type, and not how a file calls it.
    return ty.startsWith('[') ? this.#array(ty, module, (of) => this.of(of, module)) : SCALAR.test(ty) ? scalar(ty) : this.#declared(by || module, name);
  }

  /** What the name of a type in a file means. */
  #written(ty: string, module: string): Kind | undefined {
    if (ty.startsWith('[')) return this.#array(ty, module, (of) => this.#written(of, module));
    if (SCALAR.test(ty)) return scalar(ty);
    if (!/^[\w.]+$/.test(ty)) return undefined;
    const [by, name] = cut(ty);
    const { items = [], uses = [] } = this.names(module) ?? {};
    if (by === '' && items.some((i) => i.name === name)) return this.#declared(module, name);
    const use = uses.find((u) => u.names.includes(by || name));
    return use && this.#declared(by === '' ? use.module : [use.module, by].filter(Boolean).join('.'), name);
  }

  names(module: string): Module | undefined {
    if (!this.#read.has(module)) {
      const text = this.#files[fileOf(module)];
      this.#read.set(module, text === undefined ? undefined : namesOf(text));
    }
    return this.#read.get(module);
  }

  #array(ty: string, module: string, inside: (ty: string) => Kind | undefined): Kind | undefined {
    const [, words = '', size = ''] = /^\[([^]*);\s*(\w+)\]$/.exec(ty) ?? [];
    const of = inside(words.trim());
    // The compiler says the number, and a declaration may have the name of a constant.
    const count = /^\d/.test(size) ? size : new RegExp(`^(?:pub |priv )?const ${size}\\b[^=\\n]*=\\s*(\\d[\\d_]*)\\s*(?://.*)?$`, 'm').exec(this.#files[fileOf(module)] ?? '')?.[1];
    return of && count !== undefined && Number(count.replaceAll('_', '')) > 0 ? { is: 'array', of, count: Number(count.replaceAll('_', '')) } : undefined;
  }

  #declared(module: string, name: string): Kind | undefined {
    const item = this.names(module)?.items.find((i) => i.name === name);
    if (item?.kind === 'enum') {
      const variants = item.members.filter((m) => m.kind === 'variant').map(({ name, head, param }) => ({ name, head, label: textOf(keysIn(param)?.['label']) || name }));
      const plain = variants.filter((v) => v.head === '').map(({ name, label }) => ({ name, label }));
      return plain.length > 0 ? { is: 'enum', module, name, variants: plain, knob: /\bOrdinal\b/.test(item.head) && variants.length > 1 } : undefined;
    }
    const own = item?.members.filter((m) => m.kind === 'field') ?? [];
    if (item?.kind !== 'struct' || item.head.startsWith('[') || own.length === 0 || own.some((f) => f.visible === 'priv')) return undefined;
    const fields = own.flatMap(({ name, head, param }) => {
      const kind = this.#written(/^:\s*([^=]*?)\s*(?:=|$)/.exec(head)?.[1] ?? '', module);
      const keys = keysIn(param);
      return kind ? [{ name, kind, ...(keys && { keys }) }] : [];
    });
    return fields.length === own.length ? { is: 'struct', module, name, fields } : undefined;
  }
}

const scalar = (ty: string): Kind => ({ is: ty === 'Bool' ? 'bool' : 'number', ty });

const known = new WeakMap<Tree, Kinds>();
/** Of the sources as they were checked, which stay as they are. */
export function kindsOf(files: Tree): Kinds {
  const kinds = known.get(files) ?? new Kinds(files);
  known.set(files, kinds);
  return kinds;
}

export const kindOf = (flow: FlowShape, input: number, files: Tree): Kind | undefined => kindsOf(files).of(flow.inputs[input]?.ty ?? '', moduleOf(flow));

/** How a file names a type of a module, and the `use` that it lacks for that. `undefined`: it has another one of that name. */
export function nameIn(file: string, { module, name }: { module: string; name: string }, files: Tree): { words: string; use?: { module: string; name: string } } | undefined {
  const own = file.replace(/\.onsa$/, '').replaceAll('/', '.');
  const { items, uses } = kindsOf(files).names(own)!;
  if (module === own || uses.some((u) => u.module === module && u.names.includes(name))) return { words: name };
  if (uses.some((u) => u.names.some((n) => [u.module, n].filter(Boolean).join('.') === module))) return { words: `${module.split('.').at(-1)}.${name}` };
  return items.some((i) => i.name === name) || uses.some((u) => u.names.includes(name)) ? undefined : { words: name, use: { module, name } };
}

/** A string of the code. `''`: there is none, or it is more than its letters. */
export function textOf(words: string | undefined): string {
  try {
    return words === undefined ? '' : String(JSON.parse(words));
  } catch {
    return '';
  }
}

export function keysIn(param: string | undefined): Keys | undefined {
  if (param === undefined) return undefined;
  const bare = param.replace(/"(?:[^"\\\n]|\\.)*"|\/\/[^\n]*/g, (m) => (m.startsWith('"') ? m : ' '.repeat(m.length)));
  return Object.fromEntries(split(bare).flatMap((part) => {
    const found = /^\s*(\w+)\s*:\s*([^]*?)\s*$/.exec(part);
    return found ? [[found[1]!, found[2]!]] : [];
  }));
}

/** What is between the brackets of the `@param` of an input. */
export function paramAt(flow: FlowShape, input: number, files: Tree): { from: number; to: number } | undefined {
  const source = files[flow.file] ?? '';
  const at = ([line, col, end_line, end_col]: At) => toRange(source, { line, col, end_line, end_col });
  const from = input === 0 ? at(flow.name_span).to : at(flow.inputs[input - 1]!.span).to;
  const found = inBrackets(source.slice(from, at(flow.inputs[input]!.span).from), /@param\s*\(/);
  return found && { from: from + found.from, to: from + found.to };
}

/** Where the `default` of an input stands in the code. */
export function defaultAt(flow: FlowShape, input: number, files: Tree): Place | undefined {
  const at = paramAt(flow, input, files);
  const words = wordsOf(files[flow.file] ?? '');
  return at && pieces(words, at.from, at.to, ',').flatMap(({ from, to }) => {
    const key = /^default\s*:\s*/.exec(words.slice(from, to));
    return key ? [{ from: from + key[0].length, to }] : [];
  })[0];
}

export function keysOf(flow: FlowShape, input: number, files: Tree): Keys | undefined {
  const at = paramAt(flow, input, files);
  return at && keysIn((files[flow.file] ?? '').slice(at.from, at.to));
}

// ---- what is in a type ----

/** All the values in a type, in the order of the code. A plain one is its only one. */
export function leavesOf(kind: Kind, name: string, keys?: Keys): Leaf[] {
  const found: Leaf[] = [];
  const go = (kind: Kind, way: string[], steps: string[], own: Keys | undefined) => {
    const last = steps.at(-1)!;
    if (kind.is === 'array') {
      for (let i = 0; i < kind.count; i++) go(kind.of, [...way, String(i)], [...steps.slice(0, -1), `${last} ${i + 1}`], own);
    } else if (kind.is === 'struct') {
      // One without an id is seen only when it has a label.
      const above = own?.['id'] === '""' && !textOf(own['label']) ? steps.slice(0, -1) : steps;
      for (const f of kind.fields) go(f.kind, [...way, f.name], [...above, textOf(f.keys?.['label']) || f.name], f.keys);
    } else found.push({ way, kind, ...(own && { keys: own }), label: last, group: steps.slice(0, -1).join('/') });
  };
  go(kind, [name], [textOf(keys?.['label']) || name], keys);
  return found;
}

/** What a way through a type leads to. */
export function insideOf(kind: Kind, [step, ...rest]: readonly string[]): Kind | undefined {
  if (step === undefined) return kind;
  const next = kind.is === 'array' ? kind.of : kind.is === 'struct' ? kind.fields.find((f) => f.name === step)?.kind : undefined;
  return next && insideOf(next, rest);
}

/** The number, the switch or the variant that a value begins with: what the outermost `default` says (§11.7), or what is next to zero. */
export function firstOf(kind: Kind, keys: Keys | undefined, way: readonly string[]): string {
  const given = keys?.['default'] === undefined ? undefined : wordIn(keys['default'], kind, way);
  // The name of a variant alone: another file may call its enum something else.
  if (given !== undefined) return insideOf(kind, way)!.is === 'enum' ? cut(given)[1] : given;
  const [step, ...rest] = way;
  if (kind.is === 'struct') {
    const field = kind.fields.find((f) => f.name === step)!;
    return firstOf(field.kind, field.keys, rest);
  }
  if (kind.is === 'array') return firstOf(kind.of, keys && Object.fromEntries(Object.entries(keys).filter(([k]) => k !== 'default')), rest);
  if (kind.is === 'enum') return kind.variants[0]?.name ?? '';
  if (kind.is === 'bool') return 'false';
  const end = (key: string) => (NUMBER.test(keys?.[key] ?? '') ? keys![key]! : undefined);
  const [min, max] = [end('min'), end('max')];
  if (min !== undefined && Number(min.replaceAll('_', '')) > 0) return min;
  if (max !== undefined && Number(max.replaceAll('_', '')) < 0) return max;
  return kind.ty.startsWith('F') ? '0.0' : '0';
}

/** A value in words. `say`: how the file names a type. `word`: what `firstOf` would say of one value. */
export function literal(kind: Kind, say: (module: string, name: string) => string, word: (way: string[]) => string, way: string[] = []): string {
  if (kind.is === 'struct') return `${say(kind.module, kind.name)} { ${kind.fields.map((f) => `${f.name}: ${literal(f.kind, say, word, [...way, f.name])}`).join(', ')} }`;
  if (kind.is === 'enum') return `${say(kind.module, kind.name)}.${word(way)}`;
  if (kind.is !== 'array') return word(way);
  const all = Array.from({ length: kind.count }, (_, i) => literal(kind.of, say, word, [...way, String(i)]));
  return all.length > 1 && all.every((one) => one === all[0]) ? `[${all[0]}; ${all.length}]` : `[${all.join(', ')}]`;
}

// ---- what is in the words of a value ----

interface Place { from: number; to: number }

/** At the marks outside of all brackets, without the spaces around. */
function pieces(words: string, from: number, to: number, marks: string): (Place & { mark: string })[] {
  const found: (Place & { mark: string })[] = [];
  let [depth, begin] = [0, from];
  for (let at = from; at <= to; at++) {
    const c = words[at] ?? '';
    if (at === to || depth === 0 && marks.includes(c)) {
      const part = words.slice(begin, at);
      if (part.trim() !== '') found.push({ from: begin + part.length - part.trimStart().length, to: begin + part.trimEnd().length, mark: at === to ? '' : c });
      begin = at + 1;
    } else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
  }
  return found;
}

/** The parts between the commas of `Name { … }`, when the text is that. */
export function fieldsIn(text: string): (Place & { name: string; short: boolean })[] | undefined {
  const words = wordsOf(text);
  const head = /^\s*[A-Za-z_][\w.]*\s*\{/.exec(words);
  if (!head || !words.trimEnd().endsWith('}')) return undefined;
  const found: (Place & { name: string; short: boolean })[] = [];
  for (const { from, to } of pieces(words, head[0].length, words.lastIndexOf('}'), ',')) {
    const named = /^(\w+)\s*(:\s*)?/.exec(words.slice(from, to));
    if (!named) return undefined;
    found.push({ from: named[2] === undefined ? from : from + named[0].length, to, name: named[1]!, short: named[2] === undefined });
  }
  return found;
}

/** Those of `[a, b]`, or the one of `[a; 4]`. */
function itemsIn(text: string): { places: Place[]; times: boolean } | undefined {
  const words = wordsOf(text);
  const from = /^\s*\[/.exec(words)?.[0].length;
  if (from === undefined || !words.trimEnd().endsWith(']')) return undefined;
  const places = pieces(words, from, words.lastIndexOf(']'), ',;');
  const times = places[0]?.mark === ';';
  return { places: times ? places.slice(0, 1) : places, times };
}

/** Whether one value stands there as it is, and not as the name of a constant or a sum. */
function written(text: string, kind: End): boolean {
  const words = text.trim();
  if (kind.is === 'enum') return /^(?:\w+\.)+\w+$/.test(words) && kind.variants.some((v) => v.name === cut(words)[1]);
  return (kind.is === 'bool' ? /^(?:true|false)$/ : NUMBER).test(words);
}

/** Where the values stand in the words, each with the way to it. Those that are not written out are left out, and those of `[a; 4]` too: one word there is of all. */
export function placesIn(text: string, kind: Kind, at = 0, way: string[] = []): (Place & { way: string[]; kind: End })[] {
  if (kind.is === 'struct') {
    return (fieldsIn(text) ?? []).flatMap((part) => {
      const field = kind.fields.find((f) => f.name === part.name);
      return field && !part.short ? placesIn(text.slice(part.from, part.to), field.kind, at + part.from, [...way, field.name]) : [];
    });
  }
  if (kind.is === 'array') {
    const items = itemsIn(text);
    return !items || items.times ? [] : items.places.flatMap(({ from, to }, i) => placesIn(text.slice(from, to), kind.of, at + from, [...way, String(i)]));
  }
  if (!written(text, kind)) return [];
  const from = at + text.length - text.trimStart().length;
  return [{ way, kind, from, to: from + text.trim().length }];
}

function step(text: string, kind: Kind, name: string): (Place & { kind: Kind }) | undefined {
  if (kind.is === 'struct') {
    const [part, field] = [fieldsIn(text)?.find((p) => p.name === name), kind.fields.find((f) => f.name === name)];
    return part && field && !part.short ? { from: part.from, to: part.to, kind: field.kind } : undefined;
  }
  const items = kind.is === 'array' ? itemsIn(text) : undefined;
  const place = items && (items.times ? items.places[0] : items.places[Number(name)]);
  return place && { ...place, kind: (kind as { of: Kind }).of };
}

/** The word at the end of a way, when it is written out. */
export function wordIn(text: string, kind: Kind, way: readonly string[]): string | undefined {
  const [name, ...rest] = way;
  if (name === undefined) return kind.is !== 'struct' && kind.is !== 'array' && written(text, kind) ? text.trim() : undefined;
  const next = step(text, kind, name);
  return next && wordIn(text.slice(next.from, next.to), next.kind, rest);
}

/** The words with another one at the end of a way. `[a; 4]` becomes a list, so that the others stay. `undefined`: it is not written out there. */
export function withWord(text: string, kind: Kind, way: readonly string[], word: (old: string, kind: End) => string): string | undefined {
  const [name, ...rest] = way;
  if (name === undefined) return wordIn(text, kind, []) === undefined ? undefined : word(text.trim(), kind as End);
  const items = kind.is === 'array' ? itemsIn(text) : undefined;
  if (items?.times) return withWord(`[${Array((kind as { count: number }).count).fill(text.slice(items.places[0]!.from, items.places[0]!.to)).join(', ')}]`, kind, way, word);
  const next = step(text, kind, name);
  const inner = next && withWord(text.slice(next.from, next.to), next.kind, rest, word);
  return inner === undefined ? undefined : text.slice(0, next!.from) + inner + text.slice(next!.to);
}
