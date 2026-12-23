// The file that keeps where the knobs of the flows stand (KD-6). It is of the playing and not of the program:
// a knob that stands at its `default` is not in it, and without the file every knob does. It is apart from the
// file of the layout, which can be thrown away without a change of the sound.
import { KNOBS } from '../host/paths.ts';
import type { Project } from './project.ts';

/** By the id of the knob. */
export type Values = Readonly<Record<string, number>>;

const VERSION = 1;

export function readKnobFile(text: string): { flows: Record<string, Values>; rest: Record<string, unknown> } {
  const { version, flows, ...rest } = JSON.parse(text) as Record<string, unknown>;
  if (version !== VERSION) throw new Error(`version が ${String(version)} です。この版が読めるのは ${VERSION} です`);
  const table = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!table(flows)) throw new Error('flows の表がありません');
  for (const [flow, values] of Object.entries(flows as object)) {
    if (!table(values) || !Object.values(values as object).every((v) => Number.isFinite(v))) throw new Error(`flows の ${flow} を読めません`);
  }
  return { flows: flows as Record<string, Values>, rest };
}

/** One line for each knob, so that a merge of two of these files can work. */
export function writeKnobFile(flows: Readonly<Record<string, Values>>, rest: Record<string, unknown>): string {
  const some = Object.entries(flows).filter(([, values]) => Object.keys(values).length > 0).sort(([a], [b]) => (a < b ? -1 : 1));
  const { version: _, flows: __, ...more } = rest;
  return `${JSON.stringify({ version: VERSION, flows: Object.fromEntries(some), ...more }, null, 2)}\n`;
}

export class KnobFile {
  /** Why the file cannot be read. While it is so, it is not written either. */
  trouble: string | undefined;
  #project: Project;
  #flows: Record<string, Values> = {};
  #rest: Record<string, unknown> = {};
  #seen: string | undefined;

  /** `told` hears of values that someone else wrote. */
  constructor(project: Project, told: () => void) {
    this.#project = project;
    this.#read();
    project.listen(() => { if (this.#read()) told(); });
  }

  of(flow: string): Values {
    return this.#flows[flow] ?? {};
  }

  /** The other flows stay as they are while there `is` such a flow. */
  write(flow: string, values: Values, is: (flow: string) => boolean): void {
    if (this.trouble !== undefined) return;
    this.#flows = { ...Object.fromEntries(Object.entries(this.#flows).filter(([f]) => is(f))), [flow]: values };
    this.#put();
  }

  /** The file of the flows has another name. */
  move(moved: (flow: string) => string): void {
    if (this.trouble !== undefined || Object.keys(this.#flows).length === 0) return;
    this.#flows = Object.fromEntries(Object.entries(this.#flows).map(([flow, values]) => [moved(flow), values]));
    this.#put();
  }

  #put(): void {
    const empty = Object.values(this.#flows).every((v) => Object.keys(v).length === 0) && Object.keys(this.#rest).length === 0;
    // No file is made to say nothing.
    const text = empty && !this.#project.file(KNOBS)?.stamp ? '' : writeKnobFile(this.#flows, this.#rest);
    if (text === '' && !this.#project.file(KNOBS)) return;
    this.#seen = text;
    this.#project.put(KNOBS, text, this);
  }

  /** True when there is another text than the last one seen here. */
  #read(): boolean {
    const text = this.#project.file(KNOBS)?.text;
    if (text === this.#seen) return false;
    this.#seen = text;
    this.trouble = undefined;
    try {
      ({ flows: this.#flows, rest: this.#rest } = text ? readKnobFile(text) : { flows: {}, rest: {} });
    } catch (e) {
      this.trouble = e instanceof Error ? e.message : String(e);
    }
    return true;
  }
}
