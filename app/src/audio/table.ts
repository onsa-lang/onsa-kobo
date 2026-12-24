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
  min?: number;
  max?: number;
  default: number | boolean;
  step?: number;
  scale: 'linear' | 'log';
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

/**
 * One knob. The knobs of a flow are a flat list and not one per input, because an input may come to hold
 * several (onsalang S-1514). A `Bool` is 0 or 1.
 */
export interface Knob {
  id: string;
  label: string;
  unit: string;
  kind: 'float' | 'integer' | 'bool';
  /** False for an input `at param` without `@param`: it has no range and no value to start with. */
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
}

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

export function readKnobs(flow: FlowTable): Knob[] {
  const knobs: Knob[] = [];
  for (const { name, ty, offset, param, host } of flow.params?.fields ?? []) {
    // What the host gives (`@host`) comes from the clock (worklet.ts).
    if (host !== undefined) continue;
    if (!param) {
      const kind = ty === 'Bool' ? 'bool' : ty.startsWith('F') ? 'float' : 'integer';
      knobs.push({ id: name, label: name, unit: '', kind, ranged: false, min: 0, max: 1, initial: 0, scale: 'linear', ty, offset, input: name });
      continue;
    }
    const { id, unit, scale } = param;
    const label = param.label || name;
    const initial = Number(param.default);
    if (ty === 'Bool') {
      knobs.push({ id, label, unit, kind: 'bool', ranged: true, min: 0, max: 1, initial, step: 1, scale: 'linear', ty, offset, input: name });
      continue;
    }
    const kind = ty.startsWith('F') ? 'float' : 'integer';
    const step = param.step ?? (kind === 'integer' ? 1 : undefined);
    const { min = 0, max = 1 } = param;
    knobs.push({ id, label, unit, kind, ranged: true, min, max, initial, ...(step === undefined ? {} : { step }), scale, ty, offset, input: name });
  }
  return knobs;
}

/** Into the range of the knob and onto its steps (onsalang spec §14.3): a flow does not clamp by itself. */
export function fit(knob: Knob, value: number): number {
  const { min, max, step } = knob;
  if (!Number.isFinite(value)) return knob.initial;
  if (!knob.ranged) return knob.kind === 'integer' ? Math.round(value) : value;
  const inside = Math.min(max, Math.max(min, value));
  if (step === undefined) return inside;
  const steps = Math.min(Math.floor((max - min) / step + 1e-9), Math.floor((inside - min) / step + 0.5));
  // Through a decimal text, so that 0.1 * 3 is 0.3.
  return Number((min + steps * step).toPrecision(12));
}
