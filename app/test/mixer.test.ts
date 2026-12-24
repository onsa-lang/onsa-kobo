// The mixer of a flow (KT-37): its columns come from the code, and what a hand does there goes into the code.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import type { Tree } from '../src/compiler/protocol.ts';
import { MemoryFolder } from '../src/project/memory.ts';
import { columnsOf, hushedBy } from '../src/wiring/mixer.ts';
import { check, example } from './compiler.ts';
import { peak } from './node-audio.ts';
import type { Page } from './page.ts';
import { openPage } from './page.ts';

let page: Page;
const pages: Page[] = [];
beforeEach(async () => pages.push(page = await openPage()));
after(() => Promise.all(pages.map((p) => p.audio.close())));

const song = example('song');
const columns = (files: Tree, flow = 'song.song') => {
  const { shapes, diagnostics } = check(files);
  assert.deepEqual(diagnostics, []);
  return columnsOf(shapes.find((s) => s.path === flow)!, shapes, files);
};
const within = (body: string): Tree => ({ ...song, 'main.onsa': `use mix.{Stereo, strip}\nuse synth.noise\n\npub flow main(on: Bool at param) -> Stereo at sample {\n${body}}\n`, 'synth.onsa': song['synth.onsa']!.replace('\nflow noise', '\npub flow noise') });

test('the columns are the boxes whose sound goes out, in the order of the code', () => {
  assert.deepEqual(columns(song).map(({ id, from, leaves, level, mute, joined }) => [id, from, leaves.join(), level, mute?.input, joined !== undefined]), [
    ['drums_ch', 'drums1', 'l,r', 'level', 'on', false], ['bass_ch', 'bass1', 'l,r', 'level', 'on', false],
    ['lead_ch', 'lead1', 'l,r', 'level', 'on', false], ['echo_ch', 'echo1', 'l,r', 'level', 'on', true],
  ]);
  // Through a sum with a name, and a box that has no fader at all.
  const made = columns(within('  let a = strip~(noise~(), 0.0, 0.0, 0.0, on)\n  let b = noise~()\n  let sum = a.l + b\n  Stereo { l: sum, r: 0.5 * sum }\n'), 'main.main');
  assert.deepEqual(made.map((c) => [c.id, c.leaves, c.level]), [['a', ['l'], 'level'], ['b', [''], undefined]]);
  assert.match(made[0]!.joined!, /on が、コードでは on/);
  assert.match(made[1]!.joined!, /音を切る入力/);
});

test('what a part in a formula makes something else of is no column, unless it has a fader', () => {
  assert.deepEqual(columns(song, 'synth.bass').map((c) => c.id), []);
  assert.deepEqual(columns(song, 'synth.lead').map((c) => c.id), []);
  const made = columns(within('  let a = strip~(noise~(), 0.0, 0.0, 0.0, on)\n  let b = noise~()\n  let c = noise~()\n  let sum = a.l + b\n  Stereo { l: 0.5 * strip~(sum, 0.0, 0.0, 0.0, true).l + c, r: c }\n'), 'main.main');
  assert.deepEqual(made.map((c) => [c.id, c.level]), [['a', 'level'], ['c', undefined]]);
});

test('heard alone, the others are silent, but what the column goes into is not', () => {
  const all = columns(song);
  assert.deepEqual([...hushedBy(new Set(['lead_ch']), all)], [['.drums_ch.on', 0], ['.bass_ch.on', 0]]);
  assert.deepEqual([...hushedBy(new Set(['lead_ch', 'bass_ch']), all)], [['.drums_ch.on', 0]]);
  assert.deepEqual([...hushedBy(new Set(), all)], []);
  assert.deepEqual([...hushedBy(new Set(['gone']), all)], []);
});

const code = () => page.app.source('song.onsa')!;
const column = (id: string, selector: string) => page.find(`.column[data-id=${id}] ${selector}`);
async function open(): Promise<MemoryFolder> {
  const folder = new MemoryFolder('p', song);
  await page.app.open(folder);
  await page.click('.window.front [role=tab]', 'ミキサー');
  await page.until(() => page.root.querySelector('.column .fader') !== null);
  return folder;
}
const hold = (id: string, by: number) => {
  const slot = column(id, '.fader');
  const hand = (type: string, clientY: number) => slot.dispatchEvent(new PointerEvent(type, { clientX: 0, clientY, pointerId: 1, button: 0, bubbles: true, cancelable: true }));
  hand('pointerdown', 0);
  hand('pointermove', by);
  return () => hand('pointerup', by);
};
const loud = async (blocks: number) => peak((await page.audio.render(blocks)).get(0)![0]);

test('a fader is heard while it moves, needs no new build, and is in the code when it is let go', async () => {
  await open();
  assert.equal(page.root.querySelectorAll('.column').length, 5);
  assert.equal(column('bass_ch', '.fader').getAttribute('aria-valuenow'), '-7');
  await page.click('.transport .go');
  await page.until(() => page.audio.courses.at(-1)!.playing === true);
  const builds = page.audio.sounds.length;
  await loud(400);
  const [bass, drums] = [hold('bass_ch', 1000), hold('drums_ch', 1000)];
  await page.audio.render(300);
  assert.ok(await loud(400) < 0.01, 'both are down');
  assert.equal(code(), song['song.onsa']);
  bass();
  drums();
  await page.until(() => /bass_ch = strip~\(bass1, -60\.0,/.test(code()) && /drums_ch = strip~\(drums1, -60\.0,/.test(code()));
  await page.until(() => !page.root.querySelector('.diagram.old'));
  assert.equal(page.audio.sounds.length, builds);
  assert.ok(await loud(400) < 0.01);

  // The last one is taken back with the keys, on the face itself.
  const e = new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true });
  Object.defineProperty(e, 'target', { value: column('bass_ch', '.fader') });
  page.app.key(e);
  assert.equal(e.defaultPrevented, true);
  await page.until(() => /drums1, -5\.0/.test(code()) && column('drums_ch', '.fader').getAttribute('aria-valuenow') === '-5');
  await page.audio.render(300);
  assert.ok(await loud(400) > 0.1);
});

test('M is a word of the code, and S is nowhere but in the window', async () => {
  const folder = await open();
  await page.click('.transport .go');
  await page.until(() => page.audio.courses.at(-1)!.playing === true);
  const pressed = (id: string, which: string) => column(id, which).getAttribute('aria-pressed');
  column('drums_ch', '.mute').click();
  await page.until(() => /drums1, -5\.0, 0\.0, 0\.05, false\)/.test(code()));
  assert.equal(pressed('drums_ch', '.mute'), 'true');
  column('drums_ch', '.mute').click();
  await page.until(() => code() === song['song.onsa']);

  // The lead has no notes, so alone it is silence.
  column('lead_ch', '.solo').click();
  assert.equal(pressed('lead_ch', '.solo'), 'true');
  assert.equal(pressed('drums_ch', '.mute'), 'false', 'the switch says what the code says');
  assert.equal((column('echo_ch', '.solo') as HTMLButtonElement).disabled, true);
  await page.audio.render(2500);
  assert.ok(await loud(400) < 0.001);
  assert.equal(code(), song['song.onsa']);
  assert.equal(page.app.unsaved, false);

  // It goes on over a new build, and also when the column gets another name.
  folder.files.set('synth.onsa', song['synth.onsa']!.replace('0.95 * boom', '0.9 * boom'));
  await page.app.refresh();
  await page.app.save();
  await page.until(() => page.audio.along.length === 1);
  await page.audio.render(400);
  assert.ok(await loud(400) < 0.001);
  column('bass_ch', '.solo').click();
  await page.audio.render(200);
  assert.ok(await loud(400) > 0.05);
  // Without the column that was alone, all are heard again.
  column('bass_ch', '.solo').click();
  await page.audio.render(400);
  assert.ok(await loud(400) < 0.05);
  folder.files.set('song.onsa', code().replaceAll('lead_ch', 'top'));
  await page.app.refresh();
  await page.app.save();
  await page.until(() => page.root.querySelector('.column[data-id=top]') !== null);
  await page.audio.render(400);
  assert.ok(await loud(400) > 0.1);
});

test('a flow with nothing of a mixer in it has columns too, and its window says so when there is none', async () => {
  await page.app.open(new MemoryFolder('p', { ...example('first'), 'none.onsa': '@export\npub flow none() -> F32 at sample {\n  0.0\n}\n' }));
  await page.click('.sidebar button', 'voice');
  await page.click('.window.front [role=tab]', 'ミキサー');
  await page.until(() => page.root.querySelectorAll('.window.front .column').length === 3);
  assert.deepEqual([...page.root.querySelectorAll('.window.front .column')].map((c) => (c as HTMLElement).dataset.id), ['f1', 'f2', '_out']);
  await page.click('.sidebar button', 'none');
  await page.click('.window.front [role=tab]', 'ミキサー');
  assert.equal(page.root.querySelectorAll('.window.front .column').length, 0);
  assert.match(page.find('.window.front .mixer-face .note').textContent!, /列がありません/);
});
