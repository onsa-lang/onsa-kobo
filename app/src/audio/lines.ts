// The lines that a hand has drawn for the knobs of a flow (KT-38): what a knob is at a place of the song. Knows
// nothing of the flows and nothing of the browser.
import type { Clock, Span } from './clock.ts';
import type { Knob } from './table.ts';
import { fit } from './table.ts';

/** A place in quarter notes, and the value there. Of two at one place, the later one is what it jumps to. */
export type Point = readonly [at: number, value: number];

/** The points of each line, by the id of the knob, each list in the order of the time. */
export type Lines = ReadonlyMap<string, readonly Point[]>;

/** Frames from one value to the next where a line goes up or down. They are counted as the song is, not as the blocks are cut. */
export const TICK = 128;

/** Between two points it goes as the knob does: straight on the way that the hand turns it. */
function between(knob: Knob, [from, a]: Point, [to, b]: Point, beat: number): number {
  const part = Math.min(1, Math.max(0, (beat - from) / (to - from)));
  if (a === b || knob.kind === 'bool') return a;
  return knob.scale === 'log' && a > 0 && b > 0 ? a * (b / a) ** part : a + (b - a) * part;
}

/** The last point that has come when `come` says which have, or -1. */
function lastOf(points: readonly Point[], come: (at: number) => boolean): number {
  let [low, high] = [0, points.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (come(points[middle]![0])) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

function valueAfter(points: readonly Point[], knob: Knob, last: number, beat: number): number {
  const [from, to] = [points[Math.max(0, last)]!, points[last + 1]];
  return fit(knob, last < 0 || !to ? from[1] : between(knob, from, to, beat));
}

/** For the eye. Before the first point and after the last one it stays as they are. */
export function valueAt(points: readonly Point[], knob: Knob, beat: number): number {
  return valueAfter(points, knob, lastOf(points, (at) => at <= beat), beat);
}

/** One line, as the audio thread goes along it. */
export class LineRunner {
  readonly knob: Knob;
  readonly points: readonly Point[];
  value = NaN;
  /** The frame of the span up to which `value` is good. */
  until = 0;

  constructor(knob: Knob, points: readonly Point[]) {
    this.knob = knob;
    this.points = points;
  }

  /** What the knob is at a frame of the span. The same for every way to cut the blocks. */
  at(clock: Clock, span: Span, frame: number): number {
    const { points, knob } = this;
    const last = lastOf(points, (at) => (clock.playing ? clock.frameIn(span, at) <= frame : at <= span.beat));
    if (!clock.playing) {
      this.until = Infinity;
      return valueAfter(points, knob, last, span.beat);
    }
    const next = points[last + 1];
    this.until = next ? clock.frameIn(span, next[0]) : Infinity;
    if (last < 0 || !next || knob.kind === 'bool' || points[last]![1] === next[1]) return valueAfter(points, knob, last, 0);
    // Where a block is cut between two steps, the value is still that of the first of them.
    const step = frame - (span.run + frame) % TICK;
    this.until = Math.min(this.until, step + TICK);
    return valueAfter(points, knob, last, clock.beatIn(span, Math.max(step, clock.frameIn(span, points[last]![0]))));
  }
}
