// Boxes that belong together (KD-26). A group is only a way to see them: the code and the sound know nothing of it.
// The first groups come from the wires, and what a hand has changed is kept in the file of the layout.
import type { Box, Diagram, Inlet, Wire } from './diagram.ts';

export interface Group {
  name: string;
  /** Its colour, as an angle. */
  hue: number;
  boxes: string[];
  folded?: boolean;
}

/** As it is kept. The one without a name has the boxes that a hand has put into none. */
export interface KeptGroup {
  name?: string;
  hue?: number;
  boxes: string[];
  folded?: boolean;
}

export interface End {
  box: string;
  port: number;
}

/** Far from each other, and not the first ones that the flows have. */
const hueOf = (i: number): number => Math.round(200 + 137.5 * i) % 360;

/** `drums_ch` is the end of the drums. */
const nameOf = (column: string): string => column.replace(/_(?:ch|channel|strip|bus|out)$/, '');

/**
 * From the wires alone: a box belongs to the column of the mixer that it goes into, and one that goes into several to
 * none. The way back ends at a column: what one sends to another does not make them one.
 */
export function firstGroups({ boxes, wires }: Diagram, columns: readonly string[]): Group[] {
  if (columns.length < 2) return [];
  const into = new Map<string, Set<string>>();
  for (const column of columns) {
    const go = [column];
    const seen = new Set<string>();
    for (let id = go.pop(); id !== undefined; id = go.pop()) {
      if (seen.has(id) || id !== column && columns.includes(id)) continue;
      seen.add(id);
      into.set(id, (into.get(id) ?? new Set()).add(column));
      for (const w of wires) if (w.to === id) go.push(w.from);
    }
  }
  return columns.map((column, i) => ({ name: nameOf(column), hue: hueOf(i), boxes: boxes.filter((b) => into.get(b.id)?.size === 1 && into.get(b.id)!.has(column)).map((b) => b.id) }));
}

/** The groups of now. A box that is new, so that no hand has put it anywhere, goes with those that it stands between. */
export function groupsOf(diagram: Diagram, columns: readonly string[], kept: readonly KeptGroup[] | undefined): Group[] {
  const first = firstGroups(diagram, columns);
  if (!kept) return first;
  const there = new Set(diagram.boxes.filter((b) => b.kind !== 'output').map((b) => b.id));
  const groups: (Group & { named: boolean })[] = kept.map(({ name = '', hue, boxes, folded }, i) => ({ name, named: name !== '', hue: hue ?? hueOf(i), boxes: boxes.filter((b) => there.has(b)), ...(folded && { folded }) }));
  const owner = new Map(groups.flatMap((g) => g.boxes.map((b) => [b, g] as const)));
  for (const id of there) {
    if (owner.has(id)) continue;
    const before = diagram.wires.filter((w) => w.to === id).map((w) => owner.get(w.from));
    const after = diagram.wires.filter((w) => w.from === id).map((w) => owner.get(w.to));
    const next = [...before, ...after].filter((g) => g?.named);
    const own = first.find((g) => g.boxes.includes(id));
    const column = own && columns[first.indexOf(own)];
    const to = before.length > 0 && after.length > 0 && next.length > 0 && after.every((g) => g === next[0]) && next.every((g) => g === next[0]) ? next[0]
      : column === undefined ? undefined : owner.get(column);
    if (to?.named) {
      to.boxes.push(id);
      owner.set(id, to);
    } else if (own && column === id) {
      // A column that nobody had seen when the groups were made.
      const made = { ...own, named: true, name: freeName(own.name, groups), hue: hueOf(groups.length), boxes: own.boxes.filter((b) => !owner.has(b)) };
      groups.push(made);
      for (const b of made.boxes) owner.set(b, made);
    }
  }
  const order = diagram.boxes.map((b) => b.id);
  return groups.filter((g) => g.named).map(({ named: _, ...g }) => ({ ...g, boxes: g.boxes.sort((a, b) => order.indexOf(a) - order.indexOf(b)) }));
}

export function freeName(name: string, groups: readonly { name?: string }[]): string {
  for (let i = 1; ; i++) {
    const free = i === 1 ? name : `${name} ${i}`;
    if (!groups.some((g) => g.name === free)) return free;
  }
}

/** The id of the box that stands for a folded group. No box of the code has a space in its name. */
export const foldedId = (name: string): string => `group ${name}`;

export interface Folded {
  diagram: Diagram;
  /** By the id of a folded group: which ends of the boxes in it its own ends are. */
  ends: Map<string, { ins: End[]; outs: (End | undefined)[] }>;
}

/** Each folded group as one box, with the ends at which wires go in and out of it. */
export function fold({ boxes, wires }: Diagram, groups: readonly Group[]): Folded {
  const byBox = new Map(groups.filter((g) => g.folded && g.boxes.length > 0).flatMap((g) => g.boxes.map((b) => [b, g] as const)));
  const ends: Folded['ends'] = new Map();
  if (byBox.size === 0) return { diagram: { boxes, wires }, ends };
  const named = new Map(boxes.map((b) => [b.id, b]));
  const made = new Map<string, Box>();
  const out: Box[] = [];
  for (const box of boxes) {
    const group = byBox.get(box.id);
    if (!group) {
      out.push(box);
      continue;
    }
    const id = foldedId(group.name);
    if (made.has(id)) continue;
    const one: Box = { id, kind: 'group', title: group.name, ins: [], outs: [{ name: '' }] };
    made.set(id, one);
    ends.set(id, { ins: [], outs: [undefined] });
    out.push(one);
  }
  const end = (side: 'ins' | 'outs', box: string, port: number): End => {
    const group = byBox.get(box);
    if (!group) return { box, port };
    const id = foldedId(group.name);
    const list = ends.get(id)![side];
    const known = list.findIndex((e) => e?.box === box && e.port === port);
    if (known >= 0) return { box: id, port: known };
    list.push({ box, port });
    const inner = named.get(box)!;
    const words = (name: string) => [inner.title, name].filter((w) => w).join('.');
    if (side === 'ins') made.get(id)!.ins.push({ ...inner.ins[port]!, label: words(inner.ins[port]!.label) } satisfies Inlet);
    else made.get(id)!.outs.push({ ...inner.outs[port]!, name: words(inner.outs[port]!.name) });
    return { box: id, port: list.length - 1 };
  };
  const seen = new Set<string>();
  const outer = wires.flatMap((w): Wire[] => {
    const [a, b] = [byBox.get(w.from), byBox.get(w.to)];
    if (a && a === b) return [];
    const [from, to] = [end('outs', w.from, w.outlet), end('ins', w.to, w.inlet)];
    const key = `${from.box}\n${from.port}\n${to.box}\n${to.port}\n${w.back}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ ...w, from: from.box, outlet: from.port, to: to.box, inlet: to.port }];
  });
  return { diagram: { boxes: out, wires: outer }, ends };
}
