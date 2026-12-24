// The tables of the code that a flow reads (KT-39), and what a hand does to them: it goes into the text at once, and is
// heard. It knows no screen (KD-23).
import type { FlowShape, Tree } from '../compiler/protocol.ts';
import type { Table, TableSet } from '../wiring/tables.ts';
import { tablesOf, withCells } from '../wiring/tables.ts';
import { sameTree } from './flow-window.ts';
import { nextTurn } from './turns.ts';

/** An editor of a file, for its steps back. */
export interface Writer {
  replace(text: string): void;
  undo(): boolean;
  redo(): boolean;
  close(): void;
}

export interface Papers {
  files(): Tree;
  shapes(): readonly FlowShape[];
  /** Another one for each call. */
  writer(file: string): Writer;
  hear(): void;
}

/** `before`, `after`: the text of the file of the window, which may be another file. */
interface Made { file: string; at: number; before: string | undefined; after: string | undefined; texts: { before: string | undefined; after: string } }

export class TableDesk {
  #flow: () => string;
  #papers: Papers;
  /** The file of the window has its own editor, whose steps back are these too. */
  #own: Writer & { path: string };
  #writers = new Map<string, Writer>();
  #last: { files: Tree; shapes: readonly FlowShape[]; sets: TableSet[] } | undefined;
  /** The files in which the steps were made, the newest one last. */
  #past: Made[] = [];
  #ahead: Made[] = [];

  constructor(flow: () => string, own: Writer & { path: string }, papers: Papers) {
    this.#flow = flow;
    this.#own = own;
    this.#papers = papers;
  }

  /** From the text of now, also while the check is on its way. */
  tables(): TableSet[] {
    const [files, shapes] = [this.#papers.files(), this.#papers.shapes()];
    if (!this.#last || this.#last.shapes !== shapes || !sameTree(this.#last.files, files)) this.#last = { files, shapes, sets: tablesOf(this.#flow(), shapes, files) };
    return this.#last.sets;
  }

  /** One step: other values in some places of a row. */
  write(table: Table, row: number, changes: ReadonlyMap<number, number>): void {
    const text = this.#papers.files()[table.file];
    // The table is of the text that was read last.
    if (text === undefined || text !== this.#last?.files[table.file]) return;
    this.rewrite(table.file, withCells(text, table, (r, k) => (r === row ? changes.get(k) : undefined)));
  }

  /** One step: another text. */
  rewrite(file: string, text: string): void {
    const before = this.#ownText;
    const texts = { before: this.#papers.files()[file], after: text };
    this.#writer(file).replace(text);
    this.#past.push({ file, at: nextTurn(), before, after: this.#ownText, texts });
    this.#ahead = [];
    this.#papers.hear();
  }

  get #ownText(): string | undefined { return this.#papers.files()[this.#own.path]; }

  next(again: boolean): number | undefined {
    return (again ? this.#ahead : this.#past).at(-1)?.at;
  }

  /** Only while the file of the window is as the step left it: what was done there since goes first. */
  undoIfLast(again: boolean): boolean {
    const last = (again ? this.#ahead : this.#past).at(-1);
    if (!last || (again ? last.before : last.after) !== this.#ownText) return false;
    this.undo(again);
    return true;
  }

  undo(again: boolean): void {
    const [from, to] = again ? [this.#ahead, this.#past] : [this.#past, this.#ahead];
    const step = from.pop();
    if (!step) return;
    const { file, texts } = step;
    const writer = this.#writer(file);
    const [is, was] = again ? [texts.before, texts.after] : [texts.after, texts.before];
    // The editor of another file has seen changes that came along with others, and its own steps are not these.
    if (file !== this.#own.path && was !== undefined && this.#papers.files()[file] === is) writer.replace(was);
    else if (!(again ? writer.redo() : writer.undo())) return;
    to.push(step);
    this.#papers.hear();
  }

  close(): void {
    for (const writer of this.#writers.values()) writer.close();
    this.#writers.clear();
  }

  #writer(file: string): Writer {
    if (file === this.#own.path) return this.#own;
    let writer = this.#writers.get(file);
    if (!writer) this.#writers.set(file, writer = this.#papers.writer(file));
    return writer;
  }
}
