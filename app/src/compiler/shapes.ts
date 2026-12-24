// What the compiler says of the flows, made into what the diagram works with: one box for each `let`. The compiler
// gives the calls inside an expression as boxes of their own; here all that they read belongs to the argument, or to
// the expression, that they stand in.
import { namesOf } from './names.ts';
import { toRange } from './places.ts';
import type { ArgAnswer, At, BoxAnswer, FlowAnswer, FlowShape, PortShape, ReadShape, Tree, ValueShape } from './protocol.ts';

type Kind = Omit<PortShape, 'name'>;
type Fields = NonNullable<PortShape['fields']>;

/** `files` are those that were checked. */
export function shapesOf(flows: readonly FlowAnswer[], files: Tree): FlowShape[] {
  const structs = structsIn(files);
  return flows.map((flow) => {
    const { file, inputs, out, lets, output, ...head } = flow;
    const seen = <T extends Kind>(port: T): T => (port.fields ? { ...port, fields: structs.from(file, port.ty, port.fields) } : port);
    /** `i`: the number of its `let`. */
    const value = (boxes: BoxAnswer[], i: number) => fold(boxes, seen, caret(files[file] ?? '', new Set(lets.slice(i).flatMap((l) => l.names))));
    const ports: Kind[] = [...inputs, out].map(seen);
    return {
      ...head, file, inputs: inputs.map(seen), out: seen(out),
      lets: lets.map((l, i) => {
        const made = value(l.value, i);
        // While the flow has an error, the flow that is called may know more.
        const called = made.kind === 'flow' && made.out ? made.out : {};
        const { ty = called.ty, clock = called.clock } = l;
        // The compiler gives the fields of the inputs and of what a flow puts out, and not those of a `let`.
        const fields = ty === undefined ? undefined : [called, ...ports].find((p) => p.ty === ty && p.fields)?.fields ?? structs.of(file, ty);
        return { ...l, value: made, ...(ty !== undefined && { ty }), ...(clock !== undefined && { clock }), ...(fields && { fields }) };
      }),
      ...(output && { output: value(output, lets.length) }),
    };
  });
}

function fold([whole, ...inside]: BoxAnswer[], seen: <T extends Kind>(port: T) => T, caret: (read: ReadShape) => ReadShape): ValueShape {
  const { span, kind, name = '', flow, out, args = [], modifiers = [] } = whole!;
  const nested = inside.flatMap(readsOf).map(({ whole: _, ...read }): ReadShape => read);
  const all = (at: At, own: readonly ReadShape[] = []) => [...own, ...nested.filter((r) => within(r.span, at))].map(caret).sort((a, b) => order(a.span, b.span));
  const shapes = (given: ArgAnswer[] = []) => given.map(({ port, ...a }) => ({ ...a, ...(port && { port: seen(port) }), reads: all(a.span, a.reads) }));
  if (kind !== 'flow' && kind !== 'delay') return { span, kind: 'expr', reads: all(span, readsOf(whole!)) };
  const call = { span, name, args: shapes(args), modifiers: modifiers.map((m) => ({ ...m, args: shapes(m.args) })) };
  return kind === 'delay' ? { ...call, kind } : { ...call, kind, ...(flow !== undefined && { flow }), ...(out && { out: seen(out) }) };
}

const readsOf = ({ reads = [], args = [], modifiers = [] }: BoxAnswer): ReadShape[] =>
  [...reads, ...[...args, ...modifiers.flatMap((m) => m.args ?? [])].flatMap((a) => a.reads ?? [])];

/** Which of two places begins first. */
const order = (a: At, b: At): number => a[0] - b[0] || a[1] - b[1];
const within = (a: At, b: At): boolean => order(a, b) >= 0 && (a[2] - b[2] || a[3] - b[3]) <= 0;

/** The place of `^low` is that of `low` in the answer, but that of `^low.l` begins at the `^`. Here both do. `later`: the names that are not above. */
function caret(source: string, later: Set<string>): (read: ReadShape) => ReadShape {
  return (read) => {
    const [line, col, end_line, end_col] = read.span;
    if (read.fields || !later.has(read.name) || source[toRange(source, { line, col, end_line, end_col }).from - 1] !== '^') return read;
    return { ...read, span: [line, col - 1, end_line, end_col] };
  };
}

/** The structs of the project, by a type as the compiler writes it in a file. */
function structsIn(files: Tree) {
  const read = new Map<string, ReturnType<typeof namesOf>['items']>();
  const items = (file: string) => {
    if (!read.has(file)) read.set(file, namesOf(files[file] ?? '').items);
    return read.get(file)!;
  };
  const moduleOf = (file: string) => file.replace(/\.onsa$/, '').replaceAll('/', '.');
  /** The compiler writes the type of a field as in the file of its struct. This is how it writes it in `file`. */
  const from = (file: string, ty = '', fields: Fields): Fields => {
    const dot = ty.lastIndexOf('.');
    if (dot < 0) return fields;
    const [module, own] = [ty.slice(0, dot), `${moduleOf(file)}.`];
    const there = `${module.replaceAll('.', '/')}.onsa`;
    const local = (name: string) => (there in files ? items(there).some((i) => i.name === name && i.kind !== 'type') : /^[A-Z]\w*$/.test(name) && !/^(?:[FIU]\d+|Bool)$/.test(name));
    return fields.map(([name, of]) => [name, local(of) ? `${module}.${of}` : of.startsWith(own) ? of.slice(own.length) : of]);
  };
  return {
    from,
    of(file: string, ty: string): Fields | undefined {
      const dot = ty.lastIndexOf('.');
      const there = dot < 0 ? file : `${ty.slice(0, dot).replaceAll('.', '/')}.onsa`;
      const found = items(there).find((i) => i.kind === 'struct' && i.name === ty.slice(dot + 1))?.members
        .filter((m) => m.kind === 'field' && (m.visible !== 'priv' || there === file)).map((m): [string, string] => [m.name, m.head.replace(/^:\s*/, '')]);
      return found?.length ? from(file, ty, found) : undefined;
    },
  };
}
