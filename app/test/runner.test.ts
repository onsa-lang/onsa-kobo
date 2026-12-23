import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FlowRunner, unplayable } from '../src/audio/runner.ts';
import { readKnobs, readTable } from '../src/audio/table.ts';
import { audition, example, single } from './compiler.ts';

function open(files: Parameters<typeof audition>[0], flow: string, frames = 128) {
  const module = new WebAssembly.Module(audition(files, flow));
  const table = readTable(module).flows[0]!;
  return { table, knobs: readKnobs(table), runner: new FlowRunner(module, table, 48000, frames) };
}
function render(runner: FlowRunner, channel = 0, frames = runner.maxFrames): number[] {
  assert.equal(runner.process(frames), true);
  const out = new Float32Array(frames);
  runner.readOutput(channel, out, frames);
  return [...out];
}

test('voice of the spec sounds, and its knobs come from the table', () => {
  const { knobs, runner } = open(example('first'), 'voice.voice');
  assert.deepEqual(knobs.map((k) => [k.id, k.min, k.max, k.initial, k.unit, k.scale]), [
    ['f0', 20, 2000, 110, 'Hz', 'log'], ['vowel_f1', 200, 1200, 700, 'Hz', 'linear'],
    ['vowel_f2', 600, 3000, 1220, 'Hz', 'linear'], ['gain', 0, 1, 0.5, '', 'linear'],
  ]);
  let peak = 0;
  for (let i = 0; i < 100; i++) for (const v of render(runner)) peak = Math.max(peak, Math.abs(v));
  assert.ok(peak > 0.05 && peak < 2, `peak ${peak}`);
});

test('a knob keeps its value until it is set again', () => {
  const files = single('pub flow f(@param(min: 0.0, max: 9.0, default: 2.0) a: F32 at param, @param(default: false) b: Bool at param, @param(min: -5, max: 5, default: -3) c: I16 at param) -> F32 at sample {\n  let on: F32 = if b { 100.0 } else { 0.0 }\n  a + on + (c as F32)\n}\n');
  const { knobs, runner } = open(files, 'f', 2);
  assert.deepEqual(knobs.map((k) => k.kind), ['float', 'bool', 'integer']);
  assert.deepEqual(render(runner), [-1, -1]);
  const set = (i: number, v: number) => runner.set(knobs[i]!.ty, knobs[i]!.offset, v);
  set(0, 5);
  assert.deepEqual(render(runner), [2, 2]);
  assert.deepEqual(render(runner), [2, 2]);
  set(1, 1);
  set(2, 4);
  assert.deepEqual(render(runner), [109, 109]);
});

test('inputs and outputs of every shape', () => {
  const text = `pub struct Wide {
  l: F32,
  pair: [F32; 2],
}

pub flow mix(a: [F32; 2] at sample, g: I16 at sample) -> Wide at sample {
  Wide { l: a[0] + (g as F32), pair: [a[1], 7.0] }
}
`;
  const { runner } = open(single(text), 'mix', 4);
  assert.equal(runner.inputs.length, 3);
  assert.equal(runner.outputs.length, 3);
  runner.writeInput(0, Float32Array.of(1, 2, 3, 4), 4);
  runner.writeInput(1, Float32Array.of(5, 6, 7, 8), 4);
  runner.writeInput(2, Float32Array.of(10, 20, 30, 40), 4);
  assert.deepEqual(render(runner, 0), [11, 22, 33, 44]);
  assert.deepEqual([1, 2].map((c) => { const o = new Float32Array(4); runner.readOutput(c, o, 4); return [...o]; }), [[5, 6, 7, 8], [7, 7, 7, 7]]);
});

test('events arrive at the head of the next block, once and in order', () => {
  const text = `pub flow count(a: U32 at event, b: () at event, c: F64 at event) -> F64 at sample {
  let n = prev~(^n) + a
  let k = prev~(^k) + one(b)
  ((n at sample) as F64) + 1000.0 * ((k at sample) as F64) + c
}

rt fn one(_: ()) -> U32 { 1 }
`;
  const { runner } = open(single(text), 'count', 2);
  assert.deepEqual(render(runner), [0, 0]);
  runner.send({ input: 0, value: 3 });
  runner.send({ input: 0, value: 4 });
  runner.send({ input: 1, value: 0 });
  runner.send({ input: 2, value: 0.5 });
  assert.deepEqual(render(runner), [1007.5, 1007.5]);
  assert.deepEqual(render(runner), [1007.5, 1007.5]);
  let taken = 0;
  while (runner.send({ input: 0, value: 1 })) taken++;
  assert.equal(taken, 256);
  assert.deepEqual(render(runner), [1263.5, 1263.5]);
});

test('a flow with an output of events runs', () => {
  const { runner } = open(single('pub flow tick(m: U32 at event) -> U32 at event {\n  Some(m)\n}\n'), 'tick', 8);
  runner.send({ input: 0, value: 1 });
  assert.equal(runner.outputs.length, 0);
  assert.equal(runner.process(8), true);
});

test('a panic says its message and place, and the output is 0', () => {
  const text = 'pub flow bad(@param(min: 0, max: 9, default: 1) d: U32 at param) -> F32 at sample {\n  F32.from(10 / d)\n}\n';
  const { knobs, runner } = open(single(text), 'bad', 2);
  assert.deepEqual(render(runner), [10, 10]);
  runner.set(knobs[0]!.ty, knobs[0]!.offset, 0);
  assert.equal(runner.process(2), false);
  const { message, file, line } = runner.panic();
  const decode = (b: Uint8Array) => new TextDecoder().decode(b);
  assert.deepEqual([decode(message), decode(file), line], ['division by zero', 'main.onsa', 2]);
  const out = Float32Array.of(9, 9);
  runner.readOutput(0, out, 2);
  assert.deepEqual([...out], [0, 0]);
});

test('a flow with an input at init is refused with the reason', () => {
  const module = new WebAssembly.Module(audition(single('pub flow f(n: U32 at init) -> F32 at sample {\n  F32.from(n)\n}\n'), 'f'));
  assert.match(unplayable(readTable(module).flows[0]!)!, /init/);
});

test('inputs with and without @param together: each has its value of rest', () => {
  const text = 'flow part(@param(min: 0.0, max: 9.0, default: 2.0) a: F32 at param, b: F32 at param, @host(tempo) t: F64 at param) -> F64 at sample {\n  (a as F64) + (b as F64) + t\n}\n';
  const { knobs, runner } = open(single(text), 'part', 2);
  assert.deepEqual(knobs.map((k) => [k.id, k.ranged]), [['a', true], ['b', false]]);
  assert.deepEqual(render(runner), [122, 122]);
  runner.set(knobs[1]!.ty, knobs[1]!.offset, 0.5);
  assert.deepEqual(render(runner), [122.5, 122.5]);
});
