// A group becomes one flow, and a flow becomes the boxes that are in it (KT-43). The new flow stands in the same file
// above the one that calls it, so what the boxes name is there too, and one undo takes all of it back. Whether the
// result is a program is for the compiler to say: the caller has it checked before it is written.
import { nameAt, toRange } from '../compiler/places.ts';
import { namesOf } from '../compiler/names.ts';
import type { At, FlowShape, PortShape, ReadShape, Tree, ValueShape } from '../compiler/protocol.ts';
import { idsOf } from './diagram.ts';
import { NAME, Trouble } from './edit.ts';

export interface Gathered {
  /** Of the file of the flow. */
  text: string;
  /** The box that calls the new flow. */
  box: string;
  /** The path of the new flow. */
  path: string;
}

interface Edit { from: number; to: number; insert: string }

export const cut = (path: string): [string, string] => [path.slice(0, Math.max(0, path.lastIndexOf('.'))), path.slice(path.lastIndexOf('.') + 1)];
const SCALAR = /^(?:F32|F64|Bool|[IU](?:8|16|32|64)|\(\))$/;
const camel = (name: string) => name.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');

export const readsOf = (value: ValueShape): ReadShape[] =>
  value.kind === 'expr' ? value.reads : [...value.args, ...value.modifiers.flatMap((m) => m.args)].flatMap((a) => a.reads);

/** One file and the flows in it, as text. */
export class Page {
  readonly source: string;
  readonly shape: FlowShape;
  constructor(shape: FlowShape, files: Tree) {
    this.shape = shape;
    this.source = files[shape.file] ?? '';
    if (!shape.read || !shape.output) throw new Trouble('構文の誤りを直してから、もう一度してください');
  }

  range([line, col, end_line, end_col]: At): { from: number; to: number } {
    return toRange(this.source, { line, col, end_line, end_col });
  }

  /** `^x`: it may stand above what it reads. A delay reads `x` too as it was before, but not from below. */
  below(read: ReadShape): boolean {
    return nameAt(this.source, this.range(read.span).from).caret !== undefined;
  }

  /** Its name, without its fields. */
  name(read: ReadShape): { from: number; to: number } {
    const { from } = nameAt(this.source, this.range(read.span).from);
    return { from, to: from + read.name.length };
  }

  words(at: At): string {
    const { from, to } = this.range(at);
    return this.source.slice(from, to);
  }

  /** The lines of a `let`, with the attributes and the comments above it. */
  block(index: number): { from: number; to: number } {
    const span = this.range(this.shape.lets[index]!.span);
    let from = this.source.lastIndexOf('\n', span.from - 1) + 1;
    const end = this.source.indexOf('\n', span.to);
    if (this.source.slice(from, span.from).trim() !== '' || end < 0 || !/^\s*(?:\/\/.*)?$/.test(this.source.slice(span.to, end))) {
      throw new Trouble('一行に一つずつ書いてある所だけをまとめられます。整形（⇧⌥F）してから、もう一度してください');
    }
    const floor = this.range(this.shape.body_span!).from;
    for (;;) {
      const above = this.source.lastIndexOf('\n', from - 2) + 1;
      if (above <= floor || !/^\s*(?:@|\/\/)/.test(this.source.slice(above, from))) break;
      from = above;
    }
    return { from, to: end + 1 };
  }

  /** From its comments on, to the line after it. */
  whole(): { from: number; to: number } {
    let { from } = this.range(this.shape.span);
    from = this.source.lastIndexOf('\n', from - 1) + 1;
    for (;;) {
      const above = this.source.lastIndexOf('\n', from - 2) + 1;
      if (from === 0 || !/^\s*(?:@|\/\/(?!!))/.test(this.source.slice(above, from))) break;
      from = above;
    }
    const end = this.source.indexOf('\n', this.range(this.shape.body_span!).to);
    return { from, to: end < 0 ? this.source.length : end + 1 };
  }

  has(name: string): boolean {
    return new RegExp(`\\b${name}\\b`).test(this.source);
  }
}

/** The text between two places, with the changes that are in it. */
export function apply(source: string, edits: readonly Edit[], from: number, to: number): string {
  let text = '';
  let at = from;
  for (const e of edits.filter((x) => x.from >= from && x.to <= to).sort((a, b) => a.from - b.from)) {
    text += source.slice(at, e.from) + e.insert;
    at = e.to;
  }
  return text + source.slice(at, to);
}

export const fresh = (base: string, taken: (name: string) => boolean): string => {
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : /\d$/.test(base) ? `${base}_${i}` : `${base}${i}`;
    if (!taken(name)) return name;
  }
};

/** A name for the flow of a group that has this one. */
export function flowNameFor(group: string, shape: FlowShape, files: Tree): string {
  const word = group.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '');
  return fresh(NAME.test(word) ? `${word}_part` : 'part', (n) => new RegExp(`\\b${n}\\b`).test(files[shape.file] ?? ''));
}

type Kind = Omit<PortShape, 'name'>;

/** The boxes `ids` in a flow of their own, and one call of it where they were. The inputs of the flow stay outside: notes and knobs are bound to their names. */
export function gather(shape: FlowShape, files: Tree, ids: readonly string[], name: string): Gathered {
  const page = new Page(shape, files);
  const { source } = page;
  if (!NAME.test(name)) throw new Trouble('flow の名前は、英小文字で始め、英小文字と数字と _ で書いてください');
  if (page.has(name)) throw new Trouble(`${name} は、このファイルでもう使われています`);
  const boxes = idsOf(shape);
  const wanted = new Set(ids);
  const inside = new Set(shape.lets.flatMap((_, i) => (boxes[i] !== undefined && wanted.has(boxes[i]!) ? [i] : [])));
  if (inside.size === 0) throw new Trouble('まとめる箱がありません。入力の箱は、外に残ります');
  const own = new Map<string, number>();
  for (const i of inside) for (const n of shape.lets[i]!.names) own.set(n, i);
  // `let _ = osc1` goes along with what it keeps.
  shape.lets.forEach((l, i) => { if (boxes[i] === undefined && readsOf(l.value).every((r) => own.has(r.name))) inside.add(i); });
  const kindOf = (n: string): (Kind & { at?: number }) | undefined => {
    const at = shape.lets.findIndex((l) => l.names.includes(n));
    if (at < 0) return shape.inputs.find((i) => i.name === n);
    const l = shape.lets[at]!;
    return { at, ...(l.names.length === 1 && { ty: l.ty!, fields: l.fields! }), ...(l.clock !== undefined && { clock: l.clock }) };
  };
  const uses: Named[] = [];
  /** How this file says a type. A type of a module that it does not name yet gets its `use`. */
  const saying = (ty: string | undefined, of: string): string => {
    if (ty === undefined) throw new Trouble(`${of} の型が分からないので、まとめられません`);
    if (SCALAR.test(ty)) return ty;
    const [module, type] = cut(ty);
    const { items, uses: known } = namesOf(source);
    // One of this file has no module in front.
    if (module === '' && items.some((i) => i.name === type) || known.some((u) => u.module === module && u.names.includes(type))) return type;
    const [above, last] = cut(module);
    if (known.some((u) => u.module === above && u.names.includes(last))) return `${last}.${type}`;
    if (page.has(type)) throw new Trouble(`${of} の型 ${type} を、このファイルで名指せません`);
    if (!uses.some((u) => u.module === module && u.name === type)) uses.push({ module, name: type });
    return type;
  };

  // What comes in: an input for each value that is read, or for each field of it.
  const first = Math.min(...inside);
  const last = Math.max(...inside);
  const ins = new Map<string, { words: string; name: string; ty: string; clock: string }>();
  const edits: Edit[] = [];
  const entries: { from: number; to: number; rest: string; key: string }[] = [];
  for (const i of [...inside].sort((a, b) => a - b)) for (const read of readsOf(shape.lets[i]!.value)) {
    if (own.has(read.name)) continue;
    const kind = kindOf(read.name);
    if (!kind) continue;
    if (page.below(read) && kind.at !== undefined && kind.at > first) throw new Trouble(`${boxes[i] ?? '箱'} は、後ろにある ${read.name} の前の値を読んでいます。${read.name} も一緒に入れてください`);
    const [field, ...more] = read.fields ?? [];
    const plain = kind.fields === undefined || kind.fields.length === 0 || kind.clock === 'event';
    if (!plain && field === undefined) throw new Trouble(`${read.name} を丸ごと受け取る形にはまとめられません（flow の入力は、数を一つずつ受け取ります）。${read.name} も一緒に入れてください`);
    const key = plain ? read.name : `${read.name}.${field}`;
    const ty = plain ? kind.ty : kind.fields!.find(([n]) => n === field)?.[1];
    if (!ins.has(key)) ins.set(key, { words: key, name: plain ? read.name : field!, ty: saying(ty, key), clock: kind.clock ?? 'param' });
    entries.push({ ...page.range(read.span), rest: [...(plain && field !== undefined ? [field] : []), ...more].map((f) => `.${f}`).join(''), key });
  }
  const taken = new Set([...own.keys(), name]);
  const all = [...ins.values()];
  const twice = all.filter((a) => all.some((b) => b !== a && b.name === a.name) || taken.has(a.name));
  for (const one of twice) one.name = one.words.replace('.', '_');
  for (const one of all) one.name = fresh(one.name, (n) => taken.has(n) || all.some((b) => b !== one && b.name === n));
  for (const { from, to, rest, key } of entries) edits.push({ from, to, insert: `${ins.get(key)!.name}${rest}` });

  // What goes out.
  const outer = [...shape.lets.flatMap((l, i) => (inside.has(i) ? [] : [{ at: i, reads: readsOf(l.value) }])), { at: Infinity, reads: readsOf(shape.output!) }];
  const outs = new Map<string, ReadShape[]>();
  for (const { reads } of outer) for (const r of reads) if (own.has(r.name)) outs.set(r.name, [...(outs.get(r.name) ?? []), r]);
  if (outs.size === 0) throw new Trouble('外へ出る線がありません');
  // One that reads from the group and is read by it would have to stand before the call and after it.
  const after = new Set<number>();
  const later = (reads: readonly ReadShape[]) => reads.some((r) => !page.below(r) && (own.has(r.name) || shape.lets.some((l, k) => after.has(k) && l.names.includes(r.name))));
  for (let i = first; i < shape.lets.length; i++) if (!inside.has(i) && later(readsOf(shape.lets[i]!.value))) after.add(i);
  for (const i of inside) for (const r of readsOf(shape.lets[i]!.value)) {
    const { at } = kindOf(r.name) ?? {};
    if (at !== undefined && after.has(at) && !page.below(r)) throw new Trouble(`${boxes[at] ?? r.name} が間にあります。これも一緒に入れてください`);
  }
  const box = fresh(`${name}1`, (n) => page.has(n));
  let type: string;
  let result: string;
  let clock = 'sample';
  let struct = '';
  if (outs.size === 1) {
    const [[id]] = outs as unknown as [[string, ReadShape[]]];
    const kind = kindOf(id)!;
    type = saying(kind.ty, id);
    clock = kind.clock ?? 'param';
    result = clock === 'event' ? `Some(${id})` : id;
    for (const r of outs.get(id)!) edits.push({ ...page.name(r), insert: box });
  } else {
    const fields = new Map<string, { ty: string; words: string }>();
    for (const [id, reads] of outs) {
      const kind = kindOf(id)!;
      if (kind.clock === 'event') throw new Trouble('ノートと音は、一つの flow から一緒には出せません');
      const plain = kind.fields === undefined || kind.fields.length === 0;
      for (const r of reads) {
        const [field, ...more] = r.fields ?? [];
        if (!plain && field === undefined) throw new Trouble(`${id} を丸ごと外へ出す形にはまとめられません。${id} を外に残してください`);
        const at = plain ? id : `${id}_${field}`;
        const ty = plain ? kind.ty : kind.fields!.find(([n]) => n === field)?.[1];
        if (ty === undefined || !SCALAR.test(ty)) throw new Trouble(`${plain ? id : `${id}.${field}`} の型を、外へ出す形に書けません`);
        fields.set(at, { ty, words: plain ? id : `${id}.${field}` });
        edits.push({ ...page.range(r.span), insert: `${page.below(r) ? '^' : ''}${box}.${at}${more.map((f) => `.${f}`).join('')}` });
      }
    }
    type = fresh(`${camel(name)}Out`, (n) => page.has(n));
    struct = `pub struct ${type} {\n${[...fields].map(([f, { ty }]) => `  ${f}: ${ty},\n`).join('')}}\n\n`;
    result = `${type} {\n${[...fields].map(([f, { words }]) => `    ${f}: ${words},\n`).join('')}  }`;
  }

  // The new flow, right above the old one.
  const heads = all.map((i) => `${i.name}: ${i.ty} at ${i.clock}`);
  const line = `pub flow ${name}(${heads.join(', ')}) -> ${type} at ${clock} {`;
  const head = line.length <= 100 ? line : `pub flow ${name}(\n${heads.map((w) => `  ${w},\n`).join('')}) -> ${type} at ${clock} {`;
  const order = [...inside].sort((a, b) => a - b);
  const body = order.map((i) => { const { from, to } = page.block(i); return apply(source, edits, from, to); }).join('');
  const flow = `${struct}${head}\n${body}\n  ${result}\n}\n\n`;

  const { from: above } = page.whole();
  const indent = /^\s*/.exec(source.slice(page.block(last).from))![0].replace(/.*\n/s, '');
  // What reads it from above has to know its type before.
  const early = [...outs.values()].flat().some((r) => page.below(r));
  const call = `${indent}let ${box}${early ? `: ${type}` : ''} = ${name}~(${all.map((i) => i.words).join(', ')})\n`;
  const moved = [...after].filter((i) => i < last).sort((a, b) => a - b);
  const changes: Edit[] = [{ from: above, to: above, insert: flow }];
  for (const i of [...order, ...moved]) {
    const { from, to } = page.block(i);
    changes.push({ from, to, insert: i === last ? call + moved.map((k) => { const b = page.block(k); return apply(source, edits, b.from, b.to); }).join('') : '' });
  }
  const covered = changes.slice(1);
  changes.push(...edits.filter((e) => !covered.some((c) => e.from >= c.from && e.to <= c.to)));
  return { text: withUses(apply(source, changes, 0, source.length), uses), box, path: [cut(shape.path)[0], name].filter((w) => w).join('.') };
}

export interface Named { module: string; name: string }

const byLetters = (a: string, b: string) => (a < b ? -1 : 1);
const useOf = (module: string, names: readonly string[]) => `use ${module === '' ? '' : `${module}.`}${names.length === 1 ? names[0] : `{${names.join(', ')}}`}`;

/** Into the line of the same module when there is one. */
export function withUses(text: string, wanted: readonly Named[]): string {
  for (const { module, name } of wanted) {
    const { uses } = namesOf(text);
    const known = uses.find((u) => u.module === module && module !== '' && !/\n|\/\//.test(text.slice(u.from, u.to)));
    const last = uses.at(-1);
    if (known?.names.includes(name)) continue;
    if (known) {
      const inOrder = [...known.names].sort(byLetters).join() === known.names.join();
      const names = inOrder ? [...known.names, name].sort(byLetters) : [...known.names, name];
      text = `${text.slice(0, known.from)}${useOf(module, names)}${text.slice(known.to)}`;
    } else {
      const at = last ? text.indexOf('\n', last.to) + 1 : /^(?:\/\/!.*\n|\s*\n)*/.exec(text)![0].length;
      text = `${text.slice(0, at)}${useOf(module, [name])}\n${last ? '' : '\n'}${text.slice(at)}`;
    }
  }
  return text;
}

/** Takes the names out of the `use`s that `before` had a word for and this text has none any more. */
export function tidied(text: string, before: string): string {
  const rest = (t: string) => t.replace(/^use .*$/gm, '').replace(/\/\/.*/g, '');
  const [now, old] = [rest(text), rest(before)];
  const gone = (name: string) => !new RegExp(`\\b${name}\\b`).test(now) && new RegExp(`\\b${name}\\b`).test(old);
  for (const use of [...namesOf(text).uses].reverse()) {
    const names = use.names.filter((n) => !gone(n));
    if (names.length === use.names.length || /\n|\/\//.test(text.slice(use.from, use.to))) continue;
    const to = names.length === 0 ? text.indexOf('\n', use.to) + 1 : use.to;
    text = `${text.slice(0, use.from)}${names.length === 0 ? '' : useOf(use.module, names)}${text.slice(to)}`;
  }
  return text;
}

/** The call `box` is gone, and the boxes of the flow that it called stand there. The flow goes too, when nothing else calls it and it stands in this file. */
export function scatter(shape: FlowShape, files: Tree, box: string, shapes: readonly FlowShape[]): { text: string; boxes: string[] } {
  const page = new Page(shape, files);
  const { source } = page;
  const index = idsOf(shape).indexOf(box);
  const line = shape.lets[index];
  const called = line?.value.kind === 'flow' ? shapes.find((s) => line.value.kind === 'flow' && s.path === line.value.flow) : undefined;
  if (!line || line.value.kind !== 'flow' || !called) throw new Trouble('ほかの flow を呼ぶ箱だけを、ばらせます');
  const { value } = line;
  if (value.modifiers.length > 0 || line.names.length !== 1) throw new Trouble('この呼び出しは、コードでばらしてください');
  const inner = new Page(called, files);
  const same = called.file === shape.file;
  const [id] = line.names as [string];

  // The names of the boxes, as they are when nothing here has them.
  const taken = new Set<string>();
  // The struct that was made for what it puts out, when it stands in this file for nothing else.
  const type = same && called.out.ty === `${camel(called.name)}Out` ? called.out.ty : undefined;
  const struct = type === undefined ? null : new RegExp(`(?<=^|\\n)pub struct ${type} \\{[^}]*\\}\\n\\n?`).exec(source);
  const outside = `${source.slice(0, page.whole().from)}\n${source.slice(page.range(shape.name_span).to, page.whole().to)}`;
  const without = same ? outside.replace(inner.source.slice(inner.whole().from, inner.whole().to), '').replace(struct?.[0] ?? '', '') : outside;
  const free = (base: string) => {
    const name = fresh(base, (n) => taken.has(n) || new RegExp(`(?<![\\w.])${n}\\b`).test(without));
    taken.add(name);
    return name;
  };
  const names = new Map<string, string>();
  for (const l of called.lets) for (const n of l.names) names.set(n, free(n));

  const extra: string[] = [];
  const indent = '  ';
  if (value.args.length !== called.inputs.length) throw new Trouble('渡していない入力があるので、コードでばらしてください');
  const given = new Map(called.inputs.map((input, i) => {
    const words = page.words(value.args[i]!.span);
    if (/^(?:[\w.]+|\d[\w.]*)$/.test(words)) return [input.name, words] as const;
    if (/^-[\d_.]+$/.test(words)) return [input.name, `(${words})`] as const;
    const name = free(input.name);
    extra.push(`${indent}let ${name} = ${words}\n`);
    return [input.name, name] as const;
  }));

  const edits: Edit[] = [];
  const swap = (reads: readonly ReadShape[]) => {
    for (const r of reads) {
      const to = names.get(r.name) ?? given.get(r.name);
      if (to !== undefined) edits.push({ ...inner.name(r), insert: to });
    }
  };
  called.lets.forEach((l) => {
    swap(readsOf(l.value));
    const span = inner.range(l.name_span);
    if (l.names.length === 1) edits.push({ ...span, insert: names.get(l.names[0]!)! });
    else if (l.names.some((n) => names.get(n) !== n)) throw new Trouble('名前がぶつかるので、コードでばらしてください');
  });
  swap(readsOf(called.output!));
  const body = called.lets.map((_, i) => { const { from, to } = inner.block(i); return apply(inner.source, edits, from, to); }).join('');
  const out = inner.range(called.output!.span);
  const words = apply(inner.source, edits, out.from, out.to);

  // What reads the box reads what the flow put out.
  const readers = [...shape.lets.flatMap((l, i) => (i === index ? [] : readsOf(l.value))), ...readsOf(shape.output!)].filter((r) => r.name === id);
  const own: Edit[] = [];
  const point = (r: ReadShape, to: string, fields: number) => {
    const { from, to: end } = page.range(r.span);
    own.push({ from, to: end, insert: `${page.below(r) ? '^' : ''}${to}${(r.fields ?? []).slice(fields).map((f) => `.${f}`).join('')}` });
  };
  const only = /^(?:Some\(([a-z]\w*)\)|([a-z]\w*(?:\.\w+)*))$/.exec(words);
  const parts = fieldsOf(words);
  if (only) for (const r of readers) point(r, (only[1] ?? only[2])!, 0);
  else if (parts && readers.every((r) => r.fields !== undefined && /^[a-z]\w*(?:\.\w+)*$/.test(parts.get(r.fields[0]!) ?? ''))) for (const r of readers) point(r, parts.get(r.fields![0]!)!, 1);
  else extra.push(`${indent}let ${id} = ${words}\n`);
  const [before, behind] = [extra.filter((l) => !l.startsWith(`${indent}let ${id} =`)), extra.filter((l) => l.startsWith(`${indent}let ${id} =`))];

  const { from, to } = page.block(index);
  const span = page.range(line.span);
  const comments = source.slice(from, source.lastIndexOf('\n', span.from - 1) + 1);
  const changes: Edit[] = [{ from, to, insert: comments + before.join('') + body + behind.join('') }, ...own];
  const uses: Named[] = [];
  if (same) {
    const others = shapes.some((s) => s !== shape && s !== called && [...s.lets.map((l) => l.value), s.output].some((v) => v?.kind === 'flow' && v.flow === called.path))
      || shape.lets.some((l, i) => i !== index && l.value.kind === 'flow' && l.value.flow === called.path) || shape.output?.kind === 'flow' && shape.output.flow === called.path;
    if (!others && !called.export) {
      const gone = inner.whole();
      changes.push({ from: gone.from, to: gone.to + (/^\n/.test(source.slice(gone.to)) ? 1 : 0), insert: '' });
      if (struct && [...source.matchAll(new RegExp(`\\b${type}\\b`, 'g'))].length <= 3) changes.push({ from: struct.index, to: struct.index + struct[0].length, insert: '' });
    }
  } else {
    const [mine, its] = [namesOf(source), namesOf(inner.source)];
    const used = new Set(`${body}\n${words}`.match(/\b[A-Za-z_]\w*\b/g));
    const module = cut(called.path)[0];
    const wants = [...its.uses.flatMap((u) => u.names.map((n) => ({ module: u.module, name: n }))), ...its.items.map((i) => ({ module, name: i.name }))].filter((w) => used.has(w.name) && !names.has(w.name) && !given.has(w.name));
    for (const w of wants) {
      const known = mine.uses.find((u) => u.names.includes(w.name));
      if (known?.module === w.module) continue;
      if (known || mine.items.some((i) => i.name === w.name)) throw new Trouble(`このファイルには、ほかの ${w.name} があります。コードでばらしてください`);
      uses.push(w);
    }
  }
  return { text: tidied(withUses(apply(source, changes, 0, source.length), uses), source), boxes: called.lets.flatMap((l) => (l.names[0] === undefined ? [] : [names.get(l.names[0])!])) };
}

/** `Out { a: x.l, b }` as its fields. */
function fieldsOf(words: string): Map<string, string> | undefined {
  const inside = /^[\w.]+\s*\{([^{}]*)\}$/s.exec(words)?.[1];
  if (inside === undefined) return undefined;
  const fields = new Map<string, string>();
  for (const part of inside.split(',').map((p) => p.trim()).filter((p) => p !== '')) {
    const [, name, value] = /^(\w+)\s*(?::\s*(.*))?$/s.exec(part) ?? [];
    if (name === undefined) return undefined;
    fields.set(name, value ?? name);
  }
  return fields;
}
