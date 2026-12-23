// Which flow has which others in it (KD-22). A flow that calls another one with a box of its own is its parent.
import type { FlowShape } from '../compiler/protocol.ts';

/** By the path of a flow: the flows that it calls, each one once, in the order of its code. */
export function childrenIn(shapes: readonly FlowShape[]): Map<string, string[]> {
  return new Map(shapes.map((s) => {
    const values = [...s.lets.map((l) => l.value), ...(s.output ? [s.output] : [])];
    return [s.path, [...new Set(values.flatMap((v) => (v.kind === 'flow' && v.flow !== undefined ? v.flow : [])))]];
  }));
}

/** Whether `flow` is in `whole`, at any depth, or is `whole` itself: a flow cannot be in itself. */
export function isIn(flow: string, whole: string, children: Map<string, string[]>, seen = new Set<string>()): boolean {
  if (flow === whole) return true;
  if (seen.has(whole)) return false;
  seen.add(whole);
  return (children.get(whole) ?? []).some((child) => isIn(flow, child, children, seen));
}

/** The file of a flow with nothing in it yet, to be the parent of others. */
export const emptyFlow = (name: string): string => `@export\npub flow ${name}() -> F32 at sample {\n  0.0\n}\n`;
