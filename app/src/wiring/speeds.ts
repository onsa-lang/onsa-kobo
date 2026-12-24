// How often each line of a flow is computed, by the clocks that the compiler gives (KT-30).
import type { At, FlowShape } from '../compiler/protocol.ts';

/** From the slowest to the fastest. `slow` is `(sample / N)`. */
export const SPEEDS = ['fixed', 'param', 'event', 'slow', 'sample'] as const;
export type Speed = (typeof SPEEDS)[number];

/** `undefined`: the compiler did not say, which is a constant, or an error. */
export function speedOf(clock: string | undefined): Speed {
  if (clock === undefined || clock === 'init') return 'fixed';
  if (clock === 'param' || clock === 'event') return clock;
  return clock.includes('/') ? 'slow' : 'sample';
}

/** The lines of a file, counted from 1, that are an input, a `let` or the output of a flow. `sure`: the file has no error, so what has no clock is a constant. */
export function speedsOf(shapes: readonly FlowShape[], file: string, sure: boolean): Map<number, Speed> {
  const lines = new Map<number, Speed>();
  const put = ([from, , to]: At, clock: string | undefined) => {
    if (clock === undefined && !sure) return;
    const speed = speedOf(clock);
    // Of what shares a line, the fastest is seen.
    for (let line = from; line <= to; line++) {
      if (SPEEDS.indexOf(speed) >= SPEEDS.indexOf(lines.get(line) ?? 'fixed')) lines.set(line, speed);
    }
  };
  for (const flow of shapes) {
    if (flow.file !== file) continue;
    for (const input of flow.inputs) put(input.span, input.clock);
    for (const l of flow.lets) put(l.span, l.clock);
    if (flow.output) put(flow.output.span, flow.out.clock);
  }
  return lines;
}
