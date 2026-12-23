import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { KNOBS } from '../src/host/paths.ts';
import { readKnobFile, writeKnobFile } from '../src/project/knob-file.ts';
import { MemoryFolder } from '../src/project/memory.ts';
import { readKnobs, readTable } from '../src/audio/table.ts';
import { withDefault } from '../src/wiring/knobs.ts';
import { audition, example, request, single } from './compiler.ts';
import type { Page } from './page.ts';
import { openPage } from './page.ts';

let page: Page;
const pages: Page[] = [];
beforeEach(async () => pages.push(page = await openPage()));
after(() => Promise.all(pages.map((p) => p.audio.close())));

const dial = (id: string) => page.find(`.window.front .knob[data-id="${id}"] .dial`);
const at = (id: string) => dial(id).getAttribute('aria-valuenow');
const type = (id: string, value: string) => {
  const field = page.find(`.window.front .knob[data-id="${id}"] .value`) as HTMLInputElement;
  field.focus();
  field.value = value;
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
};
async function open(folder: MemoryFolder): Promise<MemoryFolder> {
  await page.app.open(folder);
  await page.click('.sidebar button', 'voice');
  await page.click('.window.front [role=tab]', 'GUI');
  await page.until(() => page.root.querySelector('.window.front .knob') !== null);
  return folder;
}
const kept = (folder: MemoryFolder) => readKnobFile(folder.files.get(KNOBS)!).flows;

test('the knobs stand where they were at the next opening', async () => {
  const folder = await open(new MemoryFolder('p', example('first')));
  assert.equal(page.app.unsaved, false);
  type('gain', '0.25');
  type('f0', '220');
  assert.equal(folder.files.has(KNOBS), false, 'only a save writes');
  assert.equal(page.app.unsaved, true);
  await page.app.save();
  assert.deepEqual(kept(folder), { 'voice.voice': { f0: 220, gain: 0.25 } });
  assert.equal(page.app.unsaved, false);
  assert.equal([...page.root.querySelectorAll('.sidebar li')].some((l) => l.textContent!.includes(KNOBS)), false);
  assert.equal(page.app.source('voice.onsa'), example('first')['voice.onsa'], 'the code stays');

  await open(folder);
  assert.deepEqual([at('f0'), at('gain'), at('vowel_f1')], ['220', '0.25', '700']);
  await page.click('.window.front .play');
  await page.until(() => page.audio.sounds.length === 1);
  assert.equal(page.audio.sounds[0]!.values.get('f0'), 220);

  // Another hand in the file is heard at once.
  folder.files.set(KNOBS, writeKnobFile({ 'voice.voice': { f0: 330 } }, {}));
  await page.app.refresh();
  assert.deepEqual([at('f0'), at('gain')], ['330', '0.5']);
  // Back at its default it is no longer in the file.
  dial('f0').dispatchEvent(new MouseEvent('dblclick'));
  await page.app.save();
  assert.deepEqual(kept(folder), {});
  await page.click('.window.front .play');
});

test('a value becomes the default in the code', async () => {
  const folder = await open(new MemoryFolder('p', example('first')));
  const button = (id: string) => page.find(`.window.front .knob[data-id="${id}"] .out`);
  assert.match(button('gain').getAttribute('style')!, /hidden/);
  type('gain', '0.3');
  type('f0', '441.23456');
  assert.match(button('gain').getAttribute('style')!, /visible/);
  button('gain').click();
  await page.until(() => page.app.source('voice.onsa')!.includes('max: 1.0, default: 0.3)'));
  await page.until(() => /hidden/.test(button('gain').getAttribute('style')!));
  await page.app.save();
  assert.deepEqual(kept(folder), { 'voice.voice': { f0: 441.2346 } });
  assert.equal(at('gain'), '0.3');
  // From now on it goes with the code.
  const text = page.app.source('voice.onsa')!;
  folder.files.set('voice.onsa', text.replace('default: 0.3', 'default: 0.7'));
  await page.app.refresh();
  await page.until(() => at('gain') === '0.7');
});

test('a file that cannot be read is kept as it is', async () => {
  const folder = await open(new MemoryFolder('p', { ...example('first'), [KNOBS]: '{ "version": 9 }' }));
  assert.match(page.find('.notice').textContent!, /onsa-kobo\.knobs\.json を読めない/);
  type('gain', '0.25');
  await page.app.save();
  assert.equal(folder.files.get(KNOBS), '{ "version": 9 }');
  assert.throws(() => readKnobFile('{ "version": 1, "flows": { "a.a": { "x": "1" } } }'), /a\.a/);
  const { flows, rest } = readKnobFile('{ "version": 1, "more": [1], "flows": { "b.b": { "x": 1 }, "a.a": { "y": 2 } } }');
  assert.deepEqual(readKnobFile(writeKnobFile(flows, rest)), { flows, rest });
});

test('the default of an input, wherever it is written', () => {
  const files = single(`@export
pub flow m(
  @param(min: 0.0, max: 1234.56, default: 1.0, label: "default: 9.0,") // default: 8.0)
  a: F32 at param,
  @param(default: false) on: Bool at param, @param(min: -5, default: -3, max: 5) n: I16 at param,
  @param(min: 0.0, max: 1.0, default: 1.0 / 2.0) half: F32 at param,
) -> F32 at sample { a }
`);
  const { flows } = request({ cmd: 'check', files, flows: true });
  const flow = flows![0]!;
  const knobs = readKnobs(readTable(new WebAssembly.Module(audition(files, flow.path))).flows[0]!);
  const text = (id: string, value: number) => withDefault(flow, knobs.find((k) => k.id === id)!, files, value)?.text;
  for (const [id, value, want] of [
    ['a', 2, 'max: 1234.56, default: 2.0, label: "default: 9.0,") // default: 8.0)'],
    ['a', 1234.56, 'max: 1234.56, default: 1234.56, label'],
    ['on', 1, '@param(default: true) on'],
    ['n', 4, 'default: 4, max: 5) n'],
  ] as const) {
    const made = text(id, value)!;
    assert.ok(made.includes(want), made);
    assert.deepEqual(request({ cmd: 'check', files: { ...files, 'main.onsa': made } }).diagnostics, []);
  }
  assert.equal(text('half', 0.25), undefined);
});

test('the values go along with the name of the file', async () => {
  const folder = await open(new MemoryFolder('p', example('first')));
  type('gain', '0.25');
  Object.assign(globalThis, { prompt: () => 'sing.onsa' });
  await page.click('[aria-label="voice.onsa の名前を変える"]');
  await page.until(() => page.root.querySelector('.window[aria-label="sing.voice"]') !== null);
  await page.app.save();
  assert.deepEqual(kept(folder), { 'sing.voice': { gain: 0.25 } });
  await page.until(() => at('gain') === '0.25');
});

test('a knob of the flow that is turned in a box is kept too', async () => {
  const main = 'use parts.resonator\n\n@export\npub flow m(\n  x: F32 at sample,\n  @param(min: 20.0, max: 900.0, default: 100.0)\n  tone: F32 at param,\n) -> F32 at sample {\n  let r = resonator~(x, tone, 50.0)\n  r\n}\n';
  const { 'parts.onsa': parts, 'onsa.toml': toml } = example('first');
  const folder = new MemoryFolder('p', { 'onsa.toml': toml!, 'parts.onsa': parts!, 'main.onsa': main });
  await page.app.open(folder);
  await page.click('.window.front button', '図');
  page.root.querySelector<HTMLElement>('.box[data-id=r] button')!.click();
  await page.until(() => page.root.querySelector('.box[data-id=r] .knob[data-id=tone] .value') !== null);
  const field = page.root.querySelector<HTMLInputElement>('.box[data-id=r] .knob[data-id=tone] .value')!;
  field.focus();
  field.value = '300';
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await page.app.save();
  assert.deepEqual(kept(folder), { 'main.m': { tone: 300 } });
  assert.equal(folder.files.get('main.onsa'), main);
});
