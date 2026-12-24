// The devices (KT-47, KT-48), without any: what is done when one comes or goes, and when a key is heard.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Coming } from '../src/audio/notes.ts';
import { KeyHolds, PAGE, noteOff, noteOn } from '../src/audio/notes.ts';
import { SignalSource } from '../src/audio/signals.ts';
import type { SignalKind } from '../src/audio/signals.ts';
import { Meeting, Steady } from '../src/audio/steady.ts';
import { Echo } from '../src/audio/way.ts';
import type { Stroke } from '../src/host/host.ts';
import type { FlowWindow } from '../src/window/flow-window.ts';
import { MidiDesk } from '../src/window/midi-desk.ts';
import { SoundDesk } from '../src/window/sound-desk.ts';
import { NodeAudio } from './node-audio.ts';
import { NodeMidi } from './node-midi.ts';

const open: NodeAudio[] = [];
after(() => Promise.all(open.map((a) => a.close())));
const nodeAudio = () => {
  const audio = new NodeAudio();
  open.push(audio);
  return audio;
};
const drawer = (text?: string) => ({ text, read() { return this.text; }, write(next: string) { this.text = next; } });

test('an input hears the side of the device that was chosen for it, and nothing while there is none', () => {
  const [left, right] = [Float32Array.of(1, 2), Float32Array.of(10, 20)];
  const heard = (kind: SignalKind, incoming: Float32Array[]) => {
    const [out, second] = [new Float32Array(2).fill(9), new Float32Array(2).fill(9)];
    new SignalSource({ kind, value: 0 }, 48000).fill(out, second, 2, incoming);
    return [[...out], [...second]];
  };
  assert.deepEqual(heard('left', [left, right])[0], [1, 2]);
  assert.deepEqual(heard('right', [left, right])[0], [10, 20]);
  assert.deepEqual(heard('sum', [left, right])[0], [11, 22]);
  assert.deepEqual(heard('sides', [left, right]), [[1, 2], [10, 20]]);
  // One microphone is on both sides, and is not twice as loud in both together.
  for (const kind of ['left', 'right', 'sum'] as const) assert.deepEqual(heard(kind, [left])[0], [1, 2], kind);
  assert.deepEqual(heard('sum', []), [[0, 0], [0, 0]]);
  assert.deepEqual([...left, ...right], [1, 2, 10, 20]);
});

test('the way out and back is measured to the frame, on the side where it comes back', () => {
  for (const [rate, late] of [[48000, 1234], [96000, 4801]] as const) {
    const echo = new Echo(rate);
    const line = new Float32Array(rate);
    for (let at = 0, on = true; on; at += 128) {
      const output = [new Float32Array(128), new Float32Array(128)];
      on = echo.block([new Float32Array(128), line.slice(at, at + 128)], output, 128);
      line.set(output[1]!.map((v) => -0.1 * v), at + late);
    }
    assert.equal(Echo.way(echo.heard, rate), late);
  }
  assert.equal(Echo.way([new Float32Array(9000)], 48000), undefined);
  assert.equal(Echo.way([], 48000), undefined);
});

test('keys keep their distance, though the way to the sound is now longer and now shorter', () => {
  const steady = new Steady(48000);
  const ways = [200, 330, 140, 380, 90, 260, 310, 150];
  const placed: number[] = [];
  for (let round = 0; round < 4; round++) ways.forEach((way, i) => {
    const struck = 10000 * (8 * round + i);
    const now = Math.ceil((struck + way) / 128) * 128;
    const frame = steady.place(struck, now);
    assert.ok(frame >= now, 'it is not played before it is known');
    placed.push(frame - struck);
  });
  const settled = placed.slice(8);
  assert.equal(new Set(settled).size, 1, `${settled}`);
  assert.ok(settled[0]! < 380 + 128);
  // One that was held up for long is played at once, and those after it do not wait for the like of it.
  const [struck, now] = [1_000_000, 1_000_000 + 9600];
  assert.equal(steady.place(struck, now), now);
  assert.ok(steady.place(1_100_000, 1_100_000 + 200) - 1_100_000 <= 90 + 128 + 384);
  // Without a time it is played at once, and never before one that came earlier.
  assert.equal(steady.place(undefined, 2_000_000), 2_000_000);
  const late = steady.place(2_010_000, 2_010_100);
  assert.ok(steady.place(undefined, 2_010_100) >= late);
});

test('the clocks of the page and of the sound are brought together, and anew after a rest', () => {
  const meeting = new Meeting();
  assert.equal(meeting.at(5), undefined);
  for (const [i, wrong] of [0.3, -0.4, 0.1, 0, 0.2, -0.1, 0].entries()) meeting.look(1 + i, 6000 + 1000 * i + wrong);
  assert.ok(Math.abs(meeting.at(7500)! - 2.5) < 0.00015);
  meeting.look(20, 90000);
  assert.equal(meeting.at(91000), 21);
});

test('a key that several hold ends with the last of them, and never goes down twice', () => {
  const holds = new KeyHolds();
  const [device, other] = [2, 3];
  const say = (...events: [number, number | undefined][]) => {
    const all: Coming[] = events.map(([value, by], frame) => ({ frame, input: 'm', value, ...(by !== undefined && { by }) }));
    holds.sift(all, new Set(['m']));
    return all.map(({ value }) => value);
  };
  const [on, off] = [noteOn(60), noteOff(60)];
  assert.deepEqual(say([on, undefined], [on, device], [off, undefined], [off, device]), [on, off, on, off]);
  assert.deepEqual(say([on, PAGE], [on, other], [on, device], [off, other], [off, PAGE]), [on, off, on, off, on]);
  assert.deepEqual(say([off, device]), [off]);
  // A device that strikes twice and lets go once. A note on without velocity is an end.
  assert.deepEqual(say([on, device], [on, device], [noteOn(60, 0), device]), [on, off, on, noteOn(60, 0)]);
  // Another channel is another key, and what is no key passes.
  assert.deepEqual(say([on, device], [off | 0x10000, other], [0xb04000, other], [off, device]), [on, off | 0x10000, 0xb04000, off]);
  // An input that takes numbers can have any of them.
  const numbers: Coming[] = [{ frame: 0, input: 'n', value: on }, { frame: 0, input: 'n', value: on }];
  holds.sift(numbers, new Set(['m']));
  assert.equal(numbers.length, 2);
  // It is the same key when its input has another name.
  say([on, device], [on, PAGE]);
  holds.rename(new Map([['m', 'k']]));
  const renamed: Coming[] = [{ frame: 0, input: 'k', value: off, by: device }, { frame: 1, input: 'k', value: off, by: PAGE }];
  holds.sift(renamed, new Set(['k']));
  assert.deepEqual(renamed.map((e) => e.frame), [1]);
});

const [box, mic, phones] = [{ id: 'b', name: 'UR22' }, { id: 'm', name: 'Mic' }, { id: 'p', name: 'Phones' }];

test('the devices are chosen by hand and remembered, and what comes in is opened anew each time', async () => {
  const [audio, kept] = [nodeAudio(), drawer()];
  audio.there = { inlets: [mic, box], outlets: [box, phones], usual: 'speaker' };
  audio.outlets = 4;
  audio.permitted = false;
  const desk = new SoundDesk(audio, kept);
  await desk.look();
  assert.equal(desk.known, false);
  await desk.permit();
  assert.deepEqual(desk.outlets.map((d) => d.name), ['UR22', 'Phones']);
  await desk.chooseOutlet(box);
  desk.setSides(2, 3);
  desk.chooseInlet(box);
  assert.deepEqual([audio.outlet, audio.sides, audio.inlet], ['b', [2, 3], undefined]);
  await desk.open();
  assert.equal(audio.inlet?.id, 'b');
  assert.deepEqual([desk.inlet?.channels, desk.output?.outlets, desk.news], [2, 4, undefined]);
  desk.close();
  assert.deepEqual([audio.inlet, desk.inlet, desk.incoming], [undefined, undefined, []]);

  // The next day. The ids are others, because the browser forgot them.
  const next = nodeAudio();
  next.there = { inlets: [{ id: 'x', name: 'UR22' }], outlets: [{ id: 'y', name: 'UR22' }], usual: 'speaker' };
  const again = new SoundDesk(next, kept);
  await again.look();
  assert.deepEqual([next.outlet, next.sides, next.inlet, again.news], ['y', [2, 3], undefined, undefined]);
  await again.open();
  assert.equal(next.inlet?.id, 'x');
});

test('a device that is gone stops nothing: the sound goes out elsewhere, and comes back with the device', async () => {
  const audio = nodeAudio();
  audio.there = { inlets: [mic, box], outlets: [box], usual: 'speaker' };
  const desk = new SoundDesk(audio, drawer());
  await desk.look();
  await desk.chooseOutlet(box);
  desk.chooseInlet(mic);
  desk.setSides(1, 0);
  await desk.open();
  // The microphone is another device, and would be beside the speaker now.
  audio.plug({ outlets: [], inlets: [mic] });
  await desk.look();
  assert.deepEqual([audio.outlet, audio.sides, audio.inlet, desk.lost], [undefined, [0, 1], undefined, true]);
  assert.match(desk.news!, /「UR22」がつながっていない.*入力を切りました/);
  audio.plug({ outlets: [box], inlets: [mic, box] });
  await desk.look();
  assert.deepEqual([audio.outlet, audio.sides, audio.inlet, desk.lost], ['b', [1, 0], undefined, false]);
  assert.equal(desk.news?.includes('つながりました'), true);
  desk.dismiss();
  assert.equal(desk.news, undefined);

  // The one that comes in is gone alone.
  desk.chooseInlet(box);
  await desk.open();
  audio.plug({ inlets: [mic] });
  await desk.look();
  assert.equal(desk.inlet, undefined);
  assert.match(desk.news!, /入口の「UR22」が外れた/);
  await desk.open();
  assert.match(desk.news!, /つながっていません/);
  assert.equal(audio.inlet, undefined);
});

test('the headphones are pulled out: what comes in does not go to the speaker', async () => {
  const audio = nodeAudio();
  audio.there = { inlets: [mic], outlets: [phones], usual: 'Phones' };
  const desk = new SoundDesk(audio, drawer());
  await desk.look();
  await desk.open();
  assert.ok(desk.inlet);
  audio.plug({ outlets: [], usual: 'speaker' });
  await desk.look();
  assert.equal(desk.inlet, undefined);
  assert.match(desk.news!, /ハウリング/);
});

test('what cannot be done is said, and changes nothing', async () => {
  const audio = nodeAudio();
  audio.there = { inlets: [mic], outlets: [box], usual: 'speaker' };
  const desk = new SoundDesk(audio, drawer('{broken'));
  await desk.look();
  await desk.chooseOutlet({ id: 'none', name: 'None' });
  assert.match(desk.news!, /「None」で鳴らせません/);
  assert.equal(desk.outlet, undefined);
  audio.openInlet = async () => { throw new DOMException('no', 'NotAllowedError'); };
  await desk.open();
  assert.match(desk.news!, /マイクの許可/);
  assert.deepEqual([desk.inlet, desk.opening], [undefined, false]);
  audio.openInlet = async () => ({ channels: 1, latency: undefined, touched: ['エコー除去'] });
  await desk.open();
  assert.match(desk.news!, /エコー除去/);
});

test('shut while the browser still asks: it stays shut', async () => {
  const audio = nodeAudio();
  const desk = new SoundDesk(audio, drawer());
  let give = () => {};
  audio.openInlet = (id, ended) => new Promise((resolve) => { give = () => { audio.inlet = { id, ended }; resolve(audio.opened); }; });
  const opened = desk.open();
  assert.equal(desk.opening, true);
  desk.close();
  give();
  await opened;
  assert.deepEqual([desk.inlet, audio.inlet, desk.opening], [undefined, undefined, false]);
});

interface Sent { flow: string; input: string; value: number; stroke: Stroke | undefined }
function flows(...all: [string, string | undefined][]) {
  const sent: Sent[] = [];
  const models = all.map(([flow, keyed]) => ({ flow, keyed, send: (input: string, value: number, stroke?: Stroke) => void sent.push({ flow, input, value, stroke }) }) as unknown as FlowWindow);
  return { sent, models, words: () => sent.splice(0).map((s) => `${s.flow}.${s.input} ${s.value.toString(16)}`) };
}
const [keys, pads] = [{ id: '1', name: 'Keystep' }, { id: '2', name: 'Pads' }];

test('the keys of a device go to the window in front that takes them, or always to one, and are let go where they went down', async () => {
  const [midi, kept] = [new NodeMidi(), drawer()];
  midi.there = [keys, pads];
  const { sent, models, words } = flows(['mix', undefined], ['lead', 'm'], ['bass', 'n']);
  let front = models;
  const desk = new MidiDesk(midi, { frameAt: (t) => 48 * t }, kept, () => front);
  await desk.start();
  midi.play('1', noteOn(60), 10);
  assert.deepEqual(sent[0]!.stroke, { by: 2, at: 480 });
  assert.deepEqual(words(), ['lead.m 903c64']);
  // Another window comes to the front while the key is down.
  front = [models[2]!, models[1]!];
  midi.play('1', noteOff(60));
  midi.play('1', noteOn(62));
  midi.play('1', noteOn(62, 0));
  assert.deepEqual(words(), ['lead.m 803c00', 'bass.n 903e64', 'bass.n 903e00']);
  desk.setAim(pads, { flow: 'lead', input: 'k' });
  midi.play('2', noteOn(36));
  assert.equal(sent[0]!.stroke!.by, 3);
  assert.deepEqual(words(), ['lead.k 902464']);
  desk.setAim(pads, 'none');
  midi.play('2', noteOff(36));
  midi.play('2', noteOn(37));
  assert.deepEqual(words(), ['lead.k 802400']);
  // Its window is not there.
  desk.setAim(pads, { flow: 'gone', input: 'k' });
  midi.play('2', noteOn(37));
  assert.deepEqual(words(), []);
  desk.setSteady(false);
  midi.play('1', noteOn(60), 10);
  assert.equal(sent[0]!.stroke!.at, undefined);

  // The next day the browser asks nothing, and all is as it was.
  const again = new MidiDesk(midi, { frameAt: () => undefined }, kept, () => front);
  await again.again();
  assert.deepEqual([again.open, again.steady, again.aim(pads), again.aim(keys)], [true, false, { flow: 'gone', input: 'k' }, 'front']);
});

test('a device that is pulled out lets go of its keys and of its pedal, and plays again when it is back', async () => {
  const midi = new NodeMidi();
  midi.there = [keys, pads];
  const { models, words } = flows(['lead', 'm']);
  const desk = new MidiDesk(midi, { frameAt: () => undefined }, drawer(), () => models);
  await desk.start();
  for (const message of [noteOn(60), noteOn(64) | 0x10000, 0xb0407f]) midi.play('1', message);
  midi.play('2', noteOn(70));
  words();
  midi.plug(pads);
  assert.deepEqual(words(), ['lead.m 803c00', 'lead.m 814000', 'lead.m b04000']);
  midi.plug(pads, keys);
  midi.play('1', noteOn(60));
  assert.deepEqual(words(), ['lead.m 903c64']);
});

test('without the permission nothing is heard, and it says why', async () => {
  const midi = new NodeMidi();
  const desk = new MidiDesk(midi, { frameAt: () => undefined }, drawer(), () => []);
  await desk.again();
  assert.equal(desk.open, false);
  midi.open = async () => { throw new DOMException('no', 'NotAllowedError'); };
  await desk.start();
  assert.equal(desk.open, false);
  assert.match(desk.trouble!, /MIDI の許可/);
});
