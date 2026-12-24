// What the rest of the app knows of an editor. The kind of editor behind it can change (KD-4).
import type { Completion } from '../compiler/complete.ts';
import type { Look } from '../compiler/look.ts';
import type { Project } from '../project/project.ts';
import type { Turning } from '../window/live.ts';
import type { Step } from '../window/steps.ts';
import type { Speed } from '../wiring/speeds.ts';

export interface Mark {
  from: number;
  to: number;
  message: string;
}

/** `first`: before the others of its line. */
export type Beside = readonly [HTMLElement, line: number | undefined, first?: boolean];

export interface Editor {
  readonly element: HTMLElement;
  /** The place of the cursor. */
  readonly cursor: number;
  /** The file it shows. The text is the project's: the editor writes there and hears what others write. */
  open(path: string): void;
  /** Another text for the open file, as one step that `undo` takes back like what was typed. */
  replace(text: string): void;
  /** False when there is nothing to take back. */
  undo(): boolean;
  redo(): boolean;
  /** Underlines the places of errors in the open file. */
  mark(marks: readonly Mark[]): void;
  /** Colours the edge of these lines, counted from 1, by how often they are computed. */
  colour(lines: ReadonlyMap<number, Speed>): void;
  /** Puts elements after the last letter of a line, counted from 1, where they move none of them. Without a line it goes away. */
  beside(places: readonly Beside[]): void;
  /** The first and the last line that are on the screen, counted from 1. */
  readonly seen: readonly [number, number] | undefined;
  /** Selects the place, brings it into view and takes the keys. */
  reveal(from: number, to: number): void;
  /** Takes the keys, with the cursor where it was. */
  focus(): void;
  /** A list at the cursor to take one from. */
  offer(labels: readonly string[], take: (index: number) => void): void;
  /** The keys of vim, or the usual ones. The first time takes a moment: they are loaded then. */
  setVim(on: boolean): Promise<void>;
  close(): void;
}

/** What an editor asks of the page around it. */
export interface Around {
  complete(path: string, text: string, at: number, asked: boolean): Completion | undefined;
  /** What the name at a place of a file is. */
  look(path: string, at: number): Promise<Look | undefined>;
  /** The number at a place of a file, for a hand to turn. */
  number(path: string, at: number): Promise<Turning | undefined>;
  /** Whether the numbers get their knobs. */
  knobs(): boolean;
  /** Goes to where it is declared. */
  define(path: string, at: number): void;
  /** Goes back to where the last `define` began. */
  back(): void;
  /** For `:w` of vim. */
  save(): void;
  /** For `:q` of vim, and for `:wq`, which saves before. */
  quit(save: boolean): void;
  /** For Ctrl+W of vim. */
  step(step: Step): void;
  /** The text is only to be read. */
  readonly?: boolean;
}

export type MakeEditor = (project: Project, around: Around) => Editor;
