// The one port between Onsa Kobo and what holds it (KD-9). Files, the audio output and MIDI are reached
// only through these types, so that an app can take the place of the page. `browser.ts` is the page's side.
import type { Knob } from '../audio/table.ts';
import type { Signal } from '../audio/signals.ts';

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
}

export interface Output {
  sampleRate: number;
  /** Seconds from a computed sample to the speaker, as far as the host knows. */
  latency: number;
}

/** One flow to play: the answer of `audition` and the values to start with. */
export interface Sound {
  wasm: Uint8Array;
  values: ReadonlyMap<string, number>;
  signals: ReadonlyMap<string, Signal>;
}

/** One instance of a flow that sounds. There may be many at a time. */
export interface Playing {
  readonly knobs: readonly Knob[];
  /** Resolves when the instance ends: stopped, or a panic. */
  readonly ended: Promise<Panic | undefined>;
  set(id: string, value: number): void;
  /** An event for the input of this name, at the next block. */
  send(input: string, value: number): void;
  signal(input: string, signal: Signal): void;
  /** Fades out, then ends. */
  stop(): void;
}

export interface Panic {
  message: string;
  file: string;
  line: number;
}

export interface Midi {
  /** Asks for the devices and hears all of them. Returns what stops hearing. */
  listen(heard: (message: number) => void): Promise<() => void>;
}
