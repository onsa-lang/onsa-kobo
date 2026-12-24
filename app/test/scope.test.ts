// What is seen of a sound (KT-31).
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { Scope, decibels, heightOf } from '../src/audio/scope.ts';
import { FlowWindow } from '../src/window/flow-window.ts';
import { example, request, single } from './compiler.ts';
import { NodeAudio } from './node-audio.ts';

const open: NodeAudio[] = [];
after(() => Promise.all(open.map((a) => a.close())));

const wave = (from: number, count: number, make: (i: number) => number) => Float32Array.from({ length: count }, (_, i) => make(from + i));

test('a steady tone stands still, whatever comes with it', () => {
  for (const [name, make] of [
    ['sine', (i: number) => 0.5 * Math.sin(i / 25)],
    ['with an offset', (i: number) => 0.3 + 0.2 * Math.sin(i / 40)],
    ['with a little noise', (i: number) => 0.5 * Math.sin(i / 25) + 0.02 * Math.sin(i * 7919)],
  ] as const) {
    const scope = new Scope(48000);
    let before: Float32Array | undefined;
    for (let block = 0; block < 60; block++) {
      scope.take(wave(512 * block, 512, make));
      if (block < 5) continue;
      const { low, high } = scope.trace(120, 1024);
      assert.ok(low.every((v, i) => v <= high[i]!));
      if (before) for (const [i, v] of high.entries()) assert.ok(Math.abs(v - before[i]!) < 0.09, `${name} ${block} ${i}: ${before[i]} ${v}`);
      before = high;
    }
  }
});

test('the line has every peak, and begins before there is enough', () => {
  const scope = new Scope(48000);
  assert.ok(scope.trace(10, 1024).high.every((v) => v === 0));
  scope.take(new Float32Array(100).fill(0.25));
  assert.equal(Math.max(...scope.trace(10, 1024).high), 0.25);
  const samples = new Float32Array(1500);
  samples[1100] = 0.9;
  scope.take(samples);
  assert.ok(Math.abs(Math.max(...scope.trace(7, 1024).high) - 0.9) < 1e-6);
});

test('the level rises at once and falls slowly, and says what no speaker takes', () => {
  const scope = new Scope(48000);
  scope.take(new Float32Array(480).fill(0.5));
  assert.equal(scope.level, 0.5);
  for (let i = 0; i < 100; i++) scope.take(new Float32Array(480));
  assert.ok(Math.abs(20 * Math.log10(scope.level / 0.5) + 24) < 0.01, 'in a second');
  assert.deepEqual([scope.over, scope.broken], [false, false]);
  scope.take(Float32Array.of(-1.5, NaN));
  assert.deepEqual([scope.over, scope.broken, scope.level], [true, true, 1.5]);
  for (let i = 0; i < 100; i++) scope.take(new Float32Array(480));
  assert.deepEqual([scope.over, scope.broken], [false, false]);
  assert.deepEqual([heightOf(0), heightOf(1), heightOf(2), heightOf(0.001)].map((v) => Number(v.toFixed(6))), [0, 1, 1, 0]);
  assert.deepEqual([decibels(0), decibels(1), decibels(0.1)], ['無音', '0.0 dB', '−20.0 dB']);
});

async function playing(files: Record<string, string>, flow: string) {
  const audio = new NodeAudio();
  open.push(audio);
  let text = files;
  const window = new FlowWindow(flow, { request: async (q) => request(q) }, audio, async () => ({ files: text, parts: [] }));
  const rest = () => new Promise((resolve) => setTimeout(resolve, 20));
  return { audio, window, rest, edit: async (next: Record<string, string>) => { text = next; await window.rebuild(); } };
}
const constant = (left: string, right?: string) => single(right === undefined
  ? `pub flow m() -> F32 at sample {\n  ${left} at sample\n}\n`
  : `pub struct Two { l: F32, r: F32 }\npub flow m() -> Two at sample {\n  Two { l: ${left}, r: ${right} } at sample\n}\n`);

test('what a flow puts out comes to who watches, side by side, also after a swap', async () => {
  const { audio, window, rest, edit } = await playing(constant('0.25'), 'main.m');
  await window.play();
  await audio.render(40);
  await rest();
  assert.equal(window.scopes.length, 0, 'nobody watches');
  window.watch(true);
  await audio.render(8);
  await rest();
  assert.deepEqual(window.scopes.map((s) => s.level), [0.25]);
  await edit(constant('0.5', '-0.75'));
  await audio.render(40);
  await rest();
  assert.deepEqual(window.scopes.map((s) => s.level), [0.5, 0.75]);
  window.watch(false);
  await audio.render(8);
  await rest();
  assert.equal(window.scopes.length, 0);
  window.watch(true);
  window.stop();
  await audio.render(8);
  await rest();
  assert.equal(window.scopes.length, 0);
});

test('to watch changes no sample', async () => {
  const both = await Promise.all([0, 1].map(() => playing(example('first'), 'voice.voice')));
  for (const { window } of both) await window.play();
  both[0]!.window.watch(true);
  const [a, b] = await Promise.all(both.map(async ({ audio }) => (await audio.render(200)).get(0)![0]));
  assert.deepEqual(a, b);
});

test('the line is drawn within its canvas, a half for each side', async () => {
  await import('./page.ts');
  const { traceView } = await import('../src/ui/scope-view.ts');
  const points: [number, number][] = [];
  const pen = { clearRect() {}, beginPath() {}, stroke() {}, lineTo: (x: number, y: number) => points.push([x, y]) };
  const canvas = document.createElement('canvas');
  const proto = Object.getPrototypeOf(canvas) as HTMLCanvasElement;
  const before = Object.getOwnPropertyDescriptor(proto, 'getContext');
  Object.defineProperty(proto, 'getContext', { value: () => pen, configurable: true });
  const scopes = [new Scope(48000), new Scope(48000)];
  scopes[0]!.take(new Float32Array(2048).fill(0.5));
  scopes[1]!.take(new Float32Array(2048).fill(-3));
  const view = traceView(() => scopes, 1024);
  if (before) Object.defineProperty(proto, 'getContext', before);
  Object.defineProperties(view.element, { clientWidth: { value: 60 }, clientHeight: { value: 40 } });
  view.run(true);
  for (let i = 0; i < 100 && points.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  view.run(false);
  assert.deepEqual([...new Set(points.slice(0, 240).map(([, y]) => y))], [5.5, 39]);
  assert.ok(points.every(([x]) => x > 0 && x < 60));
});
