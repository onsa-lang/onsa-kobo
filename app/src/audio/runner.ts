// One instance of a flow, called through the C ABI of its `.wasm` (onsalang spec §14.2, §14.4). Knows
// nothing of the page or of the AudioWorklet, so that the tests run it in Node. All the memory it needs is
// taken when it is made: `process` allocates nothing.
import type { FlowTable, Signals } from './table.ts';

export interface FlowEvent {
  input: number;
  value: number;
}

/** The strings are bytes, because an AudioWorklet cannot decode them. */
export interface RawPanic {
  message: Uint8Array;
  file: Uint8Array;
  line: number;
}

const SIZES: Record<string, number> = {
  F32: 4, F64: 8, I8: 1, I16: 2, I32: 4, U8: 1, U16: 2, U32: 4, Bool: 1, 'std.midi.Message': 4,
};
const MAX_EVENTS = 256;
/** What `@host` inputs hold before anyone gives them (onsalang spec §11.7). The others are 0. */
export const HOST_REST: Record<string, number> = { tempo: 120, sig_num: 4, sig_den: 4 };

interface Channel {
  ty: string;
  at: number;
}

type Call = (...args: number[]) => number;

/** Why a flow cannot be played here, or `undefined`. */
export function unplayable(flow: FlowTable): string | undefined {
  if (flow.config) return '`init` の入力を持つ flow は、まだ鳴らせません';
  for (const s of [...(flow.input?.signals ?? []), ...(flow.output?.signals ?? [])]) {
    if (!(s.ty in SIZES)) return `\`${s.name}\` の型 ${s.ty} は、音として扱えません`;
  }
  return undefined;
}

export class FlowRunner {
  readonly maxFrames: number;
  readonly inputs: Channel[];
  readonly outputs: Channel[];
  /** Where the state is, for `moveState`. */
  readonly place: { memory: WebAssembly.Memory; state: number; bulk: number };
  #table: FlowTable;
  #exports: WebAssembly.Exports;
  #process: Call;
  #view: DataView;
  #floats: Float32Array;
  #state = 0;
  #params = 0;
  #changed = false;
  #events = 0;
  #eventCount = 0;
  #eventsOut = 0;
  #args: number[] = [];
  #io: { list: Channel[]; pointers: number; direct: boolean; arg: number }[];
  /** The frame of the buffers where a call begins. */
  #begin = 0;
  #argParams: number;
  #argEventsLen: number;
  #argFrames: number;

  constructor(module: WebAssembly.Module, table: FlowTable, sampleRate: number, maxFrames = 128) {
    const reason = unplayable(table);
    if (reason) throw new Error(reason);
    this.maxFrames = maxFrames;
    this.#table = table;
    const w = new WebAssembly.Instance(module).exports;
    this.#exports = w;
    const memory = w.memory as WebAssembly.Memory;

    // Lay everything out from 0, then take the pages and move it there.
    let size = 0;
    const take = (bytes: number, align: number) => {
      size = Math.ceil(size / align) * align;
      const at = size;
      size += bytes;
      return at;
    };
    const state = take(table.size, table.align);
    const bulk = take(table.bulk_size, table.bulk_align);
    const params = take(table.params?.size ?? 0, table.params?.align ?? 1);
    const layOut = (signals: Signals | undefined) => {
      const channels = (signals?.signals ?? []).flatMap((s) => Array.from({ length: s.channels ?? 1 }, () => s.ty));
      const list = channels.map((ty) => ({ ty, at: take(SIZES[ty]! * maxFrames, 8) }));
      return { list, pointers: take(4 * list.length, 4), direct: !!signals && !signals.struct && !signals.signals[0]?.channels };
    };
    const input = layOut(table.input);
    const output = layOut(table.output);
    const events = take((table.events?.size ?? 0) * MAX_EVENTS, table.events?.align ?? 1);
    const out = table.events_out;
    const cap = out ? out.per_frame * maxFrames + MAX_EVENTS : 0;
    const eventsOut = take(out ? 12 : 0, 4);
    const eventsOutData = take((out?.size ?? 0) * cap, out?.align ?? 1);

    // The caller only uses pages it added itself.
    const base = memory.grow(Math.ceil(size / 65536) || 1) * 65536;
    this.#view = new DataView(memory.buffer);
    this.#floats = new Float32Array(memory.buffer);
    this.#state = base + state;
    this.place = { memory, state: this.#state, bulk: base + bulk };
    this.#params = base + params;
    this.#events = base + events;
    this.#eventsOut = base + eventsOut;
    const place = (io: typeof input) => {
      io.pointers += base;
      io.list.forEach((c, i) => {
        c.at += base;
        this.#view.setUint32(io.pointers + 4 * i, c.at, true);
      });
      return io.direct ? io.list[0]!.at : io.pointers;
    };
    const inputArg = place(input);
    const outputArg = place(output);
    this.inputs = input.list;
    this.outputs = output.list;
    if (out) {
      this.#view.setUint32(this.#eventsOut, base + eventsOutData, true);
      this.#view.setUint32(this.#eventsOut + 4, cap, true);
    }

    const call = (name: string) => w[`${table.name}_${name}`] as Call;
    const given: Record<string, number> = {
      s: this.#state, bulk: table.bulk_size ? base + bulk : 0, sample_rate: sampleRate,
      params: 0, events: this.#events, events_len: 0, input: inputArg,
      output: out ? this.#eventsOut : outputArg, frames: 0,
    };
    const list = (names: string[]) => names.map((n) => {
      const v = given[n];
      if (v === undefined) throw new Error(`この .wasm の引数 \`${n}\` を知りません`);
      return v;
    });
    if (call('init')(...list(table.init)) !== 0) throw new RunnerPanic(this.panic());
    if (table.params) {
      if (call('params_default')) {
        call('params_default')(this.#params);
      } else {
        // A flow with an input `at param` that has no `@param` comes without the function.
        for (const { ty, offset, param, host } of table.params.fields) {
          const value = param ? Number(param.default) : HOST_REST[host ?? ''] ?? 0;
          write(this.#view, ty, this.#params + offset, value);
        }
      }
      this.#changed = true;
    }
    this.#process = call('process');
    this.#args = list(table.process);
    this.#io = [{ ...input, arg: table.process.indexOf('input') }, { ...output, arg: out ? -1 : table.process.indexOf('output') }];
    this.#argParams = table.process.indexOf('params');
    this.#argEventsLen = table.process.indexOf('events_len');
    this.#argFrames = table.process.indexOf('frames');
  }

  /** Writes a value where the table says a knob is. It is heard from the next block. */
  set(ty: string, offset: number, value: number): void {
    write(this.#view, ty, this.#params + offset, value);
    this.#changed = true;
  }

  /** Puts an event at a frame of the next call of `process`, not before the one sent last. False when there is no room for it. */
  send(event: FlowEvent, frame = 0): boolean {
    const table = this.#table.events;
    const input = table?.inputs[event.input];
    if (!table || !input || this.#eventCount === MAX_EVENTS) return false;
    const at = this.#events + table.size * this.#eventCount++;
    this.#view.setUint32(at, frame, true);
    this.#view.setUint32(at + 4, event.input, true);
    if (input.ty !== '()' && table.value !== undefined) write(this.#view, input.ty, at + table.value, event.value);
    return true;
  }

  writeInput(channel: number, from: Float32Array, frames: number): void {
    const c = this.inputs[channel]!;
    if (c.ty === 'F32') {
      for (let i = 0; i < frames; i++) this.#floats[c.at / 4 + i] = from[i]!;
    } else {
      const size = SIZES[c.ty]!;
      for (let i = 0; i < frames; i++) write(this.#view, c.ty, c.at + size * i, from[i]!);
    }
  }

  readOutput(channel: number, to: Float32Array, frames: number): void {
    const c = this.outputs[channel]!;
    if (c.ty === 'F32') {
      for (let i = 0; i < frames; i++) to[i] = this.#floats[c.at / 4 + i]!;
    } else {
      const size = SIZES[c.ty]!;
      for (let i = 0; i < frames; i++) to[i] = read(this.#view, c.ty, c.at + size * i);
    }
  }

  /** The first frame of many channels, from this one on: an array in one sample. */
  readAcross(channel: number, to: Float32Array): void {
    for (let i = 0; i < to.length; i++) {
      const { ty, at } = this.outputs[channel + i]!;
      to[i] = ty === 'F32' ? this.#floats[at / 4]! : read(this.#view, ty, at);
    }
  }

  /** The events that the last call of `process` put out, in their order. */
  readEvents(heard: (frame: number, value: number) => void): void {
    const out = this.#table.events_out;
    if (!out || out.value === undefined) return;
    const [at, count] = [this.#view.getUint32(this.#eventsOut, true), this.#view.getUint32(this.#eventsOut + 8, true)];
    for (let i = 0; i < count; i++) heard(this.#view.getUint32(at + out.size * i, true), read(this.#view, out.ty, at + out.size * i + out.value));
  }

  /**
   * Computes one block. False after a panic: the outputs are then 0. A block may be computed in pieces, for who looks
   * into the state between them: `from` is the frame of the block where this one begins.
   */
  process(frames: number, from = 0): boolean {
    const args = this.#args;
    if (from !== this.#begin) this.#goTo(from);
    if (this.#argParams >= 0) args[this.#argParams] = this.#changed ? this.#params : 0;
    if (this.#argEventsLen >= 0) args[this.#argEventsLen] = this.#eventCount;
    args[this.#argFrames] = frames;
    this.#changed = false;
    this.#eventCount = 0;
    return this.#process(...args) === 0;
  }

  #goTo(frame: number): void {
    this.#begin = frame;
    for (const { list, pointers, direct, arg } of this.#io) {
      if (arg < 0) continue;
      if (direct) this.#args[arg] = list[0]!.at + frame * SIZES[list[0]!.ty]!;
      else for (let i = 0; i < list.length; i++) this.#view.setUint32(pointers + 4 * i, list[i]!.at + frame * SIZES[list[i]!.ty]!, true);
    }
  }

  /** What stands in the state, at a place that the compiler gave (`Reading`). */
  peek(ty: string, offset: number): number {
    const at = this.#state + offset;
    return ty === 'F32' ? this.#floats[at / 4]! : read(this.#view, ty, at);
  }

  /** What the last panic of this `.wasm` wrote down. */
  panic(): RawPanic {
    const bytes = new Uint8Array((this.#exports.memory as WebAssembly.Memory).buffer);
    const value = (name: string) => (this.#exports[name] as WebAssembly.Global).value as number;
    const text = (at: number) => bytes.slice(at, bytes.indexOf(0, at));
    return { message: text(value('onsa_panic_msg')), file: text(value('onsa_panic_file')), line: value('onsa_panic_line') };
  }
}

export class RunnerPanic extends Error {
  readonly raw: RawPanic;
  constructor(raw: RawPanic) {
    super('panic');
    this.raw = raw;
  }
}

function write(view: DataView, ty: string, at: number, value: number): void {
  switch (ty) {
    case 'F32': return view.setFloat32(at, value, true);
    case 'F64': return view.setFloat64(at, value, true);
    case 'I8': return view.setInt8(at, value);
    case 'I16': return view.setInt16(at, value, true);
    case 'I32': return view.setInt32(at, value, true);
    case 'U8': return view.setUint8(at, value);
    case 'U16': return view.setUint16(at, value, true);
    case 'Bool': return view.setUint8(at, value ? 1 : 0);
    default: return view.setUint32(at, value, true);
  }
}

function read(view: DataView, ty: string, at: number): number {
  switch (ty) {
    case 'F32': return view.getFloat32(at, true);
    case 'F64': return view.getFloat64(at, true);
    case 'I8': return view.getInt8(at);
    case 'I16': return view.getInt16(at, true);
    case 'I32': return view.getInt32(at, true);
    case 'U8': case 'Bool': return view.getUint8(at);
    case 'U16': return view.getUint16(at, true);
    case 'I64': return Number(view.getBigInt64(at, true));
    case 'U64': return Number(view.getBigUint64(at, true));
    default: return view.getUint32(at, true);
  }
}
