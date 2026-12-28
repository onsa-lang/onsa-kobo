// The marks of the lines that copy large values, and what is said where a value is too large to be shown (KT-53).
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Copied, Tree } from '../src/compiler/protocol.ts';
import { MemoryFolder } from '../src/project/memory.ts';
import type { FlowWindow } from '../src/window/flow-window.ts';
import { Sight } from '../src/window/sight.ts';
import { copyMarks, sizeOf } from '../src/wiring/copies.ts';
import { insideOf } from '../src/wiring/probes.ts';
import { check, request, single } from './compiler.ts';
import { editorIn, openPage } from './page.ts';
import type { Page } from './page.ts';

const pages: Page[] = [];
after(() => Promise.all(pages.map((p) => p.audio.close())));

/** Reads the old tape after it wrote the new one, so one copy of it cannot be left out. */
const tape = (length: number) => `const N: U32 = ${length}

rt fn record(old: [F32; N], w: U32, x: F32) -> [F32; N] {
  var next = old
  next[w] = x
  next
}

rt fn read(from: [F32; N], w: U32) -> F32 { from[w % N] }

pub flow tape(x: F32 at sample) -> F32 at sample {
  let w: U32 = (prev~(^w) + 1) % N
  let old = prev~(^now)
  let now = record(old, w, x)
  now[w] + read(old, w + 1)
}
`;
const LINE = 'let old = prev~(^now)';
const USER = `use tape.{tape}

pub flow main(x: F32 at sample) -> F32 at sample {
  let echo = through~(x)
  echo * 0.5
}

flow through(x: F32 at sample) -> F32 at sample { tape~(x) }
`;

async function opened(files: Tree, flow: string): Promise<Page> {
  const page = await openPage();
  pages.push(page);
  await page.app.open(new MemoryFolder('t', { 'onsa.toml': single('')['onsa.toml']!, ...files }));
  page.app.openFlow({ path: flow, name: flow.split('.')[1]!, file: '', exported: true });
  return page;
}
const marks = (page: Page, within = '.window.front') => [...page.find(within).querySelectorAll('.cm-line')].flatMap((line) => [...line.querySelectorAll('.copies')].map((mark) => [wordsOf(line), mark.textContent, mark.classList.contains('heavy')]));
const wordsOf = (line: Element) => [...line.childNodes].filter((n) => !(n as HTMLElement).classList?.contains('cm-beside')).map((n) => n.textContent).join('').trim();
const rest = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms));

test('the line that copies a large value says so, before it sounds, and goes along with the text', async () => {
  const page = await opened({ 'tape.onsa': tape(48000) }, 'tape.tape');
  await page.until(() => marks(page).length > 0, 'the mark');
  assert.deepEqual(marks(page), [[LINE, '1 サンプルごとに 188 KiB 写す', true]]);
  assert.match(page.find('.copies').title, /1 サンプルごとに 188 KiB、1 秒に約 8\.6 GiB/);
  const editor = editorIn(page.find('.window.front'));
  editor.replace('  let w', '  // 位置\n  let w');
  assert.equal(marks(page).length, 1);
  // An error keeps it, and another size changes it.
  editor.replace('48000', '48000 +');
  await page.until(() => page.root.querySelector('.cm-error, .cm-error-line') !== null, 'the error');
  await rest();
  assert.equal(marks(page).length, 1);
  editor.replace('48000 +', '1000');
  await page.until(() => marks(page)[0]?.[1] === '1 サンプルごとに 3.9 KiB 写す', 'the new size');
  assert.deepEqual(marks(page), [[LINE, '1 サンプルごとに 3.9 KiB 写す', false]]);
  editor.replace(' + read(old, w + 1)', '');
  await page.until(() => marks(page).length === 0, 'nothing is copied any more');
  // The text is only what was typed.
  assert.ok(!editor.text.includes('写す'));
});

test('the mark is the same with the values of the lines and without them', async () => {
  const page = await opened({ 'tape.onsa': tape(48000) }, 'tape.tape');
  await page.until(() => marks(page).length > 0, 'the mark');
  const mark = page.find('.copies');
  await page.click('.window.front .play');
  await page.until(() => page.root.querySelector('.values') !== null, 'the values');
  assert.equal(page.find('.copies'), mark);
  const said = (words: string) => [...page.root.querySelectorAll('.cm-line')].find((l) => l.textContent!.trim().startsWith(words))!.querySelector('.untold')?.textContent;
  assert.equal(said('let old'), '大きいので、値は出しません');
  assert.equal(said('let now'), '大きいので、値は出しません');
  assert.equal(said('let w'), undefined);
  (page.find('.scopes input') as HTMLInputElement).click();
  await page.until(() => page.root.querySelector('.values') === null, 'no values');
  assert.equal(page.find('.copies'), mark);
  localStorage.clear();
});

test('what a part in another file copies is told where it is called, and a press goes there', async () => {
  const page = await opened({ 'main.onsa': USER, 'tape.onsa': tape(48000) }, 'main.main');
  await page.until(() => marks(page).length > 0, 'the mark');
  assert.deepEqual(marks(page), [['let echo = through~(x)', '部品の中で 1 サンプルごとに 188 KiB 写す', true]]);
  assert.match(page.find('.copies').title, /（tape\.onsa の 13 行目）/);
  await page.click('.copies');
  await page.until(() => page.find('.window.front').getAttribute('aria-label') === 'tape.onsa', 'the file');
  const { view } = editorIn(page.find('.window.front'));
  assert.equal(view.state.doc.lineAt(view.state.selection.main.head).text.trim(), LINE);
  await page.until(() => marks(page).length > 0, 'the mark there');
  assert.deepEqual(marks(page), [[LINE, '1 サンプルごとに 188 KiB 写す', true]]);
  // Nobody builds it any more.
  await page.click('.window[aria-label="main.main"] .close');
  await page.until(() => marks(page).length === 0, 'none');
});

test('a copy in std is told at the head of the flow, and its file can be opened', async () => {
  const page = await opened({ 'main.onsa': `rt fn rows(x: F32) -> [[F32; 512]; 4] {
  var t: [[F32; 512]; 4] = [[0.0; 512]; 4]
  let one: [F32; 512] = [x; 512]
  t.fill!(one)
  t
}

pub flow m(x: F32 at sample) -> F32 at sample {
  let a = rows(x)
  a[1][3] + a[2][5]
}
` }, 'main.m');
  await page.until(() => marks(page).length > 1, 'the marks');
  const head = marks(page).find(([line]) => String(line).startsWith('pub flow'))!;
  assert.match(String(head[1]), /^部品の中で 1 サンプルごとに 2 KiB 写す/);
  assert.match(page.find('button.copies').title, /（std\/core\/seq\.onsa の \d+ 行目）/);
  await page.click('button.copies');
  await page.until(() => page.find('.window.front').getAttribute('aria-label')?.includes('seq') === true, 'the file of std');
  await page.until(() => marks(page).length > 0, 'the mark there');
  assert.match(String(marks(page)[0]![0]), /self\[i\] = v/);
});

const FLOWS = single('pub flow a(x: F32 at sample) -> F32 at sample {\n  let y = x\n  y\n}\n\npub flow b(x: F32 at sample) -> F32 at sample { x }\n');
const copy = (line: number, bytes: number, stage?: string, end = line, file = 'main.onsa'): Copied => ({ span: { file, line, col: 3, end_line: end, end_col: 5 }, bytes, ...(stage && { stage }) });
const marked = (...copies: Copied[]) => copyMarks('main.onsa', check(FLOWS).shapes, [{ flow: 'main.a', copies }]);

test('how often, in words; without a stage it is not what is computed once', () => {
  const label = (stage?: string) => marked(copy(2, 4096, stage))[0]!.label;
  assert.deepEqual([undefined, 'param', 'event', 'sample', 'sample / 64', 'sample * 4', 'some day'].map(label), [
    'まとまりごとに 4 KiB 写す', 'まとまりごとに 4 KiB 写す', 'イベントごとに 4 KiB 写す', '1 サンプルごとに 4 KiB 写す',
    '64 サンプルごとに 4 KiB 写す', '1 サンプルに 4 回 4 KiB 写す', 'some day で 4 KiB 写す',
  ]);
  const heavy = (bytes: number, stage?: string) => marked(copy(2, bytes, stage))[0]!.heavy;
  assert.deepEqual([heavy(48000, 'sample'), heavy(40000, 'sample'), heavy(48000, 'sample / 64'), heavy(16000, 'sample * 4'), heavy(1e6, 'param'), heavy(1e7), heavy(1e9, 'event')], [true, false, false, true, false, true, false]);
  assert.deepEqual([500, 2052, 192004, 1572864].map(sizeOf), ['500 バイト', '2 KiB', '188 KiB', '1.5 MiB']);
});

test('one mark for a line: the heaviest first, and the same copy of two windows once', () => {
  const copies = [copy(2, 4096, 'param'), copy(2, 2048, 'sample'), copy(2, 2048, 'sample')];
  const { shapes } = check(FLOWS);
  const [mark, ...more] = copyMarks('main.onsa', shapes, [{ flow: 'main.a', copies }, { flow: 'main.b', copies }]);
  assert.equal(more.length, 0);
  assert.equal(mark!.label, '1 サンプルごとに 2 KiB 写す、ほか 1');
  assert.equal(mark!.title.match(/・/g)!.length, 2);
  assert.equal(mark!.there, undefined);
});

test('a part in a branch is told where the branch calls it', () => {
  const files = single('use tape.{tape}\n\npub flow m(k: Bool at param, x: F32 at sample) -> F32 at sample {\n  if k {\n    tape~(x)\n  } else {\n    x\n  }\n}\n');
  const all: Tree = { ...files, 'tape.onsa': tape(48000) };
  const { copies } = request({ cmd: 'audition', files: all, flow: 'main.m' });
  const lines = copyMarks('main.onsa', check(all).shapes, [{ flow: 'main.m', copies: copies! }]);
  assert.deepEqual(lines.map((m) => [m.line, m.label]), [[5, '部品の中で 1 サンプルごとに 188 KiB 写す']]);
});

test('what has the place of a whole flow is at its name', () => {
  const whole: Copied = { span: { file: 'main.onsa', line: 1, col: 1, end_line: 4, end_col: 2 }, bytes: 2048, stage: 'sample' };
  const [mark] = marked(whole);
  assert.equal(mark!.line, 1);
  assert.match(mark!.title, /（a の中のどこか）/);
  // From the compiler: a delay of arrays.
  const files = single('/// 二行ずらす\n@export\npub flow d(\n  x: F32 at sample,\n) -> F32 at sample {\n  let a: [F32; 512] = [x; 512]\n  let b = delay~(a, 8)\n  b[3] + b[200]\n}\n');
  const { copies } = request({ cmd: 'audition', files, flow: 'main.d' });
  const lines = copyMarks('main.onsa', check(files).shapes, [{ flow: 'main.d', copies: copies! }]);
  assert.deepEqual(lines.map((m) => m.line), [3, 7]);
});

test('a reason that is not known says nothing, and breaks nothing', () => {
  const files = { ...single(''), 'tape.onsa': tape(48000) };
  const { shapes, diagnostics } = check(files);
  assert.deepEqual(diagnostics, []);
  const { probes } = request({ cmd: 'audition', files, flow: 'tape.tape', probes: true });
  const rowsWith = (reason: string) => {
    const table = probes!.map((body) => ({ ...body, signals: body.signals.map((s) => (s.reason === 'large' ? { ...s, reason } : s)) }));
    const model = { flow: 'tape.tape', inside: insideOf(table, shapes), glimpses: new Map() } as unknown as FlowWindow;
    return new Sight('tape.onsa', { model }).see({ shapes, files }, [model]).rows.map((r) => [r.line, r.shown.length, r.large]);
  };
  assert.deepEqual(rowsWith('large'), [[11, 1, []], [12, 1, []], [13, 0, ['old']], [14, 0, ['now']]]);
  assert.deepEqual(rowsWith('another'), [[11, 1, []], [12, 1, []]]);
});
