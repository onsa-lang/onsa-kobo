// The file that keeps where the windows and the boxes of the diagrams are (KD-11). It is a file of the project like the sources, with the
// same save and the same question when both sides changed, but nothing depends on it: without it the windows
// are placed anew. Its name, its form and when it is written are in KD-18.
import { LAYOUT } from '../host/paths.ts';
import type { Places } from '../wiring/diagram.ts';
import type { WindowFace } from '../window/flow-window.ts';
import type { Project } from './project.ts';

export interface Place {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a window shows: a flow by its path `dsp.voice`, or a file by its path `dsp/parts.onsa`. */
export type Target = { flow: string; file?: undefined } | { file: string; flow?: undefined };

export type Placed = Target & Place & { face?: WindowFace };

/** Of the grid that the windows fill (KD-21). Widths and heights are shares. */
export interface GridColumn {
  width: number;
  cells: (Target & { height: number })[];
}

const VERSION = 1;

/** One text for one window: a flow and a file may have the same letters. */
export const keyOf = (t: Target): string => t.flow === undefined ? `file ${t.file}` : `flow ${t.flow}`;

export interface Layout {
  /** From the back to the front. */
  windows: Placed[];
  /** The windows stand free, at their places. Else they fill the grid. */
  free?: boolean;
  grid?: GridColumn[];
  /** By the path of the flow, and then by the id of the box. */
  boxes: Record<string, Places>;
  /** What this version does not know, which goes back as it was. */
  rest: Record<string, unknown>;
}

export function readLayout(text: string): Layout {
  const { version, windows, free, grid, diagram, boxes = {}, ...rest } = JSON.parse(text) as Record<string, unknown>;
  if (version !== VERSION) throw new Error(`version が ${String(version)} です。この版が読めるのは ${VERSION} です`);
  if (!Array.isArray(windows)) throw new Error('windows の並びがありません');
  for (const [i, w] of windows.entries()) {
    const placed = [w?.x, w?.y, w?.width, w?.height].every((n) => Number.isFinite(n));
    if (!placed || (typeof w.flow === 'string') === (typeof w.file === 'string')) throw new Error(`windows の ${i + 1} 番目を読めません`);
  }
  if (free !== undefined && typeof free !== 'boolean') throw new Error('free を読めません');
  const share = (n: unknown) => Number.isFinite(n) && (n as number) > 0;
  const named = (c: { flow?: unknown; file?: unknown } | null) => (typeof c?.flow === 'string') !== (typeof c?.file === 'string');
  if (grid !== undefined && !(Array.isArray(grid) && grid.every((c) => share(c?.width) && Array.isArray(c.cells) && c.cells.every((e: GridColumn['cells'][number] | null) => named(e) && share(e?.height))))) throw new Error('grid を読めません');
  // Before the diagram was a face of the window (KD-21).
  if (typeof diagram === 'string') for (const w of windows) if (w.flow === diagram) w.face = 'diagram';
  if (typeof boxes !== 'object' || boxes === null || Array.isArray(boxes)) throw new Error('boxes を読めません');
  for (const [flow, places] of Object.entries(boxes)) {
    for (const [id, p] of Object.entries((places ?? { '': null }) as Record<string, Partial<Place> | null>)) {
      const sized = p?.width === undefined && p?.height === undefined || [p?.width, p?.height].every((n) => Number.isFinite(n));
      if (!sized || ![p?.x, p?.y].every((n) => Number.isFinite(n))) throw new Error(`boxes の ${flow} の ${id} を読めません`);
    }
  }
  return { windows, ...(free && { free }), ...(grid !== undefined && { grid: grid as GridColumn[] }), boxes: boxes as Record<string, Places>, rest };
}

/** One line for each window, column and box, so that a merge of two of these files can work. */
export function writeLayout({ windows, free, grid = [], boxes, rest }: Layout): string {
  const line = (w: object) => Object.entries(w).filter(([, v]) => v !== undefined).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  const lines = windows.map((w) => `\n    { ${line(w).join(', ')} }`);
  const drawn = Object.entries(boxes).filter(([, places]) => Object.keys(places).length > 0).map(([flow, places]) =>
    `\n    ${JSON.stringify(flow)}: {${Object.entries(places).map(([id, p]) => `\n      ${JSON.stringify(id)}: { ${line(p).join(', ')} }`).join(',')}\n    }`);
  const columns = grid.map((c) => `\n    { "width": ${c.width}, "cells": [${c.cells.map((e) => `{ ${line(e).join(', ')} }`).join(', ')}] }`);
  const more = (free ? ',\n  "free": true' : '') + (columns.length ? `,\n  "grid": [${columns.join(',')}\n  ]` : '') + (drawn.length ? `,\n  "boxes": {${drawn.join(',')}\n  }` : '');
  const others = Object.entries(rest).map(([k, v]) => `,\n  ${JSON.stringify(k)}: ${JSON.stringify(v, null, 2).replaceAll('\n', '\n  ')}`);
  return `{\n  "version": ${VERSION},\n  "windows": [${lines.join(',')}${lines.length ? '\n  ' : ''}]${more}${others.join('')}\n}\n`;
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

  get free(): boolean {
    return this.#layout.free ?? false;
  }

  get grid(): readonly GridColumn[] {
    return this.#layout.grid ?? [];
  }

  boxes(flow: string): Places {
    return this.#layout.boxes[flow] ?? {};
  }

  /** The boxes of a flow that is not named in `boxes` stay as they are while there `is` such a flow. */
  write({ boxes, ...now }: Pick<Layout, 'windows' | 'free' | 'grid' | 'boxes'>, is: (flow: string) => boolean): void {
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
