// What is laid over the code: the knobs of its numbers.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import type { Knob } from '../src/audio/table.ts';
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

test('h, j, k and l turn it, the same keys close it, and one undo takes all of it back', async () => {
  await page.click('.play');
  await page.until(() => page.find('.play').classList.contains('on'));
  const before = text();
  const dial = await knobAt('vowel_f1, 80');
  const tap = (key: string, more: KeyboardEventInit = {}) => {
    dial.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }));
    dial.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
    return /vowel_f1, ([\d.]+)\)/.exec(text())![1];
  };
  // From 0 to 200: a hundredth, a tenth, and a tenth of those.
  assert.deepEqual([tap('k'), tap('l'), tap('j'), tap('h'), tap('K', { shiftKey: true })], ['82.0', '102.0', '100.0', '80.0', '80.2']);
  assert.equal(tap('か', { code: 'KeyL' }), '100.2', 'with a Japanese input method on');
  await latest(40);
  assert.equal(page.audio.sounds.length, 1);
  // Held down and closed before the key is up: nothing is lost.
  dial.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true }));
  const close = new KeyboardEvent('keydown', { key: 'i', code: 'KeyI', ctrlKey: true, bubbles: true, cancelable: true });
  dial.dispatchEvent(close);
  assert.ok(close.defaultPrevented);
  assert.equal(page.root.querySelector('.cm-knob'), null);
  assert.match(text(), /vowel_f1, 120\.2\)/);
  const { view } = editor();
  assert.equal(document.activeElement, view.contentDOM);
  assert.equal(view.state.sliceDoc(0, view.state.selection.main.head).split('vowel_f1, ').at(-1), '12', 'the cursor is where it was in the number');
  editor().press('z', { ctrlKey: true });
  assert.equal(text(), before);
  // Typed after it: a step of its own.
  await knobAt('vowel_f1, 80');
  page.find('.cm-knob .dial').dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
  page.find('.cm-knob .dial').dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true }));
  assert.equal(text(), before, 'undo from the knob');
  assert.equal(page.root.querySelector('.cm-knob'), null);
});

test('the letters are of the text while the keys are there, and of the keyboard in the GUI face', async () => {
  const dial = await knobAt('vowel_f1, 80');
  dial.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(editor().press('k').defaultPrevented, false);
  await page.click('.window.front > .bar [role=tab]', 'GUI');
  const gain = page.find('.window.front .gui-face .knob[data-id=gain] .dial');
  gain.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
  assert.equal(gain.getAttribute('aria-valuenow'), '0.5');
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
  const legend = page.find('.errors .legend');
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
  const beside = () => page.find('.window.front').querySelector('.cm-beside > .trace')?.closest('.cm-line')?.textContent;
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

test('the GUI face shows the line or the spectrogram, and the next window begins with the one chosen last', async () => {
  const face = () => page.find('.window.front .gui-face .outgoing');
  const seen = () => ['.trace', '.heights'].filter((one) => !face().querySelector<HTMLElement>(one)!.hidden);
  const pressed = () => [...face().querySelectorAll('.eyes [aria-pressed=true]')].map((b) => b.textContent);
  await page.click('.play');
  await page.until(() => page.find('.play').classList.contains('on'));
  await page.until(() => !face().hidden);
  assert.deepEqual([seen(), pressed()], [['.trace'], ['波形']]);
  await page.click('.window.front .eyes button', 'スペクトログラム');
  assert.deepEqual([seen(), pressed()], [['.heights'], ['スペクトログラム']]);
  assert.equal(page.app.eye, 'heights');
  await page.click('.sidebar button', 'echo');
  assert.deepEqual(seen(), ['.trace'], 'one that is open keeps its own');
  await page.click('.window.front button.close');
  await page.click('.sidebar button', 'echo');
  assert.deepEqual(seen(), ['.heights']);
  localStorage.clear();
});

test('how far a key goes, by the ends, the scale and the steps', async () => {
  const { stepped } = await import('../src/ui/knob.ts');
  const knob = (more: Partial<Knob>): Knob => ({ id: '', label: '', group: '', path: '', unit: '', kind: 'float', ranged: true, min: 0, max: 200, initial: 0, scale: 'linear', ty: 'F32', offset: 0, input: '', ...more });
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b)), `${a} ${b}`);
  near(stepped(knob({}), 80, 1, false, false), 82);
  near(stepped(knob({}), 80, -1, true, false), 60);
  near(stepped(knob({}), 80, 1, false, true), 80.2);
  near(stepped(knob({}), 199, 1, true, false), 200);
  // As far to the ear at the low end as at the high one.
  near(stepped(knob({ min: 20, max: 20000, scale: 'log' }), 20, 1, true, false), 20 * 1000 ** 0.1);
  near(stepped(knob({ min: 20, max: 20000, scale: 'log' }), 200, 1, true, false), 200 * 1000 ** 0.1);
  const whole = knob({ kind: 'integer', max: 127, step: 1 });
  assert.deepEqual([stepped(whole, 60, 1, false, false), stepped(whole, 60, -1, true, false)], [61, 47]);
  assert.equal(stepped(knob({ kind: 'integer', max: 4, step: 1 }), 1, 1, true, false), 3, 'two at least');
  near(stepped(knob({ max: 1, step: 0.25 }), 0.5, 1, false, false), 0.75);
});
