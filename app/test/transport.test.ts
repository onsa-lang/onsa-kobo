// The bar of the time on the page, its file, and what the song does with it (KT-35).
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { SONG } from '../src/host/paths.ts';
import { MemoryFolder } from '../src/project/memory.ts';
import { REST, readSongFile, writeSongFile } from '../src/project/song-file.ts';
import { placeOf } from '../src/window/transport.ts';
import { example } from './compiler.ts';
import { peak } from './node-audio.ts';
import type { Page } from './page.ts';
import { openPage } from './page.ts';

let page: Page;
const pages: Page[] = [];
beforeEach(async () => pages.push(page = await openPage()));
after(() => Promise.all(pages.map((p) => p.audio.close())));

const write = (selector: string, value: string) => {
  const field = page.find(selector) as HTMLInputElement;
  field.value = value;
  field.dispatchEvent(new Event('change'));
};
const course = () => page.audio.courses.reduce((all, c) => ({ ...all, ...c }), {});
const key = (key: string, code: string, more: KeyboardEventInit = {}, on: Element = page.root) => {
  const e = new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...more });
  Object.defineProperty(e, 'target', { value: on });
  page.app.key(e);
  return e.defaultPrevented;
};

test('one press plays the song of the example: a flow begins, and then the time', async () => {
  await page.click('header button', '曲の見本');
  await page.until(() => page.root.querySelector('.window[aria-label="song.song"]') !== null);
  await page.click('.transport .go');
  await page.until(() => course().playing === true);
  assert.equal(page.audio.sounds.length, 1);
  assert.equal(page.root.querySelectorAll('.play.on').length, 1);
  const [left] = (await page.audio.render(400)).get(0)!;
  assert.ok(peak(left) > 0.1);
  await page.until(() => page.find('.song-place').textContent !== '1.1.1');
  // The flow goes on sounding, with what is left of the last notes.
  await page.click('.transport .go');
  assert.equal(course().playing, false);
  await page.audio.render(3000);
  assert.ok(peak((await page.audio.render(100)).get(0)![0]) < 0.001);
  assert.equal(page.root.querySelectorAll('.play.on').length, 1);
  const place = page.find('.song-place').textContent;
  await page.click('.transport .go');
  await page.until(() => course().playing === true);
  assert.equal(page.audio.sounds.length, 1, 'nothing else begins');
  await page.click('header button', '⏮');
  assert.equal(page.find('.song-place').textContent, '1.1.1');
  assert.notEqual(place, '1.1.1');
  await page.click('header button', '全て止める');
  assert.equal(course().playing, false);
  assert.equal(page.root.querySelectorAll('.play.on').length, 0);
  assert.equal((page.find('header button', '全て止める') as HTMLButtonElement).disabled, true);
});

test('the keys play and stop, but not where they write', async () => {
  await page.click('header button', '曲の見本');
  await page.until(() => page.root.querySelector('.window[aria-label="song.song"]') !== null);
  assert.equal(key(' ', 'Space'), true);
  await page.until(() => course().playing === true);
  assert.equal(key('Enter', 'Enter', { metaKey: true, shiftKey: true }), true);
  assert.equal(course().playing, false);
  for (const at of ['.cm-content', '.tempo', '.play']) {
    assert.equal(key(' ', 'Space', {}, page.find(at)), false, at);
    assert.equal(course().playing, false, at);
  }
});

test('the tempo, the bars and the loop are kept with the song, once it is saved', async () => {
  const folder = new MemoryFolder('p', example('song'));
  await page.app.open(folder);
  assert.deepEqual(course(), { playing: false, beat: 0, tempo: 120, meter: [4, 4], loop: null });
  assert.equal(page.app.unsaved, false);
  write('.tempo', '104');
  write('[aria-label="一小節の拍の数"]', '3');
  write('[aria-label="くり返しの長さ（小節）"]', '2');
  write('[aria-label="くり返しの始めの小節"]', '5');
  const loop = page.find('.transport [type=checkbox]') as HTMLInputElement;
  loop.checked = true;
  loop.dispatchEvent(new Event('change'));
  assert.deepEqual(course(), { playing: false, beat: 0, tempo: 104, meter: [3, 4], loop: [12, 18] });
  assert.equal(folder.files.has(SONG), false, 'only a save writes');
  await page.app.save();
  assert.equal(folder.files.get(SONG), '{\n  "version": 1,\n  "tempo": [[0,104]],\n  "meter": [[0,3,4]],\n  "loop": {"from":12,"to":18,"on":true}\n}\n');
  assert.ok(![...page.root.querySelectorAll('.sidebar li')].some((l) => l.textContent!.includes('json')));

  // What cannot be is not taken, and the field says what is.
  write('.tempo', '9999');
  assert.equal((page.find('.tempo') as HTMLInputElement).value, '400');
  write('.tempo', '');
  assert.equal((page.find('.tempo') as HTMLInputElement).value, '400');
  // Another editor.
  folder.files.set(SONG, '{ "version": 1, "tempo": [[0, 90], [16, 100]], "more": 1 }');
  await page.app.save();
  await page.click('.notice button', 'フォルダの内容');
  assert.deepEqual([course().tempo, course().meter, course().loop], [90, [4, 4], null]);
  write('.tempo', '91');
  await page.app.save();
  assert.equal(folder.files.get(SONG), '{\n  "version": 1,\n  "tempo": [[0,91],[16,100]],\n  "more": 1\n}\n');
  folder.files.set(SONG, '{ "version": 1, "tempo": 3 }');
  await page.app.refresh();
  assert.match(page.find('.notice').textContent!, /onsa-kobo\.song\.json を読めない/);
  write('.tempo', '92');
  await page.app.save();
  assert.equal(folder.files.get(SONG), '{ "version": 1, "tempo": 3 }');

  await page.app.open(new MemoryFolder('q', example('first')));
  assert.deepEqual([course().tempo, course().meter], [120, [4, 4]]);
});

test('the file of the song says only what is not as without it', () => {
  assert.equal(writeSongFile(REST, {}, {}), '{\n  "version": 1\n}\n');
  assert.deepEqual(readSongFile('{ "version": 1 }'), { timing: REST, flows: {}, rest: {} });
  for (const bad of ['{}', '{"version":2}', '{"version":1,"tempo":[[0,0]]}', '{"version":1,"meter":[[0,4,3]]}', '{"version":1,"loop":{"from":4,"to":4,"on":true}}', '{"version":1,"tempo":[[1,90]]}']) assert.throws(() => readSongFile(bad), bad);
});

test('the place is said in bars, beats and sixteenths', () => {
  assert.equal(placeOf(0, [4, 4]), '1.1.1');
  assert.equal(placeOf(4 - 1e-9, [4, 4]), '2.1.1');
  assert.equal(placeOf(9.75, [4, 4]), '3.2.4');
  assert.equal(placeOf(3.5, [6, 8]), '2.2.1');
});

test('a part of the example goes into another project', async () => {
  const folder = new MemoryFolder('p', example('first'));
  await page.app.open(folder);
  const choice = () => page.find('.sidebar select') as HTMLSelectElement;
  await page.until(() => choice() !== null);
  assert.ok([...choice().options].some((o) => o.textContent === 'clock.onsa: 拍を割る、掛ける、ずらす、揺らす部品'));
  choice().value = 'clock.onsa';
  choice().dispatchEvent(new Event('change'));
  await page.until(() => page.root.querySelector('.window[aria-label="clock.onsa"]') !== null);
  assert.equal(folder.files.get('clock.onsa'), example('song')['clock.onsa']);
  assert.ok(![...choice().options].some((o) => o.value === 'clock.onsa' || o.value === 'song.onsa'));
});
