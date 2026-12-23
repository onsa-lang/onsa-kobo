// Where the boxes stand when no hand has placed them: in columns as the sound goes, each box as near as it can
// be to those that it is wired to, and in an order in which few wires cross (the way of Sugiyama).
import type { Box, Diagram, Places, Wire } from './diagram.ts';
import { BOX, sizeOf } from './diagram.ts';

const GAP = { x: 80, y: 24, lane: 14, edge: 36 };
const SWEEPS = 12;

/** A box, or the place where a long wire goes through a column. */
interface Node {
  column: number;
  height: number;
  /** The top. */
  y: number;
  /** Wires to the columns beside: from the middle of a row of this node to that of a row of the other. */
  left: Joint[];
  right: Joint[];
  box?: Box;
}
interface Joint {
  to: Node;
  own: number;
  other: number;
  weight: number;
}

/** Gives a place to each box that `kept` has none for. */
export function arrange(diagram: Diagram, kept: Places): Places {
  const { boxes, wires } = diagram;
  const places: Places = {};
  for (const box of boxes) if (kept[box.id]) places[box.id] = kept[box.id]!;
  const old = boxes.filter((b) => places[b.id]);
  if (old.length === boxes.length) return places;
  const auto = layered(diagram);
  if (old.length === 0) return auto;
  for (const box of boxes) {
    if (places[box.id]) continue;
    const place = { ...auto[box.id]! };
    // Among boxes that have been placed by hand: beside one that it is wired to, and below what is there already.
    const size = sizeOf(box);
    const beside = (id: string) => old.find((b) => b.id === id);
    const source = wires.map((w) => (w.to === box.id && !w.back ? beside(w.from) : undefined)).find((b) => b);
    const reader = wires.map((w) => (w.from === box.id && !w.back ? beside(w.to) : undefined)).find((b) => b);
    if (source) {
      place.x = places[source.id]!.x + sizeOf(source, places[source.id]).width + GAP.x;
      place.y = places[source.id]!.y;
    } else if (reader) {
      place.x = Math.max(GAP.edge, places[reader.id]!.x - size.width - GAP.x);
      place.y = places[reader.id]!.y;
    }
    const hit = () => boxes.find((o) => {
      const p = places[o.id];
      const s = p && sizeOf(o, p);
      return p && s && place.x < p.x + s.width && p.x < place.x + size.width && place.y < p.y + s.height + 4 && p.y < place.y + size.height + 4;
    });
    for (let other = hit(); other; other = hit()) place.y = places[other.id]!.y + sizeOf(other, places[other.id]).height + GAP.y;
    places[box.id] = place;
  }
  return places;
}

/** All the boxes, from the corner. */
export function layered({ boxes, wires }: Diagram): Places {
  const column = columns(boxes, wires);
  const nodes = new Map<string, Node>();
  const byColumn: Node[][] = Array.from({ length: 1 + Math.max(0, ...column.values()) }, () => []);
  const add = (at: number, height: number, box?: Box): Node => {
    const node: Node = { column: at, height, y: 0, left: [], right: [], ...(box && { box }) };
    byColumn[at]!.push(node);
    return node;
  };
  for (const box of boxes) nodes.set(box.id, add(column.get(box.id)!, sizeOf(box).height, box));
  const outlet = (w: Wire) => (w.outlet === 0 ? BOX.head / 2 : BOX.head + BOX.row * (w.outlet - 0.5));
  const inlet = (w: Wire) => BOX.head + BOX.row * (w.inlet + 0.5);
  for (const w of wires) {
    let [a, b, own, end] = [nodes.get(w.from)!, nodes.get(w.to)!, outlet(w), inlet(w)];
    if (a === b || a.column === b.column) continue;
    if (a.column > b.column) [a, b, own, end] = [b, a, end, own];
    // A wire back goes around anyway.
    const weight = w.back ? 0.3 : 1;
    while (a.column + 1 < b.column) {
      const lane = add(a.column + 1, 0);
      join(a, lane, own, 0, weight * 2);
      [a, own] = [lane, 0];
    }
    join(a, b, own, end, weight);
  }

  // Order: each node at the middle of those it is wired to, from the left and from the right in turns.
  let best = byColumn.map((c) => [...c]);
  let least = crossings(best);
  const now = byColumn.map((c) => [...c]);
  for (let sweep = 0; sweep < 2 * SWEEPS && least > 0; sweep++) {
    const right = sweep % 2 === 0;
    for (const c of right ? now : [...now].reverse()) {
      const rank = ranks(now);
      const middle = new Map(c.map((n, i) => {
        const all = right ? n.left : n.right;
        const sum = all.reduce((s, j) => s + j.weight, 0);
        return [n, all.length === 0 ? i : all.reduce((s, j) => s + j.weight * (rank.get(j.to)! + j.other / 1000), 0) / sum];
      }));
      c.sort((a, b) => middle.get(a)! - middle.get(b)!);
    }
    untangle(now);
    const count = crossings(now);
    if (count < least) [best, least] = [now.map((c) => [...c]), count];
  }

  // Heights: each node where its wires are level, as far as the order leaves room.
  for (const c of best) {
    let y = 0;
    for (const n of c) {
      n.y = y;
      y += n.height + gap(n);
    }
  }
  for (let sweep = 0; sweep < 4 * SWEEPS; sweep++) {
    // The last ones look at both sides.
    const both = sweep >= 2 * SWEEPS;
    for (const c of sweep % 2 === 0 ? best : [...best].reverse()) level(c, (n) => (both ? [...n.left, ...n.right] : sweep % 2 === 0 ? n.left : n.right));
  }
  const top = Math.min(...boxes.map((b) => nodes.get(b.id)!.y));
  return Object.fromEntries(boxes.map((b) => {
    const n = nodes.get(b.id)!;
    return [b.id, { x: GAP.edge + n.column * (BOX.width + GAP.x), y: Math.round(GAP.edge + n.y - top) }];
  }));
}

function join(a: Node, b: Node, own: number, other: number, weight: number): void {
  a.right.push({ to: b, own, other, weight });
  b.left.push({ to: a, own: other, other: own, weight });
}

const gap = (n: Node) => (n.box ? GAP.y : GAP.lane);

const ranks = (all: readonly Node[][]) => new Map(all.flatMap((c) => c.map((n, i) => [n, i] as const)));

/** The pairs of wires that cross between two columns, over all of them. */
function crossings(all: readonly Node[][]): number {
  const rank = ranks(all);
  return all.reduce((sum, c) => sum + pairs(c.flatMap((n, i) => n.right.map((j) => [i + j.own / 1000, rank.get(j.to)! + j.other / 1000] as const))), 0);
}

function pairs(ends: readonly (readonly [number, number])[]): number {
  let count = 0;
  for (let i = 0; i < ends.length; i++) for (let k = 0; k < i; k++) if ((ends[i]![0] - ends[k]![0]) * (ends[i]![1] - ends[k]![1]) < 0) count++;
  return count;
}

/** Changes neighbours while that takes away a crossing. */
function untangle(all: Node[][]): void {
  const rank = ranks(all);
  const cost = (a: Node, b: Node) => (['left', 'right'] as const).reduce((sum, side) =>
    sum + pairsOf(a[side], b[side], rank), 0);
  for (const c of all) {
    for (let again = true, i = 0; again && i < c.length; i++) {
      again = false;
      for (let k = 1; k < c.length; k++) {
        const [a, b] = [c[k - 1]!, c[k]!];
        if (cost(b, a) >= cost(a, b)) continue;
        [c[k - 1], c[k]] = [b, a];
        rank.set(b, k - 1).set(a, k);
        again = true;
      }
    }
  }
}

/** The crossings of the wires of `a` with those of `b`, when `a` is above. */
function pairsOf(a: readonly Joint[], b: readonly Joint[], rank: ReadonlyMap<Node, number>): number {
  const at = (j: Joint) => rank.get(j.to)! + j.other / 1000;
  return a.reduce((sum, i) => sum + b.filter((k) => at(k) < at(i)).length, 0);
}

/** Puts the nodes of a column where they want to be, in their order and with a gap: the least squares of what each is off. */
function level(column: readonly Node[], joints: (n: Node) => Joint[]): void {
  // Neighbours that want to be nearer than they may be go together as one block.
  const blocks: { nodes: Node[]; want: number; weight: number; offset: number[]; length: number }[] = [];
  for (const n of column) {
    const all = joints(n);
    const weight = all.reduce((s, j) => s + j.weight, 0);
    const want = weight === 0 ? n.y : all.reduce((s, j) => s + j.weight * (j.to.y + j.other - j.own), 0) / weight;
    blocks.push({ nodes: [n], want, weight: Math.max(weight, 0.05), offset: [0], length: n.height + gap(n) });
    for (let last = blocks.at(-1)!, before = blocks.at(-2); before && before.want + before.length > last.want; last = blocks.at(-1)!, before = blocks.at(-2)) {
      const sum = before.weight + last.weight;
      before.want = (before.want * before.weight + (last.want - before.length) * last.weight) / sum;
      before.offset.push(...last.offset.map((o) => o + before!.length));
      before.nodes.push(...last.nodes);
      before.length += last.length;
      before.weight = sum;
      blocks.pop();
    }
  }
  for (const b of blocks) b.nodes.forEach((n, i) => { n.y = b.want + b.offset[i]!; });
}

/**
 * The column of each box: after all that it reads, and else as near as can be to what reads it. A loop without
 * a delay is an error of the code, and is cut where it closes.
 */
function columns(boxes: readonly Box[], wires: readonly Wire[]): Map<string, number> {
  const from = new Map<string, string[]>(boxes.map((b) => [b.id, []]));
  const to = new Map<string, string[]>(boxes.map((b) => [b.id, []]));
  const reaches = (id: string, goal: string, seen = new Set<string>()): boolean =>
    id === goal || !seen.has(id) && !!seen.add(id) && to.get(id)!.some((o) => reaches(o, goal, seen));
  // A delay that reads what the code has below it is where a loop goes back.
  const line = new Map(boxes.map((b, i) => [b.id, i]));
  const below = (w: Wire) => line.get(w.from)! >= line.get(w.to)!;
  for (const w of [...wires].sort((a, b) => Number(below(a)) - Number(below(b)))) {
    if (below(w) && w.back || reaches(w.to, w.from)) continue;
    to.get(w.from)!.push(w.to);
    from.get(w.to)!.push(w.from);
  }
  const column = new Map<string, number>();
  const order: string[] = [];
  const visit = (id: string): number => {
    const known = column.get(id);
    if (known !== undefined) return known;
    const at = 1 + Math.max(-1, ...from.get(id)!.map(visit));
    column.set(id, at);
    order.push(id);
    return at;
  };
  for (const box of boxes) visit(box.id);
  // To the right while that makes the wires shorter in all.
  for (let moved = true; moved;) {
    moved = false;
    for (const id of [...order].reverse()) {
      const next = Math.min(...to.get(id)!.map((o) => column.get(o)!)) - 1;
      if (to.get(id)!.length > from.get(id)!.length && next > column.get(id)! && next < Infinity) {
        column.set(id, next);
        moved = true;
      }
    }
  }
  // The output is the last.
  const last = Math.max(0, ...boxes.filter((b) => b.kind !== 'output').map((b) => column.get(b.id)!));
  for (const box of boxes) if (box.kind === 'output') column.set(box.id, last + 1);
  const least = Math.min(...column.values());
  for (const [id, at] of column) column.set(id, at - least);
  return column;
}
