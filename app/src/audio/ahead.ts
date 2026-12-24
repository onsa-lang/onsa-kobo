// What a flow of events will play, before it is heard (KT-40): it goes along the song at once, without a sound. Knows
// nothing of the browser.
import type { Course } from './clock.ts';
import { Clock } from './clock.ts';
import type { Coming, Note } from './notes.ts';
import { NotePlayer, isOff, isOn, keyOf } from './notes.ts';
import { SignalSource } from './signals.ts';
import { SILENCE } from './signals.ts';
import { Version } from './version.ts';
import type { VoiceOptions } from './voice.ts';

export interface Ahead {
  notes: Note[];
  /** Messages that are no notes, like a pedal. */
  others: number;
}

const FRAMES = 128;
/** Blocks from one rest to the next, in which the page can do other things. */
const PIECE = 512;

/** The simplest number between two, `low` left out: the beat that someone meant who came to be at this frame. */
export function simplest(low: number, high: number): number {
  const whole = Math.floor(low) + 1;
  if (whole <= high) return whole;
  const base = whole - 1;
  // One over what is left, which lies the other way around.
  const [n, d] = under(low - base, high - base);
  return d > 5000 ? high : base + n / d;
}

/** The fraction with the least denominator above `low`, and `high` at most, both between 0 and 1. */
function under(low: number, high: number): [number, number] {
  let [a, b, c, d] = [0, 1, 1, 1];
  for (let i = 0; i < 100000; i++) {
    const [n, m] = [a + c, b + d];
    if (n / m <= low) [a, b] = [n, m];
    else if (n / m > high) [c, d] = [n, m];
    else return [n, m];
  }
  return [high, 1e9];
}

/** Rests now and then, so that the caller can. */
export function* lookAhead(options: VoiceOptions, course: Pick<Course, 'tempo' | 'meter'>, beats: number, rate = 48000): Generator<void, Ahead> {
  const clock = new Clock(rate);
  clock.tell({ ...course, playing: true, beat: 0, loop: null });
  const step = clock.tempo / (60 * rate);
  const version = new Version(options, (input) => ({ source: new SignalSource(new Map(options.signals).get(input) ?? SILENCE, rate), buffer: new Float32Array(FRAMES), second: new Float32Array(FRAMES) }), rate, FRAMES);
  const player = new NotePlayer();
  player.play(new Map(options.score));
  const hands = new Map<string, number>();
  const last = Math.ceil(beats / step - 1e-3);
  /** The first frame at or after a beat, as the clock has it. */
  const frameOf = (beat: number) => Math.ceil(beat / step - 1e-3);
  const beatOf = (frame: number) => {
    if (frame <= 0) return 0;
    const near = simplest((frame - 1 + 2e-3) * step, (frame + 5e-4) * step);
    return frameOf(near) === frame ? Number(near.toPrecision(12)) : frame * step;
  };
  const notes: Note[] = [];
  const held = new Map<number, { at: number; velocity: number }>();
  let others = 0;
  const end = (key: number, beat: number) => {
    const note = held.get(key);
    held.delete(key);
    if (note && beat > note.at) notes.push([note.at, Number((beat - note.at).toPrecision(12)), key, note.velocity]);
  };
  const events: Coming[] = [];
  for (let frame = 0, block = 1; frame < last; frame += FRAMES, block++) {
    clock.advance(FRAMES);
    events.length = 0;
    player.block(clock, events);
    let at = frame;
    const alive = version.process(FRAMES, clock, events, hands, (from) => {
      at = frame + from;
      version.runner.readEvents((of, message) => {
        if (at + of >= last) return;
        const beat = beatOf(at + of);
        if (isOn(message)) {
          end(keyOf(message), beat);
          held.set(keyOf(message), { at: beat, velocity: message & 127 });
        } else if (isOff(message)) end(keyOf(message), beat);
        else others++;
      });
    });
    if (!alive) throw new Error('先を計算している間に panic で止まりました');
    if (block % PIECE === 0) yield;
  }
  for (const key of [...held.keys()]) end(key, beats);
  return { notes: notes.sort((a, b) => a[0] - b[0] || a[2] - b[2]), others };
}
