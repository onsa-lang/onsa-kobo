// The file that keeps where the windows are (KD-11). It is a file of the project like the sources, with the
// same save and the same question when both sides changed, but nothing depends on it: without it the windows
// are placed anew. Its name and its form are provisional (KD-18).
import { LAYOUT } from '../host/paths.ts';
import type { Project } from './project.ts';

export interface Place {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a window shows: a flow by its path `dsp.voice`, or a file by its path `dsp/parts.onsa`. */
export type Target = { flow: string; file?: undefined } | { file: string; flow?: undefined };

export type Placed = Target & Place & { face?: 'code' | 'gui' };

const VERSION = 1;

/** One text for one window: a flow and a file may have the same letters. */
export const keyOf = (t: Target): string => t.flow === undefined ? `file ${t.file}` : `flow ${t.flow}`;

/** From the back to the front, and what this version does not know, which goes back as it was. */
interface Layout {
  windows: Placed[];
  rest: Record<string, unknown>;
}

export function readLayout(text: string): Layout {
  const { version, windows, ...rest } = JSON.parse(text) as Record<string, unknown>;
  if (version !== VERSION) throw new Error(`version が ${String(version)} です。この版が読めるのは ${VERSION} です`);
  if (!Array.isArray(windows)) throw new Error('windows の並びがありません');
  for (const [i, w] of windows.entries()) {
    const placed = [w?.x, w?.y, w?.width, w?.height].every((n) => Number.isFinite(n));
    if (!placed || (typeof w.flow === 'string') === (typeof w.file === 'string')) throw new Error(`windows の ${i + 1} 番目を読めません`);
  }
  return { windows, rest };
}

/** One line for each window, so that a merge of two of these files can work. */
export function writeLayout({ windows, rest }: Layout): string {
  const line = (w: Placed) => Object.entries(w).filter(([, v]) => v !== undefined).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  const lines = windows.map((w) => `\n    { ${line(w).join(', ')} }`);
  const more = Object.entries(rest).map(([k, v]) => `,\n  ${JSON.stringify(k)}: ${JSON.stringify(v, null, 2).replaceAll('\n', '\n  ')}`);
  return `{\n  "version": ${VERSION},\n  "windows": [${lines.join(',')}${lines.length ? '\n  ' : ''}]${more.join('')}\n}\n`;
}

export class LayoutFile {
  /** Why the file cannot be read. While it is so, it is not written either. */
  trouble: string | undefined;
  #project: Project;
  #layout: Layout = { windows: [], rest: {} };
  #seen: string | undefined;

  /** `told` hears of windows that someone else wrote. */
  constructor(project: Project, told: () => void) {
    this.#project = project;
    this.#read();
    project.listen(() => { if (this.#read()) told(); });
  }

  get windows(): readonly Placed[] {
    return this.#layout.windows;
  }

  write(windows: Placed[]): void {
    if (this.trouble !== undefined) return;
    this.#layout = { ...this.#layout, windows };
    this.#seen = writeLayout(this.#layout);
    this.#project.put(LAYOUT, this.#seen, this);
  }

  /** True when there is another text than the last one seen here. */
  #read(): boolean {
    const text = this.#project.file(LAYOUT)?.text;
    if (text === this.#seen) return false;
    this.#seen = text;
    this.trouble = undefined;
    // Gone: the windows stay, and the next change makes the file again.
    if (text === undefined) return true;
    try {
      this.#layout = readLayout(text);
    } catch (e) {
      this.trouble = e instanceof Error ? e.message : String(e);
    }
    return true;
  }
}
