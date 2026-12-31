// What a flow is told of the one clock (KT-35), through the real audio thread.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Course } from '../src/audio/clock.ts';
import { FlowRunner } from '../src/audio/runner.ts';
import { readTable } from '../src/audio/table.ts';
import type { Tree } from '../src/compiler/protocol.ts';
import { insideOf, readingOf } from '../src/wiring/probes.ts';
import { withKnobs } from '../src/wiring/knobs.ts';
import { FlowWindow } from '../src/window/flow-window.ts';
import { audition, check, example, request, single } from './compiler.ts';
import { NodeAudio, peak } from './node-audio.ts';

const open: NodeAudio[] = [];
after(() => Promise.all(open.map((a) => a.close())));
const audioAt = (rate = 48000) => {
  const audio = new NodeAudio(rate);
  open.push(audio);
  return audio;
};
const soundOf = (wasm: Uint8Array<ArrayBuffer>) => {
  const module = new WebAssembly.Module(wasm);
  return { module, table: readTable(module).flows[0]!, values: new Map(), signals: new Map() };
};
const RATES = [44100, 48000, 96000];

const song = example('song');
/** The song, and a flow that has 1 at each step of the table and nothing between. */
const steps: Tree = {
  ...song,
  'steps.onsa': `use clock.{divide, keep, swing}
use seq.drum_table
use std.transport

pub flow hats(t: transport.Event at event, @host(beat) beat: F64 at param, @host(tempo) tempo: F64 at param) -> F32 at sample {
  let now = transport.playhead~(t, beat, tempo)
  let hits = drum_table~(now.beat, now.playing)
  if hits.hat { 1.0 } else { 0.0 }
}

pub flow slow(t: transport.Event at event, @host(beat) beat: F64 at param, @host(tempo) tempo: F64 at param) -> F32 at sample {
  let now = transport.playhead~(t, beat, tempo)
  let hits = drum_table~(divide~(keep~(swing~(now.beat, 0.5), now.playing), 3.0), now.playing)
  if hits.hat { 1.0 } else { 0.0 }
}
`,
};
const hats = audition(steps, 'steps.hats');
const HATS = [2, 6, 7, 10, 13, 14];

/** The frames at which a flow puts out what is not 0, from the one where the clock was told. */
async function struck(wasm: Uint8Array<ArrayBuffer>, rate: number, course: Course, blocks: number): Promise<number[]> {
  const audio = audioAt(rate);
  await audio.play(soundOf(wasm));
  await audio.render(16);
  audio.conduct({ playing: true, ...course });
  const [left] = (await audio.render(blocks)).get(0)!;
  return [...left].flatMap((v, i) => (v !== 0 ? [i] : []));
}

test('a sequencer in the code strikes at the very sample of its step, at every rate and tempo', async () => {
  for (const rate of RATES) {
    for (const tempo of [90, 120, 133.33]) {
      const long = 15 * rate / tempo;
      const blocks = Math.ceil(32 * long / 128) - 1;
      const want = [...HATS, ...HATS.map((s) => 16 + s)].map((s) => Math.ceil(s * long - 1e-3));
      assert.deepEqual(await struck(hats, rate, { tempo }, blocks), want, `${rate} Hz, ${tempo}`);
    }
  }
});

test('a loop goes back in the middle of a block, and the steps after it are where they belong', async () => {
  for (const rate of RATES) {
    const tempo = 133.33;
    // Three beats: the steps 0 to 11.
    const long = 15 * rate / tempo;
    const turn = Math.ceil(12 * long - 1e-3);
    const want = [2, 6, 7, 10].map((s) => Math.ceil(s * long - 1e-3));
    const found = await struck(hats, rate, { tempo, loop: [0, 3] }, Math.ceil(2 * turn / 128) - 1);
    assert.deepEqual(found.slice(0, 4), want);
    for (const [i, at] of found.slice(4).entries()) assert.ok(Math.abs(at - want[i]! - 12 * long) <= 1, `${at}`);
    assert.equal(found.length, 8);
  }
});

test('the times that a flow makes of the one clock are the same however the blocks are cut', () => {
  const wasm = audition(steps, 'steps.slow');
  const table = readTable(new WebAssembly.Module(wasm)).flows[0]!;
  const at = (host: string) => table.params!.fields.find((f) => f.host === host)!.offset;
  const run = (cut: number) => {
    const runner = new FlowRunner(new WebAssembly.Module(wasm), table, 44100, 2048);
    const out: number[] = [];
    const [step, last] = [97.3 / (60 * 44100), 44100 * 20];
    runner.send({ input: 0, value: 1 });
    runner.set('F64', at('tempo'), 97.3);
    for (let i = 0; i < last; i += cut) {
      runner.set('F64', at('beat'), i * step);
      assert.ok(runner.process(cut));
      const block = new Float32Array(cut);
      runner.readOutput(0, block, cut);
      block.forEach((v, k) => { if (v !== 0) out.push(i + k); });
    }
    return out.filter((i) => i < last);
  };
  const whole = run(128);
  assert.ok(whole.length > 8);
  assert.deepEqual(run(1021), whole);
  assert.deepEqual(run(37), whole);
});

test('a flow hears how the play begins, stops and goes on, and where it is', async () => {
  const text = `use std.transport

pub flow told(
  t: transport.Event at event,
  @host(beat) beat: F64 at param, @host(tempo) tempo: F64 at param, @host(bar_start) bar: F64 at param,
  @host(sig_num) num: U16 at param, @host(sig_den) den: U16 at param,
) -> [F64; 2] at sample {
  let e = t at sample
  let state = if transport.is_start(e) { 1.0 } else if transport.is_continue(e) { 2.0 } else { 0.0 }
  [state + 10.0 * bar + 1000.0 * tempo, beat + 100.0 * (num as F64) + 10.0 * (den as F64)]
}
`;
  const audio = audioAt();
  await audio.play(soundOf(audition(single(text), 'told')));
  await audio.render(8);
  const now = async (blocks = 1) => (await audio.render(blocks)).get(0)!.map((side) => side.at(-1)!);
  assert.deepEqual(await now(), [120000, 440]);
  audio.conduct({ playing: true });
  assert.deepEqual(await now(), [120001, 440]);
  // 375 blocks are a second, and two beats.
  assert.deepEqual(await now(1125 + 1), [120001 + 40, 440 + 1126 * 128 / 24000].map(Math.fround));
  audio.conduct({ playing: false });
  await now();
  const [state] = await now();
  assert.equal(state, 120040);
  audio.conduct({ playing: true, meter: [3, 8], tempo: 60 });
  assert.equal((await now())[0], 60002 + 60);
  audio.conduct({ playing: false });
  audio.conduct({ beat: 0 });
  assert.equal((await now())[0], 60000);
  audio.conduct({ playing: true });
  assert.equal((await now())[0], 60001);
});

test('all that sounds has the same time, also what begins later', async () => {
  const audio = audioAt();
  audio.conduct({ playing: true, tempo: 131 });
  await audio.play(soundOf(hats));
  await audio.render(500);
  await audio.play(soundOf(hats));
  // Until the fade of the second one is over.
  await audio.render(8);
  const both = await audio.render(600);
  assert.ok(peak(both.get(0)![0]) === 1);
  assert.deepEqual(both.get(1)![0], both.get(0)![0]);
});

test('the page hears where the clock is, and which word of its own it has heard', async () => {
  const audio = audioAt();
  const heard: { beat: number; playing: boolean; told: number }[] = [];
  audio.follow((at) => heard.push(at));
  await audio.render(100);
  // Its words come by another way than the sound.
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(heard, [{ beat: 0, playing: false, told: 0 }]);
  audio.conduct({ playing: true });
  await audio.render(375);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(heard.length > 50 && heard.length < 120, String(heard.length));
  assert.ok(Math.abs(heard.at(-1)!.beat - 2) < 0.03);
  assert.equal(heard.at(-1)!.told, 1);
});

/** The song in a window, with the blocks counted by hand. */
async function playing(files: Tree, flow = 'song.song', rate = 48000) {
  const audio = audioAt(rate);
  audio.goesOn = false;
  let text = files;
  const window = new FlowWindow(flow, { request: async (q) => request(q) }, audio, async () => {
    const { shapes, diagnostics } = check(text);
    assert.deepEqual(diagnostics, []);
    return { ...withKnobs(shapes.find((s) => s.path === flow)!, shapes, text), shapes };
  });
  await window.play();
  await audio.render(8);
  audio.conduct({ playing: true, tempo: 140, loop: [0, 7] });
  const out: number[] = [];
  const go = async (blocks: number) => { for (const [left] of (await audio.render(blocks)).values()) for (const v of left) out.push(v); };
  return {
    window, audio, out, go,
    async edit(next: Tree) {
      text = next;
      let done = false;
      const built = window.rebuild().finally(() => { done = true; });
      for (let i = 0; !done && i < 2000; i++) {
        await go(1);
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      await built;
    },
  };
}
const with2 = (files: Tree, from: string, to: string): Tree => {
  assert.ok(files['song.onsa']!.includes(from), from);
  return { ...files, 'song.onsa': files['song.onsa']!.replace(from, to) };
};

test('while it plays, an edit that is not to be heard is not heard, to the bit, and notes from the page neither', async () => {
  const edited = with2(song, '  let hits', '  let more = divide~(now.beat, 7.0)\n  let _ = more\n  let hits');
  for (const rate of [48000, 96000]) {
    const [one, two] = [await playing(song, undefined, rate), await playing(song, undefined, rate)];
    await one.go(300);
    await two.go(300);
    two.window.send('lead_notes', 0x904564);
    one.window.send('lead_notes', 0x904564);
    await two.edit(edited);
    // In the middle of the ten milliseconds in which both versions are heard.
    two.window.send('lead_notes', 0x904864);
    await two.go(1);
    const at = two.out.length / 128 - 1;
    await one.go(at - 300);
    one.window.send('lead_notes', 0x904864);
    await one.go(1);
    await two.go(1200);
    await one.go(1200);
    assert.equal(two.audio.along.length, 1);
    assert.ok(two.audio.along[0]);
    assert.ok(peak(Float32Array.from(one.out)) > 0.1);
    const differs = one.out.findIndex((v, i) => v !== two.out[i]);
    assert.equal(differs, -1, `${rate} Hz, frame ${differs} of ${one.out.length}`);
  }
});

test('a part that is put in while the song plays hears that it plays', async () => {
  // The drums get a clock of their own, which begins with nothing known.
  const it = await playing(with2(song, 'bass_line~(now.beat, now.playing, 7)', 'bass_line~(0.0 * now.beat, false, 7)'));
  await it.go(300);
  await it.edit(with2(with2(song, 'bass_line~(now.beat, now.playing, 7)', 'bass_line~(0.0 * now.beat, false, 7)'), '  let drums_clock = divide~(now.beat, 1.0)\n  let hits = drum_table~(drums_clock, now.playing)', '  let again = transport.playhead~(t, beat, tempo)\n  let hits = drum_table~(again.beat, again.playing)'));
  await it.go(20);
  it.out.length = 0;
  await it.go(800);
  assert.ok(peak(Float32Array.from(it.out)) > 0.1);
});

test('looked into sample by sample, a flow that plays sounds the same to the bit', async () => {
  const { shapes } = check(steps);
  const answer = request({ cmd: 'audition', files: steps, flow: 'steps.hats', probes: true });
  const sound = soundOf(Object.values(answer.files!)[0]!);
  const inside = insideOf(answer.probes!, shapes);
  const reading = readingOf(inside, { path: '', signal: 'now', leaf: 'beat' })!;
  assert.ok(reading.fine);
  const out: number[][] = [];
  for (const look of [false, true]) {
    const audio = audioAt();
    const voice = await audio.play(sound);
    let seen = 0;
    if (look) voice.read([reading], (values) => { seen += values[0]?.length ?? 0; });
    await audio.render(8);
    audio.conduct({ playing: true, tempo: 171, loop: [0, 3.3] });
    out.push([...(await audio.render(900)).get(0)![0]]);
    if (look) assert.ok(seen > 0);
  }
  assert.ok(out[0]!.includes(1));
  assert.deepEqual(out[1], out[0]);
});
