// The groups of boxes (KT-42): from the wires at first, then as a hand makes them. The code never hears of them.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import type { Tree } from '../src/compiler/protocol.ts';
import { LAYOUT } from '../src/host/paths.ts';
import { MemoryFolder } from '../src/project/memory.ts';
import { readLayout } from '../src/project/layout.ts';
import { diagramOf } from '../src/wiring/diagram.ts';
import { firstGroups, fold, groupsOf } from '../src/wiring/groups.ts';
import { columnsOf } from '../src/wiring/mixer.ts';
import { check, example } from './compiler.ts';
import type { Page } from './page.ts';
import { editorIn, openPage } from './page.ts';

const song = example('song');
const drawn = (files: Tree) => {
  const { shapes, diagnostics } = check(files);
  assert.deepEqual(diagnostics, []);
  const shape = shapes.find((s) => s.path === 'song.song')!;
  return { diagram: diagramOf(shape, files['song.onsa']!), columns: columnsOf(shape, shapes, files).map((c) => c.id) };
};
const { diagram, columns } = drawn(song);
const words = (groups: readonly { name: string; boxes: string[] }[]) => Object.fromEntries(groups.map((g) => [g.name, g.boxes.join(' ')]));
const FIRST = { drums: 'drums_clock hits drums1 drums_ch', bass: 'line bass1 bass_ch', lead: 'lead_notes lead_cutoff lead1 lead_ch', echo: 'echo1 echo_ch' };

test('the first groups come from the wires, and what several of them use is in none', () => {
  assert.deepEqual(words(firstGroups(diagram, columns)), FIRST);
  assert.deepEqual(firstGroups(diagram, ['drums_ch']), [], 'one column is the whole flow');
});

test('a box that is put into the wire goes with those that it stands between', () => {
  const more = drawn({ ...song, 'song.onsa': song['song.onsa']!.replace('use time.playhead', 'use time.playhead\nuse fx.drive').replace("  let drums_ch = strip~(drums1,", "  let hot = drive~(drums1, 0.4)\n  let drums_ch = strip~(hot,") });
  const kept = [{ name: 'beat', hue: 10, boxes: ['hits', 'drums1', 'drums_ch', 'drums_clock'] }, { name: 'rest', hue: 20, boxes: ['line', 'gone'] }, { boxes: ['bass1'] }];
  const groups = groupsOf(more.diagram, more.columns, kept);
  assert.equal(words(groups).beat, 'drums_clock hits drums1 hot drums_ch');
  // Not into one: that is what the hand said. A column that no group has makes one.
  assert.deepEqual([words(groups).rest, words(groups).bass, words(groups).lead], ['line', 'bass_ch', FIRST.lead]);
});

test('a folded group is one box, with the ends of the wires that go in and out', () => {
  const groups = firstGroups(diagram, columns).map((g) => ({ ...g, folded: g.name !== 'bass' }));
  const { diagram: small, ends } = fold(diagram, groups);
  assert.deepEqual(small.boxes.map((b) => b.id), ['t', 'beat', 'tempo', 'group lead', 'now', 'group drums', 'line', 'bass1', 'bass_ch', 'group echo', '_out']);
  const drums = small.boxes.find((b) => b.id === 'group drums')!;
  assert.deepEqual(drums.ins.map((i) => i.label), ['drums_clock.beat', 'hits.playing']);
  assert.deepEqual(drums.outs.slice(1).map((o) => o.name), ['drums_ch.send', 'drums_ch.l', 'drums_ch.r']);
  assert.deepEqual(ends.get('group drums')!.ins, [{ box: 'drums_clock', port: 0 }, { box: 'hits', port: 1 }]);
  // Each wire of the whole is there, but those inside.
  assert.equal(small.wires.length, diagram.wires.filter((w) => {
    const [a, b] = [w.from, w.to].map((id) => groups.find((g) => g.folded && g.boxes.includes(id)));
    return !a || a !== b;
  }).length);
  assert.deepEqual(fold(diagram, firstGroups(diagram, columns)).diagram, diagram);
});

let page: Page;
const pages: Page[] = [];
beforeEach(async () => pages.push(page = await openPage()));
after(() => Promise.all(pages.map((p) => p.audio.close())));
const box = (id: string) => page.root.querySelector<HTMLElement>(`.box[data-id="${id}"]`);
const ids = () => [...page.root.querySelectorAll('.box')].map((b) => b.getAttribute('data-id'));
const code = () => page.app.source('song.onsa')!;
async function open(): Promise<MemoryFolder> {
  const folder = new MemoryFolder('p', song);
  await page.app.open(folder);
  await page.click('.window.front [role=tab]', '図');
  await page.until(() => box('drums_ch') !== null);
  return folder;
}
const shift = (id: string) => box(id)!.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
const choose = (value: string) => {
  const choice = page.find('.of-group select') as HTMLSelectElement;
  choice.value = value;
  choice.dispatchEvent(new Event('change'));
};

test('a press folds a group and opens it again, and the code, the places and the sound stay', async () => {
  const folder = await open();
  const before = { code: code(), place: box('hits')!.style.left };
  await page.click('.window.front .play');
  await page.until(() => page.root.querySelector('.play.on') !== null);
  const sounds = page.audio.sounds.length;
  await page.click('.chip button[aria-label="drums を畳む"]');
  assert.equal(box('hits'), null);
  assert.ok(box('group drums')!.classList.contains('grouped'));
  await page.app.save();
  const kept = readLayout(folder.files.get(LAYOUT)!);
  assert.deepEqual(kept.groups!['song.song']!.map((g) => [g.name, g.boxes.join(' '), g.folded ?? false]), Object.entries(FIRST).map(([name, boxes]) => [name, boxes, name === 'drums']));
  assert.ok(kept.boxes['song.song']!.hits, 'where the boxes in it stand is kept');
  await page.click('.box.group button');
  assert.deepEqual({ code: code(), place: box('hits')!.style.left }, before);
  assert.equal(page.audio.sounds.length, sounds);
  await page.click('.groups button', '全て畳む');
  assert.equal(ids().length, 9);
  await page.click('.groups button', '初めの組に戻す');
  assert.equal(ids().length, diagram.boxes.length);
  await page.app.save();
  assert.equal(readLayout(folder.files.get(LAYOUT)!).groups, undefined);
});

test('a wire to a folded group goes to the box in it', async () => {
  await open();
  await page.click('.chip button[aria-label="bass を畳む"]');
  const wires = [...page.root.querySelectorAll('.grip')].filter((w) => w.getAttribute('data-from') === 'now' && w.getAttribute('data-to') === 'group bass');
  assert.equal(wires.length, 2);
  wires[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await page.click('.actions button', '線を外す');
  await page.until(() => code().includes('let line = bass_line~(0.0, now.playing, 7)'));
});

test('boxes are bound by hand, and a group has the name and the colour that a hand gives it', async () => {
  const folder = await open();
  box('line')!.click();
  shift('drums1');
  assert.equal(page.root.querySelectorAll('.box.chosen').length, 2);
  assert.match(page.find('.actions').textContent!, /2 個の箱/);
  choose('+');
  const name = page.find('.group-name') as HTMLInputElement;
  assert.equal(name.value, '組');
  name.value = '土台';
  name.dispatchEvent(new Event('change'));
  assert.deepEqual([...page.root.querySelectorAll('.chip .name')].map((n) => n.textContent), ['drums', 'bass', 'lead', 'echo', '土台']);
  box('hits')!.click();
  choose(':土台');
  box('drums_clock')!.click();
  choose('-');
  assert.equal(box('drums_clock')!.classList.contains('grouped'), false);
  // A name that is changed in the code goes along.
  await page.click('.window.front [role=tab]', 'コード');
  const editor = editorIn(page.find('.window.front'));
  editor.view.dispatch({ changes: { from: 0, to: editor.text.length, insert: editor.text.replaceAll('hits', 'steps') }, userEvent: 'input.type' });
  await page.app.save();
  await page.click('.window.front [role=tab]', '図');
  await page.until(() => box('steps') !== null);
  await page.app.save();
  const kept = readLayout(folder.files.get(LAYOUT)!).groups!['song.song']!;
  assert.equal(kept.find((g) => g.name === '土台')!.boxes.join(' '), 'steps line drums1');
  assert.deepEqual(kept.find((g) => g.name === undefined)!.boxes, ['drums_clock']);
  page.find('.chip .name', '土台').click();
  await page.click('.actions button', '組を解く');
  assert.equal(box('line')!.classList.contains('grouped'), false);
});

test('the columns of the mixer have the colours of the groups', async () => {
  await open();
  await page.click('.window.front [role=tab]', 'ミキサー');
  await page.until(() => page.root.querySelector('.column.grouped') !== null);
  assert.equal(page.root.querySelectorAll('.column.grouped').length, 4);
});

test('a group becomes one flow in one step, its column stays in the mixer, and the way back is one step too', async () => {
  await open();
  await page.click('.window.front .play');
  await page.until(() => page.root.querySelector('.play.on') !== null);
  const before = code();
  page.find('.chip .name', 'drums').click();
  await page.click('.actions button', '一つの flow にする');
  const name = page.find('.actions .group-name') as HTMLInputElement;
  assert.equal(name.value, 'drums_part');
  assert.match(page.find('.actions').textContent!, /drums_ch は外に残す/);
  await page.click('.actions button', 'まとめる');
  await page.until(() => box('drums_part1') !== null);
  assert.equal(box('drums1'), null);
  assert.ok(box('drums_part1')!.classList.contains('chosen'));
  assert.match(code(), /let drums_part1 = drums_part~\(now\.beat, now\.playing\)/);
  assert.match(code(), /let drums_ch = strip~\(drums_part1, -5\.0/);
  assert.ok([...page.root.querySelectorAll('.sidebar .item')].some((i) => i.textContent === 'drums_part'));
  assert.equal(page.root.querySelectorAll('.play.on').length, 1, 'it goes on sounding');
  await page.until(() => /は初めから/.test(page.find('.window.front .anew').textContent!));
  assert.match(page.find('.window.front .anew').textContent!, /^drums_part1 は初めから/);
  const key = (e: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true, ...e });
    Object.defineProperty(event, 'target', { value: box('now') });
    page.app.key(event);
  };
  key({});
  await page.until(() => box('drums1') !== null);
  assert.equal(code(), before, 'one step');
  key({ shiftKey: true });
  await page.until(() => box('drums_part1') !== null);
  box('drums_part1')!.click();
  await page.click('.actions button', '元にばらす');
  await page.until(() => box('drums1') !== null);
  assert.ok(!code().includes('drums_part'));
  assert.equal(page.root.querySelectorAll('.box.chosen').length, 3);
});

test('what the compiler would refuse is not written, and why is said', async () => {
  await open();
  const before = code();
  box('line')!.click();
  shift('lead1');
  await page.click('.actions button', '一つの flow にする');
  await page.click('.actions button', 'まとめる');
  await page.until(() => /まとめられません/.test(page.find('.notice').textContent!));
  assert.match(page.find('.notice').textContent!, /ノートと音は/);
  assert.equal(code(), before);
});
