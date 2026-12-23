// What the rest of the app knows of an editor. The kind of editor behind it can change (KD-4).
import type { Project } from '../project/project.ts';

export interface Mark {
  from: number;
  to: number;
  message: string;
}

export interface Editor {
  readonly element: HTMLElement;
  /** The file it shows. The text is the project's: the editor writes there and hears what others write. */
  open(path: string): void;
  /** Underlines the places of errors in the open file. */
  mark(marks: readonly Mark[]): void;
  /** Selects the place, brings it into view and takes the keys. */
  reveal(from: number, to: number): void;
  close(): void;
}

export type MakeEditor = (project: Project) => Editor;
