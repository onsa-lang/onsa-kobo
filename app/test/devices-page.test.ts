// The devices on the page (KT-47, KT-48): the switch, the sheet, and the inputs of a flow.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { noteOff, noteOn } from '../src/audio/notes.ts';
import { peak } from './node-audio.ts';
import type { Page } from './page.ts';
import { openPage } from './page.ts';

let page: Page;
const pages: Page[] = [];
beforeEach(async () => {
  page = await openPage();
  pages.push(page);
  await page.click('button', '見本を開く');
  await page.until(() => page.root.querySelector('.window') !== null, 'a window');
});
after(() => Promise.all(pages.map((p) => p.audio.close())));

const choose = (selector: string, value: string) => {
  const choice = page.find(selector) as HTMLSelectElement;
  choice.value = value;
  choice.dispatchEvent(new Event('change'));
};
const labels = (selector: string) => [...(page.find(selector) as HTMLSelectElement).options].map((o) => o.textContent);
const latest = async (blocks: number, incoming?: Float32Array[]) => [...(await page.audio.render(blocks, incoming)).values()].at(-1)![0];
const box = { id: 'b', name: 'UR22' };

test('a device is chosen in the sheet, its sound goes through the flow in front, and one press shuts it', async () => {
  page.audio.permitted = false;
  page.audio.there = { inlets: [box], outlets: [box], usual: 'speaker' };
  page.audio.outlets = 4;
  await page.click('.choose', '機器');
  await page.until(() => !page.find('.device-sheet').hasAttribute('hidden') && !page.find('.device-sheet .sides').hasAttribute('hidden'), 'the sheet');
  assert.deepEqual(labels('.device-sheet select[aria-label=出口]'), ['パソコンの既定']);
  await page.click('.device-sheet button', '名前を見る');
  await page.until(() => labels('.device-sheet select[aria-label=出口]').length === 2);
  choose('.device-sheet select[aria-label=出口]', 'b');
  choose('.device-sheet select[aria-label=入口]', 'b');
  await page.until(() => page.audio.outlet === 'b');
  choose('.device-sheet select[aria-label^=左]', '2');
  assert.deepEqual(page.audio.sides, [2, 1]);
  assert.equal(page.audio.inlet, undefined, 'nothing comes in by itself');
  page.root.querySelector('.stage')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  assert.ok(page.find('.device-sheet').hasAttribute('hidden'));

  await page.click('.sidebar button', 'echo');
  await page.click('[role=tab]', 'GUI');
  await page.until(() => page.root.querySelector('.window.front .input select') !== null, 'the input');
  await page.click('.play');
  await page.until(() => page.find('.play').classList.contains('on'));
  const note = page.find('.window.front .input [data-input=x]');
  assert.ok(note.hasAttribute('hidden'));
  choose('.window.front .input select', 'right');
  assert.ok(!note.hasAttribute('hidden'));
  note.querySelector('button')!.click();
  await page.until(() => page.audio.inlet?.id === 'b' && note.hasAttribute('hidden'), 'the input is open');
  assert.equal(page.find('.let-in').textContent, '● 入力を切る');
  const frames = 128 * 40;
  const [left, right] = [new Float32Array(frames), new Float32Array(frames).fill(0.25)];
  assert.equal((await latest(40, [left, right])).at(-1), 0.25);
  await page.click('.device-sheet button', '遅れを測る');
  await page.until(() => /出てから入るまで 50\.0 ms/.test(page.find('.device-sheet .way').textContent!), 'the way');
  page.audio.way = undefined;
  await page.click('.device-sheet button', '遅れを測る');
  await page.until(() => /戻って来ません/.test(page.find('.device-sheet .way').textContent!), 'no way');
  await page.click('.let-in');
  assert.equal(page.audio.inlet, undefined);
  assert.equal(page.find('.let-in').textContent, '入力を入れる');
});

test('a device that is gone is said in the bar, and can be read away', async () => {
  page.audio.there = { inlets: [], outlets: [box], usual: 'speaker' };
  await page.click('.choose', '機器');
  await page.until(() => labels('.device-sheet select[aria-label=出口]').length === 2);
  choose('.device-sheet select[aria-label=出口]', 'b');
  await page.until(() => page.audio.outlet === 'b');
  page.audio.plug({ outlets: [] });
  await page.until(() => /「UR22」がつながっていない/.test(page.find('.notice').textContent!), 'the news');
  assert.match(labels('.device-sheet select[aria-label=出口]').join(), /UR22（つながっていません）/);
  await page.click('.notice button', '閉じる');
  assert.equal(page.find('.notice').textContent, '');
});

test('the keys of a device play the flow in front, and are let go when it is pulled out', async () => {
  page.midi.there = [{ id: '1', name: 'Keystep' }];
  await page.click('.sidebar button', 'keys');
  await page.click('.play');
  await page.until(() => page.find('.play').classList.contains('on'));
  await page.click('.choose', '機器');
  await page.click('.device-sheet button', 'MIDI の機器を使う');
  await page.until(() => /Keystep/.test(page.find('.device-sheet').textContent!), 'the device');
  assert.deepEqual(labels('.device-sheet li select'), ['手前のウィンドウ', 'いつも keys の m', '使わない']);
  page.midi.play('1', noteOn(60));
  assert.ok(page.find('.light').classList.contains('on'));
  await latest(200);
  assert.ok(peak(await latest(8)) > 0.05);
  // The window of echo takes no keys: they go on to that of keys behind it.
  await page.click('.sidebar button', 'echo');
  page.midi.play('1', noteOff(60));
  await page.audio.render(400);
  const [sounds] = [...(await page.audio.render(8)).values()];
  assert.ok(peak(sounds![0]) < 0.001);
  page.midi.play('1', noteOn(62));
  await page.audio.render(200);
  page.midi.plug();
  await page.audio.render(400);
  assert.ok(peak([...(await page.audio.render(8)).values()][0]![0]) < 0.001);
  assert.match(page.find('.device-sheet').textContent!, /MIDI の機器がつながっていません/);
});
