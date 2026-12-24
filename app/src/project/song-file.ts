// The file of the song (KD-6): what is played over time and is no code. The time is one for the whole project
// (KD-27), so its tempo, its bars and its loop are at the top. The notes and the lines of the knobs are of the flow
// that hears them. Without the file the flows are the same, and only what was played is gone.
import type { Point } from '../audio/lines.ts';
import type { Note } from '../audio/notes.ts';
import { SONG } from '../host/paths.ts';
import type { Project } from './project.ts';

/** Where the song goes back to, in quarter notes from its head. */
export interface Loop {
  from: number;
  to: number;
  on: boolean;
}

export interface Timing {
  tempo: number;
  /** `[3, 4]`: three quarters. */
  meter: readonly [number, number];
  loop: Loop;
}

export const REST: Timing = { tempo: 120, meter: [4, 4], loop: { from: 0, to: 16, on: false } };
export const TEMPO = { min: 20, max: 400 };
export const UNITS = [1, 2, 4, 8, 16] as const;

/** By the name of the input. */
export type Notes = Readonly<Record<string, readonly Note[]>>;
/** By the id of the knob. */
export type Curves = Readonly<Record<string, readonly Point[]>>;

/** What a hand has placed for one flow. */
export interface Part {
  notes: Notes;
  points: Curves;
  /** What this version does not know, which goes back as it was. */
  rest?: Record<string, unknown>;
}

const VERSION = 1;

const isTable = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const isNote = (n: unknown): n is Note => {
  if (!Array.isArray(n) || n.length !== 4 || !n.every(Number.isFinite)) return false;
  const [at, long, key, velocity] = n as unknown as Note;
  return at >= 0 && long > 0 && Number.isInteger(key) && key >= 0 && key <= 127 && Number.isInteger(velocity) && velocity >= 1 && velocity <= 127;
};

const isPoint = (p: unknown): p is Point => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && p[0] >= 0;

/** In the order of the time, and of the keys at the same time. */
export const inOrder = (notes: readonly Note[]): Note[] => [...notes].sort((a, b) => a[0] - b[0] || a[2] - b[2]);

function readPart(flow: string, part: unknown): Part {
  if (!isTable(part)) throw new Error(`flows の ${flow} を読めません`);
  const { notes = {}, points = {}, ...rest } = part;
  if (!isTable(notes)) throw new Error(`${flow} の notes を読めません`);
  if (!isTable(points)) throw new Error(`${flow} の points を読めません`);
  return {
    notes: Object.fromEntries(Object.entries(notes).map(([input, list]) => {
      const bad = Array.isArray(list) ? list.findIndex((n) => !isNote(n)) : 0;
      if (bad >= 0) throw new Error(`${flow} の ${input} の ${bad + 1} 番目のノートを読めません。[拍, 長さ, 鍵, 強さ] の形です`);
      return [input, inOrder(list as Note[])];
    })),
    points: Object.fromEntries(Object.entries(points).map(([knob, list]) => {
      const bad = Array.isArray(list) ? list.findIndex((p) => !isPoint(p)) : 0;
      if (bad >= 0) throw new Error(`${flow} の ${knob} の ${bad + 1} 番目の点を読めません。[拍, 値] の形です`);
      return [knob, [...list as Point[]].sort((a, b) => a[0] - b[0])];
    })),
    ...(Object.keys(rest).length > 0 && { rest }),
  };
}

export function readSongFile(text: string): { timing: Timing; flows: Record<string, Part>; rest: Record<string, unknown> } {
  const all = JSON.parse(text) as Record<string, unknown>;
  const { version, tempo = [[0, REST.tempo]], meter = [[0, ...REST.meter]], loop = REST.loop, flows = {}, ...rest } = all;
  if (version !== VERSION) throw new Error(`version が ${String(version)} です。この版が読めるのは ${VERSION} です`);
  /** A list of changes, each with its place first. There is only the one at the head yet, and the others are kept. */
  const head = (what: string, list: unknown, good: (values: number[]) => boolean): number[] => {
    const first = Array.isArray(list) ? list[0] as unknown : undefined;
    if (!Array.isArray(first) || first[0] !== 0 || !first.every(Number.isFinite) || !good(first.slice(1) as number[])) throw new Error(`${what} を読めません`);
    return first.slice(1) as number[];
  };
  const [bpm] = head('tempo', tempo, ([v]) => v! >= TEMPO.min && v! <= TEMPO.max);
  const [count, unit] = head('meter', meter, ([a, b]) => Number.isInteger(a) && a! >= 1 && a! <= 32 && UNITS.some((u) => u === b));
  const { from, to, on } = loop as Loop;
  if (!(from >= 0 && to > from && to < Infinity) || typeof on !== 'boolean') throw new Error('loop を読めません');
  if (!isTable(flows)) throw new Error('flows を読めません');
  const later = (list: unknown) => (list as unknown[]).slice(1);
  return {
    timing: { tempo: bpm!, meter: [count!, unit!], loop: { from, to, on } },
    flows: Object.fromEntries(Object.entries(flows).map(([flow, part]) => [flow, readPart(flow, part)])),
    rest: { ...(later(tempo).length > 0 && { tempo: later(tempo) }), ...(later(meter).length > 0 && { meter: later(meter) }), ...rest },
  };
}

const empty = ({ notes, points, rest }: Part): boolean => rest === undefined && [...Object.values(notes), ...Object.values(points)].every((n) => n.length === 0);

/** One line for each note and each point, so that a merge of two of these files can work. */
function writePart({ notes, points, rest = {} }: Part): string {
  const table = (name: string, lists: Readonly<Record<string, readonly (readonly number[])[]>>): string[] => {
    const all = Object.entries(lists).filter(([, list]) => list.length > 0).sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, list]) => `\n        ${JSON.stringify(key)}: [${list.map((n) => `\n          [${n.join(', ')}]`).join(',')}\n        ]`);
    return all.length > 0 ? [`"${name}": {${all.join(',')}\n      }`] : [];
  };
  const parts = [
    ...table('notes', Object.fromEntries(Object.entries(notes).map(([input, list]) => [input, inOrder(list)]))),
    ...table('points', points),
    ...Object.entries(rest).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`),
  ];
  return `{\n      ${parts.join(',\n      ')}\n    }`;
}

/** What stands as it does without a file is not in it. */
export function writeSongFile({ tempo, meter, loop }: Timing, flows: Readonly<Record<string, Part>>, { tempo: tempos = [], meter: meters = [], ...rest }: Record<string, unknown>): string {
  const parts = Object.entries(flows).filter(([, part]) => !empty(part)).sort(([a], [b]) => (a < b ? -1 : 1));
  const lines = [
    ...(tempo !== REST.tempo || (tempos as []).length > 0 ? [['tempo', [[0, tempo], ...tempos as []]]] : []),
    ...(meter.join() !== REST.meter.join() || (meters as []).length > 0 ? [['meter', [[0, ...meter], ...meters as []]]] : []),
    ...(JSON.stringify(loop) !== JSON.stringify(REST.loop) ? [['loop', loop]] : []),
    ...Object.entries(rest),
  ] as [string, unknown][];
  return `{\n${[
    ...[['version', VERSION], ...lines].map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`),
    ...(parts.length > 0 ? [`  "flows": {\n${parts.map(([flow, part]) => `    ${JSON.stringify(flow)}: ${writePart(part)}`).join(',\n')}\n  }`] : []),
  ].join(',\n')}\n}\n`;
}

export class SongFile {
  /** Why the file cannot be read. While it is so, it is not written either. */
  trouble: string | undefined;
  timing: Timing = REST;
  #flows: Record<string, Part> = {};
  #project: Project;
  #rest: Record<string, unknown> = {};
  #seen: string | undefined;
  #heard = new Set<() => void>();

  constructor(project: Project) {
    this.#project = project;
    this.#read();
    project.listen(() => { if (this.#read()) for (const heard of [...this.#heard]) heard(); });
  }

  /** Hears of what someone else wrote. */
  listen(heard: () => void): void {
    this.#heard.add(heard);
  }

  notes(flow: string): Notes {
    return this.#flows[flow]?.notes ?? {};
  }

  points(flow: string): Curves {
    return this.#flows[flow]?.points ?? {};
  }

  setTiming(timing: Timing): void {
    this.timing = timing;
    this.#put();
  }

  set(flow: string, notes: Notes, points: Curves): void {
    this.#flows = { ...this.#flows, [flow]: { ...this.#flows[flow], notes, points } };
    this.#put();
  }

  /** What the file would be with other notes, to be written together with the code (joint.ts). */
  textWith(flow: string, notes: Notes): string {
    return writeSongFile(this.timing, { ...this.#flows, [flow]: { ...this.#flows[flow], notes, points: this.points(flow) } }, this.#rest);
  }

  /** The file of the flows has another name. */
  move(moved: (flow: string) => string): void {
    if (Object.keys(this.#flows).length === 0) return;
    this.#flows = Object.fromEntries(Object.entries(this.#flows).map(([flow, part]) => [moved(flow), part]));
    this.#put();
  }

  #put(): void {
    if (this.trouble !== undefined) return;
    const text = writeSongFile(this.timing, this.#flows, this.#rest);
    // No file is made to say nothing.
    const some = text !== writeSongFile(REST, {}, {}) || !!this.#project.file(SONG)?.stamp;
    if (!some && !this.#project.file(SONG)) return;
    this.#seen = some ? text : '';
    this.#project.put(SONG, this.#seen, this);
  }

  /** True when there is another text than the last one seen here. */
  #read(): boolean {
    const text = this.#project.file(SONG)?.text;
    if (text === this.#seen) return false;
    this.#seen = text;
    this.trouble = undefined;
    try {
      ({ timing: this.timing, flows: this.#flows, rest: this.#rest } = text ? readSongFile(text) : { timing: REST, flows: {}, rest: {} });
    } catch (e) {
      this.trouble = e instanceof Error ? e.message : String(e);
    }
    return true;
  }
}
