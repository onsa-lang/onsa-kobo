// The notes and the lines of the knobs that a hand has placed for a flow (KT-36, KT-38): what they are, the steps
// back, and that the sound and the file of the song hear of each. It knows no screen (KD-23).
import type { Point } from '../audio/lines.ts';
import type { Note } from '../audio/notes.ts';
import type { Curves, Notes, SongFile } from '../project/song-file.ts';
import type { FlowWindow } from './flow-window.ts';
import { nextTurn } from './turns.ts';

/** The steps that can be taken back. */
const STEPS = 200;

interface Placed {
  notes: Notes;
  points: Curves;
}

/** The list of one name goes to another one, after what that has. */
function given<T extends readonly number[]>(lists: Readonly<Record<string, readonly T[]>>, from: string, to: string): Record<string, readonly T[]> {
  const { [from]: list = [], ...others } = lists;
  return { ...others, [to]: [...others[to] ?? [], ...list].sort((a, b) => a[0]! - b[0]!) };
}

export class Composer {
  #file: SongFile;
  #model: FlowWindow;
  /** `at`: when, among the steps of all kinds. */
  #past: (Placed & { at: number })[] = [];
  #ahead: (Placed & { at: number })[] = [];
  #heard = new Set<() => void>();

  constructor(file: SongFile, model: FlowWindow) {
    this.#file = file;
    this.#model = model;
    model.renamed = (inputs, knobs) => this.#rename(inputs, knobs);
    this.recall();
  }

  get notes(): Notes {
    return this.#file.notes(this.#model.flow);
  }

  /** By the ids of the knobs. */
  get points(): Curves {
    return this.#file.points(this.#model.flow);
  }

  get #now(): Placed {
    return { notes: this.notes, points: this.points };
  }

  /** The file of the song with other notes for this flow. */
  textWith(notes: Notes): string {
    return this.#file.textWith(this.#model.flow, notes);
  }

  /** In the order of the time. */
  of(input: string): readonly Note[] {
    return this.notes[input] ?? [];
  }

  line(knob: string): readonly Point[] {
    return this.points[knob] ?? [];
  }

  listen(heard: () => void): () => void {
    this.#heard.add(heard);
    return () => this.#heard.delete(heard);
  }

  /** One step: what a hand did until it let go. */
  set(input: string, notes: readonly Note[]): void {
    this.#step({ ...this.#now, notes: { ...this.notes, [input]: notes } });
  }

  /** Without points, the knob has no line. */
  setLine(knob: string, points: readonly Point[]): void {
    const { [knob]: _, ...others } = this.points;
    this.#step({ ...this.#now, points: points.length > 0 ? { ...others, [knob]: points } : others });
  }

  /** The notes of an input that is gone go to another one, after those that it has. */
  give(from: string, to: string): void {
    this.#step({ ...this.#now, notes: given(this.notes, from, to) });
  }

  giveLine(from: string, to: string): void {
    this.#step({ ...this.#now, points: given(this.points, from, to) });
  }

  drop(input: string): void {
    const { [input]: _, ...notes } = this.notes;
    this.#step({ ...this.#now, notes });
  }

  /** When the step was made that is taken back, or made again, next. */
  next(again: boolean): number | undefined {
    return (again ? this.#ahead : this.#past).at(-1)?.at;
  }

  /** False when there is nothing to take back. */
  undo(again: boolean): boolean {
    const [from, to] = again ? [this.#ahead, this.#past] : [this.#past, this.#ahead];
    const placed = from.pop();
    if (!placed) return false;
    to.push({ ...this.#now, at: placed.at });
    this.#put(placed);
    return true;
  }

  /** The file is another one, or someone else wrote it. */
  recall(): void {
    this.#past = [];
    this.#ahead = [];
    this.#tell();
  }

  #step(placed: Placed): void {
    this.#past.push({ ...this.#now, at: nextTurn() });
    if (this.#past.length > STEPS) this.#past.shift();
    this.#ahead = [];
    this.#put(placed);
  }

  #put({ notes, points }: Placed): void {
    this.#file.set(this.#model.flow, notes, points);
    this.#tell();
  }

  #tell(): void {
    this.#model.compose(new Map(Object.entries(this.notes)), new Map(Object.entries(this.points)));
    for (const heard of [...this.#heard]) heard();
  }

  /** The inputs and the knobs have other names in the code. The steps back are of the same ones. */
  #rename(inputs: ReadonlyMap<string, string>, knobs: ReadonlyMap<string, string>): void {
    const other = <T>(lists: Readonly<Record<string, T>>, names: ReadonlyMap<string, string>) => Object.fromEntries(Object.entries(lists).map(([name, list]) => [names.get(name) ?? name, list]));
    const both = <P extends Placed>({ notes, points, ...rest }: P) => ({ ...rest, notes: other(notes, inputs), points: other(points, knobs) });
    this.#past = this.#past.map(both);
    this.#ahead = this.#ahead.map(both);
    if (Object.keys(this.notes).some((name) => inputs.has(name)) || Object.keys(this.points).some((id) => knobs.has(id))) this.#put(both(this.#now));
  }
}
