// The boxes and the wires of a flow, made from what the compiler says of its code (KD-11, KD-15). Nothing here
// is kept: the code has the wiring, and the file of the layout has the places, by the id of a box.
import { toRange } from '../compiler/places.ts';
import type { FlowShape, ReadShape, ValueShape } from '../compiler/protocol.ts';

export interface Box {
  /** The name of the `let` or of the input. `_out` for the output, `_0`, `_1` for a `let` without a name. */
  id: string;
  kind: 'input' | 'flow' | 'delay' | 'expr' | 'output';
  title: string;
  /** The flow or the delay that it calls, as it is written. */
  calls?: string;
  /** The path of that flow, when there is one. */
  flow?: string;
  ins: Inlet[];
  outs: Outlet[];
}

export interface Inlet {
  label: string;
  /** The text of the argument when it is more than one name: the wires go into this text. */
  text?: string;
}

/** The first one is the whole value, and the others are its fields. */
export interface Outlet {
  name: string;
  clock?: string;
}

export interface Wire {
  from: string;
  outlet: number;
  to: string;
  inlet: number;
  /** Heard a tick or more later. */
  back: boolean;
  clock?: string;
}

export interface Diagram {
  boxes: Box[];
  wires: Wire[];
}

const DELAY_INLETS: Record<string, string[]> = { prev: ['x', 'init'], delay: ['x', 'n', 'init'], vdelay: ['x', 'd', 'max', 'init'] };

/** `source` is the text of the file that the shape was made from. */
export function diagramOf(shape: FlowShape, source: string): Diagram {
  const text = (span: ValueShape['span']) => {
    const [line, col, end_line, end_col] = span;
    const { from, to } = toRange(source, { line, col, end_line, end_col });
    return source.slice(from, to).replace(/\s*\n\s*/g, ' ');
  };
  const boxes: Box[] = [];
  /** What each name is: a box and its outlets. */
  const names = new Map<string, { box: Box; outlet: number }>();
  const reads: { box: Box; inlet: number; read: ReadShape }[] = [];

  const box = (id: string, kind: Box['kind'], title: string, value: ValueShape | undefined): Box => {
    const made: Box = { id, kind, title, ins: [], outs: [] };
    boxes.push(made);
    const inlet = (label: string, whole: string, all: readonly ReadShape[]) => {
      made.ins.push({ label, ...(all.some((r) => r.whole) ? {} : { text: whole }) });
      for (const read of all) reads.push({ box: made, inlet: made.ins.length - 1, read });
    };
    if (value?.kind === 'flow' || value?.kind === 'delay') {
      made.calls = value.name;
      if (value.kind === 'flow' && value.flow !== undefined) made.flow = value.flow;
      value.args.forEach((a, i) => inlet(a.port?.name ?? (value.kind === 'delay' ? DELAY_INLETS[value.name]?.[i] : undefined) ?? String(i + 1), text(a.span), a.reads));
      for (const m of value.modifiers ?? []) for (const a of m.args) inlet(`.${m.name}~`, text(a.span), a.reads);
    } else if (value) {
      inlet('', text(value.span), value.reads);
    }
    return made;
  };
  const outlet = (name: string, clock: string | undefined): Outlet => ({ name, ...(clock === undefined ? {} : { clock }) });

  for (const input of shape.inputs) {
    const made = box(input.name, 'input', input.name, undefined);
    made.outs.push(outlet('', input.clock), ...(input.fields ?? []).map(([name]) => outlet(name, input.clock)));
    names.set(input.name, { box: made, outlet: 0 });
  }
  let nameless = 0;
  for (const l of shape.lets) {
    const [first] = l.names;
    // `let _ = osc1` only keeps a box that nothing reads yet (KD-15).
    if (first === undefined && l.value.kind === 'expr' && l.value.reads.some((r) => r.whole)) continue;
    const id = first ?? `_${nameless++}`;
    const known = l.value.kind === 'flow' || l.value.kind === 'delay' ? l.value.kind : 'expr';
    const made = box(id, known, first === undefined ? '_' : l.names.join(', '), l.value);
    // While the flow has an error, the types are only those of the flow that it calls.
    const { clock, fields = [] } = l.ty === undefined && l.value.kind === 'flow' && l.value.out ? l.value.out : l;
    made.outs.push(outlet('', clock), ...(l.names.length > 1 ? l.names : fields.map(([name]) => name)).map((n) => outlet(n, clock)));
    l.names.forEach((n, i) => names.set(n, { box: made, outlet: l.names.length > 1 ? i + 1 : 0 }));
  }
  if (shape.output) box('_out', 'output', '出力', shape.output);

  const wires = new Map<string, Wire>();
  for (const { box: to, inlet, read } of reads) {
    const source = names.get(read.name);
    if (!source) continue;
    const [field] = read.fields ?? [];
    const at = field === undefined || source.outlet > 0 ? -1 : source.box.outs.findIndex((o, i) => i > 0 && o.name === field);
    const from = at > 0 ? at : source.outlet;
    const { clock } = source.box.outs[from]!;
    const wire: Wire = { from: source.box.id, outlet: from, to: to.id, inlet, back: read.back === true, ...(clock === undefined ? {} : { clock }) };
    wires.set(`${wire.from} ${from} ${wire.to} ${inlet} ${wire.back}`, wire);
  }
  return { boxes, wires: [...wires.values()] };
}

// ---- where things are ----

export interface BoxPlace {
  x: number;
  y: number;
  /** Only of a box that is open: the size of what is in it. */
  width?: number;
  height?: number;
}

export type Places = Record<string, BoxPlace>;

/** The measures of a box in pixels: the style sheet says the same. */
export const BOX = { width: 190, head: 28, row: 22, foot: 6 };
const GAP = { x: 70, y: 26, edge: 20 };

export function sizeOf(box: Box, place?: BoxPlace): { width: number; height: number } {
  const rows = Math.max(box.ins.length, box.outs.length - 1);
  return { width: place?.width ?? BOX.width, height: BOX.head + BOX.row * rows + (rows ? BOX.foot : 0) + (place?.height ?? 0) };
}

/** Where a wire meets a box, from the corner of the surface. */
export function inletAt(place: BoxPlace, inlet: number): { x: number; y: number } {
  return { x: place.x, y: place.y + BOX.head + BOX.row * (inlet + 0.5) };
}
export function outletAt(box: Box, place: BoxPlace, outlet: number): { x: number; y: number } {
  return { x: place.x + sizeOf(box, place).width, y: place.y + (outlet === 0 ? BOX.head / 2 : BOX.head + BOX.row * (outlet - 0.5)) };
}

/** Gives a place to each box that `kept` has none for: from the left to the right as the sound goes. */
export function arrange({ boxes, wires }: Diagram, kept: Places): Places {
  const column = columns(boxes, wires);
  const byColumn: Box[][] = [];
  for (const box of boxes) (byColumn[column.get(box.id)!] ??= []).push(box);
  const auto: Places = {};
  let x = GAP.edge;
  for (const group of byColumn) {
    // Near the height of what they read, in the order of the code where that is the same.
    const wish = (box: Box) => {
      const from = wires.filter((w) => w.to === box.id && !w.back && auto[w.from]).map((w) => auto[w.from]!.y);
      return from.length ? from.reduce((a, b) => a + b) / from.length : 0;
    };
    const wishes = new Map(group.map((b) => [b, wish(b)]));
    let y = GAP.edge;
    for (const box of [...group].sort((a, b) => wishes.get(a)! - wishes.get(b)!)) {
      auto[box.id] = { x, y };
      y += sizeOf(box).height + GAP.y;
    }
    x += BOX.width + GAP.x;
  }
  const places: Places = {};
  for (const box of boxes) if (kept[box.id]) places[box.id] = kept[box.id]!;
  const old = boxes.filter((b) => places[b.id]);
  for (const box of boxes) {
    if (places[box.id]) continue;
    const place = { ...auto[box.id]! };
    // Among boxes that have been placed by hand, beside what it reads, and below what is there already.
    const source = wires.map((w) => (w.to === box.id && !w.back ? old.find((b) => b.id === w.from) : undefined)).find((b) => b);
    if (source) {
      place.x = places[source.id]!.x + sizeOf(source, places[source.id]).width + GAP.x;
      place.y = places[source.id]!.y;
    }
    const size = sizeOf(box);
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

/** The longest way to each box over the wires that are not back. A loop without a delay is an error of the code, and is cut where it closes. */
function columns(boxes: readonly Box[], wires: readonly Wire[]): Map<string, number> {
  const from = new Map<string, string[]>();
  for (const w of wires) if (!w.back) from.set(w.to, [...from.get(w.to) ?? [], w.from]);
  const column = new Map<string, number>();
  const open = new Set<string>();
  const visit = (id: string): number => {
    const known = column.get(id);
    if (known !== undefined) return known;
    if (open.has(id)) return -1;
    open.add(id);
    const at = 1 + Math.max(-1, ...(from.get(id) ?? []).map(visit));
    open.delete(id);
    column.set(id, at);
    return at;
  };
  for (const box of boxes) visit(box.id);
  // The inputs stand at the left, and the output after all the others.
  const last = Math.max(0, ...boxes.filter((b) => b.kind !== 'output').map((b) => column.get(b.id)!));
  for (const box of boxes) if (box.kind === 'output') column.set(box.id, last + 1);
  return column;
}

/**
 * The places after the code changed. A box whose name is new stands where the one did that is gone, when they
 * are the same `let` in the order of the code: a name is typed letter by letter.
 */
export function follow(before: Diagram, after: Diagram, places: Places): Places {
  const next = { ...places };
  if (before.boxes.length !== after.boxes.length) return next;
  const [was, is] = [new Set(before.boxes.map((b) => b.id)), new Set(after.boxes.map((b) => b.id))];
  before.boxes.forEach(({ id }, i) => {
    const to = after.boxes[i]!.id;
    if (id === to || is.has(id) || was.has(to) || !places[id]) return;
    next[to] = places[id]!;
    delete next[id];
  });
  return next;
}
