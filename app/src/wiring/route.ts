// The way of a wire from an outlet to an inlet: a curve, and where that would go under a box, a level piece above
// or below the boxes that are in its way.
interface Point { x: number; y: number }
export interface Rect extends Point { width: number; height: number }

/** Free room at a box, and between two wires on one level. */
const ROOM = 9;
const LANE = 7;
const STUB = 26;

/** Remembers which levels are taken, for the wires of one diagram. */
export class Router {
  #boxes: readonly Rect[];
  #lanes: { y: number; from: number; to: number; source: string }[] = [];

  constructor(boxes: readonly Rect[]) {
    this.#boxes = boxes;
  }

  /** The numbers of the path: the first point, and three points for each curve. `source`: wires of one outlet may share a level. */
  route(from: Point, to: Point, source: string): Point[] {
    const straight = curve(from, to);
    if (to.x >= from.x + STUB && this.#free([from, ...straight])) return [from, ...straight];
    const [low, high] = to.x >= from.x + 3 * STUB ? [from.x + STUB, to.x - STUB] : [to.x - STUB, from.x + STUB];
    const near = this.#boxes.filter((b) => b.x < high + STUB && b.x + b.width > low - STUB);
    const levels = [from.y, to.y, ...near.flatMap((b) => [b.y - ROOM, b.y + b.height + ROOM])];
    const all = levels.flatMap((y) => [0, 1, -1, 2, -2, 3, -3].map((n) => y + n * LANE))
      .map((y) => ({ y, cost: Math.abs(y - from.y) + Math.abs(y - to.y) }))
      .sort((a, b) => a.cost - b.cost);
    for (const { y } of all) {
      if (this.#lanes.some((l) => l.source !== source && Math.abs(l.y - y) < LANE - 1 && l.from < high && low < l.to)) continue;
      const path = this.#by(from, to, y, near);
      if (!this.#free(path)) continue;
      this.#lanes.push({ y, from: low, to: high, source });
      return path;
    }
    return [from, ...straight];
  }

  #by(from: Point, to: Point, y: number, near: readonly Rect[]): Point[] {
    if (to.x >= from.x + 3 * STUB) {
      // Level only as long as there are boxes on this height or between it and the ends.
      const inWay = near.filter((b) => b.x > from.x && b.x + b.width < to.x);
      const a = { x: Math.max(from.x + STUB, Math.min(to.x - STUB, ...inWay.map((b) => b.x)) - 4), y };
      const b = { x: Math.min(to.x - STUB, Math.max(a.x, ...inWay.map((r) => r.x + r.width)) + 4), y };
      return [from, ...curve(from, a), ...line(a, b), ...curve(b, to)];
    }
    // Back to the left: out, around, and in again.
    const [a, b] = [{ x: from.x, y }, { x: to.x, y }];
    return [from, { x: from.x + STUB * 1.6, y: from.y }, { x: from.x + STUB * 1.6, y }, a, ...line(a, b), { x: to.x - STUB * 1.6, y }, { x: to.x - STUB * 1.6, y: to.y }, to];
  }

  #free(path: readonly Point[]): boolean {
    for (let i = 0; i + 3 < path.length; i += 3) {
      const [a, b, c, d] = path.slice(i, i + 4) as [Point, Point, Point, Point];
      for (let k = 0; k <= 16; k++) {
        const [t, u] = [k / 16, 1 - k / 16];
        const [p, q, r, s] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
        const [x, y] = [p * a.x + q * b.x + r * c.x + s * d.x, p * a.y + q * b.y + r * c.y + s * d.y];
        // The ends are on boxes.
        if (this.#boxes.some((o) => x > o.x + 1 && x < o.x + o.width - 1 && y > o.y - 3 && y < o.y + o.height + 3)) return false;
      }
    }
    return true;
  }
}

/** Leaves to the right and comes from the left. */
function curve(from: Point, to: Point): [Point, Point, Point] {
  const bend = Math.max(12, Math.min(120, Math.abs(to.x - from.x) / 2));
  return [{ x: from.x + bend, y: from.y }, { x: to.x - bend, y: to.y }, to];
}

const line = (from: Point, to: Point): [Point, Point, Point] => [from, to, to];

export const pathOf = ([first, ...rest]: readonly Point[]): string =>
  `M${at(first!)}${rest.map((p, i) => `${i % 3 === 0 ? ' C' : ' '}${at(p)}`).join('')}`;
const at = ({ x, y }: Point) => `${Math.round(10 * x) / 10} ${Math.round(10 * y) / 10}`;
