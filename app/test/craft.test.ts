// What Kobo writes for a hand (KT-44): an input for notes, a grid, a column. The real compiler says that it is a program.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Tree } from '../src/compiler/protocol.ts';
import type { Craft } from '../src/wiring/craft.ts';
import { craft, freeSounds, looseIn, soundersFor, stripFor } from '../src/wiring/craft.ts';
import { columnsOf } from '../src/wiring/mixer.ts';
import type { Starter } from '../src/wiring/starters.ts';
import { starterText } from '../src/wiring/starters.ts';
import { tablesOf } from '../src/wiring/tables.ts';
import { check, example, request, single } from './compiler.ts';

const song = example('song');
const first = example('first');
const shapeIn = (files: Tree, flow: string) => {
  const { shapes, diagnostics } = check(files);
  assert.deepEqual(diagnostics.map((d) => `${d.span.file}:${d.span.line} ${d.message}`), []);
  return { shapes, shape: shapes.find((s) => s.path === flow)! };
};
/** Written, a program, and laid out as `onsa fmt` does it. */
async function made(files: Tree, flow: string, ...steps: Craft[]): Promise<{ files: Tree; made: string }> {
  let name = '';
  for (const step of steps) {
    const { shapes } = shapeIn(files, flow);
    const done = await craft(flow, step, files, shapes, async (f) => check(f).shapes);
    [files, name] = [{ ...files, ...done.files }, done.made];
    shapeIn(files, flow);
    for (const path of Object.keys(done.files)) assert.equal(request({ cmd: 'fmt', files, path }).text, files[path], path);
  }
  return { files, made: name };
}
/** A part of a project that says where the song is, as people had before std got one (onsalang M11-04). */
const TIME = `use std.transport

pub struct Head {
  beat: F64,
  playing: Bool,
}

pub flow playhead(
  t: transport.Event at event,
  @host(beat)
  beat: F64 at param,
  @host(tempo)
  tempo: F64 at param,
) -> Head at sample {
  let now = transport.playhead~(t, beat, tempo)
  Head { beat: now.beat, playing: now.playing }
}
`;
const empty = single('@export\npub flow main() -> F32 at sample {\n  0.0\n}\n');

test('the parts that Kobo writes are programs, and laid out as the compiler does it', () => {
  const all = Object.fromEntries((['strip', 'tone', 'hit', 'steps', 'melody'] satisfies Starter[]).map((k) => [`${k}.onsa`, starterText(k)]));
  const files: Tree = { 'onsa.toml': song['onsa.toml']!, ...all };
  assert.deepEqual(check(files).diagnostics, []);
  for (const path of Object.keys(all)) assert.equal(request({ cmd: 'fmt', files, path }).text, files[path], path);
  assert.match(starterText('steps', 'steps2'), /pub flow steps2\(/);
});

test('notes: an input that nobody reads yet, then a part that plays it', async () => {
  const one = await made(empty, 'main.main', { do: 'notes' });
  assert.equal(one.made, 'notes');
  assert.match(one.files['main.onsa']!, /^use std\.midi\n\n@export\npub flow main\(notes: midi\.Message at event\) -> F32/);
  assert.deepEqual(looseIn(shapeIn(one.files, 'main.main').shape), ['notes']);
  const two = await made(one.files, 'main.main', { do: 'source', from: 'notes', into: null });
  assert.match(two.files['main.onsa']!, /\{\n {2}let tone1 = tone~\(notes\)\n {2}tone1\n\}/);
  assert.deepEqual(looseIn(shapeIn(two.files, 'main.main').shape), []);
  // A second one is beside the first.
  const three = await made(two.files, 'main.main', { do: 'notes' }, { do: 'source', from: 'notes2', into: 'tone.tone' });
  assert.match(three.files['main.onsa']!, /let tone2 = tone~\(notes2\)\n {2}tone1 \+ tone2\n/);
});

test('notes: a part of the project plays them, and goes into each side of what goes out', async () => {
  const { files } = await made(song, 'song.song', { do: 'notes' });
  const { shape, shapes } = shapeIn(files, 'song.song');
  assert.deepEqual(looseIn(shape), ['notes']);
  assert.deepEqual(soundersFor(shape, 'notes', shapes, files).map((s) => s.name), ['bass', 'lead']);
  const done = await made(files, 'song.song', { do: 'source', from: 'notes', into: 'synth.bass' }, { do: 'column', box: 'bass2' });
  assert.match(done.files['song.onsa']!, /let bass2 = bass~\(notes, 700\.0\)\n/);
  assert.match(done.files['song.onsa']!, /let bass_ch2 = strip~\(bass2, 0\.0, 0\.0, 0\.0, true\)\n/);
  assert.match(done.files['song.onsa']!, /l: drums_ch\.l \+ bass_ch\.l \+ lead_ch\.l \+ echo_ch\.l \+ bass_ch2\.l,\n/);
  assert.ok(!done.files['song.onsa']!.includes('let _'));
});

test('a grid: the clock comes along when there is none, and it is seen as a table', async () => {
  const one = await made(empty, 'main.main', { do: 'grid', kind: 'steps' });
  assert.deepEqual(Object.keys(one.files).sort(), ['main.onsa', 'onsa.toml', 'steps.onsa']);
  assert.match(one.files['main.onsa']!, /^use std\.transport\nuse steps\.steps\n/);
  assert.match(one.files['main.onsa']!, /let now = transport\.playhead~\(t, beat, tempo\)\n {2}let steps1 = steps~\(now\.beat, now\.playing\)\n/);
  const { shape, shapes } = shapeIn(one.files, 'main.main');
  assert.deepEqual(looseIn(shape), ['steps1']);
  assert.deepEqual(tablesOf('main.main', shapes, one.files).map((s) => [s.name, s.tables.map((t) => t.name)]), [['steps', ['STEPS']]]);
  const two = await made(one.files, 'main.main', { do: 'source', from: 'steps1', into: null }, { do: 'grid', kind: 'steps' }, { do: 'grid', kind: 'melody' });
  assert.match(two.files['main.onsa']!, /let hit1 = hit~\(steps1, 90\.0, 0\.15\)\n/);
  assert.match(two.files['steps2.onsa']!, /pub flow steps2\(/);
  assert.equal(two.files['main.onsa']!.match(/playhead~/g)!.length, 1);
  assert.deepEqual(looseIn(shapeIn(two.files, 'main.main').shape), ['steps2_1', 'melody1']);
  // A project that has a part for it keeps to that one.
  const kept = await made({ ...empty, 'time.onsa': TIME }, 'main.main', { do: 'grid', kind: 'steps' });
  assert.match(kept.files['main.onsa']!, /let now = playhead~\(t, beat, tempo\)\n/);
  // The song has its own clock, and its own drums.
  const own = await made(song, 'song.song', { do: 'grid', kind: 'steps' });
  assert.match(own.files['song.onsa']!, /let steps1 = steps~\(now\.beat, now\.playing\)\n/);
  assert.deepEqual(soundersFor(shapeIn(own.files, 'song.song').shape, 'steps1', shapeIn(own.files, 'song.song').shapes, own.files).map((s) => s.name), ['drums']);
});

test('a column: what goes straight out goes through a fader, in the place that it had', async () => {
  const files: Tree = { ...song, 'main.onsa': 'use mix.Stereo\nuse synth.bass\nuse std.midi\n\npub flow main(m: midi.Message at event) -> Stereo at sample {\n  let a = bass~(m, 700.0)\n  let b = 0.5 * a\n  Stereo { l: a, r: 0.5 * a + b }\n}\n' };
  const { shape, shapes } = shapeIn(files, 'main.main');
  assert.equal(stripFor(shape, shapes, files)!.path, 'mix.strip');
  assert.deepEqual(freeSounds(shape, shapes, files), ['a', 'b']);
  const { files: done } = await made(files, 'main.main', { do: 'column', box: 'a' });
  assert.match(done['main.onsa']!, /let a_ch = strip~\(a, 0\.0, 0\.0, 0\.0, true\)\n {2}Stereo \{ l: a_ch\.l, r: 0\.5 \* a_ch\.r \+ b \}/);
  assert.deepEqual(freeSounds(shapeIn(done, 'main.main').shape, shapeIn(done, 'main.main').shapes, done), ['b']);
});

test('a column where the project has no part for it, and the sum has a name or goes into a last box', async () => {
  const parts = 'flow noise() -> F32 at sample {\n  let n = prev~(^m)\n  let m: U32 = n *% 1664525 +% 1013904223\n  F32.from(m) / 4294967296.0\n}\n\nflow limit(x: F32 at sample) -> F32 at sample {\n  if x > 1.0 { 1.0 } else { x }\n}\n\n';
  const named = await made(single(`${parts}pub flow main() -> F32 at sample {\n  let a = noise~()\n  let b = noise~()\n  let sum = a + b\n  sum\n}\n`), 'main.main', { do: 'column', box: 'b' });
  assert.match(named.files['main.onsa']!, /let b_ch = strip~\(b, 0\.0, true\)\n {2}let sum = a \+ b_ch\n {2}sum\n/);
  assert.ok(named.files['strip.onsa']);
  const last = await made(single(`${parts}pub flow main() -> F32 at sample {\n  let a = noise~()\n  let b = noise~()\n  let _ = b\n  limit~(if a > 0.0 { a } else { 0.0 })\n}\n`), 'main.main', { do: 'column', box: 'b' });
  assert.match(last.files['main.onsa']!, /limit~\(\(if a > 0\.0 \{ a \} else \{ 0\.0 \}\) \+ b_ch\)/);
  assert.ok(!last.files['main.onsa']!.includes('let _'));
});

test('what is below a sum with a name comes above it, and a part that was written before is taken again', async () => {
  const text = 'use mix.{Stereo, strip}\nuse std.midi\nuse synth.lead\n\npub flow main(m: midi.Message at event) -> Stereo at sample {\n  let a = strip~(lead~(m, 900.0), 0.0, 0.0, 0.0, true)\n  let o = Stereo { l: a.l, r: a.r }\n  o\n}\n';
  const one = await made({ ...song, 'main.onsa': text }, 'main.main', { do: 'grid', kind: 'melody' }, { do: 'source', from: 'melody1', into: null }, { do: 'column', box: 'tone1' });
  assert.match(one.files['main.onsa']!, /let melody1 = [^]*let tone1 = [^]*let tone_ch = [^]*let o = Stereo \{ l: a\.l \+ tone_ch\.l, r: a\.r \+ tone_ch\.r \}/);
  // As it is after a step back: the files are there, and nothing calls them.
  const again = await made({ ...one.files, 'main.onsa': text }, 'main.main', { do: 'grid', kind: 'melody' }, { do: 'grid', kind: 'melody' }, { do: 'source', from: 'melody1', into: null });
  assert.deepEqual(Object.keys(again.files).filter((f) => /^(?:melody|tone)/.test(f)), ['melody.onsa', 'tone.onsa', 'melody2.onsa']);
});

test('a part gets its switch, and all that call it say so', async () => {
  const { files } = await made({ ...song, 'main.onsa': 'use synth.lead\nuse std.midi\n\npub flow main(m: midi.Message at event) -> F32 at sample {\n  let a = lead~(m, 900.0)\n  a\n}\n' }, 'main.main', { do: 'mute', flow: 'synth.lead' });
  assert.match(files['main.onsa']!, /lead~\(m, 900\.0, true\)/);
  assert.match(files['song.onsa']!, /lead~\(lead_notes, lead_cutoff, true\)/);
  assert.match(files['synth.onsa']!, /@param\(default: true\)\n {2}on: Bool at param,\n\) -> F32 at sample \{/);
  assert.match(files['synth.onsa']!, /let heard = smooth~\(if on \{ 1\.0 \} else \{ 0\.0 \}, 0\.01\)\n/);
  const { shape, shapes } = shapeIn(files, 'main.main');
  assert.equal(columnsOf(shape, shapes, files)[0]!.mute!.input, 'on');
  // Of a struct, each field.
  const stereo = await made({ ...song, 'wide.onsa': 'use mix.Stereo\n\npub flow wide(x: F32 at sample) -> Stereo at sample {\n  Stereo { l: x, r: 0.5 * x }\n}\n' }, 'wide.wide', { do: 'mute', flow: 'wide.wide' });
  assert.match(stereo.files['wide.onsa']!, /Stereo \{ l: x \* heard, r: \(0\.5 \* x\) \* heard \}/);
});

test('what cannot be written says why, and writes nothing', async () => {
  const reason = async (files: Tree, flow: string, step: Craft) => {
    try {
      await made(files, flow, step);
    } catch (e) {
      return (e as Error).message;
    }
    return undefined;
  };
  assert.match((await reason(first, 'parts.saw', { do: 'notes' }))!, /がこの flow を呼んでいて/);
  assert.match((await reason({ ...song, 'time.onsa': TIME }, 'time.playhead', { do: 'column', box: 'one' }))!, /音（F32/);
  const files: Tree = { ...song, 'main.onsa': 'use mix.{Stereo, strip}\nuse synth.lead\nuse std.midi\n\nrt fn wide(x: F32) -> Stereo { Stereo { l: x, r: x } }\n\npub flow main(m: midi.Message at event) -> Stereo at sample {\n  let a = lead~(m, 900.0)\n  wide(a)\n}\n' };
  assert.match((await reason(files, 'main.main', { do: 'column', box: 'a' }))!, /書き足せる形ではありません/);
});
