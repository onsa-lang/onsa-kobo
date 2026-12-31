// What may be written at the cursor. It knows the words of the language, the names that the sources and std
// declare, and where each kind of them may stand (onsalang spec §2.2, §6.5, §11, §15.1). It does not know
// the type of an expression: after `x.` it answers only where the type of `x` is written down.
import type { Change } from '../project/changes.ts';
import type { Module, Name } from './names.ts';
import { namesOf, split, tidy } from './names.ts';
import type { Tree } from './protocol.ts';

export interface Choice {
  label: string;
  /** The kind, for the eye: a `Name.kind`, `keyword`, `local`, `module`, `clock`, `attribute` or `key`. */
  kind: string;
  /** A signature, or where it comes from. */
  detail: string;
  doc: string;
  insert: string;
  /** The place of the cursor in `insert`, when not its end. */
  cursor?: number;
  /** What changes elsewhere in the file along with it: a `use`. */
  also?: Change;
}

export interface Completion {
  /** The place where the word began. */
  from: number;
  choices: Choice[];
}

const words = (text: string) => text.split(' ');
const KEYWORDS = words('let var if else match for in while break continue return true false move inout as at par assert self uses with handle');
const DECLARATIONS = words('pub priv use fn rt flow struct enum trait impl const type effect blocking handler extern unsafe target test');
const CLOCKS: [string, string][] = [
  ['sample', 'サンプルごと'], ['param', 'ホストが渡す値。一度の呼び出しの間は変わらない'], ['event', 'イベントごと'], ['init', '初めに一度'],
];
const TYPES = words('F32 F64 I8 I16 I32 I64 U8 U16 U32 U64 Bool Char Str Bytes Buf Span Option Result Self');
const VALUES: [string, string][] = [['Some', 'Option の値あり'], ['None', 'Option の値なし'], ['Ok', 'Result の成功'], ['Err', 'Result の失敗'], ['panic', '止める']];
const TRAITS = words('Default PartialEq Eq PartialOrd Ord Hash Show Copy Dup Num AnyNum Int Float Ordinal');
/** What only the body of a flow has. */
const FLOW_WORDS: [string, string, string, number?][] = [
  ['prev', '(x)、(x, init)', 'prev~'], ['delay', '(x, N)、(x, N, init)', 'delay~'], ['vdelay', '(x, d, MAX)', 'vdelay~'],
  ['sample_rate', '() -> F32', 'sample_rate()'], ['sample_tick', '() -> U32', 'sample_tick()'],
];
const ATTRIBUTES: Record<string, { doc: string; keys: [string, string, number?][] }> = {
  export: { doc: '外から使う flow や関数', keys: [] },
  param: {
    doc: 'つまみになる入力とフィールド、列挙子の表示の字',
    keys: [['min', 'min: '], ['max', 'max: '], ['default', 'default: '], ['unit', 'unit: ""', 7], ['scale', 'scale: "log"'], ['step', 'step: '], ['label', 'label: ""', 8], ['id', 'id: ""', 5]],
  },
  host: { doc: 'ホストの情報の入力', keys: ['tempo', 'beat', 'bar_start', 'sig_num', 'sig_den'].map((k) => [k, k]) },
  latency: { doc: 'flow の遅れ', keys: [['samples', 'samples: '], ['seconds', 'seconds: ']] },
  mem: { doc: '遅延線や定数の置き場', keys: [['bulk', 'bulk'], ['hot', 'hot']] },
  fp: { doc: '浮動小数の計算の決まり', keys: [['relaxed', 'relaxed']] },
  repr: { doc: 'struct の並べ方', keys: [['c', 'c']] },
};

/** Which keys a `@param` may have, by what it stands before (onsalang spec §11.7). A number may have them all. */
const PARAM_KEYS = { switch: words('default unit label id'), many: words('default label id'), variant: ['label'] };

/** In a flow, a fn or a test: what it is, and the text of its head and body. */
interface Scope {
  kind: string;
  head: string;
  /** The body up to the cursor, or `undefined` in the head. */
  before: string | undefined;
  /** The rest of the body. */
  after: string;
  /** The type of `self`. */
  self: string | undefined;
}

const choice = (label: string, kind: string, detail = '', doc = '', insert = label): Choice => ({ label, kind, detail, doc, insert });

export class Completer {
  #tree: () => Tree;
  #std = new Map<string, Module>();
  #read = new Map<string, { text: string; module: Module }>();

  constructor(tree: () => Tree) {
    this.#tree = tree;
  }

  /** The sources of std by their paths: `dsp.onsa`, `dsp/test.onsa`. */
  set std(sources: Tree) {
    this.#std = new Map();
    for (const [path, text] of Object.entries(sources)) {
      const module = namesOf(text);
      module.items = module.items.filter((i) => i.visible === 'pub' || i.members.length > 0);
      for (const item of module.items) item.members = item.members.filter((m) => m.visible === 'pub' || m.kind === 'variant');
      if (module.items.length > 0) this.#std.set(`std.${modulePath(path)}`, module);
    }
  }

  /** `text` is the file `path` as the editor has it, `at` the cursor. `asked`: by a key, so a word need not have begun. */
  at(path: string, text: string, at: number, asked = false): Completion | undefined {
    if (!path.endsWith('.onsa')) return undefined;
    const lineFrom = text.lastIndexOf('\n', at - 1) + 1;
    const line = text.slice(lineFrom, at);
    if (inWords(line)) return undefined;
    const word = /\w*$/.exec(line)![0];
    if (/^\d/.test(word)) return undefined;
    const from = at - word.length;
    const before = line.slice(0, line.length - word.length);
    const own = this.#module(path, text);
    const here = modulePath(path);
    const answer = (choices: Choice[], always = false) => {
      if (word === '' && !always && !asked) return undefined;
      const found = pick(choices, word, text[at] === '~');
      return found.length > 0 ? { from, choices: found } : undefined;
    };

    if (before.endsWith('@')) {
      return answer(Object.entries(ATTRIBUTES).map(([name, { doc, keys }]) => ({
        ...choice(name, 'attribute', '', doc, keys.length ? `${name}()` : name), ...(keys.length ? { cursor: name.length + 1 } : {}),
      })), true);
    }
    const attribute = /@(\w+)\(((?:"[^"\n]*"|[^()"])*)$/.exec(text.slice(Math.max(0, from - 1000), from));
    if (attribute) {
      const value = attribute[1] === 'param' && /(?:^|,)\s*default:\s*(?:((?:\w+\.)*\w+)\.)?$/.exec(attribute[2]!);
      if (value) return answer(value[1] ? this.#members(value[1], own, undefined, here).filter((c) => c.kind === 'variant') : this.#defaults(after(text, at), own, here), true);
      return answer(keys(attribute[1]!, attribute[2]!, attribute[1] === 'param' ? after(text, at) : undefined), true);
    }

    const use = /^use\s+((?:\w+\.)*)(?:\{([^}]*))?$/.exec(before);
    if (use) return answer(this.#importable(use[1]!.slice(0, -1), here, words(use[2]?.replace(/[,\s]+/g, ' ') ?? '')), true);

    const scope = scopeAt(text, at);
    const receiver = /((?:\w+\.)*\w+)\.$/.exec(before)?.[1];
    if (receiver) return /^\d/.test(receiver) ? undefined : answer(this.#members(receiver, own, scope, here), true);
    if (before.endsWith('.')) return undefined;

    if (/\bat\s+$/.test(before) && scope) return answer(CLOCKS.map(([name, doc]) => choice(name, 'clock', '', doc)), true);
    // A new name is being made.
    if (/\b(?:let|var|fn|flow|struct|enum|trait|effect|handler|const|type|for|test)\s+$|\b(?:let|var|for)\s+\([^)]*$/.test(before)) return undefined;
    if (/^(?:(?:pub|priv|unsafe|blocking|rt|target) )*$/.test(before)) {
      return answer(DECLARATIONS.map((w) => choice(w, 'keyword')));
    }

    const types = this.#types(own, here, text);
    if (!scope || scope.before === undefined) {
      // In a head only the types are known words; the rest are new names.
      return /(?::|->|[[(,+?=])\s*$/.test(before) && (/^[A-Z]/.test(word) || /(?::|->)\s*(?:\w+\.)?$/.test(before)) ? answer(types) : undefined;
    }
    if (before.endsWith('^')) return answer(locals(scope.before + word + scope.after, true), true);
    if (/\b(?:let|var)\s+(?:\w+|\([^)]*\))\s*:\s*[[(]*$|->\s*$/.test(before)) return answer(types);
    return answer([
      ...locals(scope.before, false), ...inputs(scope.head),
      ...this.#values(own, scope.kind !== 'fn'), ...(scope.kind === 'fn' ? [] : FLOW_WORDS.map(([name, head, insert]) => choice(name, 'flow', head, '', insert))),
      ...KEYWORDS.map((w) => choice(w, 'keyword')), ...types,
      ...VALUES.map(([name, doc]) => choice(name, 'variant', '', doc)),
      ...this.#elsewhere(own, here, text, scope.kind !== 'fn'),
    ]);
  }

  /** What the `default` of a switch and of an enum can be. */
  #defaults(before: Before, own: Module, here: string): Choice[] {
    if (!before.type) return [];
    if (before.type === 'Bool') return ['true', 'false'].map((w) => choice(w, 'keyword'));
    return this.#type(before.type, own, new Map(this.#modules(here))).filter((m) => m.kind === 'variant').map((m) => ({ ...asChoice(m), label: `${before.type}.${m.name}`, insert: `${before.type}.${m.name}` }));
  }

  #module(path: string, text: string): Module {
    let read = this.#read.get(path);
    if (read?.text !== text) this.#read.set(path, read = { text, module: namesOf(text) });
    return read.module;
  }

  /** Every module but this one. */
  *#modules(here: string): Generator<[string, Module]> {
    for (const [path, text] of Object.entries(this.#tree())) {
      if (path.endsWith('.onsa') && modulePath(path) !== here) yield [modulePath(path), this.#module(path, text)];
    }
    yield* this.#std;
  }

  /** The names and the modules right under a path. */
  #importable(path: string, here: string, taken: string[]): Choice[] {
    const found: Choice[] = [];
    const under = path ? `${path}.` : '';
    for (const [name, module] of this.#modules(here)) {
      if (name === path) found.push(...module.items.filter((i) => i.visible !== 'priv' && declaredThere(i)).map((i) => ({ ...asChoice(i), insert: i.name })));
      else if (name.startsWith(under)) found.push(choice(name.slice(under.length).split('.')[0]!, 'module'));
    }
    // The modules last, by name.
    const isModule = (c: Choice) => Number(c.kind === 'module');
    return found.filter((c) => !taken.includes(c.label))
      .sort((a, b) => isModule(a) - isModule(b) || (isModule(a) ? a.label.localeCompare(b.label) : 0));
  }

  #members(receiver: string, own: Module, scope: Scope | undefined, here: string): Choice[] {
    const modules = new Map(this.#modules(here));
    const path = receiver.split('.');
    // A module that a `use` brought in, and what is under it.
    const use = own.uses.find((u) => u.names.includes(path[0]!));
    if (use) {
      const whole = [use.module, ...path].filter(Boolean).join('.');
      if (modules.has(whole) || [...modules.keys()].some((m) => m.startsWith(`${whole}.`))) {
        return this.#importable(whole, here, []).map((c) => c.kind === 'flow' ? { ...c, insert: `${c.label}~` } : c);
      }
    }
    if (/^[A-Z]/.test(path.at(-1)!)) {
      const type = this.#type(receiver === 'Self' ? scope?.self : receiver, own, modules);
      return type.filter((m) => m.kind !== 'field' && !takesSelf(m)).map(asChoice);
    }
    if (path.length > 1 || !scope) return [];
    const type = receiver === 'self' ? scope.self : typeOf(receiver, scope);
    return this.#type(type, own, modules).filter((m) => m.kind === 'field' || takesSelf(m)).map(asChoice);
  }

  /** What a type written as `Held`, `midi.Message` or `Buf[F32]` has. */
  #type(written: string | undefined, own: Module, modules: Map<string, Module>): Name[] {
    const path = /^[\w.]+/.exec(written ?? '')?.[0].split('.') ?? (written?.startsWith('[') ? ['Span'] : []);
    const name = path.at(-1);
    if (!name) return [];
    const reach = (module: Module) => module.items.filter((i) => i.name === name).flatMap((i) => i.members);
    if (path.length === 1 && own.items.some((i) => i.name === name && declaredThere(i))) return reach(own);
    const use = own.uses.find((u) => u.names.includes(path[0]!));
    const from = use && [use.module, ...path.slice(0, -1)].filter(Boolean).join('.');
    const module = from !== undefined && modules.get(from);
    if (module) return reach(module).filter((m) => m.visible !== 'priv');
    // The types that need no `use`.
    if (path.length > 1 || !TYPES.includes(name)) return [];
    return [...modules].filter(([m]) => m === 'std.core' || m.startsWith('std.core.')).flatMap(([, m]) => reach(m));
  }

  #types(own: Module, here: string, text: string): Choice[] {
    const isType = (i: Name) => ['struct', 'enum', 'type'].includes(i.kind) && declaredThere(i);
    return [
      ...own.items.filter(isType).map(asChoice), ...this.#imported(own, here).filter((c) => /^[A-Z]/.test(c.label) || c.kind === 'module'),
      ...TYPES.map((t) => choice(t, 'type')), ...TRAITS.map((t) => choice(t, 'trait')),
      ...this.#elsewhere(own, here, text, false).filter((c) => /^[A-Z][a-z]/.test(c.label)),
    ];
  }

  #values(own: Module, flows: boolean): Choice[] {
    return [
      ...own.items.filter((i) => declaredThere(i) && (flows || i.kind !== 'flow')).map(asChoice),
      ...this.#imported(own, '').filter((c) => flows || c.kind !== 'flow'),
    ];
  }

  /** What the `use`s of this file bring in. */
  #imported(own: Module, here: string): Choice[] {
    const modules = new Map(this.#modules(here));
    return own.uses.flatMap(({ module, names }) => names.map((name) => {
      const item = modules.get(module)?.items.find((i) => i.name === name && declaredThere(i));
      return item ? { ...asChoice(item), detail: item.head || module } : choice(name, 'module', module);
    }));
  }

  /** What a `use` would bring in, with that `use`. */
  #elsewhere(own: Module, here: string, text: string, flows: boolean): Choice[] {
    const found: Choice[] = [];
    const add = (c: Choice, module: string) => found.push({ ...c, detail: `use ${module ? `${module}.` : ''}${c.label}`, also: addUse(text, own, module, c.label) });
    for (const [path, module] of this.#modules(here)) {
      if (path === 'std.core' || path.startsWith('std.core.')) continue;
      const cut = path.lastIndexOf('.');
      add(choice(path.slice(cut + 1), 'module'), path.slice(0, Math.max(0, cut)));
      for (const i of module.items) if (i.visible !== 'priv' && declaredThere(i) && (flows || i.kind !== 'flow')) add(asChoice(i), path);
    }
    return found;
  }
}

/** Not only the target of an `impl`. */
const declaredThere = (i: Name) => i.kind !== 'type' || i.head !== '';
const takesSelf = (m: Name) => m.kind === 'fn' && /^(?:\[.*?\])?\((?:inout |move )?self\b/.test(m.head);
const asChoice = (i: Name): Choice => choice(i.name, i.kind, i.head, i.doc, i.kind === 'flow' ? `${i.name}~` : i.name);

export const modulePath = (file: string): string => file.replace(/\.onsa$/, '').replaceAll('/', '.');

/** In a comment or a string, where words are no names. */
function inWords(line: string): boolean {
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    if (quoted && line[i] === '\\') i++;
    else if (line[i] === '"') quoted = !quoted;
    else if (!quoted && line[i] === '/' && line[i + 1] === '/') return true;
  }
  return quoted;
}

/** What an attribute stands before: a variant, or something of a type. Neither: it is not written yet. */
interface Before { variant?: true; type?: string }

function after(text: string, at: number): Before {
  const next = /^[^()\n]*\)\s*(?:\/\/[^\n]*\s*)*(?:([A-Z]\w*)\s*(?:,|\}|$)|(?:priv\s+)?[a-z]\w*\s*:\s*([^\n,=)]+?)\s*(?:\bat\b|[\n,=)]|$))/.exec(text.slice(at, at + 1000));
  return next?.[1] ? { variant: true } : next?.[2] ? { type: next[2] } : {};
}

function keys(attribute: string, written: string, before: Before = {}): Choice[] {
  // After `min:` comes a value.
  const parts = split(written);
  if (parts.at(-1)!.trim() !== '') return [];
  const taken = parts.map((p) => p.split(':')[0]!.trim());
  const type = before.type?.replace(/^[[\s]+|;.*$/g, '');
  const some = before.variant ? PARAM_KEYS.variant : type === undefined || /^[FIU]\d+$/.test(type) ? undefined : type === 'Bool' ? PARAM_KEYS.switch : PARAM_KEYS.many;
  return (ATTRIBUTES[attribute]?.keys ?? []).filter(([k]) => !taken.includes(k) && (some?.includes(k) ?? true))
    .map(([k, insert, cursor]) => ({ ...choice(k, 'key', '', '', insert), ...(cursor ? { cursor } : {}) }));
}

/** The fn, flow or test around a place, by the indents of `onsa fmt`. */
function scopeAt(text: string, at: number): Scope | undefined {
  const heads = [...text.slice(0, at).matchAll(/^([ \t]*)(?:(?:pub|priv|unsafe|target|blocking|rt) )*(fn|flow|test)\b/gm)];
  const last = heads.at(-1);
  if (!last) return undefined;
  const indent = last[1]!;
  const from = last.index + last[0].length;
  const closing = new RegExp(`^${indent}\\}`, 'm');
  const until = closing.exec(text.slice(from));
  const end = until ? from + until.index : text.length;
  if (end < at) return undefined;
  const opens = bodyAt(text, from);
  // A new declaration right after a head without a body.
  if (new RegExp(`^${indent}\\S`, 'm').test(text.slice(Math.max(from, opens), at).replace(/^.*\n?/, '').replace(new RegExp(`^${indent}[)\\]].*`, 'gm'), ''))) return undefined;
  const impl = indent ? [...text.slice(0, last.index).matchAll(/^impl\b.*?([A-Z]\w*)(?:\[[^{]*)?\s*\{/gm)].at(-1)?.[1] : undefined;
  return opens < at
    ? { kind: last[2]!, head: text.slice(from, opens), before: text.slice(opens + 1, at), after: text.slice(at, end), self: impl }
    : { kind: last[2]!, head: text.slice(from, at), before: undefined, after: '', self: impl };
}

/** The `{` of the body: the first one outside of all brackets that is no list of effects. */
function bodyAt(text: string, from: number): number {
  let depth = 0;
  let effects = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i]!;
    if (c === '/' && text[i + 1] === '/') i = text.indexOf('\n', i) < 0 ? text.length : text.indexOf('\n', i);
    else if (c === '"') while (++i < text.length && text[i] !== '"' && text[i] !== '\n');
    else if ('(['.includes(c)) depth++;
    else if (')]'.includes(c)) depth--;
    else if (c === '}') effects = false;
    else if (c === '{' && depth <= 0) {
      if (!/\buses\s*$/.test(text.slice(from, i))) return i;
      effects = true;
    } else if (c === '\n' && depth <= 0 && !effects && /^\S/.test(text.slice(i + 1, i + 2))) return text.length;
  }
  return text.length;
}

/** The names that `let`, `var` and `for` make. */
function locals(body: string, onlyLet: boolean): Choice[] {
  const found = new Map<string, Choice>();
  const form = onlyLet ? /\b(let)\s+(\w+|\([^)\n]*\))(?:\s*:\s*([^=\n]+))?/g : /\b(let|var|for)\s+(\w+|\([^)\n]*\))(?:\s*:\s*([^=\n]+))?/g;
  for (const [, , names, type] of body.replace(/\/\/.*/g, '').matchAll(form)) {
    for (const [name] of names!.matchAll(/[a-z]\w*/g)) found.set(name, choice(name, 'local', type?.trim()));
  }
  // The nearest first.
  return [...found.values()].reverse();
}

/** The inputs of a flow, the arguments of a fn. */
const inputs = (head: string): Choice[] => argumentsOf(head).map(([name, type]) => choice(name, 'local', type));

function argumentsOf(head: string): [string, string][] {
  const flat = tidy(head);
  const open = flat.search(/\((?![^[]*\])/);
  if (open < 0) return [];
  let depth = 0;
  let end = open;
  for (; end < flat.length; end++) {
    if ('([{'.includes(flat[end]!)) depth++;
    if (')]}'.includes(flat[end]!) && --depth === 0) break;
  }
  return split(flat.slice(open + 1, end)).flatMap((part) => {
    const m = /^\s*(?:inout |move )?([a-z]\w*)\s*:\s*(.*)$/.exec(part);
    return m ? [[m[1]!, m[2]!.trim()] as [string, string]] : [];
  });
}

/** Only where it is written: an input, or a `let` with a type. */
function typeOf(name: string, scope: Scope): string | undefined {
  const local = [...(scope.before ?? '').matchAll(new RegExp(`\\b(?:let|var)\\s+${name}\\b(?:\\s*:\\s*([^=\\n]+))?`, 'g'))].at(-1);
  return local ? local[1] : argumentsOf(scope.head).find(([n]) => n === name)?.[1];
}

/** The `use` that brings a name in: a longer list where there is one from this module, else a new line. */
export function addUse(text: string, own: Module, module: string, name: string): Change {
  const same = own.uses.find((u) => u.module === module && module !== '' && !text.slice(u.from, u.to).includes('\n'));
  if (same) return { from: same.from, to: same.to, insert: `use ${module}.{${[...same.names, name].sort().join(', ')}}` };
  const line = `use ${module ? `${module}.` : ''}${name}\n`;
  const last = own.uses.at(-1);
  if (last) {
    const next = text.indexOf('\n', last.to);
    return next < 0 ? { from: text.length, to: text.length, insert: `\n${line.trimEnd()}` } : { from: next + 1, to: next + 1, insert: line };
  }
  // Under the text about the module.
  const head = /^(?:\/\/!.*\n)*/.exec(text)![0].length;
  return { from: head, to: head, insert: `${head ? '\n' : ''}${line}${text[head] === '\n' ? '' : '\n'}` };
}

/** Those that fit the word, the closest first; of one name, the first. */
function pick(choices: Choice[], word: string, tilde: boolean): Choice[] {
  const low = word.toLowerCase();
  const rank = ({ label, also }: Choice) => {
    const l = label.toLowerCase();
    if (label.startsWith(word)) return also ? 2 : 0;
    if (l.startsWith(low)) return also ? 3 : 1;
    // A later part of the name: `amp` finds `db_to_amp`.
    return word.length > 1 && (l.includes(`_${low}`) || new RegExp(`[a-z0-9]${word[0]!.toUpperCase()}${word.slice(1)}`).test(label)) ? 4 : -1;
  };
  const seen = new Set<string>();
  const found: { c: Choice; r: number }[] = [];
  for (const c of choices) {
    if (seen.has(c.label)) continue;
    seen.add(c.label);
    const r = rank(c);
    // Names from elsewhere only once the word is more than one letter: there are many.
    if (r >= 0 && !(c.also && word.length < 2)) found.push({ c: tilde && c.insert.endsWith('~') ? { ...c, insert: c.insert.slice(0, -1) } : c, r });
  }
  return found.sort((a, b) => a.r - b.r).slice(0, 100).map(({ c }) => c);
}
