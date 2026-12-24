// The page's half of one sounding flow. The other half is `worklet.ts`; what carries the messages between
// them is given, so that the tests can put the other half in a Worker of Node.
import type { Along, Panic, Playing, Sound, Stroke, Swapped } from '../host/host.ts';
import type { Point } from './lines.ts';
import type { Note } from './notes.ts';
import { PAGE } from './notes.ts';
import type { RawPanic } from './runner.ts';
import { FlowRunner, unplayable } from './runner.ts';
import type { Signal } from './signals.ts';
import { SILENCE } from './signals.ts';
import type { FlowTable } from './table.ts';
import { readKnobs } from './table.ts';
import type { Reading, Seen } from './watching.ts';

export interface VoiceOptions {
  module: WebAssembly.Module;
  table: FlowTable;
  /** By the id of the knob. */
  values: [string, number][];
  /** One per input of sound, by its name. */
  signals: [string, Signal][];
  /** The notes of each input, by its name. */
  score: [string, readonly Note[]][];
  /** By the id of the knob. */
  lines: [string, readonly Point[]][];
  hands: [string, number][];
}

/** All by name: the version that sounds may be another one by the time a message comes. */
export type ToVoice =
  | { type: 'set'; id: string; value: number }
  | { type: 'event'; input: string; value: number; by: number; at: number | undefined }
  | { type: 'score'; score: [string, readonly Note[]][]; lines: [string, readonly Point[]][] }
  | { type: 'hands'; hands: [string, number][] }
  | { type: 'signal'; input: string; signal: Signal }
  | { type: 'swap'; to: VoiceOptions; along: Along | undefined }
  | { type: 'rename'; table: FlowTable }
  | { type: 'watch'; on: boolean }
  | { type: 'read'; serial: number; readings: readonly Reading[] }
  | { type: 'stop' };

export type FromVoice =
  | { type: 'heard'; sides: Float32Array[] }
  | { type: 'seen'; serial: number; fine: boolean } & Seen
  | { type: 'swapped'; moved: boolean }
  | { type: 'refused'; panic: RawPanic }
  | { type: 'ended'; panic?: RawPanic };

export interface VoicePort {
  postMessage(message: ToVoice): void;
  onmessage: ((e: { data: FromVoice }) => void) | null;
}

/** `connect` makes the other half and lets it sound; `close` takes it away. */
export async function openVoice(
  sound: Sound,
  connect: (options: VoiceOptions) => { port: VoicePort; close(): void },
): Promise<Playing> {
  let { table } = sound;
  const { port, close } = connect(optionsOf(sound));
  let over = false;
  let watcher: ((sides: readonly Float32Array[]) => void) | undefined;
  let reader: Parameters<Playing['read']>[1] | undefined;
  let serial = 0;
  let swapped: ((done: Swapped) => void) | undefined;
  const answer = (done: Swapped) => {
    swapped?.(done);
    swapped = undefined;
  };
  const ended = new Promise<Panic | undefined>((resolve) => {
    port.onmessage = ({ data }) => {
      if (data.type === 'heard') return watcher?.(data.sides);
      if (data.type === 'seen') return data.serial === serial ? reader?.(Array.from(data.known, (known, i) => (known ? data.values.subarray(data.begins[i], data.begins[i + 1]) : undefined)), data.fine) : undefined;
      if (data.type === 'swapped') return answer({ how: data.moved ? 'moved' : 'anew' });
      if (data.type === 'refused') return answer({ how: 'refused', panic: panicOf(data.panic) });
      over = true;
      close();
      answer({ how: 'ended' });
      resolve(data.panic && panicOf(data.panic));
    };
  });
  return {
    get knobs() { return readKnobs(table); },
    ended,
    set: (id, value) => port.postMessage({ type: 'set', id, value }),
    send: (input, value, { by, at }: Stroke = {}) => port.postMessage({ type: 'event', input, value, by: by ?? PAGE, at }),
    compose: (score, lines = new Map()) => port.postMessage({ type: 'score', score: listOf(score), lines: listOf(lines) }),
    hold: (hands) => port.postMessage({ type: 'hands', hands: [...hands] }),
    signal: (input, signal) => port.postMessage({ type: 'signal', input, signal }),
    async swap(next, along) {
      if (over) return { how: 'ended' };
      const done = new Promise<Swapped>((resolve) => { swapped = resolve; });
      port.postMessage({ type: 'swap', to: optionsOf(next), along });
      const { how, ...more } = await done;
      if (how === 'moved' || how === 'anew') table = next.table;
      return { how, ...more } as Swapped;
    },
    rename: (next) => port.postMessage({ type: 'rename', table: table = next }),
    watch(heard) {
      watcher = heard;
      port.postMessage({ type: 'watch', on: heard !== undefined });
    },
    read(readings, seen) {
      reader = seen;
      port.postMessage({ type: 'read', serial: ++serial, readings });
    },
    stop: () => port.postMessage({ type: 'stop' }),
  };
}

const listOf = <T>(all: ReadonlyMap<string, readonly T[]>): [string, readonly T[]][] => [...all].filter(([, list]) => list.length > 0);

function optionsOf({ module, table, values, signals, score = new Map(), lines = new Map(), hands = new Map() }: Sound): VoiceOptions {
  const reason = unplayable(table);
  if (reason) throw new Error(reason);
  warm(module, table);
  return { module, table, values: [...values], signals: (table.input?.signals ?? []).map((s) => [s.name, signals.get(s.name) ?? SILENCE]), score: listOf(score), lines: listOf(lines), hands: [...hands] };
}

/**
 * The browser compiles each function of a module at its first call, for all threads that have the module. Here is a
 * better place for that than the audio thread, where what sounds waits for it.
 */
function warm(module: WebAssembly.Module, table: FlowTable): void {
  try {
    const runner = new FlowRunner(module, table, 48000);
    for (let i = 0; i < 2; i++) runner.process(128);
  } catch {
    // The voice falls in the same way, and says it.
  }
}

export function panicOf({ message, file, line }: RawPanic): Panic {
  const decoder = new TextDecoder();
  return { message: decoder.decode(message), file: decoder.decode(file), line };
}
