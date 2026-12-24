// The face where a hand places notes (KT-36): what it does to them, that the sound and the file hear of it, and the way back.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import type { Note } from '../src/audio/notes.ts';
import { SONG } from '../src/host/paths.ts';
import { MemoryFolder } from '../src/project/memory.ts';
import { REST, readSongFile, writeSongFile } from '../src/project/song-file.ts';
import { example } from './compiler.ts';
import type { Page } from './page.ts';
import { editorIn, openPage } from './page.ts';

let page: Page;
const pages: Page[] = [];
beforeEach(async () => pages.push(page = await openPage()));
after(() => Promise.all(pages.map((p) => p.audio.close())));

const fileOf = (notes: readonly Note[], input = 'lead_notes') => writeSongFile(REST, { 'song.song': { notes: { [input]: notes }, points: {} } }, {});
async function open(notes: readonly Note[] = []): Promise<MemoryFolder> {
  const folder = new MemoryFolder('p', { ...example('song'), ...(notes.length > 0 && { [SONG]: fileOf(notes) }) });
  await page.app.open(folder);
  await page.click('.window.front [role=tab]', '並び');
  await page.until(() => !(page.root.querySelector<HTMLElement>('.sheet')?.hidden ?? true));
  return folder;
}
const kept = (input = 'lead_notes'): readonly Note[] => readSongFile(page.app.source(SONG)!).flows['song.song']?.notes[input] ?? [];
// Nothing has a size in this DOM, so all stands at 0. A quarter is 48 wide, and a key 14 high.
const x = (beat: number) => 48 * beat;
const y = (key: number) => 14 * (127 - key) + 7;
const hand = (on: string | Element, from: [number, number], to: [number, number] = from, more: PointerEventInit = {}) => {
  const element = typeof on === 'string' ? page.find(on) : on;
  // Once it is held, the browser gives all to the face, whatever is drawn under the hand.
  const e = (type: string, [clientX, clientY]: [number, number]) => (type === 'pointerdown' ? element : page.find('.field')).dispatchEvent(new PointerEvent(type, { clientX, clientY, pointerId: 1, button: 0, bubbles: true, cancelable: true, ...more }));
  e('pointerdown', from);
  if (to !== from) e('pointermove', to);
  return () => e('pointerup', to);
};
const placed = (key: number) => page.find(`.placed[data-key="${key}"]`);
const press = (key: string, more: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent('keydown', { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, ...more });
  Object.defineProperty(e, 'target', { value: page.find('.field') });
  page.app.key(e);
  return e.defaultPrevented;
};

test('a press puts a note on the grid, a pull makes it longer, and the save keeps it', async () => {
  const folder = await open();
  assert.equal(page.app.unsaved, false);
  hand('.field', [x(1.1), y(60)])();
  assert.deepEqual(kept(), [[1, 0.25, 60, 100]]);
  hand('.field', [x(2), y(64)], [x(3.3), y(66)])();
  assert.deepEqual(kept(), [[1, 0.25, 60, 100], [2, 1.5, 64, 100]]);
  assert.equal(page.root.querySelectorAll('.placed').length, 2);
  assert.equal(page.root.querySelectorAll('.placed.chosen').length, 1);
  assert.equal(folder.files.has(SONG), false, 'only a save writes');
  await page.app.save();
  assert.equal(folder.files.get(SONG), '{\n  "version": 1,\n  "flows": {\n    "song.song": {\n      "notes": {\n        "lead_notes": [\n          [1, 0.25, 60, 100],\n          [2, 1.5, 64, 100]\n        ]\n      }\n    }\n  }\n}\n');
  assert.deepEqual(readSongFile(folder.files.get(SONG)!).flows, { 'song.song': { notes: { lead_notes: [[1, 0.25, 60, 100], [2, 1.5, 64, 100]] }, points: {} } });
});

test('a hand moves a note, makes it longer and louder, and each is one step back', async () => {
  await open([[1, 1, 60, 90], [2, 1, 64, 90]]);
  // Beyond the head of the song nothing goes.
  hand(placed(60), [x(1.2), y(60)], [x(1.7), y(57)])();
  assert.deepEqual(kept(), [[1.5, 1, 57, 90], [2, 1, 64, 90]]);
  hand(placed(57), [x(1.2), y(57)], [x(-9), y(57)])();
  assert.deepEqual(kept()[0], [0, 1, 57, 90]);
  assert.equal(press('z', { metaKey: true }), true);
  press('z', { metaKey: true });
  assert.deepEqual(kept(), [[1, 1, 60, 90], [2, 1, 64, 90]]);
  press('z', { metaKey: true, shiftKey: true });
  assert.deepEqual(kept()[0], [1.5, 1, 57, 90]);
  hand('.strength', [0, 0], [0, -28])();
  assert.ok(kept()[0]![3] > 90);
  // Pressed and let go, nothing is another.
  const before = kept();
  hand(placed(64), [x(2.2), y(64)])();
  assert.deepEqual(kept(), before);
  assert.equal(page.root.querySelectorAll('.placed.chosen').length, 1);
});

test('the keys move, copy and take away what is chosen', async () => {
  await open([[0, 1, 60, 90], [1.5, 1, 64, 90]]);
  assert.equal(press('a', { metaKey: true }), true);
  press('ArrowUp');
  press('ArrowRight');
  assert.deepEqual(kept(), [[0.25, 1, 61, 90], [1.75, 1, 65, 90]]);
  press('ArrowLeft', { shiftKey: true });
  assert.deepEqual(kept(), [[0.25, 0.75, 61, 90], [1.75, 0.75, 65, 90]]);
  press('d', { metaKey: true });
  assert.deepEqual(kept().slice(2), [[3.25, 0.75, 61, 90], [4.75, 0.75, 65, 90]]);
  assert.equal(page.root.querySelectorAll('.placed.chosen').length, 2, 'the copies are chosen');
  press('c', { metaKey: true });
  press('Backspace');
  assert.equal(kept().length, 2);
  hand('.ruler', [x(8.1), 5])();
  assert.equal(page.find('.song-place').textContent, '3.1.1');
  press('v', { metaKey: true });
  assert.deepEqual(kept().slice(2), [[8.25, 0.75, 61, 90], [9.75, 0.75, 65, 90]]);
  press('Escape');
  assert.equal(press('Delete'), true);
  assert.equal(kept().length, 4, 'nothing is chosen');
  // With shift, a hand over the empty room chooses.
  hand('.field', [x(0), y(66)], [x(1), y(60)], { shiftKey: true })();
  assert.equal(page.root.querySelectorAll('.placed.chosen').length, 1);
  assert.equal(press(' ', { code: 'Space' }), true, 'the song plays from here too');
});

test('a pull over the ruler makes the loop', async () => {
  await open();
  hand('.ruler', [x(4.2), 5], [x(7.5), 5])();
  const last = page.audio.courses.reduce((all, c) => ({ ...all, ...c }), {});
  assert.deepEqual(last.loop, [4, 8]);
  assert.equal(page.root.querySelector('.ruler .loop.on') !== null, true);
});

test('what is placed is heard, also while it sounds, and an error in the file is said', async () => {
  const folder = await open([[0, 1, 60, 90]]);
  await page.click('.window.front .play');
  await page.until(() => page.root.querySelector('.play.on') !== null);
  assert.deepEqual([...page.audio.sounds[0]!.score!], [['lead_notes', [[0, 1, 60, 90]]]]);
  hand('.field', [x(0), y(72)])();
  assert.equal(page.audio.composed.at(-1)!.get('lead_notes')!.length, 2);
  await page.app.save();
  folder.files.set(SONG, '{ "version": 1, "flows": { "song.song": { "notes": { "lead_notes": [[0, 1, 60, 90], [1, 0, 60, 90]] } } } }');
  await page.app.refresh();
  assert.match(page.find('.notice').textContent!, /song\.song の lead_notes の 2 番目のノートを読めません/);
  folder.files.set(SONG, fileOf([[4, 1, 70, 90]]));
  await page.app.refresh();
  assert.deepEqual([...page.root.querySelectorAll('.placed')].map((n) => n.getAttribute('data-key')), ['70']);
  press('z', { metaKey: true });
  assert.deepEqual(kept(), [[4, 1, 70, 90]], 'what someone else wrote is not taken back');
});

test('another name of the input takes its notes along, and what has no input any more is kept', async () => {
  await open([[0, 1, 60, 90]]);
  await page.click('.window.front [role=tab]', 'コード');
  const code = editorIn(page.find('.window.front'));
  code.view.dispatch({ changes: { from: 0, to: code.text.length, insert: code.text.replaceAll('lead_notes', 'melody') }, userEvent: 'input.type' });
  await page.app.save();
  await page.until(() => kept('melody').length === 1);
  assert.equal(kept().length, 0);
  code.view.dispatch({ changes: { from: 0, to: code.text.length, insert: code.text.replace('  melody: midi.Message at event,\n', '').replace('lead~(melody, lead_cutoff)', '0.0') }, userEvent: 'input.type' });
  await page.app.save();
  await page.click('.window.front [role=tab]', '並び');
  await page.until(() => page.root.querySelector('.lane.lost') !== null);
  assert.equal(kept('melody').length, 1);
  assert.match(page.find('.timeline-face .none').textContent!, /ノートの入力がありません/);
  await page.click('.lane.lost button', '消す');
  assert.equal(kept('melody').length, 0);
});

// ---- the lines of the knobs (KT-38) ----

const lineOf = (id: string) => readSongFile(page.app.source(SONG)!).flows['song.song']?.points[id];
const addLine = async (id: string) => {
  const choice = page.find('select[aria-label="つまみの線を足す"]') as HTMLSelectElement;
  choice.value = id;
  choice.dispatchEvent(new Event('change', { bubbles: true }));
  await page.until(() => !page.find('.curve').hidden);
};
/** The way up is 100 high here. */
const on = (place: number) => 100 * (1 - place);
const pull = (from: string | Element, a: [number, number], b: [number, number] = a, more: PointerEventInit = {}) => {
  const element = typeof from === 'string' ? page.find(from) : from;
  const e = (type: string, [clientX, clientY]: [number, number]) => (type === 'pointerdown' ? element : page.find('.curve')).dispatchEvent(new PointerEvent(type, { clientX, clientY, pointerId: 1, button: 0, bubbles: true, cancelable: true, ...more }));
  e('pointerdown', a);
  if (b !== a) e('pointermove', b);
  return () => e('pointerup', b);
};

test('a line is added to a knob, a hand puts points on it and moves them, and each is one step back', async () => {
  const folder = await open();
  await addLine('lead_cutoff');
  assert.deepEqual(lineOf('lead_cutoff'), [[0, 1800]], 'it begins where the knob is');
  assert.equal(page.find('.piano').hidden, true);
  pull('.curve', [x(2.1), on(1)])();
  assert.deepEqual(lineOf('lead_cutoff'), [[0, 1800], [2, 8000]]);
  assert.equal(page.root.querySelectorAll('.point.chosen').length, 1);
  assert.equal((page.find('input[aria-label="点の値"]') as HTMLInputElement).value, '8000');
  // Half of the way down on a knob from 200 to 8000 that goes by octaves.
  pull('.point[data-index="1"]', [x(2), on(1)], [x(3), on(0.5)])();
  assert.deepEqual(lineOf('lead_cutoff'), [[0, 1800], [3, 1265]]);
  press('z', { metaKey: true });
  assert.deepEqual(lineOf('lead_cutoff'), [[0, 1800], [2, 8000]]);
  press('z', { metaKey: true, shiftKey: true });
  pull('.curve', [x(5), on(0)])();
  press('ArrowRight');
  assert.deepEqual(lineOf('lead_cutoff')!.at(-1), [5.25, 200]);
  press('Backspace');
  assert.equal(lineOf('lead_cutoff')!.length, 2);
  await page.app.save();
  assert.match(folder.files.get(SONG)!, /"points": \{\n {8}"lead_cutoff": \[\n {10}\[0, 1800\],\n {10}\[3, 1265\]\n {8}\]\n {6}\}/);
  assert.equal(folder.files.has('onsa-kobo.knobs.json'), false);
  // The rows: the notes are still there.
  page.find('.lane', 'lead_notes').click();
  assert.equal(page.find('.piano').hidden, false);
  assert.equal(page.find('.curve').hidden, true);
});

test('a knob with a line follows the song, goes with the hand, and goes back; nothing is written into the code', async () => {
  await open();
  await addLine('.drums_ch.level');
  pull('.curve', [x(4), on(0)])();
  assert.deepEqual(lineOf('.drums_ch.level'), [[0, -5], [4, -60]]);
  const code = page.app.source('song.onsa');
  await page.click('.window.front .play');
  await page.until(() => page.root.querySelector('.play.on') !== null);
  assert.deepEqual([...page.audio.sounds[0]!.lines!.keys()], ['.drums_ch.level']);
  await page.click('.window.front [role=tab]', 'ミキサー');
  const level = () => page.find('.column[data-id=drums_ch] .level');
  const slot = () => level().querySelector('.fader') as HTMLElement;
  const value = () => Number(slot().getAttribute('aria-valuenow'));
  assert.ok(level().classList.contains('on-line'));
  assert.equal(value(), -5);
  slot().dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
  assert.equal(value(), -60);
  slot().dispatchEvent(new KeyboardEvent('keyup', { key: 'Home', bubbles: true }));
  await page.until(() => value() === -5);
  assert.equal(page.app.source('song.onsa'), code);
});

test('a line whose knob is gone is kept, and can go to another one', async () => {
  const folder = new MemoryFolder('p', { ...example('song'), [SONG]: writeSongFile(REST, { 'song.song': { notes: {}, points: { gone: [[0, 300], [4, 4000]] } } }, {}) });
  await page.app.open(folder);
  await page.click('.window.front [role=tab]', '並び');
  await page.until(() => page.root.querySelector('.lane.lost') !== null);
  assert.match(page.find('.lane.lost').textContent!, /このつまみは、コードにありません（点 2 個）/);
  const to = page.find('.lane.lost select') as HTMLSelectElement;
  to.value = 'lead_cutoff';
  to.dispatchEvent(new Event('change', { bubbles: true }));
  assert.deepEqual(lineOf('lead_cutoff'), [[0, 300], [4, 4000]]);
  assert.equal(page.root.querySelector('.lane.lost'), null);
});
