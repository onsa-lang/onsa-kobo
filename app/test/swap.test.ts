// A flow that sounds goes on as its next version (KT-26).
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Tree } from '../src/compiler/protocol.ts';
import type { Signal } from '../src/audio/signals.ts';
import { FlowWindow } from '../src/window/flow-window.ts';
import { Trouble, edit } from '../src/wiring/edit.ts';
import type { Step } from '../src/wiring/edit.ts';
import { withKnobs } from '../src/wiring/knobs.ts';
import { check, example, request, single } from './compiler.ts';
import { NodeAudio, peak } from './node-audio.ts';

const open: NodeAudio[] = [];
after(() => Promise.all(open.map((a) => a.close())));

/** A flow that sounds, with the blocks counted by hand. */
async function sounding(files: Tree, flow: string, signal?: [string, Signal]) {
  const audio = new NodeAudio();
  open.push(audio);
  audio.goesOn = false;
  let text = files;
  const window: FlowWindow = new FlowWindow(flow, { request: async (q) => request(q) }, audio, async () => {
    const { shapes, diagnostics } = check(text);
    assert.deepEqual(diagnostics, []);
    return withKnobs(shapes.find((s) => s.path === window.flow)!, shapes, text);
  });
  if (signal) window.choose(...signal);
  await window.play();
  const out: number[] = [];
  const it = {
    window, audio, out,
    async go(blocks: number) {
      for (const [left] of (await audio.render(blocks)).values()) out.push(...left);
    },
    /** Another text, while the sound goes on. */
    async edit(next: Tree) {
      text = next;
      let done = false;
      const built = window.rebuild().finally(() => { done = true; });
      for (let i = 0; !done && i < 2000; i++) {
        await it.go(1);
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      await built;
    },
  };
  return it;
}

function changed(files: Tree, file: string, ...pairs: [string, string][]): Tree {
  let text = files[file]!;
  for (const [from, to] of pairs) {
    assert.ok(text.includes(from), from);
    text = text.replaceAll(from, to);
  }
  return { ...files, [file]: text };
}

const first = example('first');
const noise: [string, Signal] = ['x', { kind: 'noise', value: 0 }];
const wiring: Tree = { ...first, 'patch.onsa': `use echo.echo
use keys.keys
use std.midi

pub flow patch(m: midi.Message at event) -> F32 at sample {
  let keys1 = keys~(m, 1200.0, 0.05, false)
  let echo1 = echo~(keys1, 0.02, 0.5)
  keys1 + echo1
}
` };
const quiet = 'let more = saw~(55.0)\n  let _ = more\n  ';

test('an edit that is not to be heard is not heard, to the bit', async () => {
  const cases: [string, Tree, string, (t: Tree) => Tree, [string, Signal]?][] = [
    ['a box more', first, 'voice.voice', (t) => changed(t, 'voice.onsa', ['let src', `${quiet}let src`])],
    ['without @export', first, 'parts.saw', (t) => changed(t, 'parts.onsa', ['2.0 * phase - 1.0', 'let _ = prev~(phase)\n  2.0 * phase - 1.0']), ['f0', { kind: 'constant', value: 220 }]],
    ['a long delay', first, 'echo.echo', (t) => changed(t, 'echo.onsa', ['let y = x', 'let other = prev~(x)\n  let _ = other\n  let y = x']), noise],
    ['a key that is held', first, 'keys.keys', (t) => changed(t, 'keys.onsa', ['let src', 'let more = saw~(55.0)\n  let _ = more\n  let src'])],
    ['two parts and a box between them', wiring, 'patch.patch', (t) => changed(t, 'patch.onsa', ['use keys.keys', 'use keys.keys\nuse parts.{saw}'], ['  let echo1', `  ${quiet}let echo1`])],
    ['a change in a part', wiring, 'patch.patch', (t) => changed(t, 'echo.onsa', ['x + feedback * line', '(x + 0.0) + feedback * line'])],
    ['another name', first, 'voice.voice', (t) => changed(t, 'voice.onsa', ['src', 'source'])],
    ['another name, and a box after it', first, 'voice.voice', (t) => changed(t, 'voice.onsa', ['let src', 'let source'], ['(src', '(source']), undefined],
  ];
  await Promise.all(cases.map(async ([name, files, flow, change, signal]) => {
    const [a, b] = [await sounding(files, flow, signal), await sounding(files, flow, signal)];
    for (const w of [a, b]) {
      await w.go(20);
      w.window.send('m', 0x904564);
      await w.go(80);
    }
    const next = change(files);
    await b.edit(next);
    // What was called otherwise is found again by the version after it.
    if (name.endsWith('after it')) await b.edit(changed(next, 'voice.onsa', ['let f1', `${quiet}let f1`]));
    await b.go(400);
    await a.go(b.out.length / 128 - a.out.length / 128);
    assert.ok(peak(Float32Array.from(a.out.slice(-9000))) > 0.05, `${name}: there is something to hear`);
    assert.equal(b.out.findIndex((v, i) => v !== a.out[i]), -1, name);
    assert.equal(b.window.anew, undefined, name);
    if (name !== 'another name') assert.equal(b.audio.sounds.length, 2, name);
  }));
});

test('boxes that come, go and get other names in the diagram are not heard, to the bit', async () => {
  let seed = Number(process.env.SEED ?? 5);
  const rounds = Number(process.env.ROUNDS ?? 40);
  const pick = <T>(all: readonly T[]) => all[(seed = (seed * 48271) % 2147483647) % all.length]!;
  let files = changed(wiring, 'patch.onsa', ['use std.midi', 'use parts.{resonator, saw}\nuse std.midi'], ['  keys1 + echo1', '  let low = resonator~(echo1, 500.0, 200.0)\n  let back = prev~(low)\n  keys1 + echo1 + 0.1 * back']);
  const [a, b] = [await sounding(files, 'patch.patch'), await sounding(files, 'patch.patch')];
  for (const s of [a, b]) {
    s.window.send('m', 0x903064);
    await s.go(20);
  }
  const heard = new Set(['keys1', 'echo1', 'low', 'back']);
  for (let round = 0; round < rounds; round++) {
    const { shapes } = check(files);
    const shape = shapes.find((s) => s.path === 'patch.patch')!;
    const boxes = shape.lets.flatMap((l) => l.names);
    const flow = (path: string) => shapes.find((s) => s.path === path)!;
    const more = boxes.filter((n) => !heard.has(n));
    const box = pick(boxes);
    const step = pick<Step>([
      { do: 'add', what: pick([flow('parts.saw'), flow('echo.echo'), 'prev', 'delay', 'expr'] as const) }, { do: 'rename', box, name: `name${round}` },
      ...(more.length > 0 ? [{ do: 'remove', box: pick(more) } as const] : []),
    ]);
    let text: string;
    try {
      ({ text } = edit(shape, files, step, shapes));
    } catch (e) {
      if (!(e instanceof Trouble)) throw e;
      continue;
    }
    files = { ...files, 'patch.onsa': text };
    if (step.do === 'rename' && heard.delete(box)) heard.add(step.name);
    await b.edit(files);
    assert.equal(b.window.anew, undefined, text);
  }
  await b.go(20);
  await a.go(b.out.length / 128 - a.out.length / 128);
  assert.ok(peak(Float32Array.from(a.out.slice(-9000))) > 0.05);
  assert.equal(b.out.findIndex((v, i) => v !== a.out[i]), -1);
  assert.ok(b.audio.sounds.length > rounds / 3, `${b.audio.sounds.length} builds`);
});

const SINE = `use std.math.{floor, sin}

flow tone(hz: F32 at sample) -> F32 at sample {
  let p = prev~(^q)
  let q = p + hz / sample_rate() - floor(p + hz / sample_rate())
  sin(2.0 * F32.PI * p)
}

pub flow song() -> F32 at sample {
  let osc = tone~(220.0 * 1.0)
  let far = delay~(osc + 0.5 * ^far, 9000)
  0.5 * osc + 0.3 * far
}
`;

test('an edit that is heard does not click', async () => {
  const edits: [string, string, string[]?][] = [
    ['0.5 * osc +', '0.1 * osc +'], ['0.5 * osc +', '0.2 - 0.5 * osc +'], ['220.0 * 1.0', '330.0 * 1.0'], ['0.3 * far', '0.0 * far'],
    // The delay has another length, so nothing of the old one fits.
    ['9000', '7000', ['far']],
  ];
  await Promise.all(edits.map(async ([from, to, anew]) => {
    const files = single(SINE);
    const s = await sounding(files, 'main.song');
    // Until the echoes of the beginning are gone.
    await s.go(900);
    const at = s.out.length;
    await s.edit(changed(files, 'main.onsa', [from, to]));
    await s.go(20);
    // The third difference of a sine is next to nothing, and that of a step is three times the step.
    const rough = (i: number) => Math.abs(s.out[i]! - 3 * s.out[i - 1]! + 3 * s.out[i - 2]! - s.out[i - 3]!);
    const most = Math.max(...s.out.slice(at).map((_, i) => rough(at + i)));
    assert.ok(most < 1e-4, `${from} -> ${to}: ${most}`);
    assert.deepEqual(s.window.anew?.boxes, anew);
  }));
});

test('a part in a branch that is not chosen goes on where it was, also in the next version', async () => {
  const text = single(`flow count() -> F32 at sample {
  let n = prev~(^n) + 1.0
  n
}
@export
pub flow m(@param(default: true) k: Bool at param) -> F32 at sample {
  if k { count~() } else { 0.0 - 1.0 }
}
`);
  const s = await sounding(text, 'main.m');
  const turn = (on: boolean) => s.window.turn(s.window.knobs[0]!, Number(on));
  await s.go(4);
  assert.equal(s.out.at(-1), 512);
  turn(false);
  await s.edit(changed(text, 'main.onsa', ['0.0 - 1.0', '0.0 - 2.0']));
  await s.go(4);
  assert.equal(s.out.at(-1), -2);
  assert.equal(s.window.anew, undefined);
  turn(true);
  await s.go(1);
  assert.equal(s.out.at(-1), 512 + 128);
});

test('knobs, events and stops that come on the way to the next version are not lost', async () => {
  const s = await sounding(first, 'keys.keys');
  await s.go(20);
  const more = changed(first, 'keys.onsa', ['let src', `${quiet}let src`]);
  // All in one block: a key, the edit, another key and a knob.
  const { swap } = await swapped(s);
  s.window.send('m', 0x904564);
  const done = s.edit(more);
  await swap;
  s.window.send('m', 0x804500);
  s.window.send('m', 0x904064);
  s.window.turn(s.window.knobs.find((k) => k.id === 'release')!, 0.5);
  await done;
  await s.go(300);
  assert.ok(peak(Float32Array.from(s.out.slice(-9000))) > 0.05);
  s.window.send('m', 0x804000);
  await s.go(150);
  // 0.4 s after a release of 0.5 s: with that of before, 0.05 s, it would be silent.
  assert.ok(peak(Float32Array.from(s.out.slice(-1000))) > 0.01, 'the knob holds');
  const again = s.edit(first);
  s.window.stop();
  await again;
  await s.go(20);
  assert.equal((await s.audio.render(1)).size, 0);
  assert.equal(s.window.sounding, false);
});

/** Resolves when the next swap has been asked for. */
async function swapped({ audio }: { audio: NodeAudio }): Promise<{ swap: Promise<void> }> {
  const count = audio.along.length;
  return { swap: (async () => { while (audio.along.length === count) await new Promise((resolve) => setTimeout(resolve, 0)); })() };
}

test('a sound that was lost comes back with the mended code', async () => {
  const wild = single('pub flow song() -> F32 at sample {\n  let z = prev~(^z) * 1.5 + 1.0\n  0.1 * z\n}\n');
  const s = await sounding(wild, 'main.song');
  await s.go(20);
  assert.equal(s.out.at(-1), 0);
  await s.edit(changed(wild, 'main.onsa', ['* 1.5', '* 0.5']));
  await s.go(20);
  assert.ok(Math.abs(s.out.at(-1)! - 0.2) < 1e-6);
  assert.deepEqual(s.window.anew, {});
});

test('a version that cannot begin leaves the old one', async () => {
  const files = single('pub flow song() -> F32 at sample {\n  0.25 at sample\n}\n');
  const s = await sounding(files, 'main.song');
  await s.go(20);
  await s.edit(changed(files, 'main.onsa', ['0.25 at sample', '(F32.from(10 / (U32.trunc_sat(sample_rate()) - 48000)) at sample)']));
  await s.go(20);
  assert.equal(s.out.at(-1), 0.25);
  assert.match(s.window.problem!, /前の版が鳴っています: division by zero（main\.onsa:2）/);
  await s.edit(changed(files, 'main.onsa', ['0.25', '0.5']));
  await s.go(20);
  assert.equal(s.out.at(-1), 0.5);
  assert.equal(s.window.problem, undefined);
});

test('a version with other inputs, knobs and sides', async () => {
  const files = single('pub flow song(x: F32 at sample, @param(min: 0.0, max: 1.0, default: 0.5) gain: F32 at param) -> F32 at sample {\n  x * gain\n}\n');
  const s = await sounding(files, 'main.song', ['x', { kind: 'constant', value: 0.5 }]);
  s.window.turn(s.window.knobs[0]!, 1);
  await s.go(20);
  assert.equal(s.out.at(-1), 0.5);
  s.window.choose('side', { kind: 'constant', value: 0.25 });
  await s.edit(single('pub flow song(side: F32 at sample, @param(min: 0.0, max: 1.0, default: 0.5) wide: F32 at param, x: F32 at sample, @param(min: 0.0, max: 1.0, default: 0.5) gain: F32 at param) -> [F32; 2] at sample {\n  [x * gain, side * wide]\n}\n'));
  await s.go(20);
  const [left, right] = (await s.audio.render(1)).get(0)!;
  assert.deepEqual([left[0], right[0]], [0.5, 0.125]);
});
