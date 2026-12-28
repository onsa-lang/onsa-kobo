// Boxes in a flow of their own, and back (KT-43): the sound is the same to the bit, and what cannot be is said.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readTable } from '../src/audio/table.ts';
import type { Tree } from '../src/compiler/protocol.ts';
import { Trouble } from '../src/wiring/edit.ts';
import { flowNameFor, gather, scatter } from '../src/wiring/gather.ts';
import { audition, check, example, single } from './compiler.ts';
import { NodeAudio, peak } from './node-audio.ts';

const open: NodeAudio[] = [];
after(() => Promise.all(open.map((a) => a.close())));

const song = example('song');
const shapesOf = (files: Tree) => {
  const { shapes, diagnostics } = check(files);
  assert.deepEqual(diagnostics.map((d) => `${d.span.line}: ${d.message}`), [], files['song.onsa']);
  return shapes;
};
const shapeOf = (files: Tree, path = 'song.song') => shapesOf(files).find((s) => s.path === path)!;
const gathered = (files: Tree, ids: string[], name = 'some_part') => {
  const made = gather(shapeOf(files), files, ids, name);
  return { ...made, files: { ...files, 'song.onsa': made.text } };
};
const scattered = (files: Tree, box: string) => {
  const shapes = shapesOf(files);
  const made = scatter(shapes.find((s) => s.path === 'song.song')!, files, box, shapes);
  return { ...made, files: { ...files, 'song.onsa': made.text } };
};

/** Some bars of the song, from its beginning, with a melody. */
async function heard(files: Tree): Promise<[Float32Array, Float32Array]> {
  const module = new WebAssembly.Module(audition(files, 'song.song'));
  const audio = new NodeAudio(48000);
  open.push(audio);
  await audio.play({ module, table: readTable(module).flows[0]!, values: new Map([['lead_cutoff', 1800]]), signals: new Map(), score: new Map([['lead_notes', [[0, 1.5, 76, 96], [1.5, 0.5, 74, 96], [3, 2, 72, 80]]]]) });
  audio.conduct({ playing: true, tempo: 174, loop: [0, 7] });
  const [left, right] = (await audio.render(1500)).get(0)!;
  return [Float32Array.from(left), Float32Array.from(right)];
}
const plain = await heard(song);
const same = async (files: Tree, what: string) => {
  const now = await heard(files);
  for (const side of [0, 1] as const) {
    const at = now[side].findIndex((v, i) => v !== plain[side][i]);
    assert.equal(at, -1, `${what}: another sound from sample ${at}\n${files['song.onsa']}`);
  }
};

const CASES: [string, string[]][] = [
  ['before the column', ['drums_clock', 'hits', 'drums1']],
  ['a whole column', ['drums_clock', 'hits', 'drums1', 'drums_ch']],
  ['two columns', ['hits', 'drums1', 'drums_ch', 'line', 'bass1', 'bass_ch']],
  ['the notes alone', ['line']],
  ['the notes and what plays them', ['line', 'bass1']],
  ['with the inputs of the group', ['lead_notes', 'lead_cutoff', 'lead1', 'lead_ch']],
  ['the echo', ['echo1', 'echo_ch']],
  ['the head', ['now']],
  ['two that are apart', ['drums1', 'bass1']],
];

test('the sound is the same to the bit, and the way back gives the code of before', async () => {
  assert.ok(peak(plain[0]) > 0.1);
  for (const [what, ids] of CASES) {
    const one = gathered(song, ids);
    assert.equal(one.box, 'some_part1');
    assert.equal(one.path, 'song.some_part');
    const after = shapeOf(one.files);
    assert.ok(!after.lets.some((l) => ids.includes(l.names[0]!)), what);
    await same(one.files, what);
    const back = scattered(one.files, one.box);
    shapesOf(back.files);
    await same(back.files, `${what}, back`);
    assert.deepEqual([...back.boxes].sort(), ids.filter((id) => !id.startsWith('lead_n') && !id.startsWith('lead_cu')).sort(), what);
    assert.ok(!back.text.includes('some_part'), `${what}\n${back.text}`);
    // The same lines. What stood between two of the boxes is beside them now.
    const lines = (text: string) => text.split('\n').filter((l) => l !== '').sort();
    assert.deepEqual(lines(back.text), lines(song['song.onsa']!), what);
    if (['the echo', 'the head', 'the notes alone'].includes(what)) assert.equal(back.text, song['song.onsa'], what);
  }
});

test('the code is that of a hand', () => {
  const { text } = gathered(song, ['drums_clock', 'hits', 'drums1'], 'drums_part');
  assert.match(text, /\npub flow drums_part\(beat: F64 at sample, playing: Bool at sample\) -> F32 at sample \{\n {2}\/\/ 1\.0 を[^\n]*\n {2}let drums_clock = divide~\(beat, 1\.0\)\n {2}let hits = drum_table~\(drums_clock, playing\)\n {2}let drums1 = drums~\(hits\.kick, hits\.snare, hits\.hat\)\n\n {2}drums1\n\}\n\n@export\npub flow song\(/);
  assert.match(text, /\n {2}let drums_part1 = drums_part~\(now\.beat, now\.playing\)\n/);
  assert.match(text, /let drums_ch = strip~\(drums_part1, -5\.0/);
  const two = gathered(song, ['drums_ch', 'bass_ch'], 'both').text;
  assert.match(two, /pub struct BothOut \{\n {2}drums_ch_send: F32,\n {2}drums_ch_l: F32,\n {2}drums_ch_r: F32,\n {2}bass_ch_send: F32,/);
  assert.match(two, /echo~\(both1\.drums_ch_send \+ both1\.bass_ch_send \+ lead_ch\.send, tempo/);
});

test('what cannot be one flow is said', () => {
  const trouble = (ids: string[], name = 'part') => {
    try {
      gathered(song, ids, name);
    } catch (e) {
      if (e instanceof Trouble) return e.message;
      throw e;
    }
    return undefined;
  };
  assert.match(trouble(['lead1', 'echo_ch', 'lead_ch'])!, /echo1 が間にあります/);
  assert.match(trouble(['line', 'lead1'])!, /ノートと音は/);
  assert.match(trouble(['drums1'], 'Part')!, /英小文字/);
  assert.match(trouble(['drums1'], 'drums')!, /もう使われています/);
  assert.match(trouble(['lead_notes'])!, /まとめる箱がありません/);
  assert.equal(flowNameFor('drums', shapeOf(song), song), 'drums_part');
  assert.equal(flowNameFor('土台', shapeOf(song), song), 'part');
});

test('a part of another file comes in with what it uses, and names that are there already become others', async () => {
  const inside = scattered(song, 'drums1');
  assert.match(inside.text, /let hiss = /);
  await same(inside.files, 'the drums as boxes');
  assert.deepEqual(Object.keys(inside.files), Object.keys(song));
  // A second one of the same flow.
  const twice = scattered({ ...song, 'song.onsa': song['song.onsa']!.replace("  let bass_ch", "  let bass2 = bass~(line, 300.0)\n  let _ = bass2\n  let bass_ch") }, 'bass1');
  const again = scattered(twice.files, 'bass2');
  shapesOf(again.files);
  await same(again.files, 'two basses as boxes');
});

test('a box that chooses between parts goes into a flow and back, and what a branch calls stays in the file', () => {
  const files = single(`flow tone(f: F32 at param) -> F32 at sample {
  let p = prev~(^p) + f
  p
}

@export
pub flow m(@param(default: true) k: Bool at param) -> F32 at sample {
  let one = tone~(1.0)
  let either = if k { tone~(2.0) } else { -tone~(3.0) }
  one + either
}
`);
  const own = (tree: Tree) => shapesOf(tree).find((s) => s.path === 'main.m')!;
  const inside = gather(own(files), files, ['either'], 'part');
  const after = { ...files, 'main.onsa': inside.text };
  assert.match(inside.text, /pub flow part\(k: Bool at param\) -> F32 at sample \{\n {2}let either = if k \{ tone~\(2\.0\) \} else \{ -tone~\(3\.0\) \}/);
  assert.equal(scatter(own(after), after, inside.box, shapesOf(after)).text, files['main.onsa']);
  const { text } = scatter(own(files), files, 'one', shapesOf(files));
  assert.match(text, /^flow tone\(/);
  assert.deepEqual(own({ ...files, 'main.onsa': text }).calls.map((c) => c.flow), ['main.tone', 'main.tone']);
});
