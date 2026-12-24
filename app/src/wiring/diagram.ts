// The boxes and the wires of a flow, made from what the compiler says of its code (KD-11, KD-15). Nothing here
// is kept: the code has the wiring, and the file of the layout has the places, by the id of a box.
import { toRange } from '../compiler/places.ts';
import type { FlowShape, ReadShape, ValueShape } from '../compiler/protocol.ts';

export interface Box {
  /** The name of the `let` or of the input. `_out` for the output, `_0`, `_1` for a `let` without a name. */
  id: string;
  /** `group`: it stands for a folded group (groups.ts), and the code has no such box. */
  kind: 'input' | 'flow' | 'delay' | 'expr' | 'output' | 'group';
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
  /** The words of the argument in the code. */
  text: string;
  /** They are one name, which the wire says. */
  wired: boolean;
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

/** The id of the box of each `let`. `undefined` for `let _ = osc1`, which only keeps a box that nothing reads yet (KD-15). */
export function idsOf(shape: FlowShape): (string | undefined)[] {
  let nameless = 0;
  return shape.lets.map(({ names: [first], value }) =>
    first ?? (value.kind === 'expr' && value.reads.some((r) => r.whole) ? undefined : `_${nameless++}`));
}

/** Which outlet a read is of, when the `outs` are those of the box of its name. */
export function outletOf(outs: readonly Outlet[], names: readonly string[], read: ReadShape): number {
  if (names.length > 1) return names.indexOf(read.name) + 1;
  const [field] = read.fields ?? [];
  return field === undefined ? 0 : Math.max(0, outs.findIndex((o, i) => i > 0 && o.name === field));
}

export const DELAY_INLETS: Record<string, string[]> = { prev: ['x', 'init'], delay: ['x', 'n', 'init'], vdelay: ['x', 'd', 'max', 'init'] };

/** `source` is the text of the file that the shape was made from. */
export function diagramOf(shape: FlowShape, source: string): Diagram {
  const text = (span: ValueShape['span']) => {
    const [line, col, end_line, end_col] = span;
    const { from, to } = toRange(source, { line, col, end_line, end_col });
    return source.slice(from, to).replace(/\s*\n\s*/g, ' ');
  };
  const boxes: Box[] = [];
  /** The box of each name, and all the names of that box. */
  const names = new Map<string, { box: Box; all: string[] }>();
  const reads: { box: Box; inlet: number; read: ReadShape }[] = [];

  const box = (id: string, kind: Box['kind'], title: string, value: ValueShape | undefined): Box => {
    const made: Box = { id, kind, title, ins: [], outs: [] };
    boxes.push(made);
    const inlet = (label: string, whole: string, all: readonly ReadShape[]) => {
      made.ins.push({ label, text: whole, wired: all.some((r) => r.whole) });
      for (const read of all) reads.push({ box: made, inlet: made.ins.length - 1, read });
    };
    if (value?.kind === 'flow' || value?.kind === 'delay') {
      made.calls = value.name;
      if (value.kind === 'flow' && value.flow !== undefined) made.flow = value.flow;
      value.args.forEach((a, i) => inlet(a.port?.name ?? (value.kind === 'delay' ? DELAY_INLETS[value.name]?.[i] : undefined) ?? String(i + 1), text(a.span), a.reads));
      for (const m of value.modifiers) for (const a of m.args) inlet(`.${m.name}~`, text(a.span), a.reads);
    } else if (value) {
      inlet('', text(value.span), value.reads);
    }
    return made;
  };
  const outlet = (name: string, clock: string | undefined): Outlet => ({ name, ...(clock === undefined ? {} : { clock }) });

  for (const input of shape.inputs) {
    const made = box(input.name, 'input', input.name, undefined);
    made.outs.push(outlet('', input.clock), ...(input.fields ?? []).map(([name]) => outlet(name, input.clock)));
    names.set(input.name, { box: made, all: [input.name] });
  }
  const ids = idsOf(shape);
  for (const [i, l] of shape.lets.entries()) {
    const id = ids[i];
    if (id === undefined) continue;
    const known = l.value.kind === 'flow' || l.value.kind === 'delay' ? l.value.kind : 'expr';
    const made = box(id, known, l.names.join(', ') || '_', l.value);
    const { clock, fields = [] } = l;
    made.outs.push(outlet('', clock), ...(l.names.length > 1 ? l.names : fields.map(([name]) => name)).map((n) => outlet(n, clock)));
    for (const n of l.names) names.set(n, { box: made, all: l.names });
  }
  if (shape.output) box('_out', 'output', '出力', shape.output);

  const wires = new Map<string, Wire>();
  for (const { box: to, inlet, read } of reads) {
    const source = names.get(read.name);
    if (!source) continue;
    const from = outletOf(source.box.outs, source.all, read);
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
  /** What an open box shows. Absent: the knobs when it has some, else the code. */
  face?: Face;
}
export type Face = 'code' | 'gui';

export type Places = Record<string, BoxPlace>;

/** Pixels beside a box that still mean it. */
const REACH = 16;
/** The measures of a box in pixels: the style sheet says the same. */
export const BOX = { width: 190, head: 28, row: 22, foot: 6 };

export function sizeOf(box: Box, place?: BoxPlace): { width: number; height: number } {
  const rows = Math.max(box.ins.length, box.outs.length - 1);
  return { width: place?.width ?? BOX.width, height: BOX.head + BOX.row * rows + (rows ? BOX.foot : 0) + (place?.height ?? 0) };
}

/** The inlet that a hand means at this point. The last of the boxes is on top. */
export function inletNear({ boxes }: Diagram, places: Places, { x, y }: { x: number; y: number }): { box: string; port: number } | undefined {
  const box = boxes.findLast((b) => b.ins.length > 0 && inside(b, places[b.id]!, x, y));
  return box && { box: box.id, port: rowAt(places[box.id]!, y, box.ins.length) };
}
export function outletNear({ boxes }: Diagram, places: Places, { x, y }: { x: number; y: number }): { box: string; port: number } | undefined {
  const box = boxes.findLast((b) => b.outs.length > 0 && inside(b, places[b.id]!, x, y));
  if (!box) return undefined;
  const place = places[box.id]!;
  return { box: box.id, port: box.outs.length === 1 || y < place.y + BOX.head ? 0 : 1 + rowAt(place, y, box.outs.length - 1) };
}
function inside(box: Box, place: BoxPlace, x: number, y: number): boolean {
  const { width, height } = sizeOf(box, place);
  return x > place.x - REACH && x < place.x + width + REACH && y > place.y - REACH / 2 && y < place.y + height + REACH / 2;
}
const rowAt = (place: BoxPlace, y: number, count: number) => Math.max(0, Math.min(count - 1, Math.floor((y - place.y - BOX.head) / BOX.row)));

/** Where a wire meets a box, from the corner of the surface. */
export function inletAt(place: BoxPlace, inlet: number): { x: number; y: number } {
  return { x: place.x, y: place.y + BOX.head + BOX.row * (inlet + 0.5) };
}
export function outletAt(box: Box, place: BoxPlace, outlet: number): { x: number; y: number } {
  return { x: place.x + sizeOf(box, place).width, y: place.y + (outlet === 0 ? BOX.head / 2 : BOX.head + BOX.row * (outlet - 0.5)) };
}

/**
 * The places after the code changed. A box whose name is new stands where the one did that is gone, when they
 * are the same `let` in the order of the code: a name is typed letter by letter.
 */
export function follow(before: Diagram, after: Diagram, places: Places): Places {
  const next = { ...places };
  for (const [id, to] of renamedBoxes(before, after)) {
    if (!places[id]) continue;
    next[to] = places[id]!;
    delete next[id];
  }
  return next;
}

/** The boxes that have another name now. */
export function renamedBoxes(before: Diagram, after: Diagram): Map<string, string> {
  if (before.boxes.length !== after.boxes.length) return new Map();
  const [was, is] = [new Set(before.boxes.map((b) => b.id)), new Set(after.boxes.map((b) => b.id))];
  return new Map(before.boxes.flatMap(({ id }, i) => {
    const to = after.boxes[i]!.id;
    return id === to || is.has(id) || was.has(to) ? [] : [[id, to] as const];
  }));
}
