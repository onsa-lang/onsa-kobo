// The requests to the compiler and its answers, as the doc comment of `onsa_web` promises them
// (onsalang S-1504). Unknown fields of an answer are skipped.

export type Tree = Readonly<Record<string, string>>;

export type Query =
  | { cmd: 'version' }
  | { cmd: 'check'; files: Tree; flows?: boolean }
  | { cmd: 'fmt'; files: Tree; path: string }
  | { cmd: 'interface'; files: Tree }
  | { cmd: 'audition'; files: Tree; flow: string; probes?: boolean }
  | { cmd: 'map'; old: Plan; new: Plan }
  | { cmd: 'lsp'; files: Tree; message: object }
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
  /** Of `lsp`. */
  messages?: { result?: unknown }[];
  /** Of `audition`. */
  plan?: Plan;
  /** Of `audition` with `probes`: where each type of state has its signals. The first is that of the flow itself. */
  probes?: ProbeBody[];
  /** Of `audition`: the large copies that are left in the flow. That there are none here does not mean that there are none. */
  copies?: Copied[];
  /** `null`: nothing of the old state can go into the new one. */
  map?: StateMap | null;
  /** What `flows` of `check` asks for. `shapesOf` makes of it what the app works with. */
  flows?: FlowAnswer[];
}

/** The compiler may name one place twice, a file of std (`std/core/seq.onsa`), or a whole flow for what it put in by itself. */
export interface Copied {
  span: Span;
  bytes: number;
  /** As `stage` of a signal. Without it, it is done at each call of `_process`, and in no stage. */
  stage?: string;
}

/** Where a build keeps its state. Only `id` may be read; the rest goes back to the compiler as it came. */
export interface Plan { id: string }

/** The signals and the parts of a flow in its state. All places are bytes from where that state begins. */
export interface ProbeBody {
  signals: ProbeSignal[];
  /** `body` is the number of its own table. `replicas` of a `par`: how many, and the bytes from one to the next. */
  parts: { name: string; body: number; offset: number; replicas: [number, number] | null }[];
}
export interface ProbeSignal {
  names: string[];
  ty: string;
  /** As `clock` of a port, or `constant`. */
  stage: string;
  span: Span;
  /** Why it has no value to be seen, and none of what follows: `large`, `zero size`, `function`, and others to come. */
  reason?: string;
  offset?: number;
  /** A byte that says whether it was ever computed. */
  mark?: number;
  /** The first is the whole; the others are in it, by their numbers. */
  shape?: ProbeNode[];
}
/** `Array` and `Burst`: how many, the bytes from one to the next, and what each is. A burst is one after another in time. */
export type ProbeNode =
  | 'Enum' | 'Char' | 'Unit'
  | { Leaf: 'Bool' | { Int: string } | { Float: string } }
  | { Fields: [string, number, number][] }
  | { Array: [number, number, number] }
  | { Burst: [number, number, number] };

/** How the state of one build goes into another. The rest of it is for `moveState` alone. */
export interface StateMap {
  from: string;
  to: string;
  /** The parts that begin anew, by their names in the code: `echo1`, `osc1.saw_0`. */
  init: string[];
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

/** A flow as the compiler says it (onsalang S-1530), also when its code has errors. What is not known, not true or empty is absent. */
export interface FlowAnswer extends FlowHead {
  lets: (LetHead & { value: BoxAnswer[] })[];
  output?: BoxAnswer[];
}

/** One call, or the whole of an expression. The first of a list is the whole value, and the calls in it follow. */
export interface BoxAnswer {
  span: At;
  /** `flow`, `delay` or `expr`. Another one is to be taken as `expr`. */
  kind: string;
  name?: string;
  flow?: string;
  out?: Omit<PortShape, 'name'>;
  args?: ArgAnswer[];
  modifiers?: { name: string; span: At; args?: ArgAnswer[] }[];
  /** Those of the calls in it are not among them. */
  reads?: ReadShape[];
}
export interface ArgAnswer { span: At; port?: PortShape; reads?: ReadShape[] }

interface FlowHead {
  path: string;
  file: string;
  name: string;
  export: boolean;
  /** From its first attribute. */
  span: At;
  name_span: At;
  /** With its braces. Absent when `read` is false. */
  body_span?: At;
  /** False when the body has an error of the syntax: `lets` is then empty, and there is no `output`. */
  read: boolean;
  out: Omit<PortShape, 'name'>;
  inputs: (PortShape & { span: At })[];
}
interface LetHead { names: string[]; span: At; name_span: At; ty?: string; clock?: string; fields?: [string, string][] }

/** A flow for the diagram: one box for each `let`. */
export interface FlowShape extends FlowHead {
  lets: (LetHead & { value: ValueShape })[];
  output?: ValueShape;
  /** Of other flows, in the order of the code: also those inside of an expression, as in a branch of `if`. */
  calls: CallShape[];
}
export interface CallShape { flow: string; span: At; args: At[] }

/** A type of another module has the path of the module in front, `parts.Wide`, whatever the file calls it. */
export interface PortShape {
  name: string;
  ty?: string;
  clock?: string;
  /** Of a struct: the names and the types. */
  fields?: [string, string][];
}

/** The reads are all those in it, also of the calls inside. */
export type ValueShape = { span: At } & (
  | { kind: 'flow'; name: string; flow?: string; out?: Omit<PortShape, 'name'>; args: ArgShape[]; modifiers: ModifierShape[] }
  | { kind: 'delay'; name: string; args: ArgShape[]; modifiers: ModifierShape[] }
  | { kind: 'expr'; reads: ReadShape[] }
);
export interface ArgShape { span: At; port?: PortShape; reads: ReadShape[] }
export interface ModifierShape { name: string; span: At; args: ArgShape[] }

export interface ReadShape {
  name: string;
  fields?: string[];
  /** With its fields, its `^` and the brackets around its name: `(^low).l`. `nameAt` (places.ts) finds the name in it. */
  span: At;
  /** Heard a tick or more later. */
  back?: boolean;
  /** It is the whole of its argument or value. */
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
