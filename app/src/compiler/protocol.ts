// The requests to the compiler and its answers, as the doc comment of `onsa_web` promises them
// (onsalang S-1504). Unknown fields of an answer are skipped.

export type Tree = Readonly<Record<string, string>>;

export type Query =
  | { cmd: 'version' }
  | { cmd: 'check'; files: Tree; flows?: boolean }
  | { cmd: 'fmt'; files: Tree; path: string }
  | { cmd: 'interface'; files: Tree }
  | { cmd: 'audition'; files: Tree; flow: string }
  | { cmd: 'build'; files: Tree; target: string; html?: boolean }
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
  /** What `flows` of `check` asks for (compiler/patches, KD-20). */
  flows?: FlowShape[];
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

/** `[line, col, end_line, end_col]`, counted as in `Span`. */
export type At = [number, number, number, number];

/** A flow as it is written, also when its code has errors. What is not known is absent. */
export interface FlowShape {
  path: string;
  file: string;
  name: string;
  export: boolean;
  /** From its first attribute. */
  span: At;
  name_span: At;
  /** With its braces. */
  body_span: At;
  /** False when the body has an error of the syntax: `lets` is then empty, and there is no `output`. */
  read: boolean;
  out: Omit<PortShape, 'name'>;
  inputs: (PortShape & { span: At })[];
  lets: { names: string[]; span: At; name_span: At; ty?: string; clock?: string; fields?: [string, string][]; value: ValueShape }[];
  output?: ValueShape;
}

export interface PortShape {
  name: string;
  ty?: string;
  clock?: string;
  /** Of a struct: the names and the types. */
  fields?: [string, string][];
}

/** Another `kind` than these is to be taken as `expr`. */
export type ValueShape = { span: At } & (
  | { kind: 'flow'; name: string; flow?: string; out?: Omit<PortShape, 'name'>; args: ArgShape[]; modifiers?: ModifierShape[] }
  | { kind: 'delay'; name: string; args: ArgShape[]; modifiers?: ModifierShape[] }
  | { kind: 'expr'; reads: ReadShape[] }
);
export interface ArgShape { span: At; port?: PortShape; reads: ReadShape[] }
export interface ModifierShape { name: string; span: At; args: ArgShape[] }

export interface ReadShape {
  name: string;
  fields?: string[];
  span: At;
  back?: boolean;
  whole?: boolean;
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

/** The name and the file that are in the path of a flow. */
export function flowAt(path: string): Omit<FlowName, 'exported'> {
  const names = path.split('.');
  const name = names.pop()!;
  return { path, name, file: `${names.join('/')}.onsa` };
}

/** What the page and the Worker say to each other. */
export interface ToWorker { id: number; query: Query }
export interface FromWorker { id: number; answer: Answer }
