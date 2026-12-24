// What a hand does to the points of a line. A point never changes: each step makes other ones.
import type { Point } from '../audio/lines.ts';

export interface Moved {
  /** Its place in the list of before. One that is new has none. */
  was?: number;
  from: Point;
  to: Point;
}

/**
 * The points with those of `moved` where they are now. One that comes to the place of another makes a jump there, and
 * stays on the side from which it came. Of more than two at one place, only the first and the last are heard and kept.
 */
export function joined(points: readonly Point[], moved: readonly Moved[]): { points: Point[]; moved: number[] } {
  const near = 1e-6;
  const hands = new Map(moved.flatMap((m) => (m.was === undefined ? [] : [[m.was, m] as const])));
  const all = [
    ...points.map((point, was) => ({ was, from: point[0], point: hands.get(was)?.to ?? point, held: hands.has(was) })),
    ...moved.filter((m) => m.was === undefined).map((m) => ({ was: points.length, from: m.from[0], point: m.to, held: true })),
  ].sort((a, b) => (Math.abs(a.point[0] - b.point[0]) > near ? a.point[0] - b.point[0] : a.from - b.from || a.was - b.was));
  const kept = all.filter(({ point: [at], held }, i) => {
    const [before, after] = [all[i - 1], all[i + 1]];
    const between = before && after && at - before.point[0] <= near && after.point[0] - at <= near;
    return held || !between;
  });
  return { points: kept.map((p) => p.point), moved: kept.flatMap((p, i) => (p.held ? [i] : [])) };
}
