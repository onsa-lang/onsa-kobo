// The file of the song (KD-6): what is played over time and is no code. The time is one for the whole project
// (KD-27), so its tempo, its bars and its loop are at the top. Without the file the flows are the same, and only
// what was played is gone.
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

const VERSION = 1;

export function readSongFile(text: string): { timing: Timing; rest: Record<string, unknown> } {
  const all = JSON.parse(text) as Record<string, unknown>;
  const { version, tempo = [[0, REST.tempo]], meter = [[0, ...REST.meter]], loop = REST.loop, ...rest } = all;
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
  const later = (list: unknown) => (list as unknown[]).slice(1);
  return {
    timing: { tempo: bpm!, meter: [count!, unit!], loop: { from, to, on } },
    rest: { ...(later(tempo).length > 0 && { tempo: later(tempo) }), ...(later(meter).length > 0 && { meter: later(meter) }), ...rest },
  };
}

/** What stands as it does without a file is not in it. */
export function writeSongFile({ tempo, meter, loop }: Timing, { tempo: tempos = [], meter: meters = [], ...rest }: Record<string, unknown>): string {
  const lines = [
    ...(tempo !== REST.tempo || (tempos as []).length > 0 ? [['tempo', [[0, tempo], ...tempos as []]]] : []),
    ...(meter.join() !== REST.meter.join() || (meters as []).length > 0 ? [['meter', [[0, ...meter], ...meters as []]]] : []),
    ...(JSON.stringify(loop) !== JSON.stringify(REST.loop) ? [['loop', loop]] : []),
    ...Object.entries(rest),
  ] as [string, unknown][];
  return `{\n${[['version', VERSION], ...lines].map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(',\n')}\n}\n`;
}

export class SongFile {
  /** Why the file cannot be read. While it is so, it is not written either. */
  trouble: string | undefined;
  timing: Timing = REST;
  #project: Project;
  #rest: Record<string, unknown> = {};
  #seen: string | undefined;

  /** `told` hears of what someone else wrote. */
  constructor(project: Project, told: () => void) {
    this.#project = project;
    this.#read();
    project.listen(() => { if (this.#read()) told(); });
  }

  write(timing: Timing): void {
    this.timing = timing;
    if (this.trouble !== undefined) return;
    const text = writeSongFile(timing, this.#rest);
    // No file is made to say nothing.
    const some = text !== writeSongFile(REST, {}) || !!this.#project.file(SONG)?.stamp;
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
      ({ timing: this.timing, rest: this.#rest } = text ? readSongFile(text) : { timing: REST, rest: {} });
    } catch (e) {
      this.trouble = e instanceof Error ? e.message : String(e);
    }
    return true;
  }
}
