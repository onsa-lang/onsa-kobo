// What a name is, and the way to where it is declared (KT-27).
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { LAYOUT } from '../src/host/paths.ts';
import { declared, lookAt, rangeIn } from '../src/compiler/look.ts';
import { MemoryFolder } from '../src/project/memory.ts';
import { example, request, single } from './compiler.ts';
import type { Page } from './page.ts';
import { editorIn, openPage } from './page.ts';

const compiler = { request: async (query: Parameters<typeof request>[0]) => request(query) };
const first = example('first');

test('a name says its type and clock, also in code with errors', async () => {
  const look = async (files: Record<string, string>, path: string, words: string) => {
    const at = files[path]!.indexOf(words);
    assert.ok(at >= 0, words);
    const found = await lookAt(compiler, files, path, at);
    return found && [files[path]!.slice(found.from, found.to), found.head, found.doc];
  };
  assert.deepEqual(await look(first, 'voice.onsa', 'src ='), ['src', 'src: F32 at sample', '']);
  assert.deepEqual(await look(first, 'voice.onsa', 'vowel_f1, 80'), ['vowel_f1', 'vowel_f1: F32 at param', '']);
  assert.deepEqual(await look(first, 'voice.onsa', 'saw~'), ['saw', 'pub flow saw(\n  f0: F32 at sample,\n) -> F32 at sample', '素朴なのこぎり波（エイリアシングあり）。']);
  assert.deepEqual(await look(first, 'keys.onsa', 'level at sample'), ['level', 'level: F32', '']);
  assert.equal(await look(first, 'voice.onsa', 'let src'), undefined);
  const half = { ...first, 'voice.onsa': first['voice.onsa']!.replace('let f2 =', 'let f9 = (\n  let f2 =') };
  assert.deepEqual(await look(half, 'voice.onsa', 'src ='), ['src', 'src: F32 at sample', '']);
  // 𝄞 is two units of JavaScript.
  const music: Record<string, string> = { ...single('/// 𝄞音\npub flow f(x: F32 at sample) -> F32 at sample {\n  /* 𝄞 */ x\n}\n'.replace('/* 𝄞 */ ', '')), '音/b.onsa': 'use main.f\n\npub flow g(x: F32 at sample) -> F32 at sample {\n  f~(x) // 𝄞\n}\n' };
  const found = (await declared(compiler, music, '音/b.onsa', music['音/b.onsa']!.indexOf('f~')))!;
  assert.equal(found.path, 'main.onsa');
  const { from, to } = rangeIn(music['main.onsa']!, found.range);
  assert.equal(music['main.onsa']!.slice(from - 5, to), 'flow f');
});

let page: Page;
const pages: Page[] = [];
beforeEach(async () => {
  page = await openPage();
  pages.push(page);
});
after(() => Promise.all(pages.map((p) => p.audio.close())));

const at = (label: string) => page.find(`.window[aria-label="${label}"]`);
const inFront = () => page.find('.window.front').getAttribute('aria-label');
async function open() {
  const folder = new MemoryFolder('p', first);
  await page.app.open(folder);
  await page.click('.sidebar button', 'voice');
  return folder;
}

test('F12 goes to the declaration, in this file, another one and std, and back again', async () => {
  const folder = await open();
  const voice = editorIn(at('voice.voice'));
  const go = async (words: string, to: string) => {
    voice.go(words);
    voice.press('F12');
    await page.until(() => inFront() === to, to);
    await page.until(() => editorIn(at(to)).selected !== '', 'the place');
    return editorIn(at(to)).selected;
  };
  assert.equal(await go('resonator~(src, vowel_f1', 'voice.voice'), 'vowel_f1');
  assert.equal(voice.view.state.selection.main.from, voice.text.indexOf('vowel_f1'));
  assert.equal(await go('let src = sa', 'parts.onsa'), 'saw');
  assert.equal(await go('* smoo', 'std/dsp.onsa'), 'smooth');
  const std = editorIn(at('std/dsp.onsa'));
  const text = std.text;
  assert.match(text, /pub flow smooth\(/);
  std.press('Enter');
  std.press('Backspace');
  assert.equal(std.text, text, 'it is only read');
  std.press('ArrowLeft', { altKey: true });
  assert.equal(inFront(), 'voice.voice');
  assert.equal(voice.view.state.selection.main.head, voice.text.indexOf('* smoo') + 6);
  voice.press('ArrowLeft', { altKey: true });
  assert.equal(voice.view.state.selection.main.head, voice.text.indexOf('let src = sa') + 12);

  // The page keeps no window of std.
  await page.app.save();
  assert.doesNotMatch(folder.files.get(LAYOUT)!, /onsa:|dsp/);
  assert.match(folder.files.get(LAYOUT)!, /parts\.onsa/);
  await folder.write('more.onsa', '');
  await page.app.refresh();
  assert.ok(at('std/dsp.onsa').isConnected);
  voice.go('pub ');
  voice.press('F12');
  await page.until(() => /定義の分かる名前がありません/.test(page.find('.notice').textContent!));
});

test('the keys show what a name is, and the next key takes it away', async () => {
  await open();
  const voice = editorIn(at('voice.voice'));
  const shown = () => page.root.querySelector('.cm-look');
  voice.go('* smoo');
  voice.press('i', { ctrlKey: true });
  await page.until(() => shown() !== null);
  assert.match(shown()!.querySelector('pre')!.textContent!, /^pub flow smooth\(\n  x: F32 at sample,\n  time: F32 at param,\n\) -> F32 at sample$/);
  assert.match(shown()!.querySelector('p')!.textContent!, /one-pole low-pass/);
  voice.press('Escape');
  assert.equal(shown(), null);
  voice.press('i', { ctrlKey: true });
  await page.until(() => shown() !== null);
  voice.press('ArrowRight');
  assert.equal(shown(), null);
});

test('vim: K, gd and Ctrl+T', async () => {
  await open();
  (page.find('.vim input') as HTMLInputElement).click();
  await page.until(() => page.root.querySelector('.cm-vim-panel') !== null);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const voice = editorIn(at('voice.voice'));
  voice.go('let src = sa');
  voice.press('K');
  await page.until(() => page.root.querySelector('.cm-look') !== null);
  voice.press('g');
  voice.press('d');
  await page.until(() => inFront() === 'parts.onsa');
  editorIn(at('parts.onsa')).press('t', { ctrlKey: true });
  await page.until(() => inFront() === 'voice.voice');
  assert.equal(voice.view.state.selection.main.head, voice.text.indexOf('let src = sa') + 12);
});
