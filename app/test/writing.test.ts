// What helps to write: the ways to mend an error, the list of words, the keys of vim. On the whole page.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import type { Tree } from '../src/compiler/protocol.ts';
import { applyFix } from '../src/project/fixes.ts';
import { MemoryFolder } from '../src/project/memory.ts';
import { Project } from '../src/project/project.ts';
import { single } from './compiler.ts';
import type { Page } from './page.ts';
import { editorIn, openPage } from './page.ts';

let page: Page;
const pages: Page[] = [];
beforeEach(async () => {
  page = await openPage();
  pages.push(page);
});
after(() => Promise.all(pages.map((p) => p.audio.close())));

const FLOW = 'use std.dsp.smooth\n\npub flow f(x: F32 at sample) -> F32 at sample {\n  let y = x * 0.5\n  y\n}\n';

async function openText(text: string | Tree) {
  page.picks.push(new MemoryFolder('p', typeof text === 'string' ? single(text) : text));
  await page.click('button', 'フォルダを開く');
  await page.until(() => page.root.querySelector('.cm-editor') !== null, 'an editor');
  return editorIn(page.find('.window'));
}
const fixes = () => [...page.root.querySelectorAll('.errors .fix')].map((b) => b.textContent);
const key = (key: string, code: string, target: Element) => page.app.key(Object.defineProperty(new KeyboardEvent('keydown', { key, code, metaKey: true }), 'target', { value: target }));

test('all edits of a fix go together, and only onto the text that was checked', async () => {
  const files = { ...single('use other.Bad_name\n\nfn g() -> I32 {\n  Bad_name()\n}\n'), 'other.onsa': '/// 😀\nfn Bad_name() -> I32 { /* 音 */ 1 }\n' };
  const project = await Project.open(new MemoryFolder('p', files));
  const at = (path: string, words: string) => {
    const lines = files[path as 'other.onsa']!.split('\n');
    const line = lines.findIndex((l) => l.includes(words));
    const col = [...lines[line]!.slice(0, lines[line]!.indexOf(words))].length + 1;
    return { file: path, line: line + 1, col, end_line: line + 1, end_col: col + words.length };
  };
  const start = { ...at('other.onsa', 'fn'), end_col: 1 };
  const fix = { title: 't', edits: [
    { span: start, replace: 'pub ' }, { span: start, replace: 'rt ' },
    { span: at('other.onsa', 'Bad_name'), replace: 'good' }, { span: at('main.onsa', 'Bad_name()'), replace: 'good()' },
  ] };
  const mended = applyFix(project, files, fix)!;
  assert.deepEqual([...mended.keys()], ['other.onsa', 'main.onsa']);
  assert.equal(project.file('other.onsa')!.text, '/// 😀\npub rt fn good() -> I32 { /* 音 */ 1 }\n');
  assert.match(project.file('main.onsa')!.text, /  good\(\)/);
  assert.equal(applyFix(project, files, fix), undefined, 'the text is another now');
  assert.match(project.file('other.onsa')!.text, /pub rt fn good/);
});

test('a press mends the error, and one undo takes it back', async () => {
  const editor = await openText(FLOW);
  editor.replace('x * 0.5', 'smooth(x, 0.1)');
  await page.app.save();
  assert.deepEqual(fixes(), ['直す: add `~`']);
  await page.click('.errors .fix');
  assert.match(editor.text, /let y = smooth~\(x, 0\.1\)/);
  await page.app.save();
  assert.equal(page.find('.errors h2').textContent, '誤りはありません');
  const { undo } = await import('@codemirror/commands');
  undo(editor.view);
  assert.match(editor.text, /let y = smooth\(x, 0\.1\)/);
});

test('⌘. mends at the cursor: the only fix at once, of several one from a list', async () => {
  const editor = await openText('fn f(xs: Buf[I32]) -> I32 {\n  let mut y = 1\n  xs[0, 1]\n}\n');
  await page.app.save();
  editor.go('let mu');
  key('.', 'Period', editor.view.contentDOM);
  assert.match(editor.text, /^ {2}var y = 1$/m);
  await page.app.save();
  assert.equal(fixes().length, 2);
  editor.go('xs[0');
  key('.', 'Period', editor.view.contentDOM);
  assert.deepEqual(editor.choices, ['write the type arguments as `::[…]`', 'index with each element in brackets of its own']);
  editor.press('ArrowDown');
  assert.equal(page.find('.cm-choices [aria-selected=true]').textContent!.includes('index with'), true);
  editor.press('Enter');
  assert.match(editor.text, /^ {2}xs\[0\]\[1\]$/m);
  assert.deepEqual(editor.choices, []);
  editor.go('fn f');
  key('.', 'Period', editor.view.contentDOM);
  assert.match(page.find('.notice').textContent!, /修正候補がありません/);
});

test('a fix that came too late changes nothing and checks again', async () => {
  const editor = await openText('fn f() -> I32 {\n  let mut y = 1\n  y\n}\n');
  await page.app.save();
  editor.replace('fn f', '// 音\nfn f');
  const text = editor.text;
  await page.click('.errors .fix');
  assert.equal(editor.text, text);
  await page.until(() => /もう一度/.test(page.find('.notice').textContent!));
  await page.click('.errors .fix');
  assert.match(editor.text, /^ {2}var y = 1$/m);
});

test('a fix over several files can be taken back as a whole', async () => {
  const files = { ...single('use other.Bad\n\npub fn g() -> I32 {\n  Bad()\n}\n'), 'other.onsa': 'pub fn Bad() -> I32 {\n  1\n}\n' };
  await openText(files);
  await page.app.save();
  await page.click('.errors .fix', 'rename');
  assert.match(page.find('.notice').textContent!, /2 個のファイルを直しました/);
  await page.app.save();
  assert.equal(page.find('.errors h2').textContent, '誤りはありません');
  await page.click('.notice button', '全て元に戻す');
  assert.equal(page.find('.notice').textContent, '');
  await page.app.save();
  assert.equal(fixes().length, 1);
});

test('the list opens while typing, and Enter or Tab takes the word', async () => {
  const editor = await openText(FLOW);
  editor.go('x * 0.5');
  editor.type(' + smo');
  assert.deepEqual(editor.choices, ['smooth', 'smooth_now']);
  assert.equal(editor.press('Tab').defaultPrevented, true);
  assert.match(editor.text, /x \* 0\.5 \+ smooth~$/m);
  assert.deepEqual(editor.choices, []);
  editor.type('(x, 0.1) + db_t');
  assert.match(page.find('.cm-choices .detail').textContent!, /^use std\.dsp\.db_to_amp$/);
  editor.press('Enter');
  editor.type('(0.0)');
  assert.match(editor.text, /^use std\.dsp\.\{db_to_amp, smooth\}\n/);
  assert.match(editor.text, /\+ smooth~\(x, 0\.1\) \+ db_to_amp\(0\.0\)$/m);
  await page.app.save();
  assert.equal(page.find('.errors h2').textContent, '誤りはありません');
});

test('the list goes away: Escape, a move, a paste, a word that is whole', async () => {
  const editor = await openText(FLOW);
  editor.go('x * 0.5');
  editor.type(' + s');
  assert.ok(editor.choices.length > 1);
  editor.press('Escape');
  assert.deepEqual(editor.choices, []);
  editor.type('m');
  assert.deepEqual(editor.choices, ['smooth', 'smooth_now']);
  editor.go('let y');
  assert.deepEqual(editor.choices, []);
  editor.replace('0.5 + sm', '0.5 + smo');
  editor.view.dispatch({ changes: { from: 0, insert: 'use std.' }, selection: { anchor: 8 }, userEvent: 'input.paste' });
  assert.deepEqual(editor.choices, []);
  editor.press(' ', { ctrlKey: true, code: 'Space' });
  assert.ok(page.find('.cm-choices', 'dsp'), 'a key brings it');
  editor.press('Escape');
  editor.go('  y');
  editor.type('\n  y');
  assert.deepEqual(editor.choices, []);
});

test('Ctrl+P and Ctrl+N open the list and go through it', async () => {
  const editor = await openText(FLOW);
  const control = (key: string, more = {}) => editor.press(key, { ctrlKey: true, ...more });
  const now = () => [...page.root.querySelectorAll('.cm-choices li')].findIndex((o) => o.getAttribute('aria-selected') === 'true');
  editor.go('let y = ');
  const { head } = editor.view.state.selection.main;
  for (const key of ['p', 'n']) {
    assert.equal(control(key).defaultPrevented, true);
    assert.ok(editor.choices.length > 10);
    assert.equal(now(), 0, 'the first is chosen');
    editor.press('Escape');
  }
  control('p');
  control('n');
  assert.equal(now(), 1);
  control('p');
  control('p');
  assert.equal(now(), editor.choices.length - 1, 'round the end');
  control('n');
  assert.equal(now(), 0);
  editor.press('Escape');
  assert.equal(editor.view.state.selection.main.head, head, 'the cursor stays');
  assert.equal(editor.press('p', { metaKey: true }).defaultPrevented, false, 'the page can be printed');
  assert.deepEqual(editor.choices, []);
});

test('an attribute puts the cursor in its brackets and goes on', async () => {
  const editor = await openText(FLOW);
  editor.go('at sample');
  editor.type(', @pa');
  editor.press('Enter');
  assert.match(editor.text, /at sample, @param\(\)\) ->/);
  assert.deepEqual(editor.choices.slice(0, 3), ['min', 'max', 'default']);
  editor.press('Enter');
  editor.type('0.0, un');
  editor.press('Enter');
  editor.type('Hz');
  assert.match(editor.text, /@param\(min: 0\.0, unit: "Hz"\)\)/);
});

const vimOn = async (on = true) => {
  const box = page.find('.vim input') as HTMLInputElement;
  box.checked = on;
  box.dispatchEvent(new Event('change'));
  await page.until(() => (page.root.querySelector('.cm-vim-panel') !== null) === on, 'the keys of vim');
  await settled();
};
/** The mode changes the page in the next step. */
const settled = () => new Promise((resolve) => setTimeout(resolve));

test('the keys of vim: off at first, kept, and for every editor', async () => {
  const editor = await openText({ ...single(FLOW), 'other.onsa': 'fn a() -> I32 {\n  1\n}\n' });
  assert.equal(page.root.querySelector('.cm-vim-panel'), null);
  editor.go('use std');
  editor.type('x');
  assert.match(editor.text, /^use stdx/);
  await vimOn();
  assert.equal(localStorage.getItem('onsa-kobo.vim'), '1');
  editor.type('0x');
  assert.match(editor.text, /^se stdx/);
  await page.click('.sidebar button', 'other.onsa');
  await page.until(() => page.root.querySelector('.part .cm-vim-panel') !== null, 'vim in the next editor');
  await settled();
  editorIn(page.find('.part')).type('dd');
  assert.match(editorIn(page.find('.part')).text, /^ {2}1/);
  await page.click('.part .close');
  await vimOn(false);
  editor.type('x');
  assert.match(editor.text, /^xse stdx/);
});

test('vim: what was typed from i to Esc is one step for u, and so is each command', async () => {
  const editor = await openText(FLOW);
  await vimOn();
  const start = editor.text;
  editor.go('  y');
  editor.type('A');
  await settled();
  editor.type(' + 1');
  await new Promise((resolve) => setTimeout(resolve, 600));
  editor.type('.0');
  editor.press('Enter');
  editor.type('zz');
  editor.press('Escape');
  await settled();
  const typed = editor.text;
  assert.match(typed, /y \+ 1\.0\n {2}zz$/m);
  editor.type('xx');
  assert.notEqual(editor.text, typed);
  editor.type('u');
  editor.type('u');
  assert.equal(editor.text, typed);
  editor.type('u');
  assert.equal(editor.text, start);

  editor.go('  y');
  editor.type('o');
  await settled();
  editor.type('abc');
  editor.press('Escape');
  await settled();
  assert.match(editor.text, /^ {2}y\n {2}abc$/m);
  editor.type('u');
  assert.equal(editor.text, start, 'the new line goes with its text');
  editor.go('-> F32 at sample {');
  editor.type('o');
  await settled();
  editor.type('z');
  assert.match(editor.text, /sample \{\n {2}z\n {2}let/, 'one step in');
});

test('vim: the page takes no text outside the insert mode', async () => {
  const editor = await openText(FLOW);
  await vimOn();
  const editable = () => editor.view.contentDOM.getAttribute('contenteditable');
  assert.equal(editable(), 'false');
  editor.type('i');
  await settled();
  assert.equal(editable(), 'true');
  editor.press('Escape');
  await settled();
  assert.equal(editable(), 'false');
  editor.press('v');
  await settled();
  assert.equal(editable(), 'false');
  await vimOn(false);
  assert.equal(editable(), 'true');
});

test('vim: the list of words, the fixes, the undo and the keys of the page', async () => {
  const editor = await openText(FLOW);
  await vimOn();
  editor.go('x * 0.');
  editor.type('a');
  await settled();
  editor.type(' + smo');
  assert.deepEqual(editor.choices, ['smooth', 'smooth_now']);
  editor.press('n', { ctrlKey: true });
  editor.press('Enter');
  editor.type('(x, 0.1) + sm');
  editor.press('Escape');
  await settled();
  assert.deepEqual(editor.choices, []);
  assert.equal(page.find('.cm-vim-panel').textContent!.includes('NORMAL'), true, 'Escape ends the list and the typing');
  assert.match(editor.text, /x \* 0\.5 \+ smooth_now~\(x, 0\.1\) \+ sm$/m);
  editor.type('x');
  assert.deepEqual(editor.choices, [], 'no list for a command');
  editor.type('u');
  editor.type('u');
  assert.equal(editor.text, FLOW, 'all that was typed, with the word from the list');

  editor.replace('x * 0.5', 'smooth(x, 0.1)');
  await page.app.save();
  await page.click('.errors .fix');
  assert.match(editor.text, /smooth~\(x/);
  editor.type('u');
  assert.match(editor.text, /smooth\(x/);

  for (const init of [{ key: 'Enter', metaKey: true }, { key: 's', code: 'KeyS', metaKey: true }, { key: 's', code: 'KeyS', ctrlKey: true }, { key: '.', code: 'Period', metaKey: true }]) {
    assert.equal(editor.press(init.key, init).defaultPrevented, false, JSON.stringify(init));
  }
});

test('vim: Ctrl+P and Ctrl+N open the list only in the insert mode', async () => {
  const editor = await openText(FLOW);
  await vimOn();
  editor.go('let y');
  const line = () => editor.view.state.doc.lineAt(editor.view.state.selection.main.head).number;
  const at = line();
  editor.press('n', { ctrlKey: true });
  // How far is not told here: a page without a layout has no lines of a height.
  assert.ok(line() > at, 'the key is of vim');
  editor.press('p', { ctrlKey: true });
  assert.deepEqual(editor.choices, []);
  for (const key of ['p', 'n']) {
    editor.go('x * 0.5');
    editor.type('a');
    await settled();
    editor.type(' + ');
    editor.press(key, { ctrlKey: true });
    assert.ok(editor.choices.length > 10, key);
    editor.press('Escape');
    await settled();
    assert.deepEqual(editor.choices, []);
  }
});

test('vim: :w saves, and / finds', async () => {
  const folder = new MemoryFolder('p', single(FLOW));
  page.picks.push(folder);
  await page.click('button', 'フォルダを開く');
  await page.until(() => page.root.querySelector('.cm-editor') !== null, 'an editor');
  const editor = editorIn(page.find('.window'));
  await vimOn();
  const command = async (words: string) => {
    editor.type(words[0]!);
    const field = await page.until(() => page.root.querySelector('.cm-vim-panel input') !== null).then(() => page.find('.cm-vim-panel input') as HTMLInputElement);
    field.value = words.slice(1);
    field.dispatchEvent(Object.defineProperty(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }), 'keyCode', { value: 13 }));
    await settled();
  };
  await command('/sample');
  editor.type('x');
  assert.match(folder.files.get('main.onsa')!, /x: F32 at sample/);
  await command(':w');
  await page.until(() => /x: F32 at ample/.test(folder.files.get('main.onsa')!), 'the file is written');
});
