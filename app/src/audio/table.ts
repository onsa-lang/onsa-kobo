// The table that the compiler puts in the `.wasm` (onsalang spec §14.4). Unknown fields are skipped, as
// the spec asks. Runs on the page: an AudioWorklet has no TextDecoder, so it gets the table as data.

export interface Table {
  flows: FlowTable[];
}

export interface FlowTable {
  /** The name in C, which starts the names of the exports. */
  name: string;
  /** The path in Onsa, `dsp.voice`. */
  flow: string;
  size: number;
  align: number;
  bulk_size: number;
  bulk_align: number;
  init: string[];
  process: string[];
  config?: { size: number; align: number; fields: { name: string; ty: string; offset: number }[] };
  params?: { size: number; align: number; fields: ParamField[] };
  events?: { size: number; align: number; value?: number; inputs: { name: string; ty: string }[] };
  input?: Signals;
  output?: Signals;
  events_out?: { ty: string; per_frame: number; size: number; align: number; value?: number };
}

/** One value of `Params`: an input `at param`, or a leaf of one that is a struct or an array, `eq.0.freq`. */
export interface ParamField {
  name: string;
  ty: string;
  offset: number;
  param?: ParamInfo;
  host?: string;
}

export interface ParamInfo {
  id: string;
  unit: string;
  label: string;
  /** What it stands in, `EQ 1`, or `""`. */
  group?: string;
  min?: number;
  max?: number;
  /** A field of a struct may have a range and no `default`, as long as the flow is not exported. */
  default?: number | boolean;
  step?: number;
  scale: 'linear' | 'log';
  /** Of an enum: its variants, by the number that says each of them. */
  values?: { id: number; label: string }[];
}

export interface Signals {
  struct: boolean;
  signals: Signal[];
}

export interface Signal {
  name: string;
  ty: string;
  channels?: number;
}

/** What an enum can stand at. */
export interface Choice {
  value: number;
  label: string;
}

/** One knob. The knobs of a flow are a flat list and not one per input: a struct or an array has several (onsalang S-1514). */
export interface Knob {
  id: string;
  label: string;
  /** What it stands in, `EQ 1`. The steps of the way to it are joined with `/`. */
  group: string;
  unit: string;
  /** A `bool` is 0 or 1, and a `choice` the number of a variant of an enum. */
  kind: 'float' | 'integer' | 'bool' | 'choice';
  /** Of a `choice`, in the order of the code. */
  choices?: Choice[];
  /** False for one that has no `@param`: it has no range and no value to start with. */
  ranged: boolean;
  min: number;
  max: number;
  initial: number;
  step?: number;
  scale: 'linear' | 'log';
  ty: string;
  offset: number;
  /** The name of the input in the code. */
  input: string;
  /** The way to it in the code, from the input on: `eq.0.freq`. Of a plain input it is its name. */
  path: string;
}

/** There is nothing between two values of it: it does not go, it jumps. */
export const jumps = ({ kind }: Knob): boolean => kind === 'bool' || kind === 'choice';

export const MIDI_MESSAGE = 'std.midi.Message';
export const TRANSPORT_EVENT = 'std.transport.Event';

/** Whether the flow asks where the song is. */
export const hearsTime = ({ params, events }: FlowTable): boolean =>
  (params?.fields.some((f) => f.host !== undefined) ?? false) || (events?.inputs.some((e) => e.ty === TRANSPORT_EVENT) ?? false);

export function readTable(module: WebAssembly.Module): Table {
  const [section] = WebAssembly.Module.customSections(module, 'onsa');
  if (!section) throw new Error('この .wasm には onsa の表がありません');
  return JSON.parse(new TextDecoder().decode(section)) as Table;
}

/** Whether two builds compute the same with the same memory. What a build says about itself, the names of the knobs, can differ. */
export function sameCode(a: Uint8Array, b: Uint8Array): boolean {
  const [x, y] = [codeOf(a), codeOf(b)];
  return x.length === y.length && x.every((part, i) => part.length === y[i]!.length && part.every((v, k) => v === y[i]![k]));
}

/** The sections of a `.wasm` that are not custom ones. */
function codeOf(wasm: Uint8Array): Uint8Array[] {
  const sections: Uint8Array[] = [];
  // After the magic word and the version: the kind of a section, its length in LEB128, and as many bytes.
  for (let at = 8; at < wasm.length;) {
    const start = at++;
    let [length, shift] = [0, 0];
    for (let byte = 0x80; byte & 0x80; shift += 7) length |= ((byte = wasm[at++]!) & 0x7f) << shift;
    at += length;
    if (wasm[start] !== 0) sections.push(wasm.subarray(start, at));
  }
  return sections;
}

/** What a value of `Params` stands at before a hand turns it. */
export function restOf({ param }: ParamField): number {
  if (!param) return 0;
  const { default: given, min = 0, max = 0 } = param;
  return given === undefined ? Math.min(Math.max(0, min), max) : Number(given);
}

/** What the compiler would call it (onsalang spec §11.7): its table says nothing of one without `@param`. */
export function namesAlong(path: string): { label: string; group: string } {
  const steps: string[] = [];
  for (const step of path.split('.')) {
    if (/^\d+$/.test(step)) steps[steps.length - 1] += ` ${Number(step) + 1}`;
    else steps.push(step);
  }
  return { label: steps.pop()!, group: steps.join('/') };
}

const kindOf = (ty: string): 'float' | 'integer' | 'bool' => (ty === 'Bool' ? 'bool' : ty.startsWith('F') ? 'float' : 'integer');

export function readKnobs(flow: FlowTable): Knob[] {
  const knobs: Knob[] = [];
  for (const field of flow.params?.fields ?? []) {
    const { name: path, ty, offset, param, host } = field;
    // What the host gives (`@host`) comes from the clock (worklet.ts).
    if (host !== undefined) continue;
    const names = namesAlong(path);
    const own = { ty, offset, path, input: path.split('.')[0]!, initial: restOf(field) };
    if (!param) {
      knobs.push({ id: path, ...names, unit: '', kind: kindOf(ty), ranged: false, min: 0, max: 1, scale: 'linear', ...own });
      continue;
    }
    const { id, unit, scale, values } = param;
    const said = { id, label: param.label || names.label, group: param.group ?? '', unit, ...own };
    if (values) {
      const choices = values.map((v) => ({ value: v.id, label: v.label }));
      knobs.push({ ...said, kind: 'choice', choices, ranged: true, min: 0, max: choices.length - 1, step: 1, scale: 'linear' });
      continue;
    }
    const kind = kindOf(ty);
    if (kind === 'bool') {
      knobs.push({ ...said, kind, ranged: true, min: 0, max: 1, step: 1, scale: 'linear' });
      continue;
    }
    const step = param.step ?? (kind === 'integer' ? 1 : undefined);
    const { min = 0, max = 1 } = param;
    knobs.push({ ...said, kind, ranged: true, min, max, ...(step === undefined ? {} : { step }), scale });
  }
  return knobs;
}

/** Into the range of the knob and onto its steps (onsalang spec §14.3): a flow does not clamp by itself. */
export function fit(knob: Knob, value: number): number {
  const { min, max, step, choices } = knob;
  if (!Number.isFinite(value)) return knob.initial;
  // One that is kept from before may be of a variant that is gone. The next one to it means nothing.
  if (choices) return choices.some((c) => c.value === Math.round(value)) ? Math.round(value) : knob.initial;
  if (!knob.ranged) return knob.kind === 'integer' ? Math.round(value) : value;
  const inside = Math.min(max, Math.max(min, value));
  if (step === undefined) return inside;
  const steps = Math.min(Math.floor((max - min) / step + 1e-9), Math.floor((inside - min) / step + 0.5));
  // Through a decimal text, so that 0.1 * 3 is 0.3.
  return Number((min + steps * step).toPrecision(12));
}
