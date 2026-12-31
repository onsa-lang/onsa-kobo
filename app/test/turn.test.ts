// Notes that the code plays become notes of a hand, and the other way around (KT-40): the sound is the same to the bit.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { lookAhead, simplest } from '../src/audio/ahead.ts';
import type { Course } from '../src/audio/clock.ts';
import type { Note } from '../src/audio/notes.ts';
import { readTable } from '../src/audio/table.ts';
import type { Tree } from '../src/compiler/protocol.ts';
import { aheadOf, clipText, ruleBoxes, toCode, toInput } from '../src/wiring/turn.ts';
import { Checker } from '../src/compiler/checker.ts';
import { audition, check, example, request, single } from './compiler.ts';
import { SONG } from '../src/host/paths.ts';
import { MemoryFolder } from '../src/project/memory.ts';
import { readSongFile } from '../src/project/song-file.ts';
import { NodeAudio } from './node-audio.ts';
import { openPage } from './page.ts';

const open: NodeAudio[] = [];
after(() => Promise.all(open.map((a) => a.close())));

const shapeOf = (files: Tree, flow = 'song.song') => {
  const { shapes, diagnostics } = check(files);
  assert.deepEqual(diagnostics, []);
  return { shapes, shape: shapes.find((s) => s.path === flow)! };
};
function ahead(files: Tree, box: string, beats: number, tempo = 120, score: [string, readonly Note[]][] = [], flow = 'song.song') {
  const made = aheadOf(shapeOf(files, flow).shape, files, box);
  const module = new WebAssembly.Module(audition(made.files, made.flow));
  const steps = lookAhead({ module, table: readTable(module).flows[0]!, values: [], signals: [], score, lines: [], hands: [] }, { tempo, meter: [4, 4] }, beats);
  for (;;) {
    const { done, value } = steps.next();
    if (done) return value;
  }
}

/** The song as it is heard, with these notes. `courses`: what is told to the clock, by the block. */
async function heard(files: Tree, score: ReadonlyMap<string, readonly Note[]>, courses: Record<number, Course>, blocks: number, rate = 48000): Promise<Float32Array> {
  const audio = new NodeAudio(rate);
  open.push(audio);
  audio.goesOn = false;
  const module = new WebAssembly.Module(audition(files, 'song.song'));
  await audio.start();
  audio.conduct({ playing: false, beat: 0 });
  await audio.play({ module, table: readTable(module).flows[0]!, values: new Map(), signals: new Map(), score });
  const out = new Float32Array(128 * blocks);
  const cuts = [...Object.keys(courses).map(Number), blocks];
  let at = 0;
  for (const cut of cuts) {
    if (cut > at) out.set((await audio.render(cut - at)).get(0)![0], 128 * at);
    at = cut;
    if (courses[cut]) audio.conduct(courses[cut]);
  }
  return out;
}
const COURSES: Record<number, Course>[] = [
  { 8: { playing: true, tempo: 120, loop: [0, 8] } },
  { 8: { playing: true, tempo: 97.3, loop: [0.5, 5.5] }, 1500: { playing: false }, 1600: { playing: true }, 1900: { beat: 3 }, 2300: { tempo: 174 } },
];

test('the simplest beat of a frame is the one that was meant', () => {
  assert.equal(simplest(0.14999, 0.15001), 0.15);
  assert.equal(simplest(1.33332, 1.33334), 4 / 3);
  assert.equal(simplest(2.99999, 3), 3);
  assert.equal(simplest(3, 3.00002) > 3, true);
});

test('what a rule will play is known before it plays, and the notes sound as the rule did, to the bit', async () => {
  const files = example('song');
  const { shape, shapes } = shapeOf(files);
  assert.deepEqual(ruleBoxes(shape), ['line']);
  const { notes, others } = ahead(files, 'line', 8);
  assert.equal(others, 0);
  assert.deepEqual(notes.slice(0, 3), [[0, 0.15, 45, 112], [0.75, 0.15, 45, 84], [1.25, 0.15, 57, 84]]);
  // What the notes are does not hang on the tempo.
  assert.deepEqual(ahead(files, 'line', 8, 97.3).notes, notes);
  const next = { ...files, 'song.onsa': toInput(shape, files, 'line', shapes) };
  shapeOf(next);
  assert.ok(!next['song.onsa'].includes('bass_line'));
  assert.match(next['song.onsa'], / {2}lead_cutoff: F32 at param,\n {2}line: midi\.Message at event,\n\) -> Stereo/);
  for (const course of COURSES) {
    const [a, b] = [await heard(files, new Map(), course, 3000), await heard(next, new Map([['line', notes]]), course, 3000)];
    assert.ok(a.some((v) => v !== 0));
    assert.equal(a.findIndex((v, i) => v !== b[i]), -1);
  }
});

test('the notes of a hand sound the same as code, to the bit, also when they are chords and the song goes elsewhere', async () => {
  const files = example('song');
  const { shape, shapes } = shapeOf(files);
  const tune: Note[] = [[0, 1.5, 76, 96], [1.5, 0.5, 74, 96], [2, 1 / 3, 74, 60], [7 / 3, 1, 72, 90], [4, 4, 69, 100]];
  const made = toCode(shape, files, 'lead_notes', tune, shapes);
  assert.equal(made.file, 'lead_notes_clip.onsa');
  const next: Tree = { ...files, 'song.onsa': made.text, [made.file]: made.clip };
  shapeOf(next);
  assert.match(made.text, /let now = transport\.playhead~\(t, beat, tempo\)\n {2}let lead_notes = lead_notes_clip~\(now\.beat, now\.playing\)\n/);
  assert.ok(!made.text.includes('midi'));
  assert.equal(request({ cmd: 'fmt', files: next, path: made.file }).text, made.clip, 'it is laid out as onsa fmt does');
  assert.equal(request({ cmd: 'fmt', files: next, path: 'song.onsa' }).text, made.text);
  for (const rate of [44100, 48000, 96000]) {
    for (const course of COURSES) {
      const [a, b] = [await heard(files, new Map([['lead_notes', tune]]), course, 2600, rate), await heard(next, new Map(), course, 2600, rate)];
      assert.equal(a.findIndex((v, i) => v !== b[i]), -1, `${rate}`);
    }
  }
});

test('chords come back from the code as they were', () => {
  const chords: Note[] = [[0, 1, 60, 90], [0, 1, 64, 80], [0, 2, 67, 70], [1, 1, 60, 60], [1, 0.5, 65, 50], [3, 1, 60, 40]];
  const files: Tree = { ...example('song'), 'c.onsa': clipText('c', 'n', chords), 'd.onsa': `use c.c
use std.midi
use std.transport
use synth.lead

pub flow d(t: transport.Event at event, @host(beat) beat: F64 at param, @host(tempo) tempo: F64 at param) -> F32 at sample {
  let now = transport.playhead~(t, beat, tempo)
  let line = c~(now.beat, now.playing)
  lead~(line, 900.0)
}
` };
  assert.deepEqual(ahead(files, 'line', 8, 120, [], 'd.d').notes, chords);
});

test('in the face: a rule is seen before it plays, becomes notes in one step, and notes become code', async () => {
  const page = await openPage();
  open.push(page.audio);
  await page.app.open(new MemoryFolder('p', example('song')));
  await page.click('.window.front [role=tab]', '並び');
  const picture = () => page.find('.lane.of-rule').querySelectorAll('rect').length;
  await page.until(() => page.root.querySelector('.lane.of-rule') !== null && picture() > 10);
  const before = page.app.source('song.onsa');
  page.find('.lane.of-rule').click();
  assert.ok(page.find('.sheet').classList.contains('known'));
  const seen = page.root.querySelectorAll('.placed').length;
  assert.ok(seen > 20);
  assert.equal((page.find('input[aria-label="写す小節の数"]') as HTMLInputElement).value, '4');
  const notes = () => readSongFile(page.app.source(SONG) || '{"version":1}').flows['song.song']?.notes ?? {};
  await page.click('.roll-tools button', 'ノートに写す');
  await page.until(() => notes().line !== undefined);
  assert.equal(notes().line!.length, 28);
  assert.match(page.app.source('song.onsa')!, /line: midi\.Message at event/);
  await page.until(() => !page.find('.sheet').classList.contains('known') && page.find('.lane[aria-pressed=true]').textContent!.includes('line'));
  const press = (more: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true, ...more });
    Object.defineProperty(e, 'target', { value: page.find('.field') });
    page.app.key(e);
  };
  press();
  assert.equal(page.app.source('song.onsa'), before, 'one step back');
  assert.equal(notes().line, undefined);
  press({ shiftKey: true });
  assert.equal(notes().line!.length, 28);
  await page.until(() => [...page.root.querySelectorAll('.lane .name')].some((n) => n.textContent === 'line') && page.root.querySelector('.lane.of-rule') === null);
  page.find('.lane .name', 'line').click();
  await page.click('.roll-tools button', 'コードにする');
  await page.until(() => page.app.source('line_clip.onsa') !== undefined);
  await page.until(() => page.root.querySelector('.lane.of-rule') !== null && picture() === 28);
  assert.equal(notes().line, undefined);
  assert.match(page.app.source('song.onsa')!, /let line = line_clip~\(now\.beat, now\.playing\)/);
});

test('a check that is asked for at the very end of the one before is not forgotten', async () => {
  let text = 'pub const A: U8 = 1\n';
  const told: string[] = [];
  const checker = new Checker({ request: async (q) => request(q) }, () => single(text), ({ files }) => {
    told.push(files['main.onsa'] ?? '');
    if (told.length > 1) return;
    text = 'pub const A: U8 = 2\n';
    // One by one through the moments after it: each is a moment in which someone may ask.
    queueMicrotask(() => { checker.changed(); void checker.now(); });
  });
  await checker.now();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(told.map((t) => /\d$/m.exec(t.trim())?.[0]), ['1', '2']);
});
