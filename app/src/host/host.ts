// The one port between Onsa Kobo and what holds it (KD-9). Files, the audio output and MIDI are reached
// only through these types, so that an app can take the place of the page. `browser.ts` is the page's side.
import type { Course, Moment } from '../audio/clock.ts';
import type { Lines } from '../audio/lines.ts';
import type { Score } from '../audio/notes.ts';
import type { FlowTable, Knob } from '../audio/table.ts';
import type { StateMap } from '../compiler/protocol.ts';
import type { Signal } from '../audio/signals.ts';
import type { Reading } from '../audio/watching.ts';

export interface Host {
  files: Files;
  audio: Audio;
  midi: Midi;
}

export interface Files {
  /** Asks for a folder. `undefined` when the user closes the question. Call it from a click. */
  pick(): Promise<Folder | undefined>;
  /** The folder opened last, if it can be opened again. */
  last(): Promise<LastFolder | undefined>;
}

export interface LastFolder {
  name: string;
  /** May ask for the permission again, so call it from a click. `undefined` when refused. */
  open(): Promise<Folder | undefined>;
}

/** What a file was when it was read or written. Equal stamps mean that nobody wrote it since. */
export type Stamp = string;

export interface Folder {
  readonly name: string;
  /** Nothing of it stays: what is written is gone with the page. */
  readonly passing?: boolean;
  /** The files of the project (`isProjectFile`), as slash paths from the folder. */
  list(): Promise<Map<string, Stamp>>;
  read(path: string): Promise<{ text: string; stamp: Stamp }>;
  /** Makes the file when there is none. */
  write(path: string, content: string | Uint8Array<ArrayBuffer>): Promise<Stamp>;
  /** For good: no store of removed files is behind it. */
  remove(path: string): Promise<void>;
}

export interface Audio {
  /** Makes the output ready. Call it from a click: a page may not sound before one. */
  start(): Promise<Output>;
  play(sound: Sound): Promise<Playing>;
  /** The volume of everything that sounds: 1 is what the flows put out, 0 is silence. */
  setVolume(gain: number): void;
  /** To the one clock that all that sounds goes by. It can be told before `start`, and says then nothing yet. */
  conduct(course: Course): void;
  /** Hears where the clock is: often while it runs, and after each time it was told something. */
  follow(heard: (at: Moment) => void): void;

  /** The devices that there are now. Without the permission they may have no names, and be only the ones of the system. */
  devices(): Promise<Devices>;
  /** Asks for the permission to hear, after which the devices have their names. Call it from a click. */
  permit(): Promise<void>;
  /** Hears that devices came or went. */
  changed(heard: () => void): void;
  /** Sounds on this device from now on, and before the first `start` too. `undefined`: on that of the system. */
  setOutlet(id: string | undefined): Promise<void>;
  /** The outlets of the device where the left and the right go, from 0. One that it does not have is the first or the second. */
  setSides(left: number, right: number): void;
  /**
   * What comes in on this device goes to all that sounds, until `closeInlet` or until the device is gone, which `ended`
   * hears. `undefined`: that of the system. Call it from a click.
   */
  openInlet(id: string | undefined, ended: () => void): Promise<Inlet>;
  closeInlet(): void;
  /**
   * Seconds from a flow out to the air or a cable, and back into a flow. It clicks a few times, and what comes in must
   * be open. `undefined`: the clicks did not come back.
   */
  measure(): Promise<number | undefined>;
  /** The largest sample of late on each channel that comes in. */
  incoming(): readonly number[];
  /** The frame of the sound that was heard at this time of the page, in milliseconds. */
  frameAt(time: number): number | undefined;
}

export interface Device {
  id: string;
  name: string;
}

export interface Devices {
  inlets: readonly Device[];
  outlets: readonly Device[];
  /** What the system has as its own now. Another one when it changes. */
  usual: string;
}

/** What came of opening an inlet, as the browser says it. */
export interface Inlet {
  channels: number;
  /** Seconds from the microphone to the flow. `undefined`: not known. */
  latency: number | undefined;
  /** What the browser still does to the sound, though it was asked not to. */
  touched: readonly string[];
}

export interface Output {
  sampleRate: number;
  /** Seconds from a computed sample to the speaker, as far as the host knows. */
  latency: number;
  /** How many outlets the device has. */
  outlets: number;
}

/** One flow to play: what `audition` built, and the values to start with. */
export interface Sound {
  module: WebAssembly.Module;
  table: FlowTable;
  values: ReadonlyMap<string, number>;
  signals: ReadonlyMap<string, Signal>;
  /** The notes that a hand has placed, by the input. */
  score?: Score;
  /** The lines of the knobs, by their ids, and where a hand has some of these knobs now. */
  lines?: Lines;
  hands?: ReadonlyMap<string, number>;
}

/** One instance of a flow that sounds. There may be many at a time. */
export interface Playing {
  /** Of the version that sounds. */
  readonly knobs: readonly Knob[];
  /** Resolves when the instance ends: stopped, or a panic. */
  readonly ended: Promise<Panic | undefined>;
  set(id: string, value: number): void;
  /** An event for the input of this name. */
  send(input: string, value: number, stroke?: Stroke): void;
  signal(input: string, signal: Signal): void;
  /** Other notes and lines than those of now, from the next block on. A knob whose line is gone stays where it was. */
  compose(score: Score, lines?: Lines): void;
  /** All the knobs with a line that a hand has now. The others follow theirs. */
  hold(hands: ReadonlyMap<string, number>): void;
  /**
   * Goes on as another version of the flow, with the state that `along` takes over. Without it, it begins anew.
   * The old version goes on when the new one cannot begin.
   */
  swap(sound: Sound, along: Along | undefined): Promise<Swapped>;
  /** The same version, whose knobs have other names from now on. */
  rename(table: FlowTable): void;
  /** Tells what it puts out, a few milliseconds at a time: one list for each side that is heard. Without `heard` it stops telling. */
  watch(heard: ((sides: readonly Float32Array[]) => void) | undefined): void;
  /**
   * Looks into the state at these places, which are of the version that sounds, until the next `read` or the next
   * version. `seen` hears for each place what came since the last time, or `undefined` while it was never computed.
   * `fine`: what changes with each sample has all of its samples. Else the flow takes too long for that.
   */
  read(readings: readonly Reading[], seen: (values: (Float32Array | undefined)[], fine: boolean) => void): void;
  /** Fades out, then ends. */
  stop(): void;
}

/** Who struck a key, by the numbers of notes.ts, and when, by the frames of the sound (`Audio.frameAt`). Without that it is heard with the next block. */
export interface Stroke {
  by?: number;
  at?: number | undefined;
}

/** The way of the state into the next version. `from` is the id of the plan of what sounds, `to` that of what comes. */
export interface Along {
  from: string;
  to: string;
  map: StateMap;
}

/** `moved`: the state went along. `refused`: the new version fell as it began. `ended`: there was nothing left to swap. */
export type Swapped = { how: 'moved' | 'anew' | 'ended' } | { how: 'refused'; panic: Panic };

export interface Panic {
  message: string;
  file: string;
  line: number;
}

export interface Midi {
  /** Whether `open` would ask nothing of the user. */
  allowed(): Promise<boolean>;
  /** Hears all devices, those that come later too. It may ask, so call it from a click. */
  open(ears: MidiEars): Promise<void>;
}

export interface MidiEars {
  /** Those that are there now: at first, and whenever one came or went. */
  ports(ports: readonly Device[]): void;
  /** `at`: when the device was heard, in milliseconds on the clock of the page. */
  message(port: string, message: number, at: number): void;
}
