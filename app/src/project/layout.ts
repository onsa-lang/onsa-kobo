// The file that keeps where the windows and the boxes of the diagrams are (KD-11). It is a file of the project like the sources, with the
// same save and the same question when both sides changed, but nothing depends on it: without it the windows
// are placed anew. Its name and its form are provisional (KD-18).
import { LAYOUT } from '../host/paths.ts';
import type { Places } from '../wiring/diagram.ts';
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

export interface Layout {
  /** From the back to the front. */
  windows: Placed[];
  /** The path of the flow whose diagram is on the surface. */
  diagram?: string;
  /** By the path of the flow, and then by the id of the box. */
  boxes: Record<string, Places>;
  /** What this version does not know, which goes back as it was. */
  rest: Record<string, unknown>;
}

export function readLayout(text: string): Layout {
  const { version, windows, diagram, boxes = {}, ...rest } = JSON.parse(text) as Record<string, unknown>;
  if (version !== VERSION) throw new Error(`version が ${String(version)} です。この版が読めるのは ${VERSION} です`);
  if (!Array.isArray(windows)) throw new Error('windows の並びがありません');
  for (const [i, w] of windows.entries()) {
    const placed = [w?.x, w?.y, w?.width, w?.height].every((n) => Number.isFinite(n));
    if (!placed || (typeof w.flow === 'string') === (typeof w.file === 'string')) throw new Error(`windows の ${i + 1} 番目を読めません`);
  }
  if (diagram !== undefined && typeof diagram !== 'string') throw new Error('diagram を読めません');
  if (typeof boxes !== 'object' || boxes === null || Array.isArray(boxes)) throw new Error('boxes を読めません');
  for (const [flow, places] of Object.entries(boxes)) {
    for (const [id, p] of Object.entries((places ?? { '': null }) as Record<string, Partial<Place> | null>)) {
      const sized = p?.width === undefined && p?.height === undefined || [p?.width, p?.height].every((n) => Number.isFinite(n));
      if (!sized || ![p?.x, p?.y].every((n) => Number.isFinite(n))) throw new Error(`boxes の ${flow} の ${id} を読めません`);
    }
  }
  return { windows, ...(diagram === undefined ? {} : { diagram }), boxes: boxes as Record<string, Places>, rest };
}

/** One line for each window and each box, so that a merge of two of these files can work. */
export function writeLayout({ windows, diagram, boxes, rest }: Layout): string {
  const line = (w: object) => Object.entries(w).filter(([, v]) => v !== undefined).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  const lines = windows.map((w) => `\n    { ${line(w).join(', ')} }`);
  const drawn = Object.entries(boxes).filter(([, places]) => Object.keys(places).length > 0).map(([flow, places]) =>
    `\n    ${JSON.stringify(flow)}: {${Object.entries(places).map(([id, p]) => `\n      ${JSON.stringify(id)}: { ${line(p).join(', ')} }`).join(',')}\n    }`);
  const diagrams = (diagram === undefined ? '' : `,\n  "diagram": ${JSON.stringify(diagram)}`) + (drawn.length ? `,\n  "boxes": {${drawn.join(',')}\n  }` : '');
  const more = Object.entries(rest).map(([k, v]) => `,\n  ${JSON.stringify(k)}: ${JSON.stringify(v, null, 2).replaceAll('\n', '\n  ')}`);
  return `{\n  "version": ${VERSION},\n  "windows": [${lines.join(',')}${lines.length ? '\n  ' : ''}]${diagrams}${more.join('')}\n}\n`;
}

export class LayoutFile {
  /** Why the file cannot be read. While it is so, it is not written either. */
  trouble: string | undefined;
  #project: Project;
  #layout: Layout = { windows: [], boxes: {}, rest: {} };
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

  get diagram(): string | undefined {
    return this.#layout.diagram;
  }

  boxes(flow: string): Places {
    return this.#layout.boxes[flow] ?? {};
  }

  /** The boxes of a flow that is not named in `boxes` stay as they are while there `is` such a flow. */
  write({ boxes, ...now }: Pick<Layout, 'windows' | 'diagram' | 'boxes'>, is: (flow: string) => boolean): void {
    if (this.trouble !== undefined) return;
    const kept = Object.entries(this.#layout.boxes).filter(([flow]) => is(flow));
    this.#layout = { ...now, boxes: { ...Object.fromEntries(kept), ...boxes }, rest: this.#layout.rest };
    this.#seen = writeLayout(this.#layout);
    this.#project.put(LAYOUT, this.#seen, this);
  }

  /** Before the `write` that comes with it. */
  moveBoxes(from: string, to: string): void {
    const { [from]: places, ...others } = this.#layout.boxes;
    if (places) this.#layout = { ...this.#layout, boxes: { ...others, [to]: places } };
  }

  get drawn(): string[] {
    return Object.keys(this.#layout.boxes);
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
