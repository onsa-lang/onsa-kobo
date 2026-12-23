// The page's half of one sounding flow. The other half is `worklet.ts`; what carries the messages between
// them is given, so that the tests can put the other half in a Worker of Node.
import type { Panic, Playing, Sound } from '../host/host.ts';
import type { RawPanic } from './runner.ts';
import { unplayable } from './runner.ts';
import type { Signal } from './signals.ts';
import { SILENCE } from './signals.ts';
import type { FlowTable, Knob } from './table.ts';
import { readKnobs, readTable } from './table.ts';

export interface VoiceOptions {
  module: WebAssembly.Module;
  table: FlowTable;
  values: { ty: string; offset: number; value: number }[];
  /** One per input of sound, in the order of the table. */
  signals: Signal[];
}

export type ToVoice =
  | { type: 'set'; ty: string; offset: number; value: number }
  | { type: 'event'; input: number; value: number }
  | { type: 'signal'; input: number; signal: Signal }
  | { type: 'stop' };

export type FromVoice = { type: 'ended'; panic?: RawPanic };

export interface VoicePort {
  postMessage(message: ToVoice): void;
  onmessage: ((e: { data: FromVoice }) => void) | null;
}

/** `connect` makes the other half and lets it sound; `close` takes it away. */
export async function openVoice(
  sound: Sound,
  connect: (options: VoiceOptions) => { port: VoicePort; close(): void },
): Promise<Playing> {
  const module = await WebAssembly.compile(sound.wasm as Uint8Array<ArrayBuffer>);
  const table = readTable(module).flows[0];
  if (!table) throw new Error('この .wasm には flow がありません');
  const reason = unplayable(table);
  if (reason) throw new Error(reason);
  const knobs = readKnobs(table);
  const byId = new Map(knobs.map((k) => [k.id, k]));
  const at = (k: Knob, value: number) => ({ ty: k.ty, offset: k.offset, value: fit(k, value) });
  const inputs = table.input?.signals ?? [];

  const { port, close } = connect({
    module,
    table,
    values: knobs.filter((k) => sound.values.has(k.id)).map((k) => at(k, sound.values.get(k.id)!)),
    signals: inputs.map((s) => sound.signals.get(s.name) ?? SILENCE),
  });
  const ended = new Promise<Panic | undefined>((resolve) => {
    port.onmessage = ({ data }) => {
      close();
      resolve(data.panic && decode(data.panic));
    };
  });
  return {
    knobs,
    ended,
    set(id, value) {
      const knob = byId.get(id);
      if (knob) port.postMessage({ type: 'set', ...at(knob, value) });
    },
    send(name, value) {
      const input = table.events?.inputs.findIndex((e) => e.name === name) ?? -1;
      if (input >= 0) port.postMessage({ type: 'event', input, value });
    },
    signal(name, signal) {
      const input = inputs.findIndex((s) => s.name === name);
      if (input >= 0) port.postMessage({ type: 'signal', input, signal });
    },
    stop() {
      port.postMessage({ type: 'stop' });
    },
  };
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

function decode({ message, file, line }: RawPanic): Panic {
  const decoder = new TextDecoder();
  return { message: decoder.decode(message), file: decoder.decode(file), line };
}
