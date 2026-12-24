// What a hand does to notes. A note never changes: each step makes other ones, so that the lists of before are the
// steps back, and a note is the same one as long as nobody touched it.
import type { Note } from '../audio/notes.ts';

/** The shortest note, in quarter notes. It is some samples long at any tempo. */
export const LEAST = 1 / 64;

export const endOf = ([at, long]: Note): number => at + long;

/** On the line of the grid before it, or on the nearest one. A grid of 0 has no lines. */
export const onLine = (beat: number, grid: number, round: (n: number) => number = Math.round): number =>
  grid > 0 ? round(beat / grid + (round === Math.floor ? 1e-6 : 0)) * grid : beat;

/** All of them by as much, so that none leaves the song at its head or the keys at their ends. */
export function shifted(notes: readonly Note[], beats: number, keys: number): Note[] {
  if (notes.length === 0) return [];
  const by = Math.max(beats, -Math.min(...notes.map((n) => n[0])));
  const up = Math.min(127 - Math.max(...notes.map((n) => n[2])), Math.max(-Math.min(...notes.map((n) => n[2])), keys));
  return notes.map(([at, long, key, velocity]) => [Math.max(0, at + by), long, key + up, velocity]);
}

export const stretched = (notes: readonly Note[], beats: number, least = LEAST): Note[] =>
  notes.map(([at, long, key, velocity]) => [at, Math.max(Math.min(long, least), long + beats), key, velocity]);

export const louder = (notes: readonly Note[], by: number): Note[] =>
  notes.map(([at, long, key, velocity]) => [at, long, key, Math.min(127, Math.max(1, Math.round(velocity + by)))]);

/**
 * All of them together. A key sounds once at a time: where two on one key begin together, that of `moved` stays, and
 * a note ends at the latest where the next one on its key begins.
 */
export function together(still: readonly Note[], moved: readonly Note[]): Note[] {
  const near = 1e-6;
  const all: Note[] = [];
  const last = new Map<number, number>();
  const hands = new Set(moved);
  for (const note of [...still, ...hands].sort((a, b) => a[0] - b[0] || Number(hands.has(a)) - Number(hands.has(b)))) {
    const before = last.get(note[2]);
    if (before !== undefined) {
      const [at, long, key, velocity] = all[before]!;
      if (note[0] - at < near) {
        all[before] = note;
        continue;
      }
      if (at + long > note[0] + near) all[before] = [at, note[0] - at, key, velocity];
    }
    last.set(note[2], all.push(note) - 1);
  }
  return all.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
}
