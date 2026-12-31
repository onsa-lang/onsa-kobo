import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Signal } from '../src/audio/signals.ts';
import type { Knob } from '../src/audio/table.ts';
import { fit, readTable } from '../src/audio/table.ts';
import { noteOff, noteOn } from '../src/audio/notes.ts';
import { audition, example, single } from './compiler.ts';
import { NodeAudio, peak } from './node-audio.ts';

const open: NodeAudio[] = [];
const audio = () => {
  const a = new NodeAudio();
  open.push(a);
  return a;
};
after(() => Promise.all(open.map((a) => a.close())));
const sound = (wasm: Uint8Array<ArrayBuffer>, values: [string, number][] = [], signals: [string, Signal][] = []) => {
  const module = new WebAssembly.Module(wasm);
  return { module, table: readTable(module).flows[0]!, values: new Map(values), signals: new Map(signals) };
};
const constant = single('pub flow f(@param(min: 0.0, max: 1.0, default: 0.25) a: F32 at param) -> F32 at sample {\n  a\n}\n');

test('fades in, holds, and fades out when stopped', async () => {
  const host = audio();
  const voice = await host.play(sound(audition(constant, 'f')));
  const [first, second] = (await host.render(8)).get(0)!;
  assert.ok(first[0]! < 0.001);
  for (let i = 1; i < first.length; i++) assert.ok(Math.abs(first[i]! - first[i - 1]!) < 0.001, 'no step');
  assert.equal(first.at(-1), 0.25);
  assert.deepEqual(second, first);
  voice.stop();
  const [last] = (await host.render(8)).get(0)!;
  for (let i = 1; i < last.length; i++) assert.ok(Math.abs(last[i]! - last[i - 1]!) < 0.001, 'no step');
  assert.equal(last.at(-1), 0);
  assert.equal(await voice.ended, undefined);
  assert.equal((await host.render(1)).size, 0);
});

test('two instances of one flow sound at once, each with its own knobs', async () => {
  const host = audio();
  const wasm = audition(constant, 'f');
  const a = await host.play(sound(wasm, [['a', 0.5]]));
  const b = await host.play(sound(wasm));
  await host.render(8);
  b.set('a', 0.75);
  const out = await host.render(1);
  assert.equal(out.get(0)![0][0], 0.5);
  assert.equal(out.get(1)![0][0], 0.75);
  a.stop();
  await host.render(8);
  assert.equal((await host.render(1)).get(1)![0][0], 0.75);
});

test('a flow that takes sound hears the signal chosen for it', async () => {
  const host = audio();
  const voice = await host.play(sound(audition(example('first'), 'echo.echo'), [['time', 0.01], ['feedback', 0.5]]));
  assert.equal(peak((await host.render(8)).get(0)![0]), 0);
  voice.signal('x', { kind: 'saw', value: 0 });
  assert.ok(peak((await host.render(8)).get(0)![0]) > 0.2);
});

test('the keys of a keyboard play', async () => {
  const host = audio();
  const voice = await host.play(sound(audition(example('first'), 'keys.keys')));
  assert.equal(peak((await host.render(16)).get(0)![0]), 0);
  voice.send('m', 0x90456f);
  assert.ok(peak((await host.render(200)).get(0)![0]) > 0.05);
  voice.send('m', 0x804500);
  await host.render(400);
  assert.ok(peak((await host.render(8)).get(0)![0]) < 0.001);
});

test('a panic ends the voice and tells where', async () => {
  const host = audio();
  const text = 'pub flow bad(@param(min: 0, max: 9, default: 1) d: U32 at param) -> F32 at sample {\n  F32.from(10 / d)\n}\n';
  const voice = await host.play(sound(audition(single(text), 'bad')));
  await host.render(1);
  voice.set('d', 0);
  await host.render(1);
  assert.deepEqual(await voice.ended, { message: 'division by zero', file: 'main.onsa', line: 2 });
});

test('NaN does not reach the output', async () => {
  const host = audio();
  await host.play(sound(audition(single('pub flow f() -> F32 at sample {\n  let z = prev~(^z) * 0.0\n  z / z\n}\n'), 'f')));
  assert.equal(peak((await host.render(4)).get(0)![0]), 0);
});

test('a value is put into the range and onto the steps of its knob', () => {
  const knob = (o: Partial<Knob>): Knob =>
    ({ id: 'k', label: '', group: '', path: 'k', unit: '', kind: 'float', ranged: true, min: 0, max: 1, initial: 0.5, scale: 'linear', ty: 'F32', offset: 0, input: 'k', ...o });
  assert.equal(fit(knob({}), 2), 1);
  assert.equal(fit(knob({}), NaN), 0.5);
  assert.equal(fit(knob({ ranged: false }), -7.5), -7.5);
  assert.equal(fit(knob({ step: 0.1 }), 0.31), 0.3);
  assert.equal(fit(knob({ step: 0.4 }), 1), 0.8);
  assert.equal(fit(knob({ kind: 'integer', min: -5, max: 5, step: 2 }), -2), -1);
});

test('a part without @export and @param plays: its numbers are set, and a constant goes into its input', async () => {
  const host = audio();
  const files = single('flow part(x: F32 at sample, k: F32 at param, n: I32 at param) -> F32 at sample {\n  let m: F32 = if n == 3 { k } else { 0.0 }\n  x * m\n}\n');
  const voice = await host.play(sound(audition(files, 'part'), [], [['x', { kind: 'constant', value: 0.5 }]]));
  assert.deepEqual(voice.knobs.map((k) => [k.id, k.kind, k.ranged, k.initial]), [['k', 'float', false, 0], ['n', 'integer', false, 0]]);
  voice.set('k', 1.5);
  voice.set('n', 3);
  await host.render(8);
  assert.equal((await host.render(1)).get(0)![0][0], 0.75);
  voice.signal('x', { kind: 'constant', value: -0.5 });
  assert.equal((await host.render(1)).get(0)![0][0], -0.75);
});

const noise = (frames: number, seed: number) => {
  let s = seed;
  return Float32Array.from({ length: frames }, () => (s = (s * 48271) % 2147483647) / 2147483647 - 0.5);
};
/** As long as a key is down, it says 0.3. */
const GATE = single('use std.midi\n\npub flow gate(m: midi.Message at event) -> F32 at sample {\n  let held = next(prev~(^held), m)\n  held at sample\n}\n\nrt fn next(was: F32, m: midi.Message) -> F32 {\n  if midi.is_note_on(m) { 0.3 } else if midi.is_note_off(m) { 0.0 } else { was }\n}\n');
const throughOf = (rest = '') => sound(audition(single(`pub flow f(x: F32 at sample) -> F32 at sample {\n  x${rest}\n}\n`), 'f'));

test('what comes in from the device goes through a flow to the bit, and through both versions while one goes over into the other', async () => {
  const host = audio();
  const voice = await host.play(throughOf());
  voice.signal('x', { kind: 'left', value: 0 });
  await host.render(8);
  const [left, right] = [noise(1024, 3), noise(1024, 5)];
  assert.deepEqual((await host.render(8, [left, right])).get(0)![0], left);
  host.goesOn = false;
  const swapped = voice.swap({ ...throughOf(' * 1.0 + 0.0'), signals: new Map([['x', { kind: 'left', value: 0 }]]) }, undefined);
  assert.deepEqual((await host.render(8, [left, right])).get(0)![0], left);
  await swapped;
  voice.signal('x', { kind: 'right', value: 0 });
  assert.deepEqual((await host.render(8, [left, right])).get(0)![0], right);
  // The device is gone, or was never there.
  assert.equal(peak((await host.render(8)).get(0)![0]), 0);
});

test('a key is heard at its own frame, and two that hold it both have to let it go', async () => {
  const host = audio();
  const voice = await host.play(sound(audition(GATE, 'gate')));
  await host.render(8);
  let frame = 8 * 128;
  const render = async (blocks: number) => {
    const out = (await host.render(blocks)).get(0)![0];
    const turns = [...out.keys()].filter((i) => out[i]! > 0.1 !== (out[i - 1] ?? before) > 0.1).map((i) => frame + i);
    before = out.at(-1)!;
    frame += blocks * 128;
    return turns;
  };
  let before = 0;
  // The way of the first one says how long all of them wait.
  voice.send('m', noteOn(60), { by: 2, at: frame - 300 });
  assert.deepEqual(await render(4), [frame - 4 * 128]);
  voice.send('m', noteOff(60), { by: 2, at: frame - 250 });
  const [off] = await render(4);
  assert.equal(off, frame - 4 * 128 - 250 + 300);
  voice.send('m', noteOn(60), { by: 2, at: frame - 90 });
  assert.deepEqual(await render(4), [frame - 4 * 128 - 90 + 300]);
  voice.send('m', noteOn(60));
  voice.send('m', noteOff(60), { by: 2, at: frame });
  await render(8);
  assert.ok(before > 0.1, 'the page still holds it');
  voice.send('m', noteOff(60));
  await render(8);
  assert.equal(before, 0);
});
