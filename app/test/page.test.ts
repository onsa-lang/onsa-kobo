import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { MemoryFolder } from '../src/project/memory.ts';
import { example } from './compiler.ts';
import { peak } from './node-audio.ts';
import type { Page } from './page.ts';
import { editorIn, openPage } from './page.ts';

let page: Page;
const pages: Page[] = [];
beforeEach(async () => {
  page = await openPage();
  pages.push(page);
});
after(() => Promise.all(pages.map((p) => p.audio.close())));

const depth = (e: HTMLElement) => Number(e.style.zIndex);
/** The window of this kind that is nearest to the front. */
const nearest = (selector: string) => [...page.root.querySelectorAll<HTMLElement>(selector)].sort((a, b) => depth(b) - depth(a))[0]!;
const editor = () => editorIn(nearest('.window:not(.part)'));
const part = () => editorIn(nearest('.part'));
const latest = async (blocks = 16) => [...(await page.audio.render(blocks)).values()].at(-1)![0];
async function openFirst() {
  await page.click('button', '見本を開く');
  await page.until(() => page.root.querySelector('.window') !== null, 'a window');
}

test('from the example to a sound, and a knob that changes it', async () => {
  assert.match(page.find('.version').textContent!, /^onsa \d/);
  await openFirst();
  assert.deepEqual([...page.root.querySelectorAll('.sidebar ul:first-of-type button')].map((b) => b.textContent), ['echo', 'keys', 'voice']);
  await page.click('.sidebar button', 'voice');
  assert.match(editor().text, /pub flow voice/);
  await page.click('.play');
  await page.until(() => page.find('.play').classList.contains('on'));
  assert.equal(page.find('.play').textContent, '■ 止める');
  await latest(20);
  assert.ok(peak(await latest()) > 0.05);

  await page.click('[role=tab]', 'GUI');
  assert.deepEqual([...page.find('.window.front').querySelectorAll('.knob')].map((k) => k.getAttribute('data-id')), ['f0', 'vowel_f1', 'vowel_f2', 'gain']);
  const gain = page.find('.knob[data-id=gain] .dial');
  gain.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
  assert.equal(gain.getAttribute('aria-valuenow'), '0');
  await latest(400);
  assert.ok(peak(await latest()) < 0.001, 'the knob is heard');

  // From face to face: the same voice and the same values.
  await page.click('[role=tab]', 'コード');
  await page.click('[role=tab]', 'GUI');
  assert.equal(page.audio.sounds.length, 1);
  assert.equal(page.find('.knob[data-id=gain] .dial').getAttribute('aria-valuenow'), '0');

  await page.click('.play');
  assert.equal(page.find('.play').textContent, '▶ 鳴らす');
  await page.audio.render(8);
  assert.equal((await page.audio.render(1)).size, 0);
});

test('a drag turns a knob on its scale', async () => {
  await openFirst();
  await page.click('.sidebar button', 'voice');
  await page.click('[role=tab]', 'GUI');
  await page.until(() => page.root.querySelector('.knob[data-id=f0]') !== null, 'the knobs of voice');
  const dial = page.find('.knob[data-id=f0] .dial');
  const at = (type: string, clientY: number) => dial.dispatchEvent(new PointerEvent(type, { clientY, pointerId: 1, button: 0 }));
  at('pointerdown', 500);
  at('pointermove', 320);
  assert.equal(Number(dial.getAttribute('aria-valuenow')), 2000);
  at('pointermove', 410);
  assert.ok(Math.abs(Number(dial.getAttribute('aria-valuenow')) - 200) < 1, 'the middle of a log scale');
  at('pointerup', 410);
  at('pointermove', 0);
  assert.ok(Math.abs(Number(dial.getAttribute('aria-valuenow')) - 200) < 1);
});

test('echo and keys can be tried on the screen alone', async () => {
  await openFirst();
  await page.click('[role=tab]', 'GUI');
  await page.until(() => page.root.querySelector('.knob') !== null, 'knobs');
  const choice = page.find('.input select') as HTMLSelectElement;
  choice.value = 'noise';
  choice.dispatchEvent(new Event('change'));
  await page.click('.play');
  await page.until(() => page.audio.sounds.length === 1);
  await page.until(() => page.find('.play').classList.contains('on'));
  assert.ok(peak(await latest()) > 0.1);

  await page.click('.sidebar button', 'keys');
  await page.click('[role=tab]', 'GUI');
  await page.click('.play');
  await page.until(() => page.audio.sounds.length === 2);
  await page.until(() => page.find('.play').classList.contains('on'));
  await page.audio.render(8);
  assert.equal(peak(await latest()), 0);
  const key = (type: string) => {
    const e = new KeyboardEvent(type, { code: 'KeyA', key: 'a', bubbles: true, cancelable: true });
    page.find('.gui-face').addEventListener(type, (heard) => page.app.key(heard as KeyboardEvent), { once: true });
    page.find('.gui-face').dispatchEvent(e);
  };
  key('keydown');
  assert.equal(page.root.querySelectorAll('.key.down').length, 1);
  await latest(200);
  assert.ok(peak(await latest()) > 0.05);
  key('keyup');
  await latest(400);
  assert.ok(peak(await latest()) < 0.001);
});

test('an edit is heard after a save; an error is shown and the old sound goes on', async () => {
  const folder = new MemoryFolder('p', example('first'));
  page.picks.push(folder);
  await page.click('button', 'フォルダを開く');
  await page.until(() => page.root.querySelector('.window') !== null, 'a window');
  await page.click('.sidebar button', 'voice');
  await page.click('.play');
  await page.until(() => page.find('.play').classList.contains('on'));

  editor().replace('gain, 0.01', 'gain, "あ"');
  assert.ok(page.find('.sidebar li', 'voice.onsa').querySelector('.unsaved'));
  await page.app.save();
  assert.match(folder.files.get('voice.onsa')!, /"あ"/);
  assert.match(page.find('.errors h2').textContent!, /誤り 1/);
  assert.match(page.find('.errors .place').textContent!, /^voice\.onsa:19:/);
  await latest(20);
  assert.ok(peak(await latest()) > 0.05);
  assert.equal(page.audio.sounds.length, 1);
  assert.equal(page.find('.window .cm-error').textContent, '"あ"');
  await page.click('.errors li button');
  assert.equal(editor().selected, '"あ"');

  editor().replace('gain, "あ"', '0.0 * gain, 0.01');
  await page.app.save();
  await page.until(() => page.audio.sounds.length === 2);
  assert.equal(page.find('.errors h2').textContent, '誤りはありません');
  // The same voice goes on, and so does the smoothing of the gain in it.
  for (let i = 0; i < 200 && peak(await latest()) > 1e-9; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  const out = await page.audio.render(16);
  assert.deepEqual([...out.keys()], [0]);
  assert.ok(peak(out.get(0)![0]) < 1e-9, 'the new text sounds');
});

test('an edit of a part shows in the flow that uses it, and a part has only its code', async () => {
  await openFirst();
  await page.click('.sidebar button', 'voice');
  await page.click('.sidebar button', 'parts.onsa');
  assert.equal(page.find('.part').querySelector('[role=tab]'), null);
  part().replace('flow saw(f0: F32', 'flow saw(f0: F64');
  await page.app.save();
  const places = [...page.root.querySelectorAll('.errors .place')].map((p) => p.textContent!.split(':')[0]);
  assert.ok(places.includes('voice.onsa') && places.includes('parts.onsa'), places.join());
  await page.click('.part .close');
  assert.equal(page.root.querySelector('.part'), null);
});

test('one file in two places is one text', async () => {
  await openFirst();
  await page.click('.sidebar button', 'voice');
  await page.click('.sidebar button', 'keys.onsa');
  part().replace('default: 1200.0', 'default: 1500.0');
  await page.click('.sidebar button', 'keys');
  assert.match(editor().text, /default: 1500/);
  editor().replace('default: 1500.0', 'default: 1600.0');
  assert.match(part().text, /default: 1600/);
});

test('format changes only what is not in form', async () => {
  await openFirst();
  await page.click('.sidebar button', 'voice');
  const before = editor().text;
  editor().replace('let src = saw~(f0)', 'let   src=saw~( f0 )');
  await page.click('.window .bar button', '整形');
  await page.until(() => editor().text === before);
});

test('a file changed on both sides asks', async () => {
  const folder = new MemoryFolder('p', example('first'));
  page.picks.push(folder);
  await page.click('button', 'フォルダを開く');
  await page.until(() => page.root.querySelector('.window') !== null, 'a window');
  await page.click('.sidebar button', 'voice');
  editor().replace('default: 110.0', 'default: 220.0');
  folder.files.set('voice.onsa', example('first')['voice.onsa']!.replace('default: 110.0', 'default: 330.0'));
  await page.app.refresh();
  assert.match(page.find('.notice').textContent!, /ほかのエディタでも変わりました/);
  assert.match(editor().text, /220/);
  await page.click('.notice button', 'フォルダの内容にする');
  assert.match(editor().text, /330/);
  assert.equal(page.find('.notice').textContent, '');
});

test('a panic says where and stops', async () => {
  page.picks.push(new MemoryFolder('p', {
    'onsa.toml': '[package]\nname = "p"\nedition = "2026"\n',
    'main.onsa': '@export\npub flow f(@param(min: 0, max: 9, default: 1) d: U32 at param) -> F32 at sample {\n  F32.from(10 / d)\n}\n',
  }));
  await page.click('button', 'フォルダを開く');
  await page.until(() => page.root.querySelector('.window') !== null, 'a window');
  await page.click('[role=tab]', 'GUI');
  await page.click('.play');
  await page.until(() => page.find('.play').classList.contains('on'));
  page.find('.dial').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
  await page.audio.render(2);
  await page.until(() => /panic/.test(page.find('.state').textContent!));
  assert.match(page.find('.state').textContent!, /division by zero（main\.onsa:3）/);
  assert.equal(page.find('.play').textContent, '▶ 鳴らす');
  await page.click('.state button');
  assert.equal(page.find('[role=tab]', 'コード').getAttribute('aria-selected'), 'true');
});

test('an error of onsa.toml is shown in its place', async () => {
  await openFirst();
  await page.click('.sidebar button', 'onsa.toml');
  part().replace('edition = "2026"', 'edition = 26');
  await page.app.save();
  assert.match(page.find('.errors .place').textContent!, /^onsa\.toml:3:/);
  assert.equal(page.find('.part .cm-error').textContent, '26');
});

test('a part without @export is played from the list', async () => {
  await openFirst();
  await page.click('.sidebar button', 'resonator');
  await page.click('[role=tab]', 'GUI');
  await page.until(() => page.root.querySelectorAll('.knob.number').length === 2, 'numbers');
  for (const [id, value] of [['fc', '500'], ['bw', '80']]) {
    const field = page.find(`.knob[data-id=${id}] input`) as HTMLInputElement;
    field.value = value!;
    field.dispatchEvent(new Event('input'));
  }
  const choice = page.find('.input select') as HTMLSelectElement;
  choice.value = 'noise';
  choice.dispatchEvent(new Event('change'));
  await page.click('.play');
  await page.until(() => page.find('.play').classList.contains('on'));
  await latest(50);
  assert.ok(peak(await latest(50)) > 0.001);
});

test('a file is made, renamed and removed from the list', async (t) => {
  const folder = new MemoryFolder('p', example('first'));
  page.picks.push(folder);
  await page.click('button', 'フォルダを開く');
  await page.until(() => page.root.querySelector('.window') !== null, 'a window');
  const answers = ['wires', 'patch.onsa', null];
  Object.assign(globalThis, { prompt: () => answers.shift(), confirm: () => true });
  t.after(() => Object.assign(globalThis, { prompt: undefined, confirm: undefined }));
  await page.click('[aria-label=新しいファイル]');
  await page.until(() => page.root.querySelector('.part') !== null, 'the new file');
  assert.equal(page.find('.part h2').textContent, 'wires.onsa');
  part().replace('', '// 音\n');
  await page.click('[aria-label="wires.onsa の名前を変える"]');
  await page.until(() => page.root.querySelector('.part h2')?.textContent === 'patch.onsa');
  assert.equal(part().text, '// 音\n');
  assert.equal(folder.files.has('wires.onsa'), false);
  await page.click('[aria-label="patch.onsa の名前を変える"]');
  assert.ok(folder.files.has('patch.onsa'), 'no answer changes nothing');
  await page.click('[aria-label="patch.onsa を消す"]');
  await page.until(() => page.root.querySelector('.part') === null);
  assert.equal(folder.files.has('patch.onsa'), false);
  assert.equal(page.root.querySelector('[aria-label^="onsa.toml"]'), null, 'the manifest stays');
});

test('the volume is of the whole page and is kept', async () => {
  assert.equal(page.audio.volume, 1);
  const slider = page.find('.volume input') as HTMLInputElement;
  slider.value = '50';
  slider.dispatchEvent(new Event('input'));
  assert.equal(page.audio.volume, 0.25);
  assert.equal(localStorage.getItem('onsa-kobo.volume'), '50');
});

test('typing shows the error soon and changes the sound later; a save changes it at once', async (t) => {
  await openFirst();
  await page.click('.sidebar button', 'voice');
  await page.click('.play');
  await page.until(() => page.find('.play').classList.contains('on'));
  let now = performance.now();
  const real = setTimeout;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pass = async (ms: number, holds?: () => boolean) => {
    now += ms;
    t.mock.timers.tick(ms);
    // The compiler and the thread of the voices take real time: long enough to see that nothing comes,
    // or until what is to come has come.
    for (let i = 0; i < (holds ? 200 : 3) && !holds?.(); i++) await new Promise((resolve) => real(resolve, 20));
  };
  editor().replace('gain, 0.01', 'gain, 0.02');
  await pass(500);
  assert.equal(page.find('.errors h2').textContent, '誤りはありません');
  assert.equal(page.audio.sounds.length, 1, 'still the old sound');
  editor().replace('gain, 0.02', 'gain, "a"');
  await pass(500, () => /誤り 1/.test(page.find('.errors h2').textContent!));
  assert.match(page.find('.errors h2').textContent!, /誤り 1/);
  await pass(5000);
  assert.equal(page.audio.sounds.length, 1, 'an error never changes the sound');
  editor().replace('gain, "a"', 'gain, 0.03');
  await pass(500);
  assert.equal(page.audio.sounds.length, 1);
  await pass(1500, () => page.audio.sounds.length === 2);
  assert.equal(page.audio.sounds.length, 2);
  editor().replace('gain, 0.03', 'gain, 0.04');
  await page.app.save();
  await pass(0, () => page.audio.sounds.length === 3);
  assert.equal(page.audio.sounds.length, 3);
});
