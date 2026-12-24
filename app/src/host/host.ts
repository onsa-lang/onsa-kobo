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
}

export interface Output {
  sampleRate: number;
  /** Seconds from a computed sample to the speaker, as far as the host knows. */
  latency: number;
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
  /** An event for the input of this name, at the next block. */
  send(input: string, value: number): void;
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
  /** Asks for the devices and hears all of them. Returns what stops hearing. */
  listen(heard: (message: number) => void): Promise<() => void>;
}
