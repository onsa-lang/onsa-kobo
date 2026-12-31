// The tables of a sequencer in the code (KT-39): `const` lists of numbers or of `Bool` that a flow reads, itself or
// through a flow or a function that it calls. A hand changes a cell, and only the letters of that cell are others then.
// This reads the text and not the compiler's answer, which has no `const`s.
import type { FlowShape, Tree } from '../compiler/protocol.ts';
import { namesOf } from '../compiler/names.ts';
import { childrenIn } from './family.ts';
import { wordsOf } from '../compiler/names.ts';

export interface Cell {
  from: number;
  to: number;
  text: string;
  /** `Bool` is 0 and 1. What is no plain number has none, and stays as the code has it. */
  value?: number;
}

export interface Table {
  file: string;
  name: string;
  /** Of a cell: `U8`, `F32`, `Bool`. */
  ty: string;
  rows: Cell[][];
  /** The brackets around all. */
  from: number;
  to: number;
  /** It is written as `[0; 16]`: its cells are not in the code one by one. */
  short: boolean;
}

/** What one flow reads. */
export interface TableSet {
  flow: string;
  name: string;
  tables: Table[];
}

const TYPES = /^(?:[IU](?:8|16|32|64)|F32|F64|Bool)$/;
const PLAIN = /^-?\d[\d_]*(?:\.\d[\d_]*)?$/;
const CONST = /^(?:pub |priv )?const[ \t]+(\w+)\s*:\s*(\[[^=\n]*\])\s*=\s*(?=\[)/gm;
/** So many cells can be seen and drawn. */
const MOST = 1024;

/** What stands between the brackets at `from`, cut at the commas outside of all others. */
function parts(words: string, from: number): { list: { from: number; to: number }[]; end: number; many?: { from: number; to: number } } | undefined {
  const list: { from: number; to: number }[] = [];
  let [depth, begin] = [0, from + 1];
  let many = -1;
  const put = (to: number) => {
    const text = words.slice(begin, to);
    if (text.trim() !== '') list.push({ from: begin + text.length - text.trimStart().length, to: begin + text.trimEnd().length });
  };
  for (let at = from; at < words.length; at++) {
    const c = words[at]!;
    if ('[({'.includes(c)) depth++;
    else if ('])}'.includes(c)) {
      if (--depth > 0) continue;
      put(at);
      if (many < 0) return { list, end: at + 1 };
      const [count] = list.splice(1);
      return count && { list, end: at + 1, many: count };
    } else if (depth === 1 && (c === ',' || c === ';')) {
      put(at);
      begin = at + 1;
      if (c === ';') many = at;
    }
  }
  return undefined;
}

const valueOf = (text: string): number | undefined => (text === 'true' ? 1 : text === 'false' ? 0 : PLAIN.test(text) ? Number(text.replaceAll('_', '')) : undefined);

export function tablesIn(file: string, text: string): Table[] {
  const words = wordsOf(text);
  return [...words.matchAll(CONST)].flatMap((found): Table[] => {
    const [head, name, type] = found as unknown as [string, string, string];
    const shape = /^\[\s*(?:\[\s*(\w+)\s*;[^\];]*\]|(\w+))\s*;[^\];]*\]$/.exec(type);
    const ty = shape?.[1] ?? shape?.[2];
    if (!ty || !TYPES.test(ty)) return [];
    const from = found.index + head.length;
    const all = parts(words, from);
    if (!all) return [];
    let short = false;
    const cells = (at: number): Cell[] | undefined => {
      const row = parts(words, at);
      if (!row) return undefined;
      const made = row.list.map((p): Cell => {
        const cell = { ...p, text: text.slice(p.from, p.to) };
        const value = valueOf(cell.text);
        return value === undefined ? cell : { ...cell, value };
      });
      if (!row.many) return made;
      short = true;
      const count = valueOf(text.slice(row.many.from, row.many.to));
      return count === undefined || count > MOST ? undefined : Array.from({ length: count }, () => made[0]!);
    };
    const rows = shape![1] === undefined ? [cells(from)] : all.many || all.list.some((p) => words[p.from] !== '[') ? [undefined] : all.list.map((p) => cells(p.from));
    if (rows.some((r) => !r) || rows.length === 0) return [];
    const some = rows as Cell[][];
    if (!some.some((r) => r.some((c) => c.value !== undefined)) || some.reduce((sum, r) => sum + r.length, 0) > MOST) return [];
    return [{ file, name, ty, rows: some, from, to: all.end, short }];
  });
}

const moduleOf = (file: string): string => file.replace(/\.onsa$/, '').replaceAll('/', '.');

/** A list in the code that is no grid, and why. */
export interface OddTable { file: string; name: string; from: number; why: string }

const LIST = /^(?:pub |priv )?const[ \t]+(\w+)\s*:\s*(\[[^=\n]*\])\s*=\s*/gm;

export function oddTablesIn(file: string, text: string): OddTable[] {
  const fine = new Set(tablesIn(file, text).map((t) => t.name));
  return [...wordsOf(text).matchAll(LIST)].filter((m) => !fine.has(m[1]!)).map((found) => {
    const [, name, type] = found;
    const inner = /^\[\s*(?:\[\s*(\w+)\s*;[^\];]*\]|([\w.]+))\s*;/.exec(type!);
    const ty = inner?.[1] ?? inner?.[2];
    const why = !ty || !TYPES.test(ty) ? '升目になるのは、数か Bool の並びです' : `数がそのまま書いてあり、${MOST} 個までの並びが升目になります`;
    return { file, name: name!, from: found.index, why };
  });
}

/** `seq.ROOTS`. */
export const nameOfTable = ({ file, name }: { file: string; name: string }): string => `${moduleOf(file)}.${name}`;

/** The tables that a flow and all in it read, by the flow that reads them. */
export const tablesOf = (flow: string, shapes: readonly FlowShape[], files: Tree): TableSet[] => readIn(flow, shapes, files, tablesIn);
/** The other lists that they read. */
export const oddTablesOf = (flow: string, shapes: readonly FlowShape[], files: Tree): OddTable[] => readIn(flow, shapes, files, oddTablesIn).flatMap((s) => s.tables);

/** What a flow and all in it read of what `find` finds in the files, by the flow that reads it. */
function readIn<T extends { file: string; name: string; from: number }>(flow: string, shapes: readonly FlowShape[], files: Tree, find: (file: string, text: string) => T[]): { flow: string; name: string; tables: T[] }[] {
  const children = childrenIn(shapes);
  const order: string[] = [];
  const go = (path: string) => {
    if (order.includes(path)) return;
    order.push(path);
    for (const child of children.get(path) ?? []) go(child);
  };
  go(flow);
  const read = new Map<string, { tables: T[]; pieces: Map<string, string>; from: Map<string, string> }>();
  const sourceOf = (file: string) => {
    let source = read.get(file);
    if (!source) {
      const text = files[file] ?? '';
      const words = wordsOf(text);
      // From the head of each declaration to that of the next one.
      const heads = [...words.matchAll(/^(?:(?:pub|priv|unsafe|target|blocking|rt) )*(?:fn|flow|struct|enum|trait|effect|handler|const|type|impl)\b[ \t]*(\w*)/gm)];
      source = {
        tables: find(file, text),
        pieces: new Map(heads.map((m, i) => [m[1]!, words.slice(m.index + m[0].length, heads[i + 1]?.index)])),
        from: new Map(namesOf(text).uses.flatMap((u) => u.names.map((n) => [n, `${u.module.replaceAll('.', '/')}.onsa`] as const))),
      };
      read.set(file, source);
    }
    return source;
  };
  const shown = new Set<T>();
  return order.flatMap((path) => {
    const shape = shapes.find((s) => s.path === path);
    if (!shape || files[shape.file] === undefined) return [];
    const tables: T[] = [];
    const seen = new Set<string>();
    const look = (file: string, name: string) => {
      if (seen.has(`${file} ${name}`)) return;
      seen.add(`${file} ${name}`);
      const source = sourceOf(file);
      const piece = source.pieces.get(name);
      if (piece === undefined) return;
      const words = new Set(piece.match(/[A-Za-z_]\w*/g));
      for (const word of words) {
        const home = source.pieces.has(word) ? file : source.from.get(word);
        if (home === undefined || files[home] === undefined) continue;
        const table = sourceOf(home).tables.find((t) => t.name === word);
        if (table) tables.push(table);
        // Another flow has its own row.
        else if (!shapes.some((s) => s.file === home && s.name === word)) look(home, word);
      }
      for (const [, module, word] of piece.matchAll(/\b([a-z_][\w.]*)\.([A-Z_]\w*)/g)) {
        const home = Object.keys(files).find((f) => moduleOf(f) === module);
        const table = home && sourceOf(home).tables.find((t) => t.name === word);
        if (table) tables.push(table);
      }
    };
    look(shape.file, shape.name);
    const own = [...new Set(tables)].filter((t) => !shown.has(t)).sort((a, b) => (a.file === b.file ? a.from - b.from : 0));
    for (const t of own) shown.add(t);
    return own.length > 0 ? [{ flow: path, name: shape.name, tables: own }] : [];
  });
}

/** Whether each cell is only on or off. */
export const isSwitch = ({ ty, rows }: Table): boolean => ty === 'Bool' || !ty.startsWith('F') && rows.every((r) => r.every((c) => c.value === undefined || c.value === 0 || c.value === 1));

const digits = (text: string): number => /\.(\d+)/.exec(text)?.[1]!.length ?? 0;
/** The least by which a number of the table is turned: its last digit. */
export const stepOf = ({ ty, rows }: Table): number => (ty.startsWith('F') ? 10 ** -Math.max(1, ...rows.flat().map((c) => digits(c.text))) : 1);

/** As the code has it, inside of what the type can hold. */
export function cellText(table: Table, value: number): string {
  if (table.ty === 'Bool') return value ? 'true' : 'false';
  if (table.ty.startsWith('F')) {
    const places = Math.max(digits(String(stepOf(table))), Math.min(6, digits(String(value))));
    return value.toFixed(places);
  }
  const [kind, bits] = [table.ty[0], Number(table.ty.slice(1))];
  const [min, max] = kind === 'U' ? [0, 2 ** Math.min(53, bits) - 1] : [-(2 ** Math.min(53, bits - 1)), 2 ** Math.min(53, bits - 1) - 1];
  return String(Math.min(max, Math.max(min, Math.round(value))));
}

/** The text of the file with other values in some cells. A list in short is written out. */
export function withCells(text: string, table: Table, changes: ReadonlyMap<Cell, number> | ((row: number, column: number) => number | undefined)): string {
  const at = typeof changes === 'function' ? changes : (row: number, column: number) => changes.get(table.rows[row]![column]!);
  const now = (cell: Cell, row: number, column: number) => {
    const value = at(row, column);
    return value === undefined || cell.value === undefined ? cell.text : cellText(table, value);
  };
  if (table.short) {
    const lists = table.rows.map((r, i) => `[${r.map((c, k) => now(c, i, k)).join(', ')}]`);
    const nested = text.slice(table.from + 1).trimStart().startsWith('[');
    return text.slice(0, table.from) + (nested ? `[${lists.join(', ')}]` : lists[0]!) + text.slice(table.to);
  }
  let [out, from] = ['', 0];
  table.rows.forEach((r, i) => r.forEach((cell, k) => {
    out += text.slice(from, cell.from) + now(cell, i, k);
    from = cell.to;
  }));
  return out + text.slice(from);
}
