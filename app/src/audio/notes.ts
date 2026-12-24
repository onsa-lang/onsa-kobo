// A note, and what plays the notes that a hand has placed (KT-36): they go to the inputs of a flow as the same words
// of `midi.Message` that a keyboard sends, each at its own frame. Knows nothing of the flows and nothing of the browser.
import type { Clock, Span } from './clock.ts';

/** Where it begins and how long it is, in quarter notes; the key and the velocity as MIDI has them. */
export type Note = readonly [at: number, long: number, key: number, velocity: number];

/** The notes of each input, by its name, each list in the order of the time. */
export type Score = ReadonlyMap<string, readonly Note[]>;

export const noteOn = (key: number, velocity = 100): number => (0x90 << 16) | (key << 8) | velocity;
export const noteOff = (key: number): number => (0x80 << 16) | (key << 8);

export const isOn = (message: number): boolean => message >> 20 === 9 && (message & 127) > 0;
export const isOff = (message: number): boolean => message >> 20 === 8 || (message >> 20 === 9 && (message & 127) === 0);
export const keyOf = (message: number): number => (message >> 8) & 127;

const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
/** `C4` is 60. */
export const nameOf = (key: number): string => `${NAMES[((key % 12) + 12) % 12]}${Math.floor(key / 12) - 1}`;
/** Of the key that is nearest to a frequency. */
export const nameNear = (hertz: number): string => nameOf(Math.round(69 + 12 * Math.log2(hertz / 440)));

/** What comes to an input of events in this block. */
export interface Coming {
  frame: number;
  input: string;
  value: number;
  /** Who plays it: a number below 31. The song itself when it is left out. */
  by?: number;
}

/**
 * Keys that several hold at a time: the song, the keyboard of the page, and each device. A key is let go when the last
 * of them lets it go, and one that is struck while it is down is let go right before that: a flow never hears of a key
 * that goes down twice. It is no count, because a device may do that by itself.
 */
export class KeyHolds {
  /** By the input: for each channel and key, a bit for each who holds it. */
  #held = new Map<string, Map<number, number>>();
  #out: Coming[] = [];

  /** The events are in the order of their frames. */
  sift(events: Coming[], keyed: ReadonlySet<string>): void {
    if (events.length === 0) return;
    const out = this.#out;
    out.length = 0;
    for (const event of events) if (!keyed.has(event.input) || this.#passes(event, out)) out.push(event);
    events.length = 0;
    events.push(...out);
  }

  #passes({ frame, input, value, by = SONG }: Coming, out: Coming[]): boolean {
    const [on, off] = [isOn(value), isOff(value)];
    if (!on && !off) return true;
    let keys = this.#held.get(input);
    if (!keys) this.#held.set(input, keys = new Map());
    const key = (value >> 8) & 0xf7f;
    const now = keys.get(key) ?? 0;
    const next = on ? now | (1 << by) : now & ~(1 << by);
    if (next === 0) keys.delete(key);
    else keys.set(key, next);
    if (on && now !== 0) out.push({ frame, input, value: 0x800000 | (value & 0xf7f00) });
    return on || next === 0;
  }

  rename(names: ReadonlyMap<string, string>): void {
    if (names.size > 0) this.#held = new Map([...this.#held].map(([input, keys]) => [names.get(input) ?? input, keys]));
  }
}
/** Who plays. The devices have the numbers from `DEVICES` on. */
export const [SONG, PAGE, DEVICES] = [0, 1, 2];

interface Held {
  input: string;
  key: number;
  at: number;
  end: number;
}

export class NotePlayer {
  #score: Score = new Map();
  #held: Held[] = [];

  /** Other notes. One that sounds goes on when it is still there, and may have another end now. */
  play(score: Score, clock?: Clock): void {
    // An input that had no notes may have been played by the code until now: what it struck is let go in its time too.
    if (clock?.playing) {
      for (const [input, notes] of score) {
        if (this.#score.has(input)) continue;
        for (const [at, long, key] of notes) if (at < clock.beat && clock.beat < at + long) this.#held.push({ input, key, at, end: at + long });
      }
    }
    this.#score = score;
    for (const held of this.#held) {
      const same = score.get(held.input)?.find(([at, , key]) => at === held.at && key === held.key);
      held.end = same ? same[0] + same[1] : -Infinity;
    }
  }

  /** The inputs have other names, and are the same ones. */
  rename(names: ReadonlyMap<string, string>): void {
    if (names.size === 0) return;
    const name = (input: string) => names.get(input) ?? input;
    this.#score = new Map([...this.#score].map(([input, notes]) => [name(input), notes]));
    for (const held of this.#held) held.input = name(held.input);
  }

  /** The events of the block that the clock has just cut, in their order: a key is let go before it is pressed again. */
  block(clock: Clock, out: Coming[]): void {
    const first = out.length;
    if (!clock.playing) this.#release(0, out);
    else for (let i = 0; i < clock.count; i++) {
      const span = clock.spans[i]!;
      if (span.jump) this.#release(span.from, out);
      for (const [input, notes] of this.#score) this.#strike(clock, span, input, notes, out);
      this.#end(clock, span, out);
    }
    if (out.length - first > 1) out.push(...out.splice(first).sort((a, b) => a.frame - b.frame || (a.value >> 20) - (b.value >> 20)));
  }

  #strike(clock: Clock, span: Span, input: string, notes: readonly Note[], out: Coming[]): void {
    for (let i = firstAfter(notes, clock, span); i < notes.length; i++) {
      const [at, long, key, velocity] = notes[i]!;
      const frame = clock.frameIn(span, at);
      if (frame >= span.frames) return;
      // The one before it on the same key ends here at the latest.
      const before = this.#held.findIndex((h) => h.input === input && h.key === key);
      if (before >= 0) {
        const [{ end }] = this.#held.splice(before, 1) as [Held];
        out.push({ frame: span.from + Math.max(0, Math.min(frame, clock.frameIn(span, end))), input, value: noteOff(key) });
      }
      this.#held.push({ input, key, at, end: at + long });
      out.push({ frame: span.from + frame, input, value: noteOn(key, velocity) });
    }
  }

  #end(clock: Clock, span: Span, out: Coming[]): void {
    for (let i = this.#held.length; i-- > 0;) {
      const { input, key, end } = this.#held[i]!;
      const frame = clock.frameIn(span, end);
      if (frame >= span.frames) continue;
      this.#held.splice(i, 1);
      out.push({ frame: span.from + Math.max(0, frame), input, value: noteOff(key) });
    }
  }

  #release(frame: number, out: Coming[]): void {
    for (const { input, key } of this.#held.splice(0)) out.push({ frame, input, value: noteOff(key) });
  }
}

/** The first note that begins in the span or after it. */
function firstAfter(notes: readonly Note[], clock: Clock, span: Span): number {
  let [low, high] = [0, notes.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (clock.frameIn(span, notes[middle]![0]) < 0) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The inputs of a next version that are those of the one before it under another name: at the same place, with the old name gone and the new one not there before. */
export function renamed(before: readonly string[], after: readonly string[]): Map<string, string> {
  if (before.length !== after.length) return new Map();
  return new Map(before.flatMap((name, i) => (after.includes(name) || before.includes(after[i]!) ? [] : [[name, after[i]!] as const])));
}
