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
  min: number;
  max: number;
  initial: number;
  step?: number;
  scale: 'linear' | 'log';
  ty: string;
  offset: number;
}

export const MIDI_MESSAGE = 'std.midi.Message';

export function readTable(module: WebAssembly.Module): Table {
  const [section] = WebAssembly.Module.customSections(module, 'onsa');
  if (!section) throw new Error('この .wasm には onsa の表がありません');
  return JSON.parse(new TextDecoder().decode(section)) as Table;
}

export function readKnobs(flow: FlowTable): Knob[] {
  const knobs: Knob[] = [];
  for (const { name, ty, offset, param } of flow.params?.fields ?? []) {
    if (!param) continue;
    const { id, unit, scale } = param;
    const label = param.label || name;
    const initial = Number(param.default);
    if (ty === 'Bool') {
      knobs.push({ id, label, unit, kind: 'bool', min: 0, max: 1, initial, step: 1, scale: 'linear', ty, offset });
      continue;
    }
    const kind = ty.startsWith('F') ? 'float' : 'integer';
    const step = param.step ?? (kind === 'integer' ? 1 : undefined);
    const { min = 0, max = 1 } = param;
    knobs.push({ id, label, unit, kind, min, max, initial, ...(step === undefined ? {} : { step }), scale, ty, offset });
  }
  return knobs;
}
