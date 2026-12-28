// What the compiler says of the flows, made into what the diagram works with: one box for each `let`. The compiler
// gives the calls inside an expression as boxes of their own; here all that they read belongs to the argument, or to
// the expression, that they stand in.
import type { ArgAnswer, At, BoxAnswer, FlowAnswer, FlowShape, ReadShape, ValueShape } from './protocol.ts';

export function shapesOf(flows: readonly FlowAnswer[]): FlowShape[] {
  return flows.map(({ lets, output, ...head }) => ({
    ...head,
    lets: lets.map((l) => {
      const value = fold(l.value);
      // While the flow has an error, the flow that is called may know more.
      const { ty, clock, fields } = (value.kind === 'flow' && value.out) || {};
      return { ...(l.ty === undefined && ty !== undefined && { ty, ...(fields && { fields }) }), ...(clock !== undefined && { clock }), ...l, value };
    }),
    calls: [...lets.flatMap((l) => l.value), ...(output ?? [])].flatMap(({ flow, span, args = [] }) => (flow === undefined ? [] : [{ flow, span, args: args.map((a) => a.span) }])),
    ...(output && { output: fold(output) }),
  }));
}

function fold([whole, ...inside]: BoxAnswer[]): ValueShape {
  const { span, kind, name = '', flow, out, args = [], modifiers = [] } = whole!;
  const nested = inside.flatMap(readsOf).map(({ whole: _, ...read }): ReadShape => read);
  const all = (at: At, own: readonly ReadShape[] = []) => [...own, ...nested.filter((r) => within(r.span, at))].sort((a, b) => order(a.span, b.span));
  const shapes = (given: ArgAnswer[] = []) => given.map((a) => ({ ...a, reads: all(a.span, a.reads) }));
  if (kind !== 'flow' && kind !== 'delay') return { span, kind: 'expr', reads: all(span, readsOf(whole!)) };
  const call = { span, name, args: shapes(args), modifiers: modifiers.map((m) => ({ ...m, args: shapes(m.args) })) };
  return kind === 'delay' ? { ...call, kind } : { ...call, kind, ...(flow !== undefined && { flow }), ...(out && { out }) };
}

const readsOf = ({ reads = [], args = [], modifiers = [] }: BoxAnswer): ReadShape[] =>
  [...reads, ...[...args, ...modifiers.flatMap((m) => m.args ?? [])].flatMap((a) => a.reads ?? [])];

/** Which of two places begins first. */
const order = (a: At, b: At): number => a[0] - b[0] || a[1] - b[1];
const within = (a: At, b: At): boolean => order(a, b) >= 0 && (a[2] - b[2] || a[3] - b[3]) <= 0;
