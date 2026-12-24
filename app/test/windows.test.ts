import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { LAYOUT } from '../src/host/paths.ts';
import type { Placed } from '../src/project/layout.ts';
import { LayoutFile, readLayout, writeLayout } from '../src/project/layout.ts';
import { MemoryFolder } from '../src/project/memory.ts';
import { Project } from '../src/project/project.ts';
import { example } from './compiler.ts';
import { peak } from './node-audio.ts';
import type { Grid } from '../src/ui/grid.ts';
import { columnsFor, movedTo, shares, under, withCell } from '../src/ui/grid.ts';
import type { Page } from './page.ts';
import { editorIn, openPage } from './page.ts';

let page: Page;
const pages: Page[] = [];
beforeEach(async () => {
  page = await openPage();
  pages.push(page);
});
after(() => Promise.all(pages.map((p) => p.audio.close())));

async function open(files: Record<string, string> = example('first')) {
  const folder = new MemoryFolder('p', files);
  await openAgain(folder);
  return folder;
}
async function openAgain(folder: MemoryFolder) {
  page.picks.push(folder);
  await page.click('button', 'フォルダを開く');
  await page.until(() => page.find('.project').textContent === folder.name && windows().length > 0, 'a window');
}
const windows = () => [...page.root.querySelectorAll<HTMLElement>('.window')];
const labels = () => windows().map((w) => w.getAttribute('aria-label')).sort();
const at = (label: string) => page.find(`.window[aria-label="${label}"]`);
const placeOf = (label: string) => {
  const { left, top, width, height } = at(label).style;
  return [left, top, width, height].map(parseFloat);
};
const kept = (folder: MemoryFolder): Placed[] => readLayout(folder.files.get(LAYOUT)!).windows;
const placed = (...windows: object[]) => writeLayout({ windows: windows as Placed[], free: true, boxes: {}, rest: {} });
const free = () => page.click('header button', '格子に並べる');
function drag(handle: Element, x: number, y: number) {
  const hand = (type: string, clientX: number, clientY: number) => handle.dispatchEvent(new PointerEvent(type, { clientX, clientY, pointerId: 1, button: 0, bubbles: true }));
  hand('pointerdown', 100, 100);
  hand('pointermove', 100 + x / 2, 100);
  hand('pointermove', 100 + x, 100 + y);
  hand('pointerup', 100 + x, 100 + y);
  hand('pointermove', 900, 900);
}

test('three flows sound at once, each with its own knobs', async () => {
  await open();
  for (const name of ['voice', 'saw', 'echo']) {
    await page.click('.sidebar button', name);
    assert.equal(page.find('.window.front h2').textContent, name);
    await page.click('[role=tab]', 'GUI');
    await page.until(() => page.root.querySelector(`.window.front ${name === 'voice' ? '.knob' : '.input select'}`) !== null, 'the GUI');
    if (name !== 'voice') {
      const [choice, level] = [page.find('.input select') as HTMLSelectElement, page.find('.input input') as HTMLInputElement];
      level.value = '200';
      choice.value = name === 'saw' ? 'constant' : 'noise';
      choice.dispatchEvent(new Event('change'));
    }
    await page.click('.play');
    await page.until(() => page.find('.play').classList.contains('on'));
  }
  assert.equal(windows().length, 3);
  const heard = async () => {
    await page.audio.render(400);
    return [...await page.audio.render(16)].map(([voice, [left]]) => [voice, peak(left) > 0.01]);
  };
  assert.deepEqual(await heard(), [[0, true], [1, true], [2, true]]);

  at('voice.voice').querySelector('.knob[data-id=gain] .dial')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
  assert.deepEqual(await heard(), [[0, false], [1, true], [2, true]]);
  await page.click('.window[aria-label="parts.saw"] .close');
  assert.deepEqual(await heard(), [[0, false], [2, true]]);
  await page.click('header button', '全て止める');
  assert.deepEqual(await heard(), []);
  assert.ok(page.find('header button', '全て止める').hasAttribute('disabled'));

  // Closed and opened again: the values are still there.
  await page.click('.window[aria-label="voice.voice"] .close');
  await page.click('.sidebar button', 'voice');
  assert.equal(page.find('.knob[data-id=gain] .dial').getAttribute('aria-valuenow'), '0');
});

test('an edit changes only the windows that use it', async () => {
  await open();
  for (const name of ['voice', 'keys']) {
    await page.click('.sidebar button', name);
    await page.click('.play');
    await page.until(() => page.find('.play').classList.contains('on'));
  }
  assert.equal(page.audio.sounds.length, 2);
  editorIn(at('voice.voice')).replace('gain, 0.01', 'gain, 0.02');
  await page.app.save();
  await page.until(() => page.audio.sounds.length === 3);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(page.audio.sounds.length, 3);
});

test('an edit while a key and a knob are held: both stay under the hand, and the sound goes on', async () => {
  await open();
  await page.click('.sidebar button', 'keys');
  await page.click('[role=tab]', 'GUI');
  await page.until(() => page.root.querySelector('.window.front .key') !== null, 'the keyboard');
  await page.click('.play');
  await page.until(() => page.find('.play').classList.contains('on'));
  const key = page.find('.window.front .key[data-key="60"]');
  key.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, button: 0, bubbles: true }));
  const dial = page.find('.window.front .knob[data-id=tone] .dial');
  dial.dispatchEvent(new PointerEvent('pointerdown', { clientY: 500, pointerId: 1, button: 0 }));
  await page.audio.render(100);

  const code = editorIn(at('keys.keys'));
  code.replace('let src = saw~(f0)', 'let more = saw~(55.0)\n  let src = saw~(f0) + 0.1 * more');
  await page.app.save();
  await page.until(() => page.audio.sounds.length === 2);
  assert.ok(key.isConnected && key.classList.contains('down'));
  const before = Number(dial.getAttribute('aria-valuenow'));
  dial.dispatchEvent(new PointerEvent('pointermove', { clientY: 400, pointerId: 1, button: 0 }));
  assert.ok(dial.isConnected && Number(dial.getAttribute('aria-valuenow')) > before);
  const [left] = (await page.audio.render(200)).get(0)!;
  assert.ok(peak(left.slice(-4000)) > 0.02, 'the key is still heard');
  key.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, button: 0, bubbles: true }));
  await page.audio.render(400);
  assert.ok(peak((await page.audio.render(16)).get(0)![0]) < 0.001);
  assert.equal(at('keys.keys').querySelector('.anew')!.textContent, '', 'a box more is no news');

  // Another state than before: the window says which part begins anew.
  code.replace('  level: F32,\n}', '  level: F32,\n  more: F32,\n}');
  code.replace('/ 127.0 }', '/ 127.0, more: 0.0 }');
  code.replace('level: 0.0 }', 'level: 0.0, more: 0.0 }');
  await page.app.save();
  await page.until(() => at('keys.keys').querySelector('.anew')!.textContent !== '');
  assert.equal(at('keys.keys').querySelector('.anew')!.textContent, 'held は初めから');
  // Another knob makes the knobs anew, and leaves the keyboard.
  code.replace('  @param(default: false)', '  @param(min: 0.0, max: 1.0, default: 0.3)\n  much: F32 at param,\n  @param(default: false)');
  await page.app.save();
  await page.until(() => at('keys.keys').querySelectorAll('.knob').length === 4);
  assert.ok(key.isConnected);
});

test('the windows come back to where they were', async () => {
  const folder = await open();
  assert.deepEqual(labels(), ['echo.echo']);
  await page.app.save();
  assert.equal(folder.files.has(LAYOUT), false, 'what nobody placed is not written');
  await page.click('.sidebar button', 'voice');
  await page.click('.sidebar button', 'parts.onsa');
  await free();
  const [x, y, width, height] = placeOf('voice.voice') as [number, number, number, number];
  drag(at('voice.voice').querySelector('.bar')!, 50, 30);
  assert.deepEqual(placeOf('voice.voice'), [x + 50, y + 30, width, height]);
  await page.click('.window[aria-label="voice.voice"] [role=tab]', 'GUI');
  drag(at('voice.voice').querySelector('.corner')!, -40, -9999);
  assert.deepEqual(placeOf('voice.voice'), [x + 50, y + 30, width - 40, 140]);
  drag(at('voice.voice').querySelector('.play')!, 50, 30);
  assert.deepEqual(placeOf('voice.voice'), [x + 50, y + 30, width - 40, 140], 'a button does not carry the window');

  assert.equal(folder.files.has(LAYOUT), false, 'only a save writes');
  assert.equal(page.app.unsaved, false, 'and nobody is asked about it');
  assert.equal(page.find('header button', '保存').hasAttribute('disabled'), false);
  assert.equal([...page.root.querySelectorAll('.sidebar li')].some((l) => l.textContent!.includes(LAYOUT)), false);
  await page.app.save();
  assert.deepEqual(kept(folder).at(-1), { flow: 'voice.voice', x: x + 50, y: y + 30, width: width - 40, height: 140, face: 'gui' });
  assert.equal(page.find('.errors h2').textContent, '誤りはありません');

  const before = labels().map((l) => [l, placeOf(l!)]);
  page = await openPage();
  pages.push(page);
  await openAgain(folder);
  assert.deepEqual(labels().map((l) => [l, placeOf(l!)]), before);
  assert.equal(page.find('.window.front').getAttribute('aria-label'), 'voice.voice');
  assert.equal(page.find('.window.front [aria-selected=true]').textContent, 'GUI');

  // Without the file: as at first, and nothing is wrong.
  folder.files.delete(LAYOUT);
  page = await openPage();
  pages.push(page);
  await openAgain(folder);
  assert.deepEqual(labels(), ['echo.echo']);
  assert.equal(page.find('.notice').textContent, '');
});

test('the file goes while the project is open: the windows stay and it is made again', async () => {
  const folder = await open({ ...example('first'), [LAYOUT]: placed({ flow: 'voice.voice', x: 5, y: 6, width: 700, height: 300 }) });
  folder.files.delete(LAYOUT);
  await page.app.refresh();
  assert.deepEqual(placeOf('voice.voice'), [5, 6, 700, 300]);
  drag(at('voice.voice').querySelector('.bar')!, 1, 1);
  await page.app.save();
  assert.deepEqual(kept(folder), [{ flow: 'voice.voice', x: 6, y: 7, width: 700, height: 300, face: 'code' }]);
});

test('what another editor writes moves the windows', async () => {
  const folder = await open();
  folder.files.set(LAYOUT, placed({ flow: 'echo.echo', x: 40, y: 50, width: 600, height: 300, face: 'gui' }, { file: 'parts.onsa', x: 0, y: 0, width: 300, height: 200 }));
  await page.app.refresh();
  assert.deepEqual(placeOf('echo.echo'), [40, 50, 600, 300]);
  assert.deepEqual(labels(), ['echo.echo', 'parts.onsa']);
  assert.equal(at('echo.echo').querySelector('[aria-selected=true]')!.textContent, 'GUI');
});

test('a file that cannot be read is not written over', async () => {
  const broken = '<<<<<<< mine\n{ "version": 1, "windows": [] }\n';
  const folder = await open({ ...example('first'), [LAYOUT]: broken });
  assert.match(page.find('.notice').textContent!, /onsa-kobo\.json を読めない/);
  await page.click('.sidebar button', 'voice');
  await free();
  drag(at('voice.voice').querySelector('.bar')!, 5, 5);
  await page.app.save();
  assert.equal(folder.files.get(LAYOUT), broken);
  folder.files.delete(LAYOUT);
  await page.app.refresh();
  assert.equal(page.find('.notice').textContent, '');
  drag(at('voice.voice').querySelector('.bar')!, 5, 5);
  await page.app.save();
  assert.equal(kept(folder).length, 2);
});

test('a project with an error opens its windows in their places', async () => {
  const files = example('first');
  const folder = await open({
    ...files, 'voice.onsa': files['voice.onsa']!.replace('gain, 0.01', 'gain, "a"'),
    [LAYOUT]: placed({ flow: 'gone.gone', x: 9, y: 9, width: 300, height: 200 }, { flow: 'voice.voice', x: 5, y: 6, width: 700, height: 300 }),
  });
  assert.deepEqual(labels(), ['voice.voice']);
  assert.deepEqual(placeOf('voice.voice'), [5, 6, 700, 300]);
  drag(at('voice.voice').querySelector('.bar')!, 1, 1);
  await page.app.save();
  assert.deepEqual(kept(folder).map((w) => w.flow), ['gone.gone', 'voice.voice'], 'nobody knows yet that it is gone');
  editorIn(at('voice.voice')).replace('gain, "a"', 'gain, 0.01');
  await page.app.save();
  await page.until(() => page.root.querySelectorAll('.sidebar ul:first-of-type li').length === 3, 'the flows');
  drag(at('voice.voice').querySelector('.bar')!, 1, 1);
  await page.app.save();
  assert.deepEqual(kept(folder).map((w) => w.flow), ['voice.voice']);
});

test('a file with another name takes its windows along', async (t) => {
  const folder = await open();
  await page.click('.sidebar button', 'voice');
  await page.click('[role=tab]', 'GUI');
  await page.until(() => page.root.querySelector('.window.front .knob') !== null, 'knobs');
  page.find('.knob[data-id=gain] .dial').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
  await free();
  drag(at('voice.voice').querySelector('.bar')!, 11, 12);
  const place = placeOf('voice.voice');
  Object.assign(globalThis, { prompt: () => 'sub/song' });
  t.after(() => Object.assign(globalThis, { prompt: undefined }));
  await page.click('[aria-label="voice.onsa の名前を変える"]');
  await page.until(() => labels().includes('sub.song.voice'));
  assert.deepEqual(labels(), ['echo.echo', 'sub.song.voice']);
  assert.deepEqual(placeOf('sub.song.voice'), place);
  await page.until(() => page.root.querySelector('.window.front .knob[data-id=gain]') !== null, 'knobs');
  assert.equal(page.find('.knob[data-id=gain] .dial').getAttribute('aria-valuenow'), '0');
  await page.app.save();
  assert.deepEqual(kept(folder).map((w) => w.flow), ['echo.echo', 'sub.song.voice']);
});

test('the keys are for the window in front, and a held note ends when another comes', async () => {
  await open();
  await page.click('.sidebar button', 'keys');
  await page.click('[role=tab]', 'GUI');
  await page.until(() => page.root.querySelector('.window.front .key') !== null, 'the keyboard');
  const key = (type: string, init: KeyboardEventInit) => {
    const e = new KeyboardEvent(type, init);
    Object.defineProperty(e, 'target', { value: document.body });
    page.app.key(e);
  };
  key('keydown', { code: 'KeyA', key: 'a' });
  assert.equal(page.root.querySelectorAll('.key.down').length, 1);
  at('echo.echo').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  assert.equal(page.find('.window.front').getAttribute('aria-label'), 'echo.echo');
  assert.equal(page.root.querySelectorAll('.key.down').length, 0);
  key('keydown', { key: 'Enter', metaKey: true });
  await page.until(() => page.audio.sounds.length === 1);
  assert.equal(page.find('.window.front .play').textContent, '■ 止める');
  assert.equal(at('keys.keys').querySelector('.play')!.textContent, '▶ 鳴らす');
});

test('one window over all, and back', async () => {
  await open();
  await page.click('.sidebar button', 'voice');
  const place = placeOf('voice.voice');
  const full = () => [...page.root.querySelectorAll('.window.full')].map((w) => w.getAttribute('aria-label'));
  await page.click('.window.front [aria-label="広げる、戻す"]');
  assert.deepEqual(full(), ['voice.voice']);
  await page.click('.sidebar button', 'keys');
  assert.deepEqual(full(), ['keys.keys'], 'the next one is as large');
  await page.click('.window.front .close');
  assert.deepEqual(full(), []);
  assert.deepEqual(placeOf('voice.voice'), place);
});

test('the file of the layout: a line for each window, and what is not known goes back', async () => {
  const text = '{\n  "version": 1,\n  "windows": [\n    { "flow": "a.b", "x": 1, "y": 2, "width": 300, "height": 200, "later": "{\\"x\\":1}" },\n    { "file": "a.onsa", "x": 1, "y": 2, "width": 300, "height": 200 }\n  ],\n  "more": {\n    "a": [\n      1\n    ]\n  }\n}\n';
  assert.equal(writeLayout(readLayout(text)), text);
  assert.equal(writeLayout({ windows: [], boxes: {}, rest: {} }), '{\n  "version": 1,\n  "windows": []\n}\n');
  for (const bad of ['{', '[]', '{"version": 2, "windows": []}', '{"version": 1}', '{"version": 1, "windows": [{"flow": "a.b", "x": 1}]}', '{"version": 1, "windows": [null]}']) {
    assert.throws(() => readLayout(bad), bad);
  }
  const project = await Project.open(new MemoryFolder('p', { [LAYOUT]: text }));
  let told = 0;
  const file = new LayoutFile(project, () => told++);
  file.write({ windows: [...file.windows], boxes: {} }, () => true);
  assert.equal(project.unsaved(LAYOUT), false);
  assert.equal(told, 0);
  assert.deepEqual(project.tree(), {});
});

test('a flow is written out beside the project, from its window and from its diagram', async () => {
  const choose = async (at: string, value: string) => {
    const choice = page.find(`${at} select[aria-label="書き出す"]`) as HTMLSelectElement;
    choice.value = value;
    choice.dispatchEvent(new Event('change'));
    assert.equal(choice.value, '');
  };
  const notice = () => page.find('.notice').textContent!;
  await page.click('header button', '見本');
  await page.until(() => page.root.querySelector('.window') !== null);
  await choose('.window', '0');
  await page.until(() => /フォルダを開く/.test(notice()));

  const folder = new MemoryFolder('p', example('first'));
  await page.app.open(folder);
  await page.click('.sidebar button', 'voice');
  await choose('.window.front', '0');
  await page.until(() => /voice を target\/kobo\/voice-voice-c\/ に書き出しました/.test(notice()));
  assert.deepEqual([...folder.made.keys()].sort(), ['first_first.c', 'first_first.h', 'onsa.h', 'onsa__runtime.h'].map((n) => `target/kobo/voice-voice-c/${n}`));
  assert.equal(page.app.unsaved, false);
  assert.deepEqual(Object.fromEntries(folder.files), example('first'), 'the project stays');

  await page.click('.window.front button', '図');
  await choose('.window.front', '1');
  await page.until(() => folder.made.has('target/kobo/voice-voice-wasm/first_first.html'));
  await page.click('.notice button', '閉じる');
  assert.equal(notice(), '');
});

const share = (label: string) => {
  const { left, top, width, height } = at(label).style;
  return [left, top, width, height].map((v) => parseFloat(v.replace('calc(', '')));
};

test('the windows fill the page as a grid, and are moved and sized in it', async () => {
  const folder = await open();
  assert.deepEqual(share('echo.echo'), [0, 0, 100, 100]);
  await page.click('.sidebar button', 'voice');
  assert.deepEqual([share('echo.echo'), share('voice.voice')], [[0, 0, 50, 100], [50, 0, 50, 100]]);
  await page.click('.sidebar button', 'keys');
  assert.deepEqual([share('echo.echo'), share('voice.voice'), share('keys.keys')], [[0, 0, 50, 100], [50, 0, 50, 50], [50, 50, 50, 50]]);

  // The line between the columns, on a page of 1200 by 700.
  drag(page.find('.divider.upright'), 120, 0);
  assert.deepEqual([share('echo.echo'), share('voice.voice')], [[0, 0, 60, 100], [60, 0, 40, 50]]);
  drag(page.find('.divider.flat'), 0, 9999);
  assert.ok(share('keys.keys')[3]! > 10, 'never too small to take hold of');
  // Let go in the middle of another one: they change places.
  drag(at('echo.echo').querySelector('.bar')!, 800, 100);
  assert.deepEqual([share('echo.echo')[0], share('voice.voice')], [60, [0, 0, 60, 100]]);
  // At the left side of one: a column of its own.
  drag(at('keys.keys').querySelector('.bar')!, -80, 300);
  assert.deepEqual([share('keys.keys'), share('voice.voice')], [[0, 0, 30, 100], [30, 0, 30, 100]]);
  await page.app.save();
  const before = labels().map((l) => share(l!));
  page = await openPage();
  pages.push(page);
  await openAgain(folder);
  assert.deepEqual(labels().map((l) => share(l!)), before);
  page.find('.divider.upright').dispatchEvent(new MouseEvent('dblclick'));
  assert.deepEqual(share('keys.keys').map(Math.round), [0, 0, 33, 100]);

  await free();
  assert.equal(page.root.querySelector('.divider'), null);
  assert.match(at('voice.voice').style.left, /^\d+px$/);
  await free();
  assert.deepEqual(share('keys.keys').map(Math.round), [0, 0, 33, 100]);
  // One that goes leaves its room to the others.
  await page.click('.window[aria-label="keys.keys"] .close');
  assert.deepEqual([share('voice.voice'), share('echo.echo')], [[0, 0, 50, 100], [50, 0, 50, 100]]);
});

test('the numbers of the grid', () => {
  const view = { width: 1260, height: 760 };
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => columnsFor(n, view)), [1, 2, 2, 2, 3, 3]);
  assert.equal(columnsFor(3, { width: 500, height: 1200 }), 1);
  let grid: Grid = [];
  for (const id of 'abcdef') grid = withCell(grid, id, view);
  assert.deepEqual(grid.map((c) => c.cells.map((e) => e.id).join('')), ['ad', 'bc', 'ef']);
  for (const side of ['left', 'right', 'top', 'bottom', 'middle'] as const) {
    const next = movedTo(grid, 'a', 'd', side);
    const all = [...shares(next).values()];
    assert.equal(all.length, 6);
    assert.ok(Math.abs(all.reduce((sum, s) => sum + s.width * s.height, 0) - 1) < 1e-9, `${side}: nothing is left free`);
  }
  assert.deepEqual(under(grid, 0.001, 0.2), { id: 'a', side: 'left' });
});
