// The screen of a flow that is a flow itself (KD-23), with the example `face`.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Tree } from '../src/compiler/protocol.ts';
import { MemoryFolder } from '../src/project/memory.ts';
import { Project } from '../src/project/project.ts';
import { SongFile } from '../src/project/song-file.ts';
import { edgeOf, nearScreens, screenOf } from '../src/wiring/screen.ts';
import { Live } from '../src/window/live.ts';
import { check, example, request } from './compiler.ts';
import { NodeAudio, peak } from './node-audio.ts';
import { openPage } from './page.ts';

const audios: NodeAudio[] = [];
after(() => Promise.all(audios.map((a) => a.close())));

async function screen(files: Tree = example('face')) {
  const audio = new NodeAudio();
  audios.push(audio);
  const live = new Live({ request: async (q) => request(q) }, audio, { shown: () => ['tone.tone'], checked() {}, recalled() {} });
  const project = await Project.open(new MemoryFolder('p', { ...files }));
  await live.open(project, new SongFile(project));
  await live.rebuild();
  const model = live.model('tone.tone');
  const face = live.screen(model);
  const told: string[] = [];
  face.open({ changed: () => told.push('changed'), turned: () => told.push('turned'), kept: () => told.push('kept') });
  await face.follow();
  for (let i = 0; i < 200 && (face.coming || told.length === 0); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  told.splice(0, told.length, 'changed');
  let now = 0;
  return {
    live, project, model, face, told, audio,
    /** A frame of a screen with 60 of them in a second. */
    frame: () => face.frame(now += 1 / 60),
    value: (id: string) => model.value(model.knobs.find((k) => k.id === id)!),
    async edit(path: string, from: string, to: string) {
      const { text } = project.file(path)!;
      assert.ok(text.includes(from), from);
      told.length = 0;
      project.edit(path, text.replace(from, to));
      await live.recheck();
      for (let i = 0; i < 400 && !told.includes('changed'); i++) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.ok(told.includes('changed'));
    },
  };
}
const near = (a: number, b: number) => assert.ok(Math.abs(a / b - 1) < 1e-4, `${a} is not ${b}`);

/** The heights of the boxes and of the points of the lines. */
function drawn(words: Float32Array) {
  const [bars, lines]: [number[], number[][]] = [[], []];
  for (let at = 4; at < words[1]!;) {
    const op = words[at]!;
    if (op === 2) bars.push(words[at + 5]!);
    if (op === 7) lines.push(Array.from({ length: words[at + 2]! }, (_, i) => words[at + 4 + 2 * i]!));
    at += op === 7 ? 3 + 2 * words[at + 2]! : [0, 6, 6, 8, 6, 5, 6][op]!;
  }
  return { bars, lines };
}

test('a hand on the picture turns the knob of the sound, and nothing else', async () => {
  const s = await screen();
  const picture = s.frame()!;
  assert.deepEqual([...picture.slice(2, 4)], [188, 220]);
  assert.ok(picture[1]! < picture.length);
  s.frame();
  assert.deepEqual(s.told, ['changed'], 'a screen at rest turns nothing');

  s.face.touch('down', 80, 90);
  s.frame();
  assert.equal(s.value('cutoff'), 600);
  s.face.touch('move', 80, 72);
  s.frame();
  near(s.value('cutoff'), 600 * 100 ** 0.1);
  assert.equal(s.told.includes('kept'), false, 'not while it is held');
  s.face.touch('up', 80, 72);
  s.frame();
  assert.deepEqual(s.told, ['changed', 'turned', 'kept']);
  assert.deepEqual([s.value('pitch'), s.value('level')], [110, -12]);
  assert.deepEqual(Object.keys(s.model.turned), ['cutoff']);

  // Beside the knob.
  for (const [kind, y] of [['down', 10], ['move', 60], ['up', 60]] as const) s.face.touch(kind, 10, y);
  s.frame();
  assert.equal(s.told.length, 3);

  // Pressed, turned and let go between two frames.
  const before = s.value('cutoff');
  for (const [kind, y] of [['down', 90], ['move', 108], ['up', 108]] as const) s.face.touch(kind, 80, y);
  s.frame();
  near(s.value('cutoff'), before / 100 ** 0.1);
  assert.deepEqual(s.told.slice(3), ['turned', 'kept']);
});

test('what is turned on the picture is heard, and the picture shows what is heard', async () => {
  const s = await screen();
  s.model.watch(true);
  await s.model.play();
  const sound = async () => peak([...(await s.audio.render(60)).values()].at(-1)![0]!);
  await sound();
  const bright = await sound();
  assert.ok(bright > 0.05);
  s.face.touch('down', 80, 90);
  s.face.touch('move', 80, 290);
  s.frame();
  assert.equal(s.value('cutoff'), 80);
  await sound();
  assert.ok(await sound() < bright * 0.8);
  const { bars, lines } = drawn(s.frame()!);
  assert.ok(bars.at(-1)! > 20);
  assert.equal(lines[0]!.length, 128);
  assert.ok(Math.max(...lines[0]!) - Math.min(...lines[0]!) > 5, 'the wave');
});

test('the knob stays in the hand when the code of the screen changes under it', async () => {
  const files = example('face');
  const s = await screen({ ...files, 'tone_face.onsa': files['tone_face.onsa']!.replace(/\ntest [^]*/, '\n') });
  s.face.touch('down', 80, 90);
  s.face.touch('move', 80, 72);
  s.frame();
  await s.edit('tone_face.onsa', '  let loud = falling~(highest(wave))', '  let slow = falling~(turn.place)\n  let loud = falling~(highest(wave)) + 0.0 * slow');
  assert.equal(s.face.problem, undefined);
  s.face.touch('move', 80, 54);
  s.frame();
  near(s.value('cutoff'), 600 * 100 ** 0.2);

  // An error leaves it as it is, and a knob more in the sound needs no word in the screen.
  s.project.edit('tone.onsa', s.project.file('tone.onsa')!.text.replace('level: F32 at param', 'level F32 at param'));
  await s.live.recheck();
  assert.ok(s.frame());
  await s.edit('tone.onsa', '  level F32 at param,\n', '  level: F32 at param,\n  @param(default: true)\n  on: Bool at param,\n');
  s.face.touch('move', 80, 36);
  s.frame();
  near(s.value('cutoff'), 600 * 100 ** 0.3);
});

test('which flow is the screen of another, and why it cannot be', async () => {
  const files = example('face');
  const { shapes } = check(files);
  assert.equal(screenOf('tone.tone', shapes)?.path, 'tone_face.tone_face');
  assert.equal(screenOf('knob.knob', shapes), undefined);
  assert.equal(screenOf('voice.voice', check(example('first')).shapes), undefined);
  const { files: made, fields } = edgeOf(screenOf('tone.tone', shapes)!, 'tone.tone', files) as { files: Tree; fields: string[] };
  assert.deepEqual(fields, ['pitch', 'cutoff', 'level']);
  assert.equal(made['kobo_edge.onsa'], `use tone.{tone}
use tone_face.{tone_face, View}

pub flow kobo_edge(touch: U32 at event, p0: F32 at param, p1: F32 at param, p2: F32 at param, wave: [F32; 128] at sample) -> View at sample {
  tone_face~(touch, tone.Params { pitch: p0, cutoff: p1, level: p2 }, wave)
}
`);
  const other = await screen({ ...files, 'tone_face.onsa': files['tone_face.onsa']!.replace('wave: [F32; 128] at sample)', 'wave: [F32; 128] at sample, x: F32 at sample)').replace(/\ntest [^]*/, '\n') });
  assert.equal(other.face.problem, '画面の flow を使えません: x: F32 at sample は、画面の flow の入力にできません');
  assert.equal(other.face.there, false);
});

test('what is nearly a screen, or nearly a knob of it, is said', () => {
  const files = example('face');
  const near = (change: (text: string) => string) => {
    const now = { ...files, 'tone_face.onsa': change(files['tone_face.onsa']!.replace(/\ntest [^]*/, '\n')) };
    const { shapes, diagnostics } = check(now);
    assert.deepEqual(diagnostics, []);
    return { screen: screenOf('tone.tone', shapes)?.name, near: nearScreens('tone.tone', shapes, now).map((n) => n.text) };
  };
  assert.deepEqual(near((t) => t), { screen: 'tone_face', near: [] });
  assert.deepEqual(near((t) => t.replace('picture: Picture,', 'pictur: Picture,').replace('picture: picture(', 'pictur: picture(')), { screen: undefined, near: ['tone_face は、出力に picture という名前の絵の欄が無いので、tone の画面になりません（あるのは pictur）'] });
  assert.deepEqual(near((t) => t.replace('  cutoff: F32,', '  cutof: F32,').replace('View { cutoff:', 'View { cutof:')), { screen: 'tone_face', near: ['tone_face の出力の cutof は、tone のつまみの名前ではないので、何も回しません'] });
  assert.deepEqual(near((t) => t.replace('now: tone.Params at param', 'now: F32 at param').replace('now.cutoff', 'now')).near, ['tone_face は、tone.Params を param で受けていないので、tone の画面になりません']);
  assert.deepEqual(near((t) => `${t}\npub flow other(now: tone.Params at param) -> View at sample { View { cutoff: now.cutoff, picture: [0.0; 512] } }\n`), { screen: 'tone_face', near: ['other も tone の画面になれますが、出ているのは tone_face です'] });
  // A part of the screen, and a flow that has nothing to do with it.
  assert.deepEqual(near((t) => `${t}\npub flow other(now: tone.Params at param) -> F32 at sample { now.cutoff }\n`).near, []);
  assert.deepEqual(nearScreens('voice.voice', check(example('first')).shapes, example('first')), []);
});

test('a screen gets and turns the knobs in a struct, in an array and of an enum', async () => {
  const files: Tree = {
    'onsa.toml': '[package]\nname = "p"\nedition = "2026"\n',
    'kinds.onsa': `pub enum Mode: Ordinal {
  Low,
  Band,
  High,
}
pub struct Env {
  @param(min: 0.0, max: 5.0, default: 0.5)
  attack: F32,
  @param(default: Mode.High)
  mode: Mode,
}
`,
    'tone.onsa': `use kinds.{Env, Mode}

pub struct Band {
  @param(min: 20.0, max: 20000.0, default: 1000.0)
  freq: F32,
  @param(default: true)
  on: Bool,
}
pub flow tone(@host(tempo) bpm: F64 at param, env: Env at param, @param(default: Mode.Band) mode: Mode at param, eq: [Band; 3] at param) -> F32 at sample {
  if eq[1].on { eq[1].freq * env.attack } else { F32.from(bpm) }
}
`,
    'face.onsa': `use tone.tone

pub struct View {
  env_attack: F32,
  env_mode: U32,
  mode: U32,
  eq_freq: [F32; 3],
  eq_on: [Bool; 3],
  picture: [F32; 16],
}
pub flow face(touch: U32 at event, now: tone.Params at param) -> View at sample {
  let n = (touch at sample) & 3
  let _ = now.eq[0].on
  View {
    env_attack: if n > 0 { 2.0 } else { now.env.attack },
    env_mode: if n > 0 { 0 } else { now.env.mode.ordinal() },
    mode: if n > 0 { 2 } else { now.mode.ordinal() },
    eq_freq: if n > 0 { [now.eq[0].freq, 440.0, now.eq[2].freq] } else { [now.eq[0].freq, now.eq[1].freq, now.eq[2].freq] },
    eq_on: if n > 0 { [true, true, false] } else { [now.eq[0].on, now.eq[1].on, now.eq[2].on] },
    picture: [0.0; 16],
  }
}
`,
  };
  const { shapes, diagnostics } = check(files);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(nearScreens('tone.tone', shapes, files), []);
  const s = await screen(files);
  assert.equal(s.face.problem, undefined);
  s.frame();
  assert.deepEqual(s.told, ['changed'], 'it says what it was told');
  // The numbers of the knobs count each of them, and what the host gives.
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map((i) => s.face.knob(i)?.path), [undefined, 'env.attack', 'env.mode', 'mode', 'eq.0.freq', 'eq.0.on', 'eq.2.on']);
  assert.ok(s.model.knobs.every((k) => s.face.turns(k)));
  s.face.touch('up', 0, 0.75);
  s.frame();
  assert.deepEqual(s.model.turned, { 'env.attack': 2, 'env.mode': 0, mode: 2, 'eq.1.freq': 440, 'eq.2.on': 0 });
  assert.deepEqual(s.told, ['changed', 'turned', 'kept']);
});

test('a picture that the page cannot read, or that is too long, is not drawn in silence', async () => {
  const files = example('face');
  const page = await openPage();
  audios.push(page.audio);
  for (const [from, to, words] of [['FORMAT: F32 = 1.0', 'FORMAT: F32 = 9.0', '版が、この Kobo と合いません'], ['WORDS: U32 = 512', 'WORDS: U32 = 100', 'WORDS を 308 以上に']] as const) {
    page.picks.push(new MemoryFolder('p', { ...files, 'pen.onsa': files['pen.onsa']!.replace(from, to) }));
    await page.click('button', 'フォルダを開く');
    await page.until(() => page.root.querySelector('.window[aria-label="tone.tone"]') !== null);
    await page.click('[role=tab]', 'GUI');
    await page.until(() => (page.root.querySelector('.window.front .own-screen .bad')?.textContent ?? '').includes(words), words);
  }
});

test('the pen comes into another project with what it uses', async () => {
  const page = await openPage();
  audios.push(page.audio);
  await page.click('button', '見本を開く');
  await page.until(() => page.root.querySelector('.window') !== null);
  const choice = page.find('.sidebar select') as HTMLSelectElement;
  choice.value = 'pen.onsa';
  choice.dispatchEvent(new Event('change'));
  await page.until(() => page.app.source('pen.onsa') !== undefined);
  assert.equal(page.app.source('hand.onsa'), example('face')['hand.onsa']);
  assert.equal(page.app.source('knob.onsa'), undefined);
});

test('a screen that panics says where, and the page goes on', async () => {
  const files = example('face');
  const s = await screen({ ...files, 'tone_face.onsa': files['tone_face.onsa']!.replace('  let ink =', '  if t.held { panic("no") }\n  let ink =') });
  assert.ok(s.frame());
  s.face.touch('down', 80, 90);
  assert.equal(s.frame(), undefined);
  assert.match(s.face.problem!, /^画面の flow が止まりました: no（tone_face\.onsa:\d+）$/);
});

test('it is on the GUI face, over the knobs from the table, and both show one value', async () => {
  const page = await openPage();
  audios.push(page.audio);
  await page.click('button', '画面の見本');
  await page.until(() => page.root.querySelector('.window') !== null);
  assert.equal(page.find('.window.front').getAttribute('aria-label'), 'tone.tone');
  await page.click('[role=tab]', 'GUI');
  await page.until(() => page.root.querySelector('.own-screen [role=slider]') !== null, 'the slider of the picture');
  const slider = page.find('.own-screen [role=slider]');
  const dial = page.find('.knob[data-id=cutoff] .dial');
  assert.equal(slider.getAttribute('aria-label'), '明るさ');
  assert.equal(slider.getAttribute('aria-valuetext'), '600 Hz');
  assert.equal(page.app.screenTimes!.points, 128);
  assert.equal(page.root.querySelectorAll('.knob').length, 3);

  // Folded, and it says what is only in there. It stays as the hand left it when the code changes.
  const folded = () => page.find('.gui-face .automatic').hasAttribute('hidden');
  const fold = page.find('.folding button');
  await page.until(() => page.find('.folding .note').textContent !== '');
  assert.deepEqual([folded(), fold.getAttribute('aria-expanded'), page.find('.folding .note').textContent], [true, 'false', '上の画面に無い物: 高さ、音量']);
  fold.click();
  assert.deepEqual([folded(), fold.getAttribute('aria-expanded')], [false, 'true']);
  fold.click();
  assert.equal(folded(), true);

  // A page without a layout: a pixel is a point.
  const canvas = page.find('.own-screen canvas');
  const hand = (type: string, clientY: number) => canvas.dispatchEvent(new PointerEvent(type, { clientX: 80, clientY, pointerId: 1, button: 0 }));
  hand('pointerdown', 90);
  hand('pointermove', 72);
  await page.until(() => Number(dial.getAttribute('aria-valuenow')) > 900);
  hand('pointerup', 72);
  assert.equal(page.app.unsaved, false);
  await page.until(() => page.app.unsaved, 'the place of the knob is kept beside the code');

  slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown' }));
  slider.dispatchEvent(new KeyboardEvent('keyup', { key: 'PageDown' }));
  near(Number(dial.getAttribute('aria-valuenow')), 600);
  await page.until(() => slider.getAttribute('aria-valuetext') === '600 Hz');

  await page.click('[role=tab]', 'コード');
  assert.equal(page.root.querySelector('.own-screen')!.closest('[role=tabpanel]')!.hasAttribute('hidden'), true);
});

test('without a screen that can be shown, the knobs from the table are open', async () => {
  const page = await openPage();
  audios.push(page.audio);
  const seen = () => ({ bar: !page.find('.folding').hasAttribute('hidden'), table: !page.find('.gui-face .automatic').hasAttribute('hidden') });
  await page.click('button', '見本を開く');
  await page.until(() => page.root.querySelector('.window') !== null);
  await page.click('[role=tab]', 'GUI');
  await page.until(() => page.root.querySelector('.knob') !== null);
  assert.deepEqual(seen(), { bar: false, table: true });

  const files = example('face');
  page.picks.push(new MemoryFolder('p', { ...files, 'tone_face.onsa': files['tone_face.onsa']!.replace('  let ink =', '  if t.held { panic("no") }\n  let ink =') }));
  await page.click('button', 'フォルダを開く');
  await page.until(() => page.root.querySelector('.window[aria-label="tone.tone"]') !== null);
  await page.click('[role=tab]', 'GUI');
  await page.until(() => page.root.querySelector('.own-screen [role=slider]') !== null);
  assert.deepEqual(seen(), { bar: true, table: false });
  page.find('.own-screen canvas').dispatchEvent(new PointerEvent('pointerdown', { clientX: 80, clientY: 90, pointerId: 1, button: 0 }));
  await page.until(() => (page.find('.own-screen .bad').textContent ?? '').includes('止まりました'));
  assert.deepEqual(seen(), { bar: false, table: true });
});
