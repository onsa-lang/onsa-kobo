// The tables of the code as a grid (KT-39): what is read from the text, and that a hand changes only the letters of its cell.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { MemoryFolder } from '../src/project/memory.ts';
import { cellText, isSwitch, tablesIn, tablesOf, withCells } from '../src/wiring/tables.ts';
import { check, example } from './compiler.ts';
import type { Page } from './page.ts';
import { openPage } from './page.ts';

const pages: Page[] = [];
after(() => Promise.all(pages.map((p) => p.audio.close())));

test('the lists of numbers are read, however they are written, and only the letters of a cell are changed', () => {
  const text = `// const NO: [U8; 2] = [1, 2]
const A: [U8; 4] = [
  1, // the first
  0, 1,
  0,
]
pub const F: [F32; 3] = [0.5, -1.25, HALF]
const ON: [Bool; 2] = [true, false]
const TWO: [[U8; 2]; 2] = [[60, 0], [64, 7]]
const Z: [U8; 8] = [0; 8]
const ZZ: [[I16; 3]; 2] = [[0; 3], [1, 2, 3]]
const ONE: U8 = 4
const S: [Step; 2] = [Step { key: 1 }, REST]
`;
  const all = tablesIn('t.onsa', text);
  assert.deepEqual(all.map((t) => [t.name, t.ty, t.rows.map((r) => r.map((c) => c.value ?? c.text)), isSwitch(t)]), [
    ['A', 'U8', [[1, 0, 1, 0]], true],
    ['F', 'F32', [[0.5, -1.25, 'HALF']], false],
    ['ON', 'Bool', [[1, 0]], true],
    ['TWO', 'U8', [[60, 0], [64, 7]], false],
    ['Z', 'U8', [[0, 0, 0, 0, 0, 0, 0, 0]], true],
    ['ZZ', 'I16', [[0, 0, 0], [1, 2, 3]], false],
  ]);
  const change = (name: string, row: number, column: number, value: number) => {
    const table = all.find((t) => t.name === name)!;
    const next = withCells(text, table, (r, k) => (r === row && k === column ? value : undefined));
    const [was, is] = [text.split('\n'), next.split('\n')];
    assert.equal(is.length, was.length);
    return is.filter((l, i) => l !== was[i]).join('|');
  };
  assert.equal(change('A', 0, 1, 1), '  1, 1,');
  assert.equal(change('F', 0, 0, 0.7), 'pub const F: [F32; 3] = [0.70, -1.25, HALF]');
  assert.equal(change('F', 0, 2, 0.7), '');
  assert.equal(change('ON', 0, 1, 1), 'const ON: [Bool; 2] = [true, true]');
  assert.equal(change('TWO', 1, 0, 300), 'const TWO: [[U8; 2]; 2] = [[60, 0], [255, 7]]');
  assert.equal(change('Z', 0, 2, 1), 'const Z: [U8; 8] = [0, 0, 1, 0, 0, 0, 0, 0]');
  assert.equal(change('ZZ', 0, 0, -5), 'const ZZ: [[I16; 3]; 2] = [[-5, 0, 0], [1, 2, 3]]');
  assert.equal(cellText(all[1]!, 2), '2.00');
});

test('a flow has the tables that it and those in it read, also through functions and other files', () => {
  const files = example('song');
  const { shapes } = check(files);
  const names = (flow: string, of = files, by = shapes) => tablesOf(flow, by, of).map((s) => `${s.flow}: ${s.tables.map((t) => t.name).join(' ')}`);
  assert.deepEqual(names('song.song'), ['seq.drum_table: KICK SNARE HAT', 'seq.bass_line: ROOTS']);
  assert.deepEqual(names('seq.bass_line'), ['seq.bass_line: ROOTS']);
  assert.deepEqual(names('mix.strip'), []);
  const far = {
    ...files,
    'data.onsa': 'pub const LOW: [U8; 2] = [1, 2]\npub const HIGH: [U8; 2] = [3, 4]\n',
    'a.onsa': 'use data.LOW\n\nfn pick(i: U32) -> U8 {\n  LOW[i % 2]\n}\n\npub flow one(x: F32 at sample) -> F32 at sample {\n  x * (pick(1) as F32)\n}\n',
  };
  const { shapes: more, diagnostics } = check(far);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(names('a.one', far, more), ['a.one: LOW']);
});

test('a hand turns cells on and off and numbers up and down in the face, it is heard, and each is one step back', async () => {
  const page = await openPage();
  pages.push(page);
  await page.app.open(new MemoryFolder('p', example('song')));
  await page.click('.window.front [role=tab]', '並び');
  await page.until(() => page.root.querySelector('.lane.of-table') !== null);
  page.find('.lane .name', 'drum_table').click();
  const seq = () => page.app.source('seq.onsa')!;
  const before = seq();
  const cell = (line: number, column: number) => page.find(`.tables .cell[data-line="${line}"][data-column="${column}"]`);
  assert.equal(page.root.querySelectorAll('.tables .cell').length, 48);
  assert.equal(page.find('.sheet').hidden, true);
  const hand = (on: Element, y = 0) => {
    const e = (type: string, clientY: number) => on.dispatchEvent(new PointerEvent(type, { clientX: 0, clientY, pointerId: 1, button: 0, bubbles: true, cancelable: true }));
    e('pointerdown', 0);
    if (y) e('pointermove', y);
    e('pointerup', y);
  };
  await page.click('.window.front .play');
  await page.until(() => page.root.querySelector('.play.on') !== null);
  hand(cell(1, 1));
  assert.match(seq(), /const SNARE: \[U8; 16\] = \[0, 1, 0, 0, 1,/);
  assert.equal(cell(1, 1).getAttribute('aria-checked'), 'true');
  await page.until(() => page.audio.along.length === 1);
  assert.equal(page.find('.window.front .anew').textContent, '', 'nothing begins anew');
  const press = (key: string, more: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, ...more });
    Object.defineProperty(e, 'target', { value: page.find('.tables') });
    page.app.key(e);
  };
  press('ArrowRight');
  press(' ');
  assert.match(seq(), /const SNARE: \[U8; 16\] = \[0, 1, 1, 0, 1,/);
  press('z', { metaKey: true });
  press('z', { metaKey: true });
  assert.equal(seq(), before);
  press('z', { metaKey: true, shiftKey: true });
  assert.match(seq(), /const SNARE: \[U8; 16\] = \[0, 1, 0, 0, 1,/);
  press('z', { metaKey: true });
  page.find('.lane .name', 'bass_line').click();
  hand(cell(0, 1), -8);
  assert.match(seq(), /const ROOTS: \[U8; 4\] = \[45, 43, 48, 43\]/);
  press('5');
  const field = page.find('.tables input') as HTMLInputElement;
  field.value = '50';
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.match(seq(), /const ROOTS: \[U8; 4\] = \[45, 50, 48, 43\]/);
});
