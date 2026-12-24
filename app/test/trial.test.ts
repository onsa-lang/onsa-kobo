// What the trial of the devices finds out by itself (KT-47). The devices are at the user's.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FromEar, ToEar } from '../src/trial/ear.ts';
import { click, findClick } from '../src/audio/way.ts';
import { spread } from '../src/trial/measure.ts';

const noise = (long: number, level: number) => {
  let s = 1;
  return Float32Array.from({ length: long }, () => level * ((s = (s * 48271) % 2147483647) / 2147483647 * 2 - 1));
};

test('a click is found in what comes back, also upside down and in noise, and not where there is none', () => {
  const shape = click(48000);
  for (const [gain, hiss] of [[1, 0], [-0.1, 0.001], [0.05, 0.002]] as const) {
    const heard = noise(20000, hiss);
    shape.forEach((v, i) => { heard[1234 + i]! += gain * v; });
    assert.equal(findClick(heard, shape), 1234, `${gain} in ${hiss}`);
  }
  assert.equal(findClick(noise(20000, 0.01), shape), undefined);
  assert.equal(findClick(new Float32Array(20000), shape), undefined);
  assert.equal(spread([3, 1, 2]), '真ん中 2.0 ms（1.0 〜 3.0、3 回）');
});

test('the ear puts nothing out by itself, and measures the way from an outlet to an input', async () => {
  let Ear: (new () => { process(i: Float32Array[][], o: Float32Array[][]): boolean }) | undefined;
  const told: FromEar[] = [];
  const port = { postMessage: (m: FromEar) => void told.push(m), onmessage: null as ((e: { data: ToEar }) => void) | null };
  Object.assign(globalThis, {
    sampleRate: 48000,
    AudioWorkletProcessor: class { port = port; },
    registerProcessor: (_: string, made: typeof Ear) => { Ear = made; },
  });
  await import('../src/trial/ear.ts');
  const ear = new Ear!();
  // A cable from outlet 2 to input 1, three blocks and a half long.
  const LATE = 448;
  const line = new Float32Array(48000 * 2);
  let frame = 0;
  let out = 0;
  const run = (seconds: number) => {
    for (const end = frame + seconds * 48000; frame < end; frame += 128) {
      const outputs = [0, 1, 2, 3].map(() => new Float32Array(128));
      ear.process([[line.slice(frame, frame + 128), noise(128, 0.001)]], [outputs]);
      line.set(outputs[1]!, frame + LATE);
      out = Math.max(out, ...outputs.flatMap((o) => [...o].map(Math.abs)));
    }
  };
  run(0.3);
  assert.equal(out, 0);
  const [first] = told as Extract<FromEar, { type: 'peaks' }>[];
  assert.deepEqual([first!.outs, first!.peaks.length, first!.peaks[0]], [4, 2, 0]);
  told.length = 0;
  port.onmessage!({ data: { type: 'click', channel: 1 } });
  run(0.7);
  const heard = told.find((m) => m.type === 'heard')!;
  assert.equal(findClick(heard.sides[0]!, click(48000)), LATE);
  assert.equal(findClick(heard.sides[1]!, click(48000)), undefined);
});
