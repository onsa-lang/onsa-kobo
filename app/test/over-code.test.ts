// What is laid over the code: the knobs of its numbers.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { MemoryFolder } from '../src/project/memory.ts';
import { peak } from './node-audio.ts';
import type { Page } from './page.ts';
import { editorIn, openPage } from './page.ts';

let page: Page;
const pages: Page[] = [];
beforeEach(async () => {
  page = await openPage();
  pages.push(page);
  await page.click('button', '見本を開く');
  await page.until(() => page.root.querySelector('.window') !== null, 'a window');
  await page.click('.sidebar button', 'voice');
});
after(() => Promise.all(pages.map((p) => p.audio.close())));

const editor = () => editorIn(page.find('.window.front'));
const text = () => page.app.source('voice.onsa')!;
const latest = async (blocks = 16) => [...(await page.audio.render(blocks)).values()].at(-1)![0];
/** What the lines show, which is not the text while a hand has a number. */
const seen = () => page.find('.window.front .cm-content').textContent!;
async function knobAt(words: string) {
  editor().go(words);
  assert.ok(editor().press('i', { ctrlKey: true }).defaultPrevented);
  await page.until(() => page.root.querySelector('.cm-knob') !== null, 'the knob');
  return page.find('.cm-knob .dial');
}
const hand = (dial: Element, type: string, clientY: number) => dial.dispatchEvent(new PointerEvent(type, { clientY, pointerId: 1, button: 0, bubbles: true }));

test('a knob over a number: heard while it turns, written once when it is let go, and one undo takes it back', async () => {
  await page.click('.play');
  await page.until(() => page.find('.play').classList.contains('on'));
  await latest(40);
  const loud = peak(await latest(40));
  const before = text();
  const dial = await knobAt('resonator~(src, vowel_f1, 80');
  assert.equal(document.activeElement, dial, 'the keys are on it');
  assert.equal(dial.getAttribute('aria-label'), 'bw');
  hand(dial, 'pointerdown', 500);
  hand(dial, 'pointermove', 400);
  hand(dial, 'pointermove', 300);
  const shown = /vowel_f1, ([\d.]+)\)/.exec(seen())![1]!;
  assert.ok(Number(shown) > 80, shown);
  assert.equal(text(), before, 'the code waits');
  await latest(400);
  assert.ok(peak(await latest(40)) > 1.3 * loud);
  hand(dial, 'pointerup', 300);
  assert.equal(text(), before.replace('vowel_f1, 80.0', `vowel_f1, ${shown}`));
  assert.equal(page.audio.sounds.length, 1, 'no new version was needed');
  assert.notEqual(document.activeElement, dial, 'the keys are in the text again');
  editor().press('z', { ctrlKey: true });
  assert.equal(text(), before);
  assert.equal(page.root.querySelector('.cm-knob'), null);
});

test('any number of a body, by the keys', async () => {
  await page.click('.play');
  await page.until(() => page.find('.play').classList.contains('on'));
  const before = text();
  const dial = await knobAt('smooth~(gain, 0.0');
  dial.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  assert.match(seen(), /smooth~\(gain, 0\.02\)/);
  assert.equal(text(), before);
  await page.until(() => page.audio.sounds.length === 2, 'a build with the number as an input');
  dial.dispatchEvent(new KeyboardEvent('keyup', { key: 'End', bubbles: true }));
  assert.match(text(), /smooth~\(gain, 0\.02\)/);
  dial.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(page.root.querySelector('.cm-knob'), null);
  // Where there is no number, the keys ask what the name is.
  editor().go('smooth~(ga');
  editor().press('i', { ctrlKey: true });
  await page.until(() => page.root.querySelector('.cm-look') !== null, 'the type');
});

test('a number that is heard only in the code says so', async () => {
  page.picks.push(new MemoryFolder('p', { 'onsa.toml': '[package]\nname = "p"\nedition = "2026"\n', 'main.onsa': 'const K: F32 = 0.5\n\npub flow m() -> F32 at sample {\n  K at sample\n}\n' }));
  await page.click('button', 'フォルダを開く');
  await page.until(() => page.root.querySelector('.window[aria-label="main.m"]') !== null, 'the window');
  await page.click('.play');
  await page.until(() => page.find('.play').classList.contains('on'));
  const dial = await knobAt('0.5');
  dial.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  assert.equal(page.find('.cm-knob .note').textContent, '放すと聞こえます');
  dial.dispatchEvent(new KeyboardEvent('keyup', { key: 'Home', bubbles: true }));
  await page.until(() => page.audio.sounds.length === 2);
  await latest();
  assert.equal(peak(await latest()), 0);
});

test('the knobs can be turned off', async () => {
  (page.find('.number-knobs input') as HTMLInputElement).click();
  editor().go('smooth~(gain, 0.0');
  editor().press('i', { ctrlKey: true });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(page.root.querySelector('.cm-knob'), null);
  assert.equal(localStorage.getItem('onsa-kobo.number-knobs'), '0');
  localStorage.clear();
});

test('the lines are coloured by their speed, and stay so while an error is typed', async () => {
  const lines = () => [...page.find('.window.front').querySelectorAll('.cm-line')].flatMap((l) => (l.classList.contains('cm-speed') ? [`${/speed-(\w+)/.exec(l.className)![1]}: ${l.textContent!.trim().split(/[ :]/).slice(0, 2).join(' ')}`] : []));
  const all = ['param: f0 ', 'param: vowel_f1 ', 'param: vowel_f2 ', 'param: gain ', 'sample: let src', 'sample: let f1', 'sample: let f2', 'sample: (f1 +'];
  assert.deepEqual(lines(), all);
  editor().replace('saw~(f0)', 'saw~((f0)\n  // 音');
  assert.deepEqual(lines(), all, 'they go along with the text');
  await page.until(() => page.root.querySelector('.cm-error, .cm-error-line') !== null, 'the error');
  assert.deepEqual(lines(), all);
  const legend = page.find('.legend');
  assert.equal(legend.hidden, false);
  (page.find('.speed-colours input') as HTMLInputElement).click();
  assert.deepEqual([lines(), legend.hidden], [[], true]);
  editor().replace('((f0)', '(f0)');
  await page.until(() => page.root.querySelector('.cm-error, .cm-error-line') === null, 'no error');
  (page.find('.speed-colours input') as HTMLInputElement).click();
  assert.deepEqual(lines(), all);
  localStorage.clear();
});

test('what goes out is seen beside the last line, in the bar and in the GUI face, while it sounds', async () => {
  const beside = () => page.find('.window.front').querySelector('.cm-beside .trace')?.closest('.cm-line')?.textContent;
  assert.equal(beside(), '  (f1 + f2) * smooth~(gain, 0.01)');
  const bars = page.find('.window.front .meter .bars');
  assert.equal(bars.children.length, 0);
  await page.click('.play');
  await page.until(() => page.find('.play').classList.contains('on'));
  await latest(100);
  await page.until(() => bars.children.length === 1 && bars.title.endsWith('dB'), 'the bar');
  assert.ok(Number(bars.getAttribute('aria-valuenow')) > -30);
  assert.equal(page.find('.window.front .gui-face .outgoing').hidden, false);
  // It goes along with the code, and stays while there is an error.
  editor().replace('  let f2', '  // 音\n  let f2');
  editor().replace('(f1 + f2) *', '((f1 + f2) *');
  await page.until(() => page.root.querySelector('.cm-error, .cm-error-line') !== null, 'the error');
  assert.equal(beside(), '  ((f1 + f2) * smooth~(gain, 0.01)');
  await page.click('.play');
  assert.equal(bars.children.length, 0);
  (page.find('.scopes input') as HTMLInputElement).click();
  assert.equal(page.find('.window.front .gui-face .outgoing').hidden, true);
  localStorage.clear();
});
