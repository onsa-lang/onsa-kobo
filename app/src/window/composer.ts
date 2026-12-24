// The notes that a hand has placed for a flow (KT-36): what they are, the steps back, and that the sound and the file
// of the song hear of each. It knows no screen (KD-23).
import type { Note } from '../audio/notes.ts';
import type { Notes, SongFile } from '../project/song-file.ts';
import type { FlowWindow } from './flow-window.ts';

/** The steps that can be taken back. */
const STEPS = 200;

export class Composer {
  #file: SongFile;
  #model: FlowWindow;
  #past: Notes[] = [];
  #ahead: Notes[] = [];
  #heard = new Set<() => void>();

  constructor(file: SongFile, model: FlowWindow) {
    this.#file = file;
    this.#model = model;
    model.renamed = (names) => this.#rename(names);
    this.recall();
  }

  get notes(): Notes {
    return this.#file.notes(this.#model.flow);
  }

  /** In the order of the time. */
  of(input: string): readonly Note[] {
    return this.notes[input] ?? [];
  }

  listen(heard: () => void): () => void {
    this.#heard.add(heard);
    return () => this.#heard.delete(heard);
  }

  /** One step: what a hand did until it let go. */
  set(input: string, notes: readonly Note[]): void {
    this.#step({ ...this.notes, [input]: notes });
  }

  /** The notes of an input that is gone go to another one, after those that it has. */
  give(from: string, to: string): void {
    const { [from]: notes = [], ...others } = this.notes;
    this.#step({ ...others, [to]: [...others[to] ?? [], ...notes].sort((a, b) => a[0] - b[0]) });
  }

  drop(input: string): void {
    const { [input]: _, ...others } = this.notes;
    this.#step(others);
  }

  /** False when there is nothing to take back. */
  undo(again: boolean): boolean {
    const [from, to] = again ? [this.#ahead, this.#past] : [this.#past, this.#ahead];
    const notes = from.pop();
    if (!notes) return false;
    to.push(this.notes);
    this.#put(notes);
    return true;
  }

  /** The file is another one, or someone else wrote it. */
  recall(): void {
    this.#past = [];
    this.#ahead = [];
    this.#tell();
  }

  #step(notes: Notes): void {
    this.#past.push(this.notes);
    if (this.#past.length > STEPS) this.#past.shift();
    this.#ahead = [];
    this.#put(notes);
  }

  #put(notes: Notes): void {
    this.#file.setNotes(this.#model.flow, notes);
    this.#tell();
  }

  #tell(): void {
    this.#model.compose(new Map(Object.entries(this.notes)));
    for (const heard of [...this.#heard]) heard();
  }

  /** The inputs have other names in the code. The steps back are of the same inputs. */
  #rename(names: ReadonlyMap<string, string>): void {
    const other = (notes: Notes): Notes => Object.fromEntries(Object.entries(notes).map(([input, list]) => [names.get(input) ?? input, list]));
    this.#past = this.#past.map(other);
    this.#ahead = this.#ahead.map(other);
    if (Object.keys(this.notes).some((input) => names.has(input))) this.#put(other(this.notes));
  }
}
