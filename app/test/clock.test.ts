import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Course } from '../src/audio/clock.ts';
import { Clock } from '../src/audio/clock.ts';

/** The beat of each frame, as a flow would count it: the one that a span is given, and evenly on from it. */
function beats(course: Course, rate: number, frames: number, blocks: () => number): { beats: number[]; bars: number[] } {
  const clock = new Clock(rate);
  clock.tell({ playing: true, ...course });
  const out = { beats: [] as number[], bars: [] as number[] };
  while (out.beats.length < frames) {
    const block = Math.min(blocks(), frames - out.beats.length);
    clock.advance(block);
    let at = 0;
    for (const { from, frames: long, beat, bar } of clock.spans.slice(0, clock.count)) {
      assert.equal(from, at);
      assert.ok(long > 0);
      for (let i = 0; i < long; i++) {
        out.beats.push(beat + i * clock.tempo / (60 * rate));
        out.bars.push(bar);
      }
      at += long;
    }
    assert.equal(at, block);
  }
  return out;
}

test('stands still until it is told to go, and then goes from where it is', () => {
  const clock = new Clock(48000);
  clock.advance(128);
  assert.deepEqual([clock.count, { ...clock.spans[0]! }, clock.beat], [1, { from: 0, frames: 128, beat: 0, bar: 0, jump: false, head: 0, run: 0 }, 0]);
  clock.tell({ playing: true, tempo: 60 });
  clock.advance(48000);
  assert.equal(clock.beat, 1);
  clock.tell({ tempo: 120 });
  clock.advance(48000);
  assert.equal(clock.beat, 3);
  clock.tell({ playing: false });
  clock.advance(48000);
  clock.tell({ beat: 9.5, meter: [3, 4] });
  clock.advance(1);
  assert.deepEqual([clock.beat, clock.spans[0]!.bar, clock.told], [9.5, 9, 4]);
});

test('is at the same place at each frame, however the frames are cut into blocks', () => {
  let seed = 7;
  const chance = () => 1 + (seed = (seed * 48271) % 2147483647) % 300;
  for (const rate of [44100, 48000, 96000]) {
    for (const tempo of [61.7, 90, 120, 133.33, 174]) {
      for (const loop of [null, [0, 4], [1, 3.75], [0.5, 0.8]] as const) {
        const course = { tempo, loop, meter: [3, 8] } as const;
        const whole = beats(course, rate, rate * 3, () => 128);
        for (const cut of [() => 1021, () => 37, chance]) {
          const other = beats(course, rate, rate * 3, cut);
          for (let i = 0; i < whole.beats.length; i++) {
            if (Math.abs(whole.beats[i]! - other.beats[i]!) > 1e-9 || whole.bars[i] !== other.bars[i]) assert.fail(`${rate} Hz, ${tempo}, ${loop}: frame ${i} is at ${whole.beats[i]} and ${other.beats[i]}`);
          }
        }
        if (!loop) continue;
        const [first, last] = loop;
        assert.ok(whole.beats.every((b) => b < last), 'never at the end of the loop');
        // On the whole it neither gains nor loses time.
        const turns = whole.beats.filter((b, i) => i > 0 && b < whole.beats[i - 1]!).length;
        const gone = whole.beats.at(-1)! + turns * (last - first);
        assert.ok(Math.abs(gone - (rate * 3 - 1) * tempo / (60 * rate)) < 0.01 * turns * tempo / (60 * rate) + 1e-9);
      }
    }
  }
});

test('a place behind the loop, and a loop of no length, do not go back', () => {
  for (const course of [{ beat: 4, loop: [0, 4] }, { beat: 9, loop: [0, 4] }, { loop: [2, 2] }] as const) {
    const all = beats({ tempo: 120, ...course }, 48000, 200000, () => 128).beats;
    assert.ok(all.every((b, i) => i === 0 || b > all[i - 1]!));
  }
});

test('a tempo that changes at the end of the loop does not lose the loop', () => {
  const clock = new Clock(48000);
  clock.tell({ playing: true, tempo: 60, loop: [0, 1] });
  clock.advance(48000);
  clock.tell({ tempo: 90 });
  assert.equal(clock.beat, 0);
});
