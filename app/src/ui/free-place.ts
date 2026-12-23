// Room for one more among things that stand free: the windows, and the boxes of a diagram.
import type { Place } from '../project/layout.ts';

export const GAP = 12;

/** The highest and then the leftmost place beside or below the others that covers none of them. */
export function freePlace(taken: readonly Place[], size: { width: number; height: number }, width: number): Place {
  const xs = [GAP, ...taken.map((p) => p.x + p.width + GAP)].filter((x) => x === GAP || x + size.width <= width).sort((a, b) => a - b);
  const ys = [GAP, ...taken.map((p) => p.y + p.height + GAP)].sort((a, b) => a - b);
  for (const y of ys) {
    for (const x of xs) {
      const hits = taken.some((p) => x < p.x + p.width && p.x < x + size.width && y < p.y + p.height && p.y < y + size.height);
      if (!hits) return { x, y, ...size };
    }
  }
  // The lowest of `ys` is below all of them.
  return { x: GAP, y: ys.at(-1)!, ...size };
}

/** A place inside `seen`, as near to its middle as can be, where nothing is. */
export function spotIn(seen: Place, taken: readonly Place[], size: { width: number; height: number }): { x: number; y: number } {
  const free = (x: number, y: number) => !taken.some((p) => x < p.x + p.width + GAP && p.x < x + size.width + GAP && y < p.y + p.height + GAP && p.y < y + size.height + GAP);
  let best: { x: number; y: number; far: number } | undefined;
  for (let y = seen.y + GAP; y + size.height <= seen.y + seen.height; y += 16) {
    for (let x = seen.x + GAP; x + size.width <= seen.x + seen.width; x += 16) {
      const far = Math.hypot(x + size.width / 2 - seen.x - seen.width / 2, y + size.height / 2 - seen.y - seen.height / 2);
      if ((!best || far < best.far) && free(x, y)) best = { x, y, far };
    }
  }
  const { x, y } = best ?? freePlace(taken, size, Infinity);
  return { x: Math.round(x), y: Math.round(y) };
}
