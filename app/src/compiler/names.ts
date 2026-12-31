// The names that a source declares, for the list of words while typing. This reads only the heads of the
// declarations, line by line as `onsa fmt` lays them out, so that it also works on code that is half
// written: the compiler gives no names while there are errors. What a name means is not known here. When
// the compiler can answer this (docs/design/onsalang.md), this file goes.

export interface Name {
  /** `fn`, `flow`, `struct`, `enum`, `trait`, `effect`, `handler`, `const`, `type`, `field` or `variant`. */
  kind: string;
  name: string;
  /** What follows the name in the head, without the attributes: `(f0: F32 at sample) -> F32 at sample`. */
  head: string;
  doc: string;
  visible: 'pub' | 'package' | 'priv';
  /** Fields and variants, and what the `impl`s of this file give to the type. */
  members: Name[];
  /** Of a field and a variant: what stands in the brackets of its `@param`. */
  param?: string;
}

export interface Use {
  /** `std.dsp` of `use std.dsp.smooth`. */
  module: string;
  names: string[];
  from: number;
  to: number;
}

export interface Module {
  items: Name[];
  uses: Use[];
}

const HEAD = String.raw`(pub |priv )?(?:(?:unsafe|target|blocking|rt) )*`;
const ITEM = new RegExp(String.raw`^${HEAD}(fn|flow|struct|enum|trait|effect|handler|const|type|impl)\b(.*)`, 'gm');
const MEMBER = new RegExp(String.raw`^[ \t]+${HEAD}(fn|const)[ \t]+(\w+)`, 'gm');
const USE = /^use[ \t]+([\w.]+?)(?:\.\{([^}]*)\}|\.(\w+))?[ \t]*(?=\/\/|$)/gm;

export function namesOf(text: string): Module {
  const items: Name[] = [];
  const impls: { to: string; members: Name[] }[] = [];
  for (const found of text.matchAll(ITEM)) {
    const [line, visible, kind, rest] = found as unknown as [string, string | undefined, string, string];
    const at = found.index + line.length - rest.length;
    const { head, end } = headAt(text, at);
    const opens = text[end] === '{';
    if (kind === 'impl') {
      const to = subject(head);
      if (to && opens) impls.push({ to, members: declared(text, end) });
      continue;
    }
    const name = /^\s*(\w+)/.exec(head)?.[1];
    if (!name) continue;
    items.push({
      kind, name, head: tidy(head.slice(head.indexOf(name) + name.length)), doc: docBefore(text, found.index), visible: seen(visible),
      members: !opens ? [] : kind === 'struct' ? fields(text, end) : kind === 'enum' ? variants(text, end) : kind === 'effect' ? declared(text, end) : [],
    });
  }
  for (const { to, members } of impls) {
    const type = items.find((i) => i.name === to);
    if (type) type.members.push(...members);
    // The types of the language itself have their `impl`s in std and no declaration.
    else items.push({ kind: 'type', name: to, head: '', doc: '', visible: 'package', members });
  }
  const uses = [...text.matchAll(USE)].map((u) => ({
    module: u[2] === undefined && u[3] === undefined ? '' : u[1]!,
    names: u[2]?.split(',').map((n) => n.trim()).filter(Boolean) ?? [u[3] ?? u[1]!],
    from: u.index,
    to: u.index + u[0].trimEnd().length,
  }));
  return { items, uses };
}

const seen = (word: string | undefined): Name['visible'] => word === 'pub ' ? 'pub' : word === 'priv ' ? 'priv' : 'package';

/** From here to the `{` of the body, or to the end of a line outside of all brackets. */
function headAt(text: string, from: number): { head: string; end: number } {
  let depth = 0;
  let at = from;
  for (; at < text.length; at++) {
    const c = text[at]!;
    if (c === '/' && text[at + 1] === '/') {
      at = lineEnd(text, at) - 1;
    } else if (c === '"') {
      while (++at < text.length && text[at] !== '"' && text[at] !== '\n') if (text[at] === '\\') at++;
    } else if ('(['.includes(c) || c === '{' && depth > 0) depth++;
    else if (')]'.includes(c) || c === '}' && depth > 0) depth--;
    else if (depth <= 0 && (c === '{' && !/\buses\s*$/.test(text.slice(from, at)) || c === '\n' || c === '=')) break;
    // The next declaration has begun: a bracket of this one is not closed yet.
    if (c === '\n' && /^(?:pub |priv |fn |rt |flow |struct |enum |impl\b|const |use |@)/.test(text.slice(at + 1, at + 9))) break;
  }
  return { head: text.slice(from, at), end: at };
}

const lineEnd = (text: string, at: number): number => {
  const end = text.indexOf('\n', at);
  return end < 0 ? text.length : end;
};

/** The body from its `{`: to the bracket at the head of a line, or to the one that closes it on this line. */
function body(text: string, open: number): { inside: string; from: number } {
  const end = lineEnd(text, open);
  const line = text.slice(open + 1, end);
  const close = line.trim() ? line.lastIndexOf('}') : -1;
  if (close >= 0) return { inside: line.slice(0, close), from: open + 1 };
  const last = text.slice(end).search(/\n\S/);
  return { inside: text.slice(open + 1, last < 0 ? text.length : end + last), from: open + 1 };
}

/** `Option` of `impl[T: ?Dup] Option[T]`, `Gate` of `impl Show for Gate`. */
function subject(head: string): string | undefined {
  let rest = head.replace(/^.*\bfor\b/s, '').trimStart();
  if (rest.startsWith('[')) {
    let depth = 0;
    const end = [...rest].findIndex((c) => (c === '[' ? depth++ : c === ']' && depth--, depth === 0));
    rest = rest.slice(end + 1);
  }
  return /^\s*([A-Z]\w*)/.exec(rest)?.[1];
}

function declared(text: string, open: number): Name[] {
  const { inside, from } = body(text, open);
  return [...inside.matchAll(MEMBER)].map((m) => ({
    kind: m[2]!, name: m[3]!, head: tidy(headAt(text, from + m.index + m[0].length).head),
    doc: docBefore(text, from + m.index), visible: seen(m[1]), members: [],
  }));
}

const fields = (text: string, open: number) => parts(text, open, /^(priv )?(\w+)\s*(:.*)/s, 'field');
const variants = (text: string, open: number) => parts(text, open, /^()([A-Z]\w*)(.*)/s, 'variant');

/** What stands between the commas. */
function parts(text: string, open: number, form: RegExp, kind: string): Name[] {
  const { inside } = body(text, open);
  const found: Name[] = [];
  for (const part of split(inside.replace(/(?<!\/)\/\/(?!\/).*/g, ''))) {
    const doc = [...part.matchAll(/^\s*\/\/\/ ?(.*)/gm)].map((d) => d[1]).join(' ');
    const said = part.replace(/\/\/\/.*/g, '');
    const param = inBrackets(said, /^\s*@param\s*\(/);
    const m = form.exec((param ? said.slice(param.to + 1) : said).trim());
    if (m) found.push({ kind, name: m[2]!, head: tidy(m[3]!), doc, visible: seen(m[1]), members: [], ...(param && { param: said.slice(param.from, param.to) }) });
  }
  return found;
}

/** What is between the bracket at the end of `head` and the one that closes it. */
export function inBrackets(text: string, head: RegExp): { from: number; to: number } | undefined {
  const words = wordsOf(text);
  const found = head.exec(words);
  if (!found) return undefined;
  const from = found.index + found[0].length;
  for (let [at, depth] = [from, 1]; at < words.length; at++) {
    if ('([{'.includes(words[at]!)) depth++;
    else if (')]}'.includes(words[at]!) && --depth === 0) return { from, to: at };
  }
  return undefined;
}

/** The text without the letters of its comments and strings, which keep their length. */
export const wordsOf = (text: string): string => text.replace(/"(?:[^"\\\n]|\\.)*"|\/\/[^\n]*/g, (m) => ' '.repeat(m.length));

/** At the commas outside of all brackets and strings. */
export function split(text: string): string[] {
  const words = wordsOf(text);
  const found: string[] = [];
  let [depth, from] = [0, 0];
  for (let at = 0; at < text.length; at++) {
    const c = words[at]!;
    if ('([{'.includes(c)) depth++;
    if (')]}'.includes(c)) depth--;
    if (c === ',' && depth === 0) {
      found.push(text.slice(from, at));
      from = at + 1;
    }
  }
  return [...found, text.slice(from)];
}

/** On one line, without the attributes. */
export const tidy = (head: string): string => head
  .replace(/\/\/.*/g, '')
  .replace(/@\w+(\((?:"[^"]*"|[^()"])*\))?/g, '')
  .replace(/\s+/g, ' ').replace(/([([]) /g, '$1').replace(/,? ([)\]])/g, '$1').trim();

function docBefore(text: string, at: number): string {
  const lines: string[] = [];
  while (at > 0) {
    const from = text.lastIndexOf('\n', at - 2) + 1;
    const line = text.slice(from, at - 1).trim();
    if (line.startsWith('///')) lines.unshift(line.slice(3).trim());
    else if (!line.startsWith('@')) break;
    at = from;
  }
  return lines.join(' ');
}
