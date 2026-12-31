import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { Checker } from '../src/compiler/checker.ts';
import type { Answer, FlowShape, Tree } from '../src/compiler/protocol.ts';
import { LAYOUT } from '../src/host/paths.ts';
import { readLayout } from '../src/project/layout.ts';
import { MemoryFolder } from '../src/project/memory.ts';
import { arrange } from '../src/wiring/arrange.ts';
import { diagramOf, follow, inletAt, outletAt, sizeOf } from '../src/wiring/diagram.ts';
import type { Places } from '../src/wiring/diagram.ts';
import { Router } from '../src/wiring/route.ts';
import { check, example, request } from './compiler.ts';
import type { Page } from './page.ts';
import { editorIn, openPage } from './page.ts';

const files = {
  'onsa.toml': '[package]\nname = "p"\nedition = "2026"\n',
  'parts.onsa': `pub struct Wide {
  l: F32,
  r: F32,
}

pub flow osc(f0: F32 at param) -> F32 at sample {
  let p = prev~(^q)
  let q = p + f0 / sample_rate()
  q
}

pub flow filter(x: F32 at sample, @param(min: 20.0, max: 8000.0, default: 800.0) cutoff: F32 at param) -> F32 at sample {
  let y = prev~(^z)
  let z = y + (x - y) * (cutoff / sample_rate())
  z
}

pub flow split(x: F32 at sample) -> Wide at sample {
  Wide { l: x, r: 0.0 - x }
}
`,
  'main.onsa': `use parts.{Wide, filter, osc, split}

@export
pub flow main_patch(
  @param(min: 20.0, max: 2000.0, default: 110.0)
  pitch: F32 at param,
  @param(min: 20.0, max: 8000.0, default: 800.0)
  cutoff: F32 at param,
) -> Wide at sample {
  // 音の元
  let osc1 = osc~(pitch)
  let spare = osc~(3.0)
  let back = prev~(^filter2)
  let filter1 = filter~(osc1 + 0.5 * back, cutoff)
  let filter2 = filter~(filter1, 500.0)
  let split1 = split~(filter2)
  let sum = split1.l + split1.r
  let _ = spare
  Wide { l: split1.l, r: sum }
}
`,
};
const edited = (from: string, to: string): Tree => ({ ...files, 'main.onsa': files['main.onsa'].replace(from, to) });
function shapeOf(tree: Tree, path = 'main.main_patch'): FlowShape {
  return check(tree).shapes.find((f) => f.path === path)!;
}
const drawn = (tree: Tree = files) => diagramOf(shapeOf(tree), tree['main.onsa']!);
const ends = (tree?: Tree) => {
  const { boxes, wires } = drawn(tree);
  const box = (id: string) => boxes.find((b) => b.id === id)!;
  return wires.map((w) => {
    const [out, inlet] = [box(w.from).outs[w.outlet]!.name, box(w.to).ins[w.inlet]!.label];
    return `${w.from}${out && `.${out}`} ${w.back ? '~>' : '->'} ${w.to}${inlet && `:${inlet}`}`;
  });
};

test('the boxes and the wires are those of the code', () => {
  const { boxes } = drawn();
  assert.deepEqual(boxes.map((b) => `${b.kind} ${b.id}`), [
    'input pitch', 'input cutoff', 'flow osc1', 'flow spare', 'delay back', 'flow filter1', 'flow filter2', 'flow split1', 'expr sum', 'output _out']);
  assert.deepEqual(ends(), [
    'pitch -> osc1:f0', 'filter2 ~> back:x', 'osc1 -> filter1:x', 'back -> filter1:x', 'cutoff -> filter1:cutoff', 'filter1 -> filter2:x',
    'filter2 -> split1:x', 'split1.l -> sum', 'split1.r -> sum', 'split1.l -> _out', 'sum -> _out']);
  const filter1 = boxes.find((b) => b.id === 'filter1')!;
  assert.deepEqual([filter1.calls, filter1.flow, filter1.ins], ['filter', 'parts.filter', [{ label: 'x', text: 'osc1 + 0.5 * back', wired: false }, { label: 'cutoff', text: 'cutoff', wired: true }]]);
  assert.deepEqual(boxes.find((b) => b.id === 'spare')!.ins, [{ label: 'f0', text: '3.0', wired: false }]);
});

test('code with errors has its diagram too', () => {
  const all = ends();
  // A loop without a delay, a name that is not there, a wrong type, too few arguments.
  assert.deepEqual(ends(edited('0.5 * back', '0.5 * filter2')).filter((w) => w.endsWith('filter1:x')), ['osc1 -> filter1:x', 'filter2 -> filter1:x']);
  assert.deepEqual(ends(edited('osc~(pitch)', 'osk~(pitch)')), all.map((w) => (w === 'pitch -> osc1:f0' ? 'pitch -> osc1:1' : w)));
  assert.deepEqual(ends(edited('split~(filter2)', 'split~("a")')), all.filter((w) => w !== 'filter2 -> split1:x'));
  assert.equal(ends(edited('filter~(filter1, 500.0)', 'filter~(filter1)')).length, all.length);
  assert.equal(shapeOf(edited('split~(filter2)', 'split~(filter2')).read, false);
});

test('without places the boxes stand in the order of the sound, and none on another', () => {
  for (const tree of [files, edited('0.5 * back', '0.5 * filter2')]) {
    const diagram = drawn(tree);
    const places = arrange(diagram, {});
    const at = diagram.boxes.map((b) => ({ id: b.id, ...places[b.id]!, ...sizeOf(b) }));
    for (const a of at) for (const b of at) {
      if (a.id !== b.id) assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, `${a.id} on ${b.id}`);
    }
    if (tree === files) for (const w of diagram.wires) if (!w.back) assert.ok(places[w.from]!.x < places[w.to]!.x, `${w.from} is left of ${w.to}`);
  }
});

test('a new box finds a free place, and the others stay', () => {
  const kept = arrange(drawn(), {});
  const next = drawn(edited('  let sum', '  let more = filter~(split1.l, 100.0)\n  let _ = more\n  let sum'));
  const places = arrange(next, kept);
  for (const id of Object.keys(kept)) assert.equal(places[id], kept[id]);
  assert.ok(places.more!.x > places.split1!.x);
});

test('a box keeps its place while its name is typed', () => {
  const before = drawn();
  const places = arrange(before, {});
  const after = drawn({ ...files, 'main.onsa': files['main.onsa'].replaceAll('filter2', 'low') });
  const next = arrange(after, follow(before, after, places));
  assert.equal(next.low, places.filter2);
  assert.equal(next.filter1, places.filter1);
  assert.equal('filter2' in next, false);
});

test('in the examples no wire crosses a box, and hardly one another', () => {
  const tree = example('first');
  for (const shape of check(tree).shapes) {
    const { boxes, wires } = diagramOf(shape, tree[shape.file]!);
    const places = arrange({ boxes, wires }, {});
    const rects = new Map(boxes.map((b) => [b.id, { ...places[b.id]!, ...sizeOf(b) }]));
    const router = new Router([...rects.values()]);
    const box = (id: string) => boxes.find((b) => b.id === id)!;
    const lines = wires.map((w) => {
      const path = router.route(outletAt(box(w.from), places[w.from]!, w.outlet), inletAt(places[w.to]!, w.inlet), `${w.from} ${w.outlet}`);
      return { w, points: Array.from({ length: (path.length - 1) / 3 }, (_, i) => path.slice(3 * i, 3 * i + 4)).flatMap(sampled) };
    });
    for (const { w, points } of lines) for (const [id, r] of rects) {
      const under = points.some((p) => p.x > r.x + 2 && p.x < r.x + r.width - 2 && p.y > r.y && p.y < r.y + r.height);
      assert.equal(under, false, `${shape.path}: ${w.from} -> ${w.to} under ${id}`);
    }
    let crossed = 0;
    lines.forEach((a, i) => lines.slice(0, i).forEach((b) => {
      if (a.w.from !== b.w.from && a.w.to !== b.w.to && meet(a.points, b.points)) crossed++;
    }));
    assert.ok(crossed <= 3, `${shape.path}: ${crossed}`);
  }
});

interface Point { x: number; y: number }
const sampled = (c: Point[]): Point[] => Array.from({ length: 21 }, (_, k) => {
  const t = k / 20;
  const f = [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3];
  return { x: c.reduce((s, p, i) => s + f[i]! * p.x, 0), y: c.reduce((s, p, i) => s + f[i]! * p.y, 0) };
});
function meet(a: Point[], b: Point[]): boolean {
  const side = (p: Point, q: Point, r: Point) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return a.some((p, i) => i > 0 && b.some((r, k) => {
    if (k === 0) return false;
    const [o, q] = [a[i - 1]!, b[k - 1]!];
    return side(o, p, q) * side(o, p, r) < 0 && side(q, r, o) * side(q, r, p) < 0;
  }));
}

test('a wire meets the box at its row', () => {
  const [box] = drawn().boxes.filter((b) => b.id === 'split1');
  const place = { x: 100, y: 200 };
  assert.deepEqual(outletAt(box!, place, 0), { x: 290, y: 214 });
  assert.deepEqual(outletAt(box!, place, 2), { x: 290, y: 200 + 28 + 33 });
  assert.deepEqual(inletAt(place, 0), { x: 100, y: 200 + 28 + 11 });
});

// ---- on the page ----

let page: Page;
const pages: Page[] = [];
beforeEach(async () => {
  page = await openPage();
  pages.push(page);
});
after(() => Promise.all(pages.map((p) => p.audio.close())));

async function open(tree: Tree = files) {
  const folder = new MemoryFolder('p', tree);
  await openAgain(folder);
  return folder;
}
async function openAgain(folder: MemoryFolder) {
  page.picks.push(folder);
  await page.click('button', 'フォルダを開く');
  await page.until(() => page.root.querySelector('.window, .box') !== null, 'a window');
}
const box = (id: string) => page.find(`.box[data-id="${id}"]`);
const ids = () => [...page.root.querySelectorAll('.box')].map((b) => b.getAttribute('data-id'));
const face = (id: string, name: string) => [...box(id).querySelectorAll<HTMLElement>('.faces [role=tab]')].find((t) => t.textContent === name)!.click();
const placeOf = (id: string) => [parseFloat(box(id).style.left), parseFloat(box(id).style.top)];
const kept = (folder: MemoryFolder) => readLayout(folder.files.get(LAYOUT)!);
const main = () => editorIn(page.find('.window[aria-label="main.main_patch"]'));
function drag(handle: Element, x: number, y: number) {
  const hand = (type: string, clientX: number, clientY: number) => handle.dispatchEvent(new PointerEvent(type, { clientX, clientY, pointerId: 1, button: 0, bubbles: true }));
  hand('pointerdown', 10, 10);
  hand('pointermove', 10 + x, 10 + y);
  hand('pointerup', 10 + x, 10 + y);
}

test('the diagram of a flow is a face of its window, follows the code and is kept', async () => {
  const folder = await open();
  await page.click('.window.front button', '図');
  assert.equal(ids().length, 10);
  assert.equal(page.root.querySelectorAll('.wire').length, 11);
  assert.equal(page.root.querySelectorAll('.wire.back').length, 1);
  // In the colours of the lines, whose words are in the bar below.
  assert.ok([...page.root.querySelectorAll('.wire')].every((w) => /^wire (?:sample|param|event|slow|fixed)/.test(w.getAttribute('class')!)));
  assert.ok(page.root.querySelector('.wire.param') && page.root.querySelector('.wire.sample'));
  assert.equal(page.find('.errors .legend').hidden, false);
  assert.deepEqual(['コード', '図', 'GUI'].map((t) => page.find('.window.front > .bar [role=tab]', t).getAttribute('aria-selected')), ['false', 'true', 'false']);
  assert.ok(page.find('.window.front').contains(page.find('.diagram')));

  const [x, y] = placeOf('osc1') as [number, number];
  const wire = () => page.find('.wire[data-from=osc1]').getAttribute('d');
  const before = wire();
  drag(box('osc1').querySelector('.head')!, 15, 40);
  assert.deepEqual(placeOf('osc1'), [x + 15, y + 40]);
  assert.notEqual(wire(), before);
  await page.app.save();
  assert.equal(kept(folder).windows[0]!.face, 'diagram');
  assert.deepEqual(kept(folder).boxes['main.main_patch']!.osc1, { x: x + 15, y: y + 40 });

  main().replace('let osc1 =', 'let source =');
  main().replace('(osc1 +', '(source +');
  await page.app.save();
  assert.deepEqual(placeOf('source'), [x + 15, y + 40]);
  await page.app.save();
  assert.deepEqual(kept(folder).boxes['main.main_patch']!.source, { x: x + 15, y: y + 40 });
  assert.equal('osc1' in kept(folder).boxes['main.main_patch']!, false);

  main().replace('filter~(filter1, 500.0)', 'filter~(source, 500.0)');
  await page.app.save();
  assert.ok(page.root.querySelector('.wire[data-from=source][data-to=filter2]'));

  // With an error of the syntax the last one stays.
  main().replace('split~(filter2)', 'split~(filter2');
  await page.app.save();
  assert.equal(ids().length, 10);
  assert.match(page.find('.tools').textContent!, /前の図/);
  main().replace('split~(filter2', 'split~(filter2)');
  await page.app.save();
  assert.doesNotMatch(page.find('.tools').textContent!, /前の図/);

  const places = ids().map((id) => [id, placeOf(id!)]);
  page = await openPage();
  pages.push(page);
  await openAgain(folder);
  assert.deepEqual(ids().map((id) => [id, placeOf(id!)]), places);
  await page.click('.window.front .close');
  assert.deepEqual(ids(), []);
  await page.app.save();
  assert.equal(Object.keys(kept(folder).boxes['main.main_patch']!).length, 10, 'for the next time');
});

test('an open box has the code of its part, and the wires stay on it', async () => {
  const folder = await open();
  await page.click('.window.front button', '図');
  assert.equal(box('back').querySelector('button'), null);
  const from = () => Number(/^M([\d.]+)/.exec(page.find('.wire[data-from=filter1]').getAttribute('d')!)![1]);
  const before = from();
  box('filter1').querySelector('button')!.click();
  // The knobs come first, when it has some.
  assert.deepEqual([...box('filter1').querySelectorAll('.faces [role=tab]')].map((t) => t.getAttribute('aria-selected')), ['true', 'false']);
  face('filter1', 'コード');
  const inside = editorIn(box('filter1'));
  assert.match(inside.text, /pub flow filter/);
  assert.equal(from() - before, 440 - 190);
  // Its text is that of the file, for every other box and window too.
  box('filter2').querySelector('button')!.click();
  face('filter2', 'コード');
  inside.replace('let z = y', 'let z = 0.5 * y');
  assert.match(editorIn(box('filter2')).text, /0\.5 \* y/);
  assert.equal(page.app.unsaved, true);
  await page.app.save();
  assert.match(folder.files.get('parts.onsa')!, /0\.5 \* y/);
  assert.equal(editorIn(box('filter1')).view, inside.view, 'the editor stays through a check');
  drag(box('filter1').querySelector('.corner')!, 20, 30);
  await page.app.save();
  const { width, height } = kept(folder).boxes['main.main_patch']!.filter1!;
  assert.deepEqual([width, height], [460, 310]);
  box('filter1').querySelector('button')!.click();
  assert.equal(box('filter1').querySelector('.cm-editor'), null);
  assert.equal(from(), before);
});

test('a box that is chosen shows its line', async () => {
  await open();
  await page.click('.window.front button', '図');
  box('split1').querySelector<HTMLElement>('.head')!.click();
  assert.equal(box('split1').classList.contains('chosen'), true);
  await page.click('.actions button', '行を見る');
  assert.equal(main().selected, 'let split1 = split~(filter2)');
  assert.equal(page.find('.window.front [aria-selected=true]').textContent, 'コード');
});

test('a diagram that was open with a broken flow gets its places when it is mended', async () => {
  const places: Places = Object.fromEntries(drawn().boxes.map((b, i) => [b.id, { x: 10 * i, y: 60 * i }]));
  await open({
    ...edited('split~(filter2)', 'split~(filter2'),
    [LAYOUT]: JSON.stringify({ version: 1, windows: [{ flow: 'main.main_patch', x: 900, y: 0, width: 500, height: 400 }], diagram: 'main.main_patch', boxes: { 'main.main_patch': places } }),
  });
  assert.deepEqual(ids(), []);
  main().replace('split~(filter2', 'split~(filter2)');
  await page.app.save();
  assert.deepEqual(placeOf('split1'), [70, 420]);
});

test('a compiler of the version before is told', async () => {
  const told: (string | undefined)[] = [];
  // The patch of before gave one value for a `let`.
  const answer = request({ cmd: 'check', files, flows: true });
  const before = { ...answer, flows: answer.flows!.map((f) => ({ ...f, lets: f.lets.map((l) => ({ ...l, value: l.value[0] })) })) } as unknown as Answer;
  await new Checker({ request: async () => before }, () => files, (r) => told.push(r.failure)).now();
  assert.match(told[0]!, /npm run compiler/);
});

// ---- changes from the diagram ----

const dot = (id: string, side: 'in' | 'out', port = 0) => box(id).querySelectorAll(`.dot.${side}`)[port]!;
/** From one dot to the other, as a hand does. */
function wire(from: Element, to: Element) {
  const at = (e: Element) => {
    const b = e.closest<HTMLElement>('.box')!;
    const row = [...b.querySelectorAll('.row')].indexOf(e.closest('.row')!);
    return { x: parseFloat(b.style.left) + (e.classList.contains('out') ? parseFloat(b.style.width) : 0), y: parseFloat(b.style.top) + (row < 0 ? 14 : 39 + 22 * row) };
  };
  const [a, b] = [at(from), at(to)];
  drag(from, b.x - a.x + 3, b.y - a.y - 2);
}
const text = () => main().text;
const settled = (holds: () => boolean, what: string) => page.until(holds, what);
/** The keys of the page come from the document, and the place they were pressed in with them. */
function keyIn(e: Element, key: string, more: KeyboardEventInit = {}) {
  const heard = (k: Event) => page.app.key(k as KeyboardEvent);
  document.addEventListener('keydown', heard);
  e.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }));
  document.removeEventListener('keydown', heard);
}
const diagram = () => page.find('.diagram');

test('a wire drawn by hand is in the code, is heard, and one undo takes it back', async () => {
  await open();
  await page.click('.window.front button', '図');
  await page.click('.window.front .play');
  await settled(() => page.audio.sounds.length === 1, 'a sound');
  const before = text();
  wire(dot('spare', 'out'), dot('filter2', 'in'));
  await settled(() => text().includes('filter~(filter1 + spare, 500.0)'), 'the wire in the code');
  assert.equal(text().includes('let _ = spare'), false);
  await settled(() => page.root.querySelector('.wire[data-from=spare][data-to=filter2]') !== null, 'the wire');
  await settled(() => page.audio.sounds.length === 2, 'the new sound');
  const places = ids().map((id) => placeOf(id!).join());
  // The other way round, from the inlet.
  wire(dot('cutoff', 'out'), dot('filter2', 'in', 1));
  await settled(() => text().includes('filter~(filter1 + spare, cutoff)'), 'the second one');
  assert.deepEqual(ids().map((id) => placeOf(id!).join()), places, 'nothing moves');

  keyIn(diagram(), 'z', { code: 'KeyZ', metaKey: true });
  await settled(() => text().includes('spare, 500.0)'), 'the undo');
  keyIn(diagram(), 'z', { code: 'KeyZ', metaKey: true });
  await settled(() => text() === before, 'both undone');
  keyIn(diagram(), 'z', { code: 'KeyZ', metaKey: true, shiftKey: true });
  await settled(() => text().includes('filter1 + spare, 500.0)'), 'the redo');
  // The same history as in the editor.
  main().press('z', { code: 'KeyZ', ctrlKey: true });
  assert.equal(text(), before);
  await page.click('.window.front .play');
});

test('a wire and a box are taken away, and a box that comes back stands where it was', async () => {
  await open();
  await page.click('.window.front button', '図');
  page.root.querySelector('.grip[data-from=cutoff]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  assert.equal(page.find('.actions').textContent, '線を外す');
  await page.click('.actions button', '線を外す');
  // The part has a default for its knob, but the wire was cut and not the box made anew.
  await settled(() => /filter~\(osc1 \+ 0\.5 \* back, 0\.0\)/.test(text()), 'no wire');
  const place = placeOf('filter1');
  box('filter1').querySelector<HTMLElement>('.head')!.click();
  keyIn(diagram(), 'Delete');
  await settled(() => !ids().includes('filter1'), 'no box');
  assert.match(text(), /filter~\(0\.0, 500\.0\)/);
  keyIn(diagram(), 'z', { code: 'KeyZ', ctrlKey: true });
  await settled(() => ids().includes('filter1'), 'the box again');
  assert.deepEqual(placeOf('filter1'), place);
});

test('a new box, its name and a number', async () => {
  const folder = await open();
  await page.click('.window.front button', '図');
  const choice = page.find('.tools select') as HTMLSelectElement;
  assert.deepEqual([...choice.options].map((o) => o.value), ['', 'parts.osc~', 'parts.filter~', 'parts.split~', 'expr', 'playhead', 'prev', 'delay', 'vdelay']);
  choice.value = 'parts.filter~';
  choice.dispatchEvent(new Event('change'));
  await settled(() => ids().includes('filter3'), 'the box');
  assert.equal(box('filter3').classList.contains('chosen'), true);

  const place = placeOf('filter3');
  keyIn(diagram(), 'Enter');
  const field = page.find('input.ask') as HTMLInputElement;
  assert.equal(field.value, 'filter3');
  field.value = 'bright';
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settled(() => ids().includes('bright'), 'the name');
  assert.deepEqual(placeOf('bright'), place);
  assert.equal(page.root.querySelector('input.ask'), null);

  box('bright').querySelectorAll('.row')[1]!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  const value = page.find('input.ask') as HTMLInputElement;
  assert.equal(value.value, '800.0');
  value.value = '1200.0';
  value.dispatchEvent(new Event('blur'));
  await page.app.save();
  await page.app.save();
  assert.match(folder.files.get('main.onsa')!, /let bright = filter~\(0\.0, 1200\.0\)\n  let _ = bright\n/);
  keyIn(diagram(), 'z', { code: 'KeyZ', metaKey: true });
  await settled(() => box('bright').textContent!.includes('800.0'), 'the undo');
});

test('a wire that is let go beside every box is gone', async () => {
  await open();
  await page.click('.window.front button', '図');
  const hand = (type: string, by: number, e: EventTarget = dot('osc1', 'out')) => e.dispatchEvent(new PointerEvent(type, { clientX: by, clientY: by, pointerId: 1, button: 0, bubbles: true }));
  const loose = () => page.root.querySelector('.loose');
  hand('pointerdown', 0);
  hand('pointermove', -300);
  assert.ok(loose());
  hand('pointerup', -300);
  assert.equal(loose(), null);
  // The box is drawn anew while the hand has the wire: the browser then tells the page, and not the dot that is gone.
  hand('pointerdown', 0);
  hand('pointermove', -300);
  await page.app.save();
  assert.ok(loose());
  hand('pointerup', -300, document.body);
  assert.equal(loose(), null);
});

test('a flow gets an input in the diagram, and so do those that call it; one undo takes both back', async () => {
  await open();
  const [before, parts] = [text(), page.app.source('parts.onsa')!];
  await page.click('.sidebar button', 'filter');
  await page.click('.window.front button', '図');
  const windowOf = () => page.root.querySelector<HTMLElement>('.window[aria-label="parts.filter"]')!;
  const kinds = page.find('.tools select[aria-label="入力を足す"]') as HTMLSelectElement;
  kinds.value = 'knob';
  kinds.dispatchEvent(new Event('change'));
  await settled(() => page.root.querySelector('input.ask') !== null, 'the field for the name');
  const field = page.find('input.ask') as HTMLInputElement;
  assert.equal(field.value, 'knob');
  field.value = 'depth';
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settled(() => ids().includes('depth'), 'the name');
  assert.match(text(), /filter~\(osc1 \+ 0\.5 \* back, cutoff, 0\.5\)/);
  assert.equal(page.find('.errors h2').textContent, '誤りはありません');

  const max = windowOf().querySelector<HTMLInputElement>('.range input.max')!;
  assert.equal(max.value, '1.0');
  max.value = '4';
  max.dispatchEvent(new Event('change'));
  await settled(() => /max: 4\.0, default: 0\.5\) depth/.test(page.app.source('parts.onsa')!), 'the range');
  await settled(() => max.value === '4.0', 'as in the code');
  for (let i = 0; i < 3; i++) keyIn(windowOf().querySelector('.diagram')!, 'z', { code: 'KeyZ', metaKey: true });
  await settled(() => page.app.source('parts.onsa') === parts, 'the undo');
  assert.equal(text(), before);
  keyIn(windowOf().querySelector('.diagram')!, 'z', { code: 'KeyZ', metaKey: true, shiftKey: true });
  await settled(() => page.app.source('parts.onsa')!.includes('knob: F32'), 'the redo');
  assert.notEqual(text(), before);
});

test('what cannot be is said, and the code stays', async () => {
  await open();
  await page.click('.window.front button', '図');
  const before = text();
  wire(dot('osc1', 'out'), dot('filter2', 'in', 1));
  await settled(() => /つまみ/.test(page.find('.notice').textContent!), 'the reason');
  assert.equal(text(), before);
  // Beside every box.
  drag(dot('osc1', 'out'), -500, -500);
  assert.equal(text(), before);
});

test('the knob of a part is heard at once, is written when it is let go, and makes no gap', async () => {
  // A saw that stays in its range.
  const parts = files['parts.onsa'].replace('let q = p + f0 / sample_rate()', 'let r = p + f0 / sample_rate()\n  let q = if r >= 1.0 { r - 1.0 } else { r }');
  const folder = await open({ ...files, 'parts.onsa': parts, 'main.onsa': files['main.onsa'].replace('osc~(pitch)', 'osc~(900.0)') });
  await page.click('.window.front button', '図');
  await page.click('.window.front .play');
  await settled(() => page.find('.window.front .play').classList.contains('on'), 'a sound');
  const level = async () => {
    await page.audio.render(400);
    const [left] = [...(await page.audio.render(400)).values()].at(-1)!;
    return Math.max(...left) - Math.min(...left);
  };
  const before = await level();
  box('filter2').querySelector('button')!.click();
  const dial = () => box('filter2').querySelector('.knob[data-id=".filter2.cutoff"] .dial')!;
  assert.equal(dial().getAttribute('aria-valuenow'), '500');
  const hand = (type: string, clientY: number) => dial().dispatchEvent(new PointerEvent(type, { clientY, pointerId: 1, button: 0 }));
  hand('pointerdown', 300);
  hand('pointermove', 290);
  const held = dial();
  hand('pointermove', 100);
  const code = () => page.app.source('main.onsa')!;
  assert.match(code(), /filter~\(filter1, 500\.0\)/, 'not while it is held');
  assert.ok(await level() > 3 * before, 'heard already');
  hand('pointerup', 100);
  await settled(() => /filter~\(filter1, 8000\.0\)/.test(code()), 'the number in the code');
  await page.app.save();
  assert.equal(dial(), held);
  assert.equal(page.audio.sounds.length, 1, 'the same sound goes on');
  assert.match(folder.files.get('main.onsa')!, /8000\.0/);

  keyIn(diagram(), 'z', { code: 'KeyZ', metaKey: true });
  await settled(() => dial().getAttribute('aria-valuenow') === '500', 'the undo');
  const after = await level();
  assert.ok(Math.abs(after - before) < 0.2 * before, `${after} as ${before}`);
  assert.equal(page.audio.sounds.length, 1);

  // A knob of the flow itself is the same here and there.
  box('filter1').querySelector('button')!.click();
  assert.match(box('filter1').querySelector('.knobs')!.textContent!, /= cutoff/);
  await page.click('.window.front .play');
  assert.equal(page.find('.window.front .play').textContent, '▶ 鳴らす');
});

test('a knob of a part becomes one of the flow', async () => {
  await open();
  await page.click('.window.front button', '図');
  box('filter2').querySelector('button')!.click();
  box('filter2').querySelector<HTMLElement>('button.out')!.click();
  await settled(() => text().includes('filter~(filter1, filter2_cutoff)'), 'the code');
  assert.match(text(), /  cutoff: F32 at param,\n  @param\(min: 20\.0, max: 8000\.0, default: 500\.0, id: "filter2\.cutoff"\)\n  filter2_cutoff: F32 at param,\n\) ->/);
  await settled(() => ids().includes('filter2_cutoff'), 'the input');
  await settled(() => /= filter2_cutoff/.test(box('filter2').textContent!), 'the knob of the flow');
});

test('each window has its own diagram, and a part is opened from one', async () => {
  const folder = await open();
  await page.click('.window.front button', '図');
  box('filter1').querySelector<HTMLElement>('.head')!.click();
  await page.click('.actions button', '別に開く');
  assert.equal(page.find('.window.front').getAttribute('aria-label'), 'parts.filter');
  await page.click('.window.front button', '図');
  const inside = (label: string) => [...page.root.querySelectorAll(`.window[aria-label="${label}"] .box`)].map((b) => b.getAttribute('data-id'));
  assert.equal(inside('main.main_patch').length, 10);
  assert.ok(inside('parts.filter').includes('cutoff'));
  // The keys go to the diagram that they are pressed in.
  const first = page.find('.window[aria-label="main.main_patch"]');
  const before = text();
  first.querySelector<HTMLElement>('.box[data-id=spare] .head')!.click();
  keyIn(first.querySelector('.diagram')!, 'Delete');
  await settled(() => !inside('main.main_patch').includes('spare'), 'the box is gone');
  assert.notEqual(text(), before);
  drag(page.find('.window[aria-label="parts.filter"] .box[data-id=cutoff] .head'), 5, 5);
  await page.app.save();
  assert.deepEqual(Object.keys(kept(folder).boxes).sort(), ['main.main_patch', 'parts.filter']);
});

test('the hand moves a box as far as it goes itself, however large the diagram is seen', async () => {
  await open();
  await page.click('.window.front button', '図');
  const scroll = page.find('.wiring');
  const wheel = Object.assign(new Event('wheel', { bubbles: true, cancelable: true }), { ctrlKey: true, deltaY: 200 * Math.LN2, clientX: 0, clientY: 0 });
  scroll.dispatchEvent(wheel);
  assert.equal(wheel.defaultPrevented, true);
  assert.equal(page.find('[aria-label=図の大きさ]').textContent, '50%');
  assert.match(page.find('.diagram').style.transform, /scale\(0\.5/);
  const [x, y] = placeOf('osc1') as [number, number];
  drag(box('osc1').querySelector('.head')!, 10, 20);
  assert.deepEqual(placeOf('osc1'), [x + 20, y + 40]);
});

test('a new flow becomes the parent of others, by the hand alone, and the windows say who is in whom', async (t) => {
  const folder = await open(example('first'));
  Object.assign(globalThis, { prompt: () => 'patch' });
  t.after(() => Object.assign(globalThis, { prompt: undefined }));
  await page.click('.sidebar [aria-label="新しい flow"]');
  await settled(() => ids().includes('_out'), 'the diagram of the new flow');
  const front = () => page.find('.window.front');
  assert.equal(front().getAttribute('aria-label'), 'patch.patch');
  const code = () => page.app.source('patch.onsa')!;
  const add = async (what: string, id: string) => {
    const choice = page.find('.tools select') as HTMLSelectElement;
    choice.value = what;
    choice.dispatchEvent(new Event('change'));
    await settled(() => ids().includes(id), id);
  };
  await add('keys.keys~', 'keys1');
  await add('echo.echo~', 'echo1');
  // The keyboard comes from the parent.
  assert.match(code(), /pub flow patch\(m: midi\.Message at event\)/);
  assert.ok(page.root.querySelector('.window.front .wire[data-from=m][data-to=keys1]'));
  wire(dot('keys1', 'out'), dot('echo1', 'in'));
  await settled(() => /echo~\(keys1,/.test(code()), 'child to child');
  wire(dot('echo1', 'out'), dot('_out', 'in'));
  await settled(() => /\n  echo1\n}/.test(code()), 'to the output');
  await page.click('.window.front .play');
  await settled(() => page.find('.window.front .play').classList.contains('on'), 'a sound');
  // A key on the parent sounds in the child.
  await page.click('.window.front button', 'GUI');
  keyIn(page.find('.window.front .gui-face'), 'a', { code: 'KeyA' });
  await page.audio.render(4);
  const [left] = [...(await page.audio.render(400)).values()].at(-1)!;
  assert.ok(Math.max(...left) > 0.01, 'the key is heard');
  await page.click('.window.front button', '図');

  const windowOf = (path: string) => page.root.querySelector<HTMLElement>(`.window[aria-label="${path}"]`)!;
  assert.equal(windowOf('patch.patch').querySelector('.parents')!.textContent, '');
  box('keys1').querySelector<HTMLElement>('.head')!.click();
  await page.click('.actions button', '別に開く');
  assert.equal(windowOf('keys.keys').querySelector('.parents')!.textContent, 'patch ▸');
  assert.equal(windowOf('patch.patch').dataset.role, 'parent');
  await page.click('.window.front .parents button', 'patch');
  assert.equal(front().getAttribute('aria-label'), 'patch.patch');
  assert.equal(windowOf('keys.keys').querySelector('.role')!.textContent, '子');
  // The box and the window have one colour.
  const hue = (e: Element) => /--hue: ?(\d+)/.exec(e.querySelector('.mark')!.getAttribute('style')!)![1];
  assert.equal(hue(box('keys1')), hue(windowOf('keys.keys').querySelector('.own')!));
  assert.notEqual(hue(box('keys1')), hue(box('echo1')));
  box('echo1').querySelector<HTMLElement>('.head')!.click();
  assert.equal(windowOf('keys.keys').classList.contains('picked'), false);
  box('keys1').querySelector<HTMLElement>('.head')!.click();
  assert.equal(windowOf('keys.keys').classList.contains('picked'), true);
  // A child cannot have its parent in it.
  const choices = (path: string) => [...windowOf(path).querySelectorAll('.tools option')].map((o) => (o as HTMLOptionElement).value);
  assert.ok(choices('patch.patch').includes('voice.voice~'));
  [...windowOf('keys.keys').querySelectorAll('button')].find((b) => b.textContent === '図')!.click();
  assert.ok(choices('keys.keys').includes('echo.echo~'));
  assert.equal(choices('keys.keys').includes('patch.patch~'), false);
  assert.equal(folder.files.get('patch.onsa')!.includes('keys1'), false, 'not saved yet');
});
