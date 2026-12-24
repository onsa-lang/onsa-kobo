// The MIDI devices, and which flow hears each (KT-48). There is one for the page. It knows no screen (KD-23).
import type { Audio, Device, Midi } from '../host/host.ts';
import { DEVICES, isOff, isOn, keyOf, noteOff } from '../audio/notes.ts';
import type { FlowWindow } from './flow-window.ts';
import type { Drawer } from './sound-desk.ts';

/** `front`: the window in front whose flow takes keys. `none`: nobody hears it. Else always this input of this flow. */
export type Aim = 'front' | 'none' | { flow: string; input: string };

interface Kept {
  /** The user wants the devices, also the next time. */
  on: boolean;
  /** By the name of the device. */
  aims: Record<string, Aim>;
  /** Plays all keys the same time after their stroke, and none as soon as it can. */
  steady: boolean;
}

/** Bits for those who hold a key (`KeyHolds`): more devices than this share one. */
const MANY = 28;
const PEDAL = 64;

interface Down {
  model: FlowWindow;
  input: string;
  /** What lets it go. */
  off: number;
}

export class MidiDesk {
  ports: readonly Device[] = [];
  trouble: string | undefined;
  /** The devices are heard. */
  open = false;
  #midi: Midi;
  #audio: Pick<Audio, 'frameAt'>;
  #drawer: Drawer;
  #kept: Kept;
  /** The windows of flows, from the front to the back. */
  #windows: () => readonly FlowWindow[];
  /** By the device, and the channel and key in it: where it went down. There it is let go, wherever the keys go by then. */
  #down = new Map<string, Map<number, Down>>();
  /** By the name of the device: its number among those who play. */
  #numbers = new Map<string, number>();
  #heard = new Set<() => void>();
  #told: ((port: string) => void) | undefined;

  constructor(midi: Midi, audio: Pick<Audio, 'frameAt'>, drawer: Drawer, windows: () => readonly FlowWindow[]) {
    this.#midi = midi;
    this.#audio = audio;
    this.#drawer = drawer;
    this.#windows = windows;
    this.#kept = readKept(drawer.read());
  }

  /** Hears every change but the keys. */
  listen(heard: () => void): () => void {
    this.#heard.add(heard);
    return () => this.#heard.delete(heard);
  }

  /** Hears that something came from a device, for its light. */
  set lit(told: (port: string) => void) { this.#told = told; }

  get steady(): boolean { return this.#kept.steady; }

  /** The devices of the last time, when the browser asks nothing for them. */
  async again(): Promise<void> {
    if (this.#kept.on && !this.open && await this.#midi.allowed().catch(() => false)) await this.start();
  }

  /** It may ask the user, so call it from a click. */
  async start(): Promise<void> {
    this.trouble = undefined;
    try {
      await this.#midi.open({ ports: (ports) => this.#ports(ports), message: (port, message, at) => this.#play(port, message, at) });
      this.open = true;
      this.#keep({ on: true });
    } catch (e) {
      this.trouble = e instanceof Error && ['NotAllowedError', 'SecurityError'].includes(e.name)
        ? 'MIDI の許可がありません。使うには、アドレス欄の左の印から MIDI 機器を許可してください'
        : e instanceof Error ? e.message : String(e);
    }
    this.#tell();
  }

  aim(port: Device): Aim {
    return this.#kept.aims[port.name] ?? 'front';
  }

  setAim(port: Device, aim: Aim): void {
    this.#keep({ aims: { ...this.#kept.aims, [port.name]: aim } });
    this.#tell();
  }

  setSteady(steady: boolean): void {
    this.#keep({ steady });
    this.#tell();
  }

  /** Where the keys of this device go now. */
  target(port: Device): { model: FlowWindow; input: string } | undefined {
    const aim = this.aim(port);
    if (aim === 'none') return undefined;
    const windows = this.#windows();
    const model = windows.find((w) => (aim === 'front' ? w.keyed !== undefined : w.flow === aim.flow));
    const input = aim === 'front' ? model?.keyed : aim.input;
    return model && input !== undefined ? { model, input } : undefined;
  }

  #ports(ports: readonly Device[]): void {
    for (const { id } of this.ports) if (!ports.some((p) => p.id === id)) this.#letGo(id);
    this.ports = ports;
    this.#tell();
  }

  /** The device is gone, and will not say so itself. */
  #letGo(port: string): void {
    for (const { model, input, off } of this.#down.get(port)?.values() ?? []) model.send(input, off, { by: this.#number(port) });
    this.#down.delete(port);
  }

  #number(id: string): number {
    let number = this.#numbers.get(id);
    if (number === undefined) this.#numbers.set(id, number = DEVICES + this.#numbers.size % MANY);
    return number;
  }

  #play(id: string, message: number, time: number): void {
    const port = this.ports.find((p) => p.id === id);
    if (!port) return;
    this.#told?.(id);
    let down = this.#down.get(id);
    if (!down) this.#down.set(id, down = new Map());
    const channel = (message >> 16) & 15;
    const pedal = message >> 20 === 0xb && keyOf(message) === PEDAL;
    // The pedal has a place behind the keys of its channel.
    const place = (channel << 8) | (pedal ? 128 : keyOf(message));
    const [on, off] = pedal ? [(message & 127) >= 64, (message & 127) < 64] : [isOn(message), isOff(message)];
    const before = on || off ? down.get(place) : undefined;
    const to = off && before ? before : this.target(port);
    const stroke = { by: this.#number(id), at: this.#kept.steady ? this.#audio.frameAt(time) : undefined };
    if (before) down.delete(place);
    if (on && before && to && (before.model !== to.model || before.input !== to.input)) before.model.send(before.input, before.off, stroke);
    if (!to) return;
    if (on) down.set(place, { model: to.model, input: to.input, off: pedal ? message & ~127 : noteOff(keyOf(message)) | (channel << 16) });
    to.model.send(to.input, message, stroke);
  }

  #keep(change: Partial<Kept>): void {
    this.#kept = { ...this.#kept, ...change };
    this.#drawer.write(JSON.stringify(this.#kept));
  }

  #tell(): void {
    for (const heard of [...this.#heard]) heard();
  }
}

function readKept(text: string | null | undefined): Kept {
  const none: Kept = { on: false, aims: {}, steady: true };
  try {
    return { ...none, ...JSON.parse(text ?? '') as Partial<Kept> | null };
  } catch {
    return none;
  }
}
