// The mixer of a flow (KD-28): the boxes whose sound goes straight into what the flow puts out, one beside the other.
// All of it is read from the code each time. Nothing here is kept but which columns are heard alone, and that is kept
// nowhere but in the window.
import { wordsOf } from '../compiler/names.ts';
import type { FlowShape, Tree } from '../compiler/protocol.ts';
import type { Box, Diagram } from './diagram.ts';
import { diagramOf } from './diagram.ts';
import { attributeOf, partId } from './knobs.ts';

export interface Column {
  /** Its box. */
  id: string;
  title: string;
  /** What goes into it, as the code says it. */
  from?: string;
  /** The path of the flow that it calls. */
  flow?: string;
  /** What of it goes out: `['l', 'r']`, or `['']` for the whole. */
  leaves: string[];
  /** Its input that takes a decibel number: the fader. */
  level?: string;
  /** Its input that makes it silent. */
  mute?: Mute;
  /** Why it cannot be heard alone. */
  joined?: string;
}

/** An input `on`, or an input `mute`: when it stands so, the column is silent. */
export interface Mute {
  input: string;
  silent: boolean;
}

/** The output of the flow, when it is a part that has knobs: a limiter over the whole. */
export const MASTER = '_out';

const ON = /^(?:on|enabled|active)$/;
const OFF = /^muted?$/;

export function columnsOf(shape: FlowShape, shapes: readonly FlowShape[], files: Tree): Column[] {
  const diagram = diagramOf(shape, files[shape.file] ?? '');
  const byId = new Map(diagram.boxes.map((b) => [b.id, b]));
  /** By box: the outlets that go out. */
  const found = new Map<string, Set<string>>();
  /** Of these a part in the middle of a formula makes something else, as an oscillator does of its pitch. */
  const [turned, plain] = [new Set<string>(), new Set<string>()];
  const from = (id: string, inside = false) => {
    if (plain.has(id) || inside && turned.has(id)) return;
    (inside ? turned : plain).add(id);
    for (const wire of diagram.wires) {
      if (wire.to !== id || wire.back || wire.clock === 'param' || wire.clock === 'event') continue;
      const box = byId.get(wire.from)!;
      // A sum that has a name of its own is no column.
      const deep = inside || !box.title.split(', ').some((name) => new RegExp(`\\b${name}\\b`).test(outsideOf(byId.get(id)!.ins[wire.inlet]!.text)));
      if (box.kind === 'expr') from(box.id, deep);
      // With a fader it is one all the same: a limiter may be over the sum.
      else if (deep && inputsOf(box, shapes, files).level === undefined) continue;
      else found.set(box.id, (found.get(box.id) ?? new Set()).add(box.outs[wire.outlet]!.name));
    }
  };
  from(MASTER);
  const all = diagram.boxes.filter((b) => found.has(b.id));
  return all.map((box): Column => {
    const feeds = all.filter((other) => other !== box && leads(diagram, other.id, box.id)).map((b) => b.title);
    const { level, mute } = inputsOf(box, shapes, files);
    const how = box.ins.find((i) => i.label === mute?.input)?.text ?? '';
    const joined = mute !== undefined && !/^(?:true|false)$/.test(how) ? `${mute.input} が、コードでは ${how} なので、ここからは切れません` : mute === undefined ? '音を切る入力（on）が無い部品です' : feeds.length > 0 ? `${feeds.join('、')} の音を受けているので、これだけにはできません` : undefined;
    return {
      id: box.id, title: box.title, ...(box.ins[0]?.wired && { from: box.ins[0].text }), ...(box.flow !== undefined && { flow: box.flow }), leaves: [...found.get(box.id)!],
      ...(level !== undefined && { level }), ...(mute && { mute }), ...(joined !== undefined && { joined }),
    };
  });
}

/** A formula without what is in the brackets of the parts that it calls. */
function outsideOf(text: string): string {
  const words = wordsOf(text);
  let out = '';
  for (let i = 0, depth = 0; i < words.length; i++) {
    if (depth > 0) depth += words[i] === '(' ? 1 : words[i] === ')' ? -1 : 0;
    else out += words[i];
    if (depth === 0 && words[i] === '(' && /~\s*\($/.test(out)) depth = 1;
  }
  return out;
}

function inputsOf(box: Box, shapes: readonly FlowShape[], files: Tree): { level?: string; mute?: Mute } {
  const flow = box.flow === undefined ? undefined : shapes.find((s) => s.path === box.flow);
  const inputs = (flow?.inputs ?? []).map((input, i) => ({ ...input, unit: input.clock === 'param' && input.ty !== 'Bool' ? attributeOf(flow!, i, files)?.unit : undefined }));
  const level = inputs.find((i) => i.unit !== undefined && /^"dB/i.test(i.unit))?.name;
  const found = inputs.find((i) => i.clock === 'param' && i.ty === 'Bool' && (ON.test(i.name) || OFF.test(i.name)));
  return { ...(level !== undefined && { level }), ...(found && { mute: { input: found.name, silent: OFF.test(found.name) } }) };
}

/** Whether the sound of a box gets into another one. */
function leads({ wires }: Diagram, from: string, to: string, seen = new Set<string>()): boolean {
  return wires.some((w) => {
    if (w.from !== from || seen.has(w.to)) return false;
    seen.add(w.to);
    return w.to === to || leads({ wires, boxes: [] }, w.to, to, seen);
  });
}

/**
 * What the knobs stand at while these columns are heard alone, by the ids of the knobs. Those that such a column goes
 * into, an echo, are heard with it. The code says nothing of it.
 */
export function hushedBy(alone: ReadonlySet<string>, columns: readonly Column[]): Map<string, number> {
  const hushed = new Map<string, number>();
  if (!columns.some((c) => alone.has(c.id))) return hushed;
  for (const { id, mute, joined } of columns) {
    // One that takes in others is silent by itself when all of those are.
    if (mute && joined === undefined && !alone.has(id)) hushed.set(partId(id, mute.input), Number(mute.silent));
  }
  return hushed;
}
