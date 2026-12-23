import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { MemoryFolder } from '../src/project/memory.ts';
import { example } from './compiler.ts';
import { peak } from './node-audio.ts';
import type { Page } from './page.ts';
import { openPage } from './page.ts';

let page: Page;
const pages: Page[] = [];
beforeEach(async () => {
  page = await openPage();
  pages.push(page);
});
after(() => Promise.all(pages.map((p) => p.audio.close())));

const editor = () => page.find('.window:not(.part) textarea') as HTMLTextAreaElement;
function type(area: HTMLTextAreaElement, from: string, to: string) {
  assert.ok(area.value.includes(from), `no "${from}"`);
  area.value = area.value.replace(from, to);
  area.dispatchEvent(new Event('input'));
}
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
  assert.match(editor().value, /pub flow voice/);
  await page.click('.play');
  await page.until(() => page.find('.play').classList.contains('on'));
  assert.equal(page.find('.play').textContent, '■ 止める');
  await latest(20);
  assert.ok(peak(await latest()) > 0.05);

  await page.click('[role=tab]', 'GUI');
  assert.deepEqual([...page.root.querySelectorAll('.knob')].map((k) => k.getAttribute('data-id')), ['f0', 'vowel_f1', 'vowel_f2', 'gain']);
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
  await page.until(() => page.root.querySelector('.knob') !== null, 'knobs');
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
  const choice = page.find('select') as HTMLSelectElement;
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

  type(editor(), 'gain, 0.01', 'gain, "あ"');
  assert.ok(page.find('.sidebar button', 'voice.onsa').querySelector('.unsaved'));
  await page.app.save();
  assert.match(folder.files.get('voice.onsa')!, /"あ"/);
  assert.match(page.find('.errors h2').textContent!, /誤り 1/);
  assert.match(page.find('.errors .place').textContent!, /^voice\.onsa:19:/);
  await latest(20);
  assert.ok(peak(await latest()) > 0.05);
  assert.equal(page.audio.sounds.length, 1);
  await page.click('.errors li button');
  assert.equal(editor().value.slice(editor().selectionStart, editor().selectionEnd), '"あ"');

  type(editor(), 'gain, "あ"', '0.0 * gain, 0.01');
  await page.app.save();
  await page.until(() => page.audio.sounds.length === 2);
  assert.equal(page.find('.errors h2').textContent, '誤りはありません');
  await latest(20);
  assert.equal(peak(await latest()), 0, 'the new text sounds');
});

test('an edit of a part shows in the flow that uses it, and a part has only its code', async () => {
  await openFirst();
  await page.click('.sidebar button', 'voice');
  await page.click('.sidebar button', 'parts.onsa');
  const part = page.find('.part');
  assert.equal(part.querySelector('[role=tab]'), null);
  type(part.querySelector('textarea')!, 'flow saw(f0: F32', 'flow saw(f0: F64');
  await page.app.save();
  const places = [...page.root.querySelectorAll('.errors .place')].map((p) => p.textContent!.split(':')[0]);
  assert.ok(places.includes('voice.onsa') && places.includes('parts.onsa'), places.join());
  await page.click('.part .close');
  assert.equal(page.root.querySelector('.part'), null);
});

test('one file in two places is one text', async () => {
  const files = { ...example('first') };
  await openFirst();
  await page.click('.sidebar button', 'voice');
  await page.click('.sidebar button', 'keys.onsa');
  type(page.find('.part textarea') as HTMLTextAreaElement, 'default: 1200.0', 'default: 1500.0');
  await page.click('.sidebar button', 'keys');
  assert.match(editor().value, /default: 1500/);
  type(editor(), 'default: 1500.0', 'default: 1600.0');
  assert.match((page.find('.part textarea') as HTMLTextAreaElement).value, /default: 1600/);
  assert.ok(files['keys.onsa']);
});

test('format changes only what is not in form', async () => {
  await openFirst();
  await page.click('.sidebar button', 'voice');
  const before = editor().value;
  type(editor(), 'let src = saw~(f0)', 'let   src=saw~( f0 )');
  await page.click('.window .bar button', '整形');
  await page.until(() => editor().value === before);
});

test('a file changed on both sides asks', async () => {
  const folder = new MemoryFolder('p', example('first'));
  page.picks.push(folder);
  await page.click('button', 'フォルダを開く');
  await page.until(() => page.root.querySelector('.window') !== null, 'a window');
  await page.click('.sidebar button', 'voice');
  type(editor(), 'default: 110.0', 'default: 220.0');
  folder.files.set('voice.onsa', example('first')['voice.onsa']!.replace('default: 110.0', 'default: 330.0'));
  await page.app.refresh();
  assert.match(page.find('.notice').textContent!, /ほかのエディタでも変わりました/);
  assert.match(editor().value, /220/);
  await page.click('.notice button', 'フォルダの内容にする');
  assert.match(editor().value, /330/);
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
