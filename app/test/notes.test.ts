// The notes that a hand places (KT-36): that they sound at their own frame, and that no key stays down.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Course } from '../src/audio/clock.ts';
import { Clock } from '../src/audio/clock.ts';
import type { Coming, Note } from '../src/audio/notes.ts';
import { NotePlayer, renamed } from '../src/audio/notes.ts';
import { readTable } from '../src/audio/table.ts';
import { louder, onLine, shifted, stretched, together } from '../src/project/note-edit.ts';
import { withKnobs } from '../src/wiring/knobs.ts';
import { FlowWindow } from '../src/window/flow-window.ts';
import type { Tree } from '../src/compiler/protocol.ts';
import { audition, check, example, request, single } from './compiler.ts';
import { NodeAudio } from './node-audio.ts';

const open: NodeAudio[] = [];
after(() => Promise.all(open.map((a) => a.close())));
const audioAt = (rate: number) => {
  const audio = new NodeAudio(rate);
  open.push(audio);
  return audio;
};
const RATES = [44100, 48000, 96000];

/** `+60@24000`: the key 60 goes down at this frame of the sound. */
const words = (events: readonly Coming[]) => events.map(({ frame, value }) => `${value >> 20 === 9 ? '+' : '-'}${(value >> 8) & 127}@${frame}`);

/** What the player says, with `tell` before the blocks that it names. */
function played(notes: readonly Note[], course: Course, frames: number, block: number, rate = 48000, tell: Record<number, (clock: Clock, player: NotePlayer) => void> = {}): string[] {
  const clock = new Clock(rate);
  clock.tell({ playing: true, ...course });
  const player = new NotePlayer();
  player.play(new Map([['n', notes]]));
  const all: Coming[] = [];
  for (let at = 0; at < frames; at += block) {
    tell[at]?.(clock, player);
    clock.advance(block);
    const some: Coming[] = [];
    player.block(clock, some);
    all.push(...some.map((e) => ({ ...e, frame: e.frame + at })));
  }
  return words(all);
}

test('each key goes down and up at the first frame of its time, however the frames are cut', () => {
  const notes: Note[] = [[0, 1, 60, 90], [0.5, 0.5, 64, 90], [1, 1 / 3, 60, 90], [4 / 3, 1 / 3, 62, 90], [2.9, 4, 65, 90]];
  assert.deepEqual(played(notes, { tempo: 120 }, 96000, 128), ['+60@0', '+64@12000', '-60@24000', '-64@24000', '+60@24000', '-60@32000', '+62@32000', '-62@40000', '+65@69600']);
  for (const rate of RATES) {
    for (const tempo of [61.7, 120, 133.33, 174]) {
      for (const loop of [null, [0, 3], [1, 3.75]] as const) {
        const whole = played(notes, { tempo, loop }, 1021 * 128 * 2, 128, rate);
        assert.deepEqual(played(notes, { tempo, loop }, 1021 * 128 * 2, 1021, rate), whole, `${rate} Hz, ${tempo}, ${loop}`);
        // No key is pressed twice, and none is let go that is not down.
        const down = new Set<string>();
        for (const word of whole) {
          const key = word.slice(1, 3);
          assert.equal(word[0] === '+', !down.has(key), word);
          if (word[0] === '+') down.add(key);
          else down.delete(key);
        }
      }
    }
  }
});

test('no key stays down when the song stops, goes elsewhere or goes back', () => {
  const long: Note[] = [[1, 8, 60, 90]];
  const at = (frame: number, tell: (clock: Clock, player: NotePlayer) => void) => played(long, { tempo: 120 }, 128000, 128, 48000, { [frame]: tell });
  assert.deepEqual(at(64000, (c) => c.tell({ playing: false })), ['+60@24000', '-60@64000']);
  assert.deepEqual(at(64000, (c) => c.tell({ beat: 5 })), ['+60@24000', '-60@64000']);
  assert.deepEqual(at(64000, (c) => c.tell({ beat: 0.5 })), ['+60@24000', '-60@64000', '+60@76000']);
  assert.deepEqual(played(long, { tempo: 120, loop: [0, 2] }, 96000, 128), ['+60@24000', '-60@48000', '+60@72000']);
  // Another tempo is not another place.
  assert.deepEqual(at(64000, (c) => c.tell({ tempo: 240 })), ['+60@24000']);
  // The hand takes it away, makes it shorter, or leaves it.
  assert.deepEqual(at(64000, (_, p) => p.play(new Map())), ['+60@24000', '-60@64000']);
  assert.deepEqual(at(64000, (_, p) => p.play(new Map([['n', [[1, 0.5, 60, 90]]]]))), ['+60@24000', '-60@64000']);
  assert.deepEqual(at(64000, (_, p) => p.play(new Map([['n', [[1, 3, 60, 90]]]]))), ['+60@24000', '-60@96000']);
  // The input has another name.
  assert.deepEqual(at(64000, (c, p) => { p.rename(new Map([['n', 'm']])); c.tell({ playing: false }); }), ['+60@24000', '-60@64000']);
});

test('two on one key: the one before ends where the next begins', () => {
  assert.deepEqual(played([[0, 4, 60, 90], [1, 1, 60, 90]], { tempo: 120 }, 72000, 128), ['+60@0', '-60@24000', '+60@24000', '-60@48000']);
});

test('an input that has another name at the same place is the same one', () => {
  assert.deepEqual([...renamed(['a', 'b'], ['a', 'c'])], [['b', 'c']]);
  assert.deepEqual([...renamed(['a', 'b'], ['b', 'a'])], []);
  assert.deepEqual([...renamed(['a'], ['a', 'c'])], []);
});

test('what a hand does to notes', () => {
  const [a, b]: Note[] = [[0, 1, 60, 90], [1, 1, 62, 90]];
  assert.deepEqual(shifted([a!, b!], -3, 100), [[0, 1, 125, 90], [1, 1, 127, 90]]);
  assert.deepEqual(shifted([b!], 0.5, -2), [[1.5, 1, 60, 90]]);
  assert.deepEqual(stretched([a!, b!], -4, 0.25), [[0, 0.25, 60, 90], [1, 0.25, 62, 90]]);
  assert.deepEqual(louder([a!], 100), [[0, 1, 60, 127]]);
  assert.equal(onLine(0.9, 1 / 4, Math.floor), 0.75);
  assert.equal(onLine(0.9, 0), 0.9);
  assert.deepEqual(together([a!, [2, 1, 60, 90]], [[0.5, 4, 60, 80]]), [[0, 0.5, 60, 90], [0.5, 1.5, 60, 80], [2, 1, 60, 90]]);
  assert.deepEqual(together([a!, b!], [[0, 2, 60, 1]]), [[0, 2, 60, 1], b]);
  assert.equal(together([a!, b!], [])[0], a, 'a note that nobody touched is the same one');
});

/** 1 where a key goes down, -1 where it goes up. */
const strikes = single(`use std.midi
use std.dsp.trig

pub flow main(notes: midi.Message at event) -> F32 at sample {
  let down = trig~(midi.is_note_on(notes))
  let up = trig~(!midi.is_note_on(notes))
  if down { 1.0 } else if up { -1.0 } else { 0.0 }
}
`);

test('the flow hears them at the very frame, with those of the keyboard', async () => {
  const module = new WebAssembly.Module(audition(strikes, 'main.main'));
  for (const rate of RATES) {
    const audio = audioAt(rate);
    const voice = await audio.play({ module, table: readTable(module).flows[0]!, values: new Map(), signals: new Map(), score: new Map([['notes', [[0.3, 0.2, 60, 90]]]]) });
    await audio.render(16);
    audio.conduct({ playing: true, tempo: 133.33 });
    const long = 60 * rate / 133.33;
    const [left] = (await audio.render(Math.ceil(long / 128))).get(0)!;
    assert.deepEqual([...left].flatMap((v, i) => (v !== 0 ? [[i, v]] : [])), [[Math.ceil(0.3 * long - 1e-3), 1], [Math.ceil(0.5 * long - 1e-3), -1]], `${rate} Hz`);
    voice.compose(new Map([['notes', [[1.25, 1, 60, 90]]]]));
    voice.send('notes', 0x903c40);
    const [next] = (await audio.render(Math.ceil(long / 128))).get(0)!;
    const from = Math.ceil(long / 128) * 128;
    assert.deepEqual([...next].flatMap((v, i) => (v !== 0 ? [[i, v]] : [])), [[0, 1], [Math.ceil(1.25 * long - 1e-3) - from, 1]], `${rate} Hz`);
  }
});

test('the code changes under notes that are held, and another name of the input is no change', async () => {
  const song = example('song');
  const sound = async (edits: ((files: Tree) => Tree)[]) => {
    let files: Tree = song;
    const audio = audioAt(48000);
    const window = new FlowWindow('song.song', { request: async (q) => request(q) }, audio, async () => {
      const { shapes } = check(files);
      return withKnobs(shapes.find((s) => s.path === 'song.song')!, shapes, files);
    });
    let score = new Map([['lead_notes', [[0, 3, 64, 90], [3.5, 1, 67, 90]] as Note[]]]);
    window.renamed = (names) => window.compose(score = new Map([...score].map(([input, notes]) => [names.get(input) ?? input, notes])));
    window.compose(score);
    await window.play();
    audio.conduct({ playing: true, tempo: 120 });
    const out: number[] = [];
    const hear = async (blocks: number) => out.push(...(await audio.render(blocks)).get(0)![0]);
    await hear(200);
    for (const edit of edits) {
      files = edit(files);
      await window.rebuild();
      await hear(200);
    }
    await hear(600);
    return { out, score };
  };
  const plain = await sound([(f) => f, (f) => f]);
  const other = await sound([(f) => ({ ...f, 'song.onsa': f['song.onsa']!.replaceAll('lead_notes', 'melody') }), (f) => f]);
  assert.deepEqual([...other.score.keys()], ['melody']);
  const n = Math.min(plain.out.length, other.out.length);
  const at = plain.out.findIndex((v, i) => i < n && v !== other.out[i]);
  assert.equal(at, -1);
});

test('notes that take over from the code in the middle of one let its key go in time', () => {
  const clock = new Clock(48000);
  clock.tell({ playing: true, tempo: 120 });
  const player = new NotePlayer();
  const all: Coming[] = [];
  for (let at = 0; at < 48000; at += 128) {
    // The key was struck by the code, at 0.
    if (at === 12800) player.play(new Map([['n', [[0, 1, 60, 90], [1.5, 0.25, 62, 90]]]]), clock);
    clock.advance(128);
    const some: Coming[] = [];
    player.block(clock, some);
    all.push(...some.map((e) => ({ ...e, frame: e.frame + at })));
  }
  assert.deepEqual(words(all), ['-60@24000', '+62@36000', '-62@42000']);
});
