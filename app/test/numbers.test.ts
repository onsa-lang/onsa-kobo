// The numbers of the code that a hand can turn, and what is heard meanwhile (KT-29).
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Answer, Query, Tree } from '../src/compiler/protocol.ts';
import { MemoryFolder } from '../src/project/memory.ts';
import { Project } from '../src/project/project.ts';
import { SongFile } from '../src/project/song-file.ts';
import { Live } from '../src/window/live.ts';
import { numberAt } from '../src/wiring/numbers.ts';
import { check, example, request, single } from './compiler.ts';
import { NodeAudio, peak } from './node-audio.ts';

const open: NodeAudio[] = [];
after(() => Promise.all(open.map((a) => a.close())));

async function live(files: Tree, ...shown: string[]) {
  const audio = new NodeAudio();
  open.push(audio);
  let builds = 0;
  const compiler = { request: async (query: Query): Promise<Answer> => {
    if (query.cmd === 'audition') builds++;
    return request(query);
  } };
  const it = new Live(compiler, audio, { shown: () => shown, checked() {}, recalled() {} });
  const project = await Project.open(new MemoryFolder('p', files));
  await it.open(project, new SongFile(project));
  await it.rebuild();
  const text = (path: string) => project.file(path)!.text;
  return {
    live: it, project, audio, text,
    get builds() { return builds; },
    /** The number that begins right after these words. */
    number: (path: string, words: string) => it.number(path, text(path).indexOf(words) + words.length),
    put: (path: string, from: number, to: number) => (n: string) => project.edit(path, text(path).slice(0, from) + n + text(path).slice(to)),
    /** Until this many versions sounded. */
    async sounds(count: number) {
      for (let i = 0; i < 400 && audio.sounds.length < count; i++) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.equal(audio.sounds.length, count);
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
  };
}

const TEXT = `use std.math.sin

const K: F32 = 0.7 // 0.5

pub flow osc(f: F32 at param) -> F32 at sample {
  let p = prev~(^q)
  let q = p + f * 1.5 / sample_rate()
  sin(2.0 * p)
}

pub flow both(
  @param(min: 0.0, max: 2.0, default: 0.5, unit: "x")
  a: F32 at param,
) -> F32 at sample {
  let n = delay~(osc~(110.0), 480, 0.0)
  let o = osc~(-3.0) + osc~(1e1)
  "0.5"
  (o * 0.25 + n) * K * a
}
`;

test('which numbers turn, and between which ends', () => {
  const files = single(TEXT.replace('  "0.5"\n', ''));
  const { shapes, diagnostics } = check(files);
  assert.deepEqual(diagnostics, []);
  const text = files['main.onsa']!;
  const found = (words: string, skip = 0) => {
    const n = numberAt(shapes, files, 'main.onsa', text.indexOf(words) + skip);
    return n && [n.kind, text.slice(n.from, n.to), n.value, n.knob.min, n.knob.max, n.knob.unit, n.flow ?? ''].join(' ');
  };
  assert.equal(found('0.7'), 'other 0.7 0.7 0 2  ');
  assert.equal(found('0.5\n'), undefined, 'in a comment');
  assert.equal(found('1.5'), 'body 1.5 1.5 0 5  main.osc');
  assert.equal(found('1.5', 3), 'body 1.5 1.5 0 5  main.osc', 'at its end');
  assert.equal(found('0.0,'), undefined, 'the end of a range');
  assert.equal(found('0.5, unit'), 'default 0.5 0.5 0 2 x main.both');
  assert.equal(found('110.0'), 'body 110.0 110 0 500  main.both');
  assert.equal(found('480'), undefined, 'how many');
  assert.equal(found('3.0'), 'body 3.0 3 0 10  main.both');
  assert.equal(found('1e1'), undefined);
  assert.equal(found('flow'), undefined);
  // The knob of a part has the ends that its `@param` says.
  const parts: Tree = { ...single('use parts.part\n\npub flow m(x: F32 at sample) -> F32 at sample {\n  part~(x, -12.5, 3)\n}\n'),
    'parts.onsa': 'pub flow part(x: F32 at sample, @param(min: -60.0, max: 0.0, default: -6.0, unit: "dB") a: F32 at param, n: U32 at param) -> F32 at sample {\n  x * a * F32.from(n)\n}\n' };
  const at = (words: string) => numberAt(check(parts).shapes, parts, 'main.onsa', parts['main.onsa']!.indexOf(words) + 1);
  assert.deepEqual([at('-12.5')!.kind, at('-12.5')!.value, at('-12.5')!.knob.min, at('-12.5')!.knob.unit], ['part', -12.5, -60, 'dB']);
  assert.deepEqual([at('3)')!.knob.kind, at('3)')!.knob.max], ['integer', 10]);
});

const LOUD = `pub flow loud(x: F32 at sample) -> F32 at sample {
  x * 0.5
}

pub flow twice(x: F32 at sample) -> F32 at sample {
  loud~(x) + loud~(0.0 * x)
}

@export
pub flow m() -> F32 at sample {
  let one = 1.0 * twice~(1.0)
  one
}
`;

test('a number deep in the parts is turned with one build, and what is written is what was heard', async () => {
  const p = await live(single(LOUD), 'main.m');
  const m = p.live.model('main.m');
  await m.play();
  const level = async () => (await p.audio.render(8)).get(0)![0].at(-1)!;
  await level();
  assert.equal(await level(), 0.5);
  const builds = p.builds;
  const n = (await p.number('main.onsa', 'x * '))!;
  assert.deepEqual([n.value, n.text, n.late], [0.5, '0.5', undefined]);
  n.turn(0.4);
  n.turn(0.30001);
  await p.sounds(2);
  await level();
  assert.ok(Math.abs(await level() - 0.3) < 1e-6);
  n.turn(0.2);
  assert.ok(Math.abs(await level() - 0.2) < 1e-6);
  assert.equal(p.builds, builds + 1, 'the turns need no build');
  assert.equal(p.text('main.onsa'), LOUD, 'nothing is written while it is held');
  const late = await level();
  await n.write(n.from, p.put('main.onsa', n.from, n.to));
  assert.equal(p.text('main.onsa'), LOUD.replace('0.5', '0.2'));
  assert.equal(await level(), late);
  await p.live.rebuild();
  assert.equal(p.builds, builds + 1, 'and writing it needs none');
  // The same number again needs no build; another one does.
  const again = (await p.number('main.onsa', 'x * '))!;
  again.turn(0.45);
  assert.ok(Math.abs(await level() - 0.45) < 1e-6);
  await again.write(again.from, p.put('main.onsa', again.from, again.to));
  assert.equal(p.builds, builds + 1);
  const other = (await p.number('main.onsa', 'one = '))!;
  other.turn(0.5);
  await p.sounds(3);
  await level();
  assert.ok(Math.abs(await level() - 0.225) < 1e-6);
  // Someone writes elsewhere: the code as it is, and the same sound.
  await other.write(other.from, p.put('main.onsa', other.from, other.to));
  p.project.edit('main.onsa', `// 音\n${p.text('main.onsa')}`);
  await p.live.hear();
  await p.sounds(4);
  assert.equal(p.audio.along.at(-1)!.map.init.length, 0);
  await level();
  assert.ok(Math.abs(await level() - 0.225) < 1e-6);
});

test('a number that can be no input is heard when it is in the code', async () => {
  const p = await live(single('const K: F32 = 0.5\n\npub flow m() -> F32 at sample {\n  let d = prev~(0.25 at sample, 0.75)\n  d * K\n}\n'), 'main.m');
  const m = p.live.model('main.m');
  await m.play();
  const level = async () => (await p.audio.render(8)).get(0)![0].at(-1)!;
  await level();
  assert.equal(await level(), 0.125);
  for (const [words, to] of [['at sample, ', 0.5], ['K: F32 = ', 0.25]] as const) {
    const n = (await p.number('main.onsa', words))!;
    n.turn(to);
    for (let i = 0; i < 200 && !n.late; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(n.late, true);
    assert.equal(m.problem, undefined);
    assert.equal(await level(), 0.125);
    await n.write(n.from, p.put('main.onsa', n.from, n.to));
    await p.live.rebuild();
  }
  for (let i = 0; i < 200 && (await level()) !== 0.0625; i++);
  assert.equal(await level(), 0.0625);
});

test('the default of a knob turns the knob', async () => {
  const p = await live(example('first'), 'voice.voice');
  const m = p.live.model('voice.voice');
  await m.play();
  const knob = m.knobs.find((k) => k.id === 'gain')!;
  const n = (await p.number('voice.onsa', 'max: 1.0, default: '))!;
  n.turn(2);
  assert.deepEqual([m.value(knob), n.text, n.late], [1, '1.0', undefined]);
  n.turn(0.25);
  await n.write(n.from, p.put('voice.onsa', n.from, n.to));
  assert.match(p.text('voice.onsa'), /default: 0\.25\)/);
  assert.deepEqual([m.knobs.find((k) => k.id === 'gain')!.initial, m.turned], [0.25, {}]);
  await p.audio.render(20);
  assert.ok(peak((await p.audio.render(8)).get(0)![0]) > 0.01);
});

test('while a number is held where it is, the sound is the same to the bit', async () => {
  const files = example('first');
  for (const [flow, path] of [['voice.voice', 'voice.onsa'], ['voice.voice', 'parts.onsa'], ['echo.echo', 'echo.onsa'], ['keys.keys', 'keys.onsa']] as const) {
    const [p, plain] = await Promise.all([live(files, flow), live(files, flow)]);
    for (const one of [p, plain]) {
      const m = one.live.model(flow);
      m.choose('x', { kind: 'noise', value: 0 });
      await m.play();
      m.send('m', 0x903c64);
    }
    const next = async () => {
      const [a, b] = await Promise.all([p, plain].map(async (one) => (await one.audio.render(40)).get(0)![0]));
      assert.deepEqual(a, b, `${flow} ${path}`);
      assert.ok(peak(a!) > 0, flow);
    };
    await next();
    const { shapes, files: checked } = p.live.check;
    let [count, late] = [0, 0];
    for (const { index } of p.text(path).matchAll(/\d+\.\d+/g)) {
      const found = numberAt(shapes, checked, path, index);
      if (!found || found.kind === 'other') continue;
      const n = (await p.live.number(path, index))!;
      const before = p.audio.sounds.length;
      n.turn(n.value);
      for (let i = 0; i < 100 && p.audio.sounds.length === before && !n.late; i++) await new Promise((resolve) => setTimeout(resolve, 2));
      count++;
      late += Number(n.late === true);
      // The five blocks that a swap lets pass are given to the other too.
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (p.audio.sounds.length > before) await plain.audio.render(5);
      await next();
    }
    assert.ok(count > 1 && late === 0, `${path}: ${late} of ${count} are heard late`);
  }
});
