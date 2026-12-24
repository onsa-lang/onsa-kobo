// The values of the lines on the page (KT-32). How they look only Chrome can show.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { MemoryFolder } from '../src/project/memory.ts';
import { bounds, figures } from '../src/window/sight.ts';
import { example, single } from './compiler.ts';
import { editorIn, openPage } from './page.ts';
import type { Page } from './page.ts';

// Nothing has a height here, and what has none is not looked at.
let height = 600;
Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get(this: HTMLElement) { return this.closest('[hidden]') ? 0 : height; } });

const pages: Page[] = [];
after(() => Promise.all(pages.map((p) => p.audio.close())));

async function sounding(files: Record<string, string>, flow: string): Promise<Page> {
  const page = await openPage();
  pages.push(page);
  await page.app.open(new MemoryFolder('t', files));
  page.app.openFlow({ path: flow, name: flow.split('.')[1]!, file: '', exported: true });
  await page.click('.window.front .play');
  await page.until(() => page.find('.window.front .play').classList.contains('on'), 'sound');
  return page;
}
/** Of each line that has some: its first words, and its values. */
const lines = (page: Page, within = '.window.front') => [...page.find(within).querySelectorAll('.cm-line')].flatMap((line) => {
  const values = [...line.querySelectorAll('.line-value')].map((v) => v.textContent);
  return values.length === 0 ? [] : [[editorText(line), ...values]];
});
const editorText = (line: Element) => [...line.childNodes].filter((n) => !(n as HTMLElement).classList?.contains('cm-beside')).map((n) => n.textContent).join('').trim();

const rest = (ms = 250) => new Promise((resolve) => setTimeout(resolve, ms));
/** Some blocks later, and after the next look of the eye. */
async function later(page: Page, blocks = 12): Promise<void> {
  await rest(150);
  await page.audio.render(blocks);
  await rest();
}
const reading = (page: Page) => page.audio.sounds.at(-1)!;

test('each line has its value while the flow sounds, and none before and after', async () => {
  const page = await sounding(example('first'), 'voice.voice');
  await page.until(() => page.root.querySelectorAll('.line-value').length > 0, 'values');
  await later(page, 40);
  const found = lines(page);
  assert.deepEqual(found.slice(0, 4), [['f0: F32 at param,', '110'], ['vowel_f1: F32 at param,', '700'], ['vowel_f2: F32 at param,', '1220'], ['gain: F32 at param,', '0.5']]);
  assert.deepEqual(found.slice(4).map(([line]) => line), ['let src = saw~(f0)', 'let f1 = resonator~(src, vowel_f1, 80.0)', 'let f2 = resonator~(src, vowel_f2, 120.0)']);
  assert.equal(found[4]![1], '-1.00 … 1.00');
  // The text itself has nothing of it.
  assert.equal(editorIn(page.find('.window.front')).text, example('first')['voice.onsa']);
  await page.click('.window.front .play');
  await page.until(() => page.root.querySelectorAll('.line-value').length === 0, 'none');
});

test('of a part, the place in the sound can be chosen', async () => {
  const page = await sounding(example('first'), 'voice.voice');
  page.app.openFile('parts.onsa');
  const b1 = () => lines(page).find(([line]) => line!.startsWith('let b1'))?.[1];
  await later(page);
  await page.until(() => b1() === '1.981', 'f1');
  const whose = [...page.find('.window.front').querySelectorAll<HTMLElement>('.whose')];
  assert.deepEqual(whose.map((w) => [w.querySelector('span')!.textContent, ...[...w.querySelectorAll('select:not([hidden]) option')].map((o) => o.textContent)]), [['voice の src'], ['', 'voice の f1', 'voice の f2']]);
  const choice = whose[1]!.querySelector('select')!;
  choice.value = 'voice.voice|f2';
  choice.dispatchEvent(new Event('change'));
  await later(page);
  await page.until(() => b1() === '1.959', 'f2');
  assert.equal(choice.value, 'voice.voice|f2');
});

test('the code in an open box has the values of that box', async () => {
  const page = await sounding(example('first'), 'voice.voice');
  await page.click('.window.front [role=tab]', '図');
  const box = (id: string) => page.find(`.window.front .box[data-id="${id}"]`);
  const b1 = (id: string) => [...box(id).querySelectorAll('.cm-line')].find((l) => l.textContent!.trim().startsWith('let b1'))?.querySelector('.line-value')?.textContent;
  for (const id of ['f2', 'f1']) {
    box(id).querySelector('button')!.click();
    [...box(id).querySelectorAll<HTMLElement>('.faces [role=tab]')].find((t) => t.textContent === 'コード')?.click();
  }
  await later(page);
  await page.until(() => b1('f1') === '1.981' && b1('f2') === '1.959', 'each its own');
});

test('the lines keep their values while an error is typed, and go along with the text', async () => {
  const page = await sounding(example('first'), 'voice.voice');
  await page.until(() => lines(page).length === 7, 'values');
  const editor = editorIn(page.find('.window.front'));
  const names = () => lines(page).map(([line]) => line!.split(/[ :]/).slice(0, 2).join(' '));
  const before = names();
  editor.replace('  let src', '  // 音\n  let src');
  assert.deepEqual(names(), before);
  editor.replace('saw~(f0)', 'saw~((f0)');
  await page.until(() => page.root.querySelector('.cm-error, .cm-error-line') !== null, 'the error');
  await rest();
  assert.deepEqual(names(), before);
  editor.replace('((f0)', '(f0)');
  editor.replace('  let f2', '  let more = src * 2.0\n  let _ = more\n  let f2');
  await page.app.save();
  await page.until(() => names().includes('let more'), 'the new line');
  assert.equal(names().length, 8);
});

test('what is not on the screen is not read, and nothing is when the lines are turned off', async () => {
  const page = await sounding(example('first'), 'voice.voice');
  const { audio } = page;
  await page.until(() => audio.looked === 7, 'all');
  height = 0;
  await page.until(() => audio.looked === 0, 'none');
  height = 600;
  await page.until(() => audio.looked === 7, 'all again');
  await page.click('.window.front [role=tab]', 'GUI');
  await page.until(() => audio.looked === 0, 'another face');
  await page.click('.window.front [role=tab]', 'コード');
  await page.until(() => audio.looked === 7, 'and back');
  const { module } = reading(page);
  (page.find('.scopes input') as HTMLInputElement).click();
  await page.until(() => page.root.querySelectorAll('.line-value').length === 0, 'turned off');
  await page.until(() => reading(page).module !== module, 'the build without them');
  localStorage.clear();
});

test('a value that is lost says so in red where it begins; a large one is seen in parts; a Bool is a lamp', async () => {
  const page = await sounding(single(`pub flow m(@param(min: 0.0, max: 1.0, default: 0.0) g: F32 at param) -> F32 at sample {
  let up: F32 = prev~(^up) + 1.0
  let fine = up * 0.5
  let lost = g / g * up
  let after = lost + 1.0
  let many = [up, 2.0, 3.0, 4.0, 5.0]
  let on = up > 100.0
  let fixed: F32 = 0.25
  let _ = on
  fine * 0.0 + after + many[0] * fixed
}
`), 'main.m');
  await page.until(() => lines(page).length === 7, 'values');
  await later(page, 40);
  await page.until(() => lines(page).some(([line]) => line!.startsWith('let lost')), 'lost');
  const at = (name: string) => [...page.root.querySelectorAll('.cm-line')].find((l) => l.textContent!.trim().startsWith(`let ${name}`))!;
  assert.deepEqual(['fine', 'lost', 'after'].map((n) => [at(n).querySelector('.figures')!.textContent === 'NaN', at(n).querySelector('.figures')!.classList.contains('bad')]), [[false, false], [true, true], [true, true]]);
  assert.ok(at('on').querySelector('.lamp.on'));
  assert.equal(at('fixed').querySelector('.line-value'), null, 'the code says it');
  assert.deepEqual([...at('many').querySelectorAll('.label')].map((l) => l.textContent), ['0', '1']);
  const more = at('many').querySelector('button')!;
  assert.equal(more.textContent, 'ほか 3');
  more.click();
  await later(page);
  assert.deepEqual([...at('many').querySelectorAll('.line-value')].map((v) => v.textContent), ['23', '34']);
});

test('figures that can be read', () => {
  assert.deepEqual([0, 1, -3, 0.1 + 0.2, 1234.5678, 1e9, 1.23456e-5, NaN, -Infinity].map(figures), ['0', '1', '-3', '0.3', '1235', '1.00e9', '1.23e-5', 'NaN', '-∞']);
  assert.deepEqual([bounds(-0.99912, 0.9979), bounds(-0.0001, 1), bounds(3, 3), bounds(100.123, 5000), bounds(0.5, 0.50002)], ['-1.00 … 1.00', '0.00 … 1.00', '3', '100 … 5000', '0.5000000 … 0.5000200']);
});
