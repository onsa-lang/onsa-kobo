// The timeline and the mixer write code for a hand, say what is nearly there, and the lines of the code lead to them
// and back (KT-44, KT-45, KT-46).
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import type { Tree } from '../src/compiler/protocol.ts';
import { LAYOUT } from '../src/host/paths.ts';
import { MemoryFolder } from '../src/project/memory.ts';
import { example } from './compiler.ts';
import { peak } from './node-audio.ts';
import type { Page } from './page.ts';
import { openPage } from './page.ts';

let page: Page;
const pages: Page[] = [];
beforeEach(async () => pages.push(page = await openPage()));
after(() => Promise.all(pages.map((p) => p.audio.close())));

const song = example('song');
const empty: Tree = { 'onsa.toml': song['onsa.toml']!, 'main.onsa': '@export\npub flow main() -> F32 at sample {\n  0.0\n}\n' };
const code = (path = 'main.onsa') => page.app.source(path) ?? '';
const choose = (label: string, value: string) => {
  const select = page.find(`.window.front select[aria-label="${label}"]`) as HTMLSelectElement;
  assert.ok([...select.options].some((o) => o.value === value), `${label}: ${[...select.options].map((o) => o.value).join()}`);
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
};
const undo = (again = false) => {
  const e = new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: again, bubbles: true, cancelable: true });
  Object.defineProperty(e, 'target', { value: page.find('.window.front .face:not([hidden])') });
  page.app.key(e);
};
const face = (label: string) => page.click('.window.front [role=tab]', label);
const loud = async (blocks: number) => peak((await page.audio.render(blocks)).get(0)![0]);
const silentRow = () => !page.find('.window.front .silent-row').hidden;
const notice = () => page.find('.notice').textContent!;

test('from nothing to a tune: an input, what plays it, a grid and its drum, a fader, and all of it back again', async () => {
  await page.app.open(new MemoryFolder('p', empty));
  await face('並び');
  await page.until(() => /並べる物がまだありません/.test(page.find('.timeline-face .none').textContent!));
  const steps = [code()];
  const wrote = async (holds: RegExp) => {
    await page.until(() => holds.test(code()), `${holds} in ${code()} ${notice()}`);
    await page.until(() => page.root.querySelector('.diagram.old') === null);
    steps.push(code());
  };
  await page.click('.adds button', '＋ ノートの入力');
  await wrote(/notes: midi\.Message at event/);
  await page.until(() => silentRow() && !page.find('.sheet').hidden);
  choose('音源をつなぐ', '+');
  await wrote(/let tone1 = tone~\(notes\)\n {2}tone1\n/);
  await page.until(() => !silentRow());
  choose('升目を足す', 'steps');
  await wrote(/let steps1 = steps~\(now\.beat, now\.playing\)/);
  await page.until(() => page.root.querySelectorAll('.tables .cell').length === 16);
  await page.until(silentRow);
  choose('音源をつなぐ', '+');
  await wrote(/tone1 \+ hit1/);
  await page.click('.transport .go');
  await page.until(() => page.audio.courses.at(-1)!.playing === true);
  assert.ok(await loud(200) > 0.2, 'the drum is heard');
  await face('ミキサー');
  await page.until(() => page.root.querySelectorAll('.column .hint').length === 2);
  choose('ミキサーの列を足す', 'hit1');
  await wrote(/let hit_ch = strip~\(hit1, 0\.0, true\)\n {2}tone1 \+ hit_ch\n/);
  await page.until(() => page.root.querySelector('.column[data-id=hit_ch] .fader') !== null);
  await face('並び');
  // One step back for each, in the order that they were made in.
  for (const before of steps.slice(0, -1).reverse()) {
    undo();
    assert.equal(code(), before);
  }
  for (const next of steps.slice(1)) {
    undo(true);
    assert.equal(code(), next);
  }
});

test('the sound goes on while a column comes in', async () => {
  await page.app.open(new MemoryFolder('p', { ...song, 'main.onsa': '@export\npub flow main(@param(min: 20.0, max: 2000.0, default: 220.0) hz: F32 at param) -> F32 at sample {\n  let tone1 = wave~(hz)\n  tone1\n}\n\nflow wave(hz: F32 at param) -> F32 at sample {\n  let p = prev~(^phase) + hz / sample_rate()\n  let phase = if p >= 1.0 { p - 1.0 } else { p }\n  0.5 - phase\n}\n' }));
  await page.click('.sidebar button', 'main');
  await face('ミキサー');
  await page.click('.window.front .play');
  await page.until(() => page.audio.sounds.length > 0);
  await page.audio.render(100);
  const builds = page.audio.sounds.length;
  assert.match(page.find('.column[data-id=tone1] .hint').textContent!, /"dB" の数が無い/);
  await page.click('.column[data-id=tone1] .hint button', 'フェーダーを足す');
  await page.until(() => /tone_ch = strip~\(tone1, 0\.0, true\)/.test(code()), code());
  let least = 1;
  await page.until(() => page.audio.sounds.length > builds);
  for (let i = 0; i < 60; i++) least = Math.min(least, await loud(4));
  assert.ok(least > 0.1, `${least}`);
});

test('what is missing in a column is said, and one press writes it, also into another file', async () => {
  const parts = 'pub flow loud(x: F32 at sample, @param(min: -60.0, max: 6.0, default: 0.0) level: F32 at param) -> F32 at sample {\n  x * level\n}\n';
  await page.app.open(new MemoryFolder('p', { ...song, 'parts.onsa': parts, 'main.onsa': 'use parts.loud\nuse synth.lead\nuse std.midi\n\n@export\npub flow main(m: midi.Message at event) -> F32 at sample {\n  let a = lead~(m, 900.0)\n  let b = loud~(a, 0.0)\n  b\n}\n' }));
  await page.click('.sidebar button', 'main');
  await face('ミキサー');
  const hint = () => page.root.querySelector('.window.front .column[data-id=b] .hint')?.textContent ?? '';
  await page.until(() => /level の単位が書いてない/.test(hint()));
  const main = code();
  await page.click('.column[data-id=b] .hint button', '単位を dB にする');
  await page.until(() => /unit: "dB"/.test(code('parts.onsa')));
  assert.equal(code(), main);
  await page.until(() => /on）が無い/.test(hint()));
  await page.click('.column[data-id=b] .hint button', 'loud に on を足す');
  await page.until(() => /loud~\(a, 0\.0, true\)/.test(code()));
  await page.until(() => hint() === '' && page.root.querySelector('.column[data-id=b] .mute') !== null);
  undo();
  assert.equal(code(), main);
  assert.ok(!code('parts.onsa').includes('heard'), 'both files go back');
  undo();
  assert.equal(code('parts.onsa'), parts);
});

test('the lines of the code say where they are seen, lead there, and the rows lead back', async () => {
  await page.app.open(new MemoryFolder('p', song));
  await page.until(() => page.root.querySelectorAll('.window.front .seen-in').length > 0);
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 20));
  const marks = () => [...page.root.querySelectorAll<HTMLElement>('.window.front .cm-line')].flatMap((l) => [...l.querySelectorAll('.seen-in')].map((m) => [/(?:let )?(\w+)/.exec(l.textContent!.trim())?.[1], m.textContent]));
  assert.deepEqual(marks(), [['lead_notes', '並び'], ['line', '並び'], ['drums_ch', 'ミキサー'], ['bass_ch', 'ミキサー'], ['lead_ch', 'ミキサー']].concat(marks().length > 5 ? [['echo_ch', 'ミキサー']] : []), 'as far as the lines are drawn');
  page.find('.window.front .cm-line', 'let line =').querySelector<HTMLElement>('.seen-in')!.click();
  assert.ok(page.find('.lane.of-rule[aria-pressed=true]').classList.contains('sought'));
  await page.click('.roll-tools button', 'コードの行');
  assert.ok(!page.find('.window.front .code-editor').closest('[hidden]'));
  page.find('.window.front .cm-line', 'let bass_ch').querySelector<HTMLElement>('.seen-in')!.click();
  assert.ok(page.find('.window.front .column[data-id=bass_ch]').classList.contains('sought'));
  // A table of another file is seen in the window of the flow that reads it.
  await page.click('.sidebar button', 'seq.onsa');
  await page.until(() => page.find('.window.front').getAttribute('aria-label') === 'seq.onsa' && page.root.querySelector('.window.front .seen-in') !== null);
  page.find('.window.front .cm-line', 'const KICK').querySelector<HTMLElement>('.seen-in')!.click();
  assert.equal(page.find('.window.front').getAttribute('aria-label'), 'song.song');
  assert.match(page.find('.lane.of-table[aria-pressed=true]').textContent!, /KICK/);
  // They can be turned off.
  (page.find('.code-links input') as HTMLInputElement).click();
  await page.until(() => page.root.querySelector('.seen-in') === null);
});

test('a table can be put out of sight and comes back, and what is no grid says why', async () => {
  const files = { ...song, 'seq.onsa': song['seq.onsa']!.replace('ROOTS[(count / 16) % 4]', 'ROOTS[(count / 16) % 4] + U8.wrap(WAVE[0])').replace('const ROOTS', 'const WAVE: [U32; 2] = [1 + 1, 2 * 2]\nconst ROOTS').replace('U8.wrap(WAVE[0])', '(if WAVE[0] > 9 { 1 } else { 0 })') };
  await page.app.open(new MemoryFolder('p', files));
  await face('並び');
  await page.until(() => page.root.querySelectorAll('.lane.of-table').length === 2);
  assert.match(page.find('.about').textContent!, /WAVE 数がそのまま書いてあり/);
  page.find('.lane.of-table', 'ROOTS').click();
  page.find('.tables .hide').click();
  await page.until(() => page.root.querySelectorAll('.lane.of-table').length === 1);
  assert.match(page.app.source(LAYOUT)!, /"unseen": \["seq\.ROOTS"\]/);
  assert.match(page.find('.about').textContent!, /出さないと決めた表seq\.ROOTS/);
  await page.click('.about button', '戻す');
  await page.until(() => page.root.querySelectorAll('.lane.of-table').length === 2);
  assert.ok(!page.app.source(LAYOUT)!.includes('unseen'));
});
