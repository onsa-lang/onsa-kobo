// From window to window by the keys: Ctrl+W, and :q of vim (KT-34).
import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, test } from 'node:test';
import { MemoryFolder } from '../src/project/memory.ts';
import type { Spot, Step } from '../src/window/steps.ts';
import { heirOf, windowAt } from '../src/window/steps.ts';
import { example } from './compiler.ts';
import type { Page } from './page.ts';
import { editorIn, openPage } from './page.ts';

const spot = (id: string, x: number, y: number, width: number, height: number): Spot => ({ id, x, y, width, height });

test('a step goes to the window on that side, and in a grid never around a corner', () => {
  // a is as high as all, and narrow; b and c stand one below the other; d, e, f too.
  const grid = [spot('a', 0, 0, 100, 700), spot('b', 100, 0, 500, 300), spot('c', 100, 300, 500, 400), spot('d', 600, 0, 200, 200), spot('e', 600, 200, 200, 100.2), spot('f', 600, 300.2, 200, 399.8)];
  const go = (steps: string, from: string, spots = grid) => {
    const names: Record<string, Exclude<Step, 'close'>> = { h: 'left', j: 'down', k: 'up', l: 'right', w: 'next', W: 'before' };
    return [...steps].map((s) => windowAt(spots, from, names[s]!) ?? '-').join('');
  };
  assert.equal(go('hjklwW', 'a'), '---bbf');
  assert.equal(go('hjklwW', 'b'), 'ac-dca');
  assert.equal(go('hjklwW', 'c'), 'a-bfdb');
  assert.equal(go('hjklwW', 'e'), 'bfd-fd');
  assert.equal(go('hjklwW', 'f'), 'c-e-ae');
  // Of two that are as near, the one that was in front last.
  assert.equal(go('l', 'a', [grid[0]!, grid[2]!, grid[1]!]), 'c');
  assert.equal(go('hjklwW', 'a', [grid[0]!]), '------');
  // The room of the one that goes is for the one above or below.
  assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map((id) => heirOf(grid, id)), ['b', 'c', 'b', 'e', 'd']);
  assert.equal(heirOf([grid[0]!], 'a'), undefined);

  // Free ones: with gaps, one on another, and askew.
  const free = [spot('a', 0, 0, 300, 300), spot('b', 340, 20, 300, 300), spot('c', 1000, 0, 300, 300), spot('d', 200, 50, 300, 300), spot('e', 350, 700, 300, 300)];
  assert.equal(go('hjkl', 'a', free), '-e-d');
  assert.equal(go('hjkl', 'd', free), 'ae-b');
  assert.equal(go('hjkl', 'b', free), 'de-c');
  assert.equal(go('hjkl', 'c', free), 'be--');
  assert.equal(go('hk', 'e', free), '-d');
});

let page: Page;
const pages: Page[] = [];
const first = (e: KeyboardEvent) => page.app.keyFirst(e);
const later = (e: KeyboardEvent) => page.app.key(e);
beforeEach(async () => {
  page = await openPage();
  pages.push(page);
  document.addEventListener('keydown', first, { capture: true });
  document.addEventListener('keydown', later);
});
afterEach(() => {
  document.removeEventListener('keydown', first, { capture: true });
  document.removeEventListener('keydown', later);
});
after(() => Promise.all(pages.map((p) => p.audio.close())));

const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
const labels = () => [...page.root.querySelectorAll('.window')].map((w) => w.getAttribute('aria-label')).sort();
const at = (label: string) => page.find(`.window[aria-label="${label}"]`);
const front = () => page.find('.window.front').getAttribute('aria-label');
/** The window in front has the keys, and this is the element with them. */
const holder = () => {
  const { activeElement } = document;
  assert.ok(at(front()!).contains(activeElement), `the keys are in ${front()}, not in ${activeElement?.className}`);
  return activeElement as HTMLElement;
};
/** To where the keys go now. */
const press = async (keys: string) => {
  for (const [, ctrl, key] of keys.matchAll(/(\^?)(\w{2,}|[^ ])/g)) {
    const e = new KeyboardEvent('keydown', { key: key!, code: `Key${key!.toUpperCase()}`, ctrlKey: ctrl === '^', bubbles: true, cancelable: true });
    (document.activeElement ?? document.body).dispatchEvent(e);
    await settled();
  }
};
const vim = async () => {
  (page.find('.vim input') as HTMLInputElement).click();
  await page.until(() => [...page.root.querySelectorAll('.window')].every((w) => w.querySelector('.cm-vim-panel')));
  await settled();
};
const command = async (words: string) => {
  await press(':');
  await page.until(() => page.root.querySelector('.cm-vim-panel input') !== null);
  const field = page.find('.cm-vim-panel input') as HTMLInputElement;
  field.value = words;
  field.dispatchEvent(Object.defineProperty(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }), 'keyCode', { value: 13 }));
  await settled();
};
/** voice at the left, saw and echo one below the other at the right. */
async function open() {
  const folder = new MemoryFolder('p', example('first'));
  await folder.write('onsa-kobo.json', JSON.stringify({
    version: 1,
    windows: ['parts.saw', 'echo.echo', 'voice.voice'].map((flow) => ({ flow, x: 0, y: 0, width: 400, height: 400 })),
    grid: [{ width: 0.5, cells: [{ flow: 'voice.voice', height: 1 }] }, { width: 0.5, cells: [{ flow: 'parts.saw', height: 0.5 }, { flow: 'echo.echo', height: 0.5 }] }],
  }));
  await page.app.open(folder);
  await page.until(() => labels().length === 3);
  return folder;
}

test('vim: Ctrl+W and a key go to another window, also with Ctrl held on', async () => {
  await open();
  await vim();
  editorIn(at('voice.voice')).view.focus();
  await press('^w l');
  assert.equal(front(), 'echo.echo');
  assert.ok(holder().closest('.cm-editor'));
  await press('^w ^k');
  assert.equal(front(), 'parts.saw');
  await press('^w k');
  assert.equal(front(), 'parts.saw', 'there is none');
  await press('^w ArrowLeft');
  assert.equal(front(), 'voice.voice');
  const { text } = editorIn(at('voice.voice'));
  for (const to of ['parts.saw', 'echo.echo', 'voice.voice']) {
    await press('^w ^w');
    assert.equal(front(), to);
  }
  await press('^w x');
  await press('v ^w l');
  assert.equal(front(), 'echo.echo');
  assert.equal(editorIn(at('voice.voice')).text, text, 'the keys are not of the text');
});

test('vim: Ctrl+W takes back a word in the insert mode', async () => {
  await open();
  await vim();
  const editor = editorIn(at('voice.voice'));
  editor.view.focus();
  editor.go('pub ');
  await press('i ^w');
  assert.equal(front(), 'voice.voice');
  assert.equal(page.root.querySelector('.waiting'), null);
  assert.doesNotMatch(editor.text, /pub flow voice/);
});

test('Ctrl+W comes back from the diagram and the GUI, and a field keeps it', async () => {
  await open();
  for (const [label, tab] of [['parts.saw', '図'], ['echo.echo', 'GUI']] as const) {
    at(label).querySelectorAll<HTMLElement>('[role=tab]').forEach((t) => { if (t.textContent === tab) t.click(); });
  }
  await vim();
  editorIn(at('voice.voice')).view.focus();
  await press('^w l');
  assert.equal(front(), 'echo.echo');
  assert.equal(holder(), at('echo.echo'));
  await press('^w');
  assert.ok(at('echo.echo').classList.contains('waiting'));
  await press('Shift k');
  assert.equal(front(), 'parts.saw');
  assert.ok(holder().matches('.diagram'));
  await press('^w');
  assert.equal(document.activeElement, at('parts.saw'));
  await press('Escape');
  assert.ok(holder().matches('.diagram'), 'any other key ends it');
  await press('^w h');
  assert.equal(front(), 'voice.voice');
  assert.ok(holder().closest('.cm-editor'));

  const field = document.createElement('input');
  at('echo.echo').querySelector('.gui-face')!.append(field);
  field.focus();
  await press('^w');
  assert.equal(document.activeElement, field);
  assert.equal(page.root.querySelector('.waiting'), null);
});

test('Ctrl+W without the keys of vim: the next key is not of the text', async () => {
  await open();
  const editor = editorIn(at('voice.voice'));
  editor.view.focus();
  const { text } = editor;
  await press('^w');
  assert.equal(editor.view.hasFocus, false);
  await press('z');
  assert.ok(editor.view.hasFocus);
  await press('^w');
  editorIn(at('parts.saw')).view.focus();
  assert.equal(page.root.querySelector('.waiting'), null, 'a hand went elsewhere');
  await press('^w j');
  assert.equal(front(), 'echo.echo');
  await press('^w q');
  assert.deepEqual(labels(), ['parts.saw', 'voice.voice']);
  assert.equal(front(), 'parts.saw');
  assert.ok(holder().closest('.cm-editor'));
  assert.equal(editor.text, text);
});

test('vim: :q closes the window as its button does, and nothing is lost', async () => {
  const folder = await open();
  await vim();
  const saw = editorIn(at('parts.saw'));
  saw.view.focus();
  saw.replace('素朴な', '素直な');
  await command('q');
  assert.deepEqual(labels(), ['echo.echo', 'voice.voice']);
  assert.equal(front(), 'echo.echo');
  assert.ok(holder().closest('.cm-editor'));
  assert.ok(page.app.unsaved);
  await page.click('.sidebar button', 'saw');
  assert.match(editorIn(at('parts.saw')).text, /素直な/);
  await page.until(() => at('parts.saw').querySelector('.cm-vim-panel') !== null);
  await settled();
  editorIn(at('parts.saw')).view.focus();
  await command('wq');
  await page.until(() => labels().length === 2);
  assert.match(folder.files.get('parts.onsa')!, /素直な/);
  await command('q!');
  await command('close');
  assert.deepEqual(labels(), []);
});

test('vim: :q in a box of a diagram closes the box', async () => {
  await open();
  const voice = at('voice.voice');
  await page.click('.window[aria-label="voice.voice"] [role=tab]', '図');
  voice.querySelector<HTMLElement>('.box .head button')!.click();
  await settled();
  const code = [...voice.querySelectorAll<HTMLElement>('.faces [role=tab]')].find((t) => t.textContent === 'コード')!;
  code.click();
  await vim();
  await page.until(() => voice.querySelector('.box .cm-vim-panel') !== null);
  await settled();
  editorIn(voice.querySelector('.faces')!).view.focus();
  await command('q');
  assert.equal(voice.querySelector('.faces'), null);
  assert.deepEqual(labels(), ['echo.echo', 'parts.saw', 'voice.voice']);
  assert.ok(holder().matches('.diagram'));
});
