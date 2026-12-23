// The requests to the compiler and its answers, as the doc comment of `onsa_web` promises them
// (onsalang S-1504). Unknown fields of an answer are skipped.

export type Tree = Readonly<Record<string, string>>;

export type Query =
  | { cmd: 'version' }
  | { cmd: 'check'; files: Tree }
  | { cmd: 'fmt'; files: Tree; path: string }
  | { cmd: 'interface'; files: Tree }
  | { cmd: 'audition'; files: Tree; flow: string }
  | { cmd: 'bug' };

export interface Answer {
  /** 0: done, 1: the sources have errors, 2: the request cannot be done, 101: the compiler fell. */
  exit: number;
  error?: string;
  note?: string;
  text?: string;
  diagnostics?: Diagnostic[];
  files?: Record<string, Uint8Array<ArrayBuffer>>;
  interface?: Interface;
}

/** Lines and columns count from 1; a column counts Unicode scalar values, and the end is not included. */
export interface Span {
  file: string;
  line: number;
  col: number;
  end_line: number;
  end_col: number;
}

export interface Diagnostic {
  code: string;
  message: string;
  span: Span;
  notes: { message: string; span?: Span }[];
  /** More than one only when it is not clear which is meant. */
  fixes: Fix[];
}

/** The edits go together, may be in several files, and do not overlap. */
export interface Fix {
  title: string;
  edits: { span: Span; replace: string }[];
}

export interface Interface {
  package: string;
  modules: { path: string; items: InterfaceItem[] }[];
}

export interface InterfaceItem {
  kind: string;
  name: string;
  export?: boolean;
  doc?: string[];
}

export interface FlowName {
  /** `dsp.voice`: what `audition` takes. */
  path: string;
  name: string;
  file: string;
  exported: boolean;
}

export function flowsOf(i: Interface): FlowName[] {
  return i.modules.flatMap((m) => m.items.filter((item) => item.kind === 'flow')
    .map((item) => ({ ...flowAt(`${m.path}.${item.name}`), exported: item.export === true })));
}

/** The name and the file that are in the path of a flow. */
export function flowAt(path: string): Omit<FlowName, 'exported'> {
  const names = path.split('.');
  const name = names.pop()!;
  return { path, name, file: `${names.join('/')}.onsa` };
}

/** What the page and the Worker say to each other. */
export interface ToWorker { id: number; query: Query }
export interface FromWorker { id: number; answer: Answer }
