// The knobs that a struct, an array and an enum have (onsalang M11-05), with the example `knobs`.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { FlowRunner } from '../src/audio/runner.ts';
import { LineRunner, valueAt } from '../src/audio/lines.ts';
import type { Knob } from '../src/audio/table.ts';
import { fit, namesAlong, readKnobs, readTable, restOf } from '../src/audio/table.ts';
import type { Tree } from '../src/compiler/protocol.ts';
import { KNOBS } from '../src/host/paths.ts';
import { readKnobFile } from '../src/project/knob-file.ts';
import { MemoryFolder } from '../src/project/memory.ts';
import { cornersOf } from '../src/ui/line-view.ts';
import { show, stepped } from '../src/ui/knob.ts';
import { framesOf, nameOf } from '../src/window/board.ts';
import { withDefault } from '../src/wiring/defaults.ts';
import type { Step } from '../src/wiring/edit.ts';
import { Trouble, edit } from '../src/wiring/edit.ts';
import type { Kind } from '../src/wiring/kinds.ts';
import { gather, scatter } from '../src/wiring/gather.ts';
import { firstOf, kindOf, kindsOf, leavesOf, literal, placesIn, withWord, wordIn } from '../src/wiring/kinds.ts';
import { withKnobs } from '../src/wiring/knobs.ts';
import { numberAt } from '../src/wiring/numbers.ts';
import { audition, check, example, single } from './compiler.ts';
import type { Page } from './page.ts';
import { openPage } from './page.ts';

const pages: Page[] = [];
after(() => Promise.all(pages.map((p) => p.audio.close())));

const TOML = '[package]\nname = "p"\nedition = "2026"\n';
const KINDS = `pub enum Mode: Ordinal {
  /// 低い方
  Low,
  @param(label: "Band, pass") // with a comma
  Band,
  High,
}

pub struct Env {
  @param(min: 0.001, max: 5.0, default: 0.01, unit: "s", scale: "log")
  attack: F32,
  @param(default: Mode.High)
  mode: Mode,
}

pub flow filter(
  x: F32 at sample,
  @param(default: Mode.Band)
  mode: Mode at param,
  env: Env at param,
  @param(min: 0.0, max: 1.0, default: [0.25, 0.5])
  taps: [F32; 2] at param,
) -> F32 at sample {
  match mode {
    Mode.Low => x,
    _ => x * env.attack * taps[0],
  }
}
`;
const MAIN = `use kinds.{Env, Mode, filter}

pub struct Band {
  // the pitch, in Hz
  @param(min: 20.0, max: 20000.0, default: 1000.0, unit: "Hz", label: "Freq")
  freq: F32,
  @param(min: -24.0, max: 24.0, default: 0.0)
  gain: F32,
}

@export
pub flow strip(
  x: F32 at sample,
  @param(min: 0.0, max: 2.0, default: 1.0)
  level: F32 at param,
  @param(default: Mode.Low)
  mode: Mode at param,
  @param(label: "EQ")
  eq: [Band; 2] at param,
  @param(default: [false; 4])
  steps: [Bool; 4] at param,
  env: Env at param,
) -> F32 at sample {
  let a = filter~(x, Mode.Band, Env { attack: 0.2, mode: Mode.High }, [0.5, level])
  let b = filter~(a, mode, env, [0.5; 2])
  if steps[1] { b * eq[1].gain } else { b }
}
`;
const files: Tree = {
  'onsa.toml': TOML, 'kinds.onsa': KINDS, 'main.onsa': MAIN,
  // It names the enum in no way, and calls a flow that has one of it in its body.
  'top.onsa': 'use kinds.Env\nuse main.{Band, strip}\n\nconst E: Env = Env.default()\n\npub flow top(x: F32 at sample, e: Env at param, b: [Band; 2] at param) -> F32 at sample {\n  1.0 * x\n}\n',
};
const plain: Tree = { ...files, 'top.onsa': 'use main\n\npub flow top(x: F32 at sample, now: main.strip.Params at param) -> F32 at sample {\n  main.strip~(x, now.level, now.mode, now.eq, now.steps, now.env)\n}\n' };

const shapeOf = (t: Tree, path: string) => {
  const { shapes, diagnostics } = check(t);
  assert.deepEqual(diagnostics.map((d) => `${d.span.file}:${d.span.line} ${d.message}`), []);
  return { shapes, shape: shapes.find((s) => s.path === path)! };
};
const tableOf = (t: Tree, path: string) => readTable(new WebAssembly.Module(audition(t, path))).flows[0]!;
const knobsOf = (t: Tree, path: string) => readKnobs(tableOf(t, path));
const { shape, shapes } = shapeOf(plain, 'main.strip');
const knobs = knobsOf(plain, 'main.strip');
const knob = (id: string, all: readonly Knob[] = knobs) => all.find((k) => k.id === id)!;

test('each value in a struct and an array is a knob, and an enum is one with names', () => {
  assert.deepEqual(knobs.map((k) => [k.path, k.group, k.label, k.kind, k.initial]), [
    ['level', '', 'level', 'float', 1], ['mode', '', 'mode', 'choice', 0],
    ['eq.0.freq', 'EQ 1', 'Freq', 'float', 1000], ['eq.0.gain', 'EQ 1', 'gain', 'float', 0], ['eq.1.freq', 'EQ 2', 'Freq', 'float', 1000], ['eq.1.gain', 'EQ 2', 'gain', 'float', 0],
    ['steps.0', '', 'steps 1', 'bool', 0], ['steps.1', '', 'steps 2', 'bool', 0], ['steps.2', '', 'steps 3', 'bool', 0], ['steps.3', '', 'steps 4', 'bool', 0],
    ['env.attack', 'env', 'attack', 'float', 0.01], ['env.mode', 'env', 'mode', 'choice', 2],
  ]);
  assert.ok(knobs.every((k) => k.input === k.path.split('.')[0]));
  const mode = knob('mode');
  assert.deepEqual(mode.choices, [{ value: 0, label: 'Low' }, { value: 1, label: 'Band, pass' }, { value: 2, label: 'High' }]);
  assert.deepEqual([show(mode, 1), nameOf(knob('eq.1.freq'))], ['Band, pass', 'EQ 2 / Freq']);
  // What is no variant is the first value, and not the nearest one; the hand stops at the ends.
  assert.deepEqual([fit(knob('env.mode'), 1), fit(knob('env.mode'), 3), fit(knob('env.mode'), -1), fit(knob('env.mode'), NaN)], [1, 2, 2, 2]);
  assert.deepEqual([stepped(mode, 2, 1, false, false), stepped(mode, 0, -1, true, false), stepped(mode, 0, 1, false, false)], [2, 0, 1]);
});

test('a knob without a default stands where it may, in the sound as for the eye', () => {
  const t = single(`pub enum Mode: Ordinal { A, B }
pub struct P {
  @param(min: 2.0, max: 3.0)
  up: F32,
  @param(min: -5, max: -2)
  down: I32,
  bare: F32,
  list: [F32; 2],
  m: Mode,
}
pub flow f(p: P at param, q: [P; 2] at param) -> F32 at sample {
  p.up + 10.0 * F32.from(p.down) + p.bare + p.list[1]
}
`);
  const table = tableOf(t, 'main.f');
  assert.deepEqual(table.params!.fields.slice(0, 6).map(restOf), [2, -2, 0, 0, 0, 0]);
  const all = readKnobs(table);
  assert.deepEqual(all.slice(0, 6).map((k) => [k.id, k.group, k.label, k.initial, k.ranged]), [
    ['p.up', 'p', 'up', 2, true], ['p.down', 'p', 'down', -2, true], ['p.bare', 'p', 'bare', 0, false], ['p.list.0', 'p', 'list 1', 0, false], ['p.list.1', 'p', 'list 2', 0, false], ['p.m', 'p', 'm', 0, true]]);
  assert.deepEqual(namesAlong('q.1.list.0'), { group: 'q 2/list 1'.split('/')[0], label: 'list 1' });
  const runner = new FlowRunner(new WebAssembly.Module(audition(t, 'main.f')), table, 48000, 8);
  runner.process(1);
  const out = new Float32Array(1);
  runner.readOutput(0, out, 1);
  assert.equal(out[0], 2 - 20);
});

test('a line jumps from one name to the next', () => {
  const k = knob('mode');
  const points = [[0, 0], [4, 2], [8, 1]] as const;
  assert.deepEqual([0, 3.9, 4, 7.9, 8, 9].map((at) => valueAt(points, k, at)), [0, 0, 2, 2, 1, 1]);
  assert.deepEqual(cornersOf(points, k, 10), [[0, 1], [0, 1], [0, 1], [4, 1], [4, 0], [8, 0], [8, 0.5], [10, 0.5], [10, 0.5]]);
  assert.ok(new LineRunner(k, points));
});

test('what stands together: a struct in a frame, an array in a row', () => {
  assert.deepEqual(framesOf(knobs).map((f) => [f.title, ...f.rows.map((r) => (r.marks ? `${r.title}: ${r.marks.join(' ')}` : r.knobs[0]!.label))]),
    [['', 'level', 'mode', 'steps: 1 2 3 4'], ['EQ 1', 'Freq', 'gain'], ['EQ 2', 'Freq', 'gain'], ['env', 'attack', 'mode']]);
  const deep = knobsOf(single('pub struct In {\n  @param(min: 0.0, max: 1.0)\n  a: [F32; 2],\n}\npub struct Out {\n  inner: In,\n  @param(default: [[false; 2]; 2], label: "S")\n  s: [[Bool; 2]; 2],\n}\npub flow f(o: Out at param) -> F32 at sample {\n  o.inner.a[0]\n}\n'), 'main.f');
  assert.deepEqual(framesOf(deep).map((f) => [f.title, ...f.rows.map((r) => `${r.title}: ${r.marks?.join(' ')}`)]), [['o / inner', 'a: 1 2'], ['o', 'S 1: 1 2', 'S 2: 1 2']]);
});

test('a type is read from its declaration, and its values from the words of the code', () => {
  const kind = kindOf(shape, shape.inputs.findIndex((i) => i.name === 'eq'), plain)!;
  assert.deepEqual(leavesOf(kind, 'eq', { label: '"EQ"' }).map((l) => [l.way.join('.'), l.group, l.label]), [['eq.0.freq', 'EQ 1', 'Freq'], ['eq.0.gain', 'EQ 1', 'gain'], ['eq.1.freq', 'EQ 2', 'Freq'], ['eq.1.gain', 'EQ 2', 'gain']]);
  const text = '[Band { freq: 2.0, gain: G }, main.Band { gain: -1.0, freq: f(1, "a, b") }]';
  assert.deepEqual(placesIn(text, kind).map((p) => [p.way.join('.'), text.slice(p.from, p.to)]), [['0.freq', '2.0'], ['1.gain', '-1.0']]);
  assert.deepEqual([wordIn(text, kind, ['0', 'freq']), wordIn(text, kind, ['0', 'gain']), wordIn('[Band { freq: 3.0, gain: 1.0 }; 2]', kind, ['1', 'freq'])], ['2.0', undefined, '3.0']);
  assert.equal(withWord('[Band { freq: 3.0, gain: 1.0 }; 2]', kind, ['1', 'gain'], () => '9.0'), '[Band { freq: 3.0, gain: 1.0 }, Band { freq: 3.0, gain: 9.0 }]');
  assert.equal(withWord(text, kind, ['0', 'gain'], () => '9.0'), undefined, 'the name of a constant stays');
  // The outermost default counts.
  const keys = { default: '[Band { freq: 2.0, gain: G }; 2]' };
  assert.deepEqual([firstOf(kind, keys, ['0', 'freq']), firstOf(kind, keys, ['0', 'gain']), firstOf(kind, undefined, ['1', 'freq'])], ['2.0', '0.0', '1000.0']);
  assert.equal(literal(kind, (_, name) => name, (way) => firstOf(kind, undefined, way)), '[Band { freq: 1000.0, gain: 0.0 }; 2]');
  const kinds = kindsOf(plain);
  assert.equal((kinds.of('kinds.Env', 'main') as Kind & { is: 'struct' }).fields[1]!.kind.is, 'enum', 'as the file of the struct names it');
  for (const none of ['Nothing', 'kinds.filter', 'std.midi.Message', '[Band; N]', '()']) assert.equal(kinds.of(none, 'main'), undefined, none);
  const odd = kindsOf(single('const N: U32 = 3\npub struct A { priv x: F32 }\npub struct B[T] { x: T }\npub struct C { x: [F32; N], y: A }\npub struct D { x: [F32; N] }\npub enum E { A(F32), B }\npub enum F { A(F32) }\n'));
  assert.deepEqual(['A', 'B', 'C', 'F'].map((ty) => odd.of(ty, 'main')), [undefined, undefined, undefined, undefined]);
  assert.deepEqual([odd.of('D', 'main'), odd.of('E', 'main')], [
    { is: 'struct', module: 'main', name: 'D', fields: [{ name: 'x', kind: { is: 'array', of: { is: 'number', ty: 'F32' }, count: 3 } }] },
    { is: 'enum', module: 'main', name: 'E', variants: [{ name: 'B', label: 'B' }], knob: false }]);
});

test('the value of a knob becomes the default, where only this input has it', () => {
  let now = plain;
  const set = (id: string, value: number) => {
    const { shape } = shapeOf(now, 'main.strip');
    const all = knobsOf(now, 'main.strip');
    const done = withDefault(shape, knob(id, all), now, value)!;
    now = { ...now, 'main.onsa': done.text };
    const after = knobsOf(now, 'main.strip');
    assert.equal(knob(id, after).initial, done.value);
    assert.deepEqual(after.filter((k) => k.id !== id).map((k) => k.initial), all.filter((k) => k.id !== id).map((k) => k.initial), 'the others stay');
    return now['main.onsa']!.split('\n');
  };
  assert.ok(set('mode', 1).includes('  @param(default: Mode.Band)'));
  assert.ok(set('eq.1.freq', 440).includes('  @param(label: "EQ", default: [Band { freq: 1000.0, gain: 0.0 }, Band { freq: 440.0, gain: 0.0 }])'));
  assert.ok(set('eq.0.gain', -3).includes('  @param(label: "EQ", default: [Band { freq: 1000.0, gain: -3.0 }, Band { freq: 440.0, gain: 0.0 }])'));
  assert.ok(set('steps.2', 1).includes('  @param(default: [false, false, true, false])'));
  assert.ok(set('env.mode', 0).includes('  @param(default: Env { attack: 0.01, mode: Mode.Low })'));
  assert.equal(now['kinds.onsa'], KINDS);

  // A file that does not name the types yet, a name in the place of a value, and a type that no other file can say.
  const far: Tree = { ...files, 'top.onsa': 'use kinds\nuse main.strip\n\nconst E: F32 = 0.5\n\npub flow top(x: F32 at sample, p: kinds.Env at param, @param(min: 0.0, max: 1.0, default: E) k: F32 at param) -> F32 at sample {\n  p.attack * k * x\n}\n' };
  const top = shapeOf(far, 'top.top').shape;
  const all = knobsOf(far, 'top.top');
  assert.match(withDefault(top, knob('p.attack', all), far, 2)!.text, /, @param\(default: kinds\.Env \{ attack: 2\.0, mode: kinds\.Mode\.High \}\) p: kinds\.Env at param/);
  assert.equal(withDefault(top, knob('k', all), far, 1), undefined);
});

test('what the code gives to a box turns while it sounds, also in a struct, an array and as a name', () => {
  const heard = withKnobs(shape, shapes, plain);
  assert.deepEqual(heard.parts.map((p) => [p.id, p.value, p.knob.kind, p.knob.group]), [
    ['.a.mode', 1, 'choice', ''], ['.a.env.attack', 0.2, 'float', 'env'], ['.a.env.mode', 2, 'choice', 'env'], ['.a.taps.0', 0.5, 'float', '']]);
  assert.deepEqual([heard.parts[1]!.knob.unit, heard.parts[1]!.knob.max, heard.parts[3]!.knob.initial], ['s', 5, 0.25]);
  assert.match(heard.files['main.onsa']!, /let a = filter~\(x, a_mode, Env \{ attack: a_env_attack, mode: a_env_mode \}, \[a_taps_0, level\]\)/);
  // Who calls it gets a word for each, and the names for them, on the same lines.
  assert.match(heard.files['top.onsa']!, /main\.strip~\(Mode\.Low, 0\.0, Mode\.Low, 0\.0, x,[^]*\nuse kinds\.Mode\n$/);
  assert.ok(audition(heard.files, 'main.strip').length > 0);
  // Another value, and the same copy.
  const other = { ...plain, 'main.onsa': MAIN.replace('x, Mode.Band, Env { attack: 0.2', 'x, Mode.Low, Env { attack: 0.3') };
  const { shape: s, shapes: all } = shapeOf(other, 'main.strip');
  assert.deepEqual(withKnobs(s, all, other).files, heard.files);

  const turn = (index: number, id: string, value: number) => edit(shape, plain, { do: 'turn', to: { box: 'a', port: index }, knob: heard.parts.find((p) => p.id === id)!.knob, value }, shapes).text.split('\n').find((l) => l.includes('let a ='))!.trim();
  assert.equal(turn(1, '.a.mode', 0), 'let a = filter~(x, Mode.Low, Env { attack: 0.2, mode: Mode.High }, [0.5, level])');
  assert.equal(turn(2, '.a.env.mode', 1), 'let a = filter~(x, Mode.Band, Env { attack: 0.2, mode: Mode.Band }, [0.5, level])');
  assert.equal(turn(3, '.a.taps.0', 0.75), 'let a = filter~(x, Mode.Band, Env { attack: 0.2, mode: Mode.High }, [0.75, level])');

  const at = MAIN.indexOf('0.2, mode');
  assert.deepEqual([numberAt(shapes, plain, 'main.onsa', at)!.kind, numberAt(shapes, plain, 'main.onsa', at)!.knob.max], ['part', 5]);
  const list = KINDS.indexOf('0.5])');
  const found = numberAt(shapes, plain, 'kinds.onsa', list)!;
  assert.deepEqual([found.kind, found.knob.path, found.knob.max, found.flow], ['default', 'taps.1', 1, 'kinds.filter']);
});

test('a box with such inputs comes in, goes out and gives its choice to the flow', () => {
  const step = (t: Tree, path: string, what: Step): Tree => {
    const { shape, shapes } = shapeOf(t, path);
    const { text, others } = edit(shape, t, what, shapes);
    const next = { ...t, [shape.file]: text, ...others };
    shapeOf(next, path);
    return next;
  };
  const empty: Tree = { ...plain, 'new.onsa': 'pub flow new() -> F32 at sample {\n  0.0\n}\n' };
  const strip = shapes.find((s) => s.path === 'main.strip')!;
  const added = step(empty, 'new.new', { do: 'add', what: strip })['new.onsa']!;
  assert.match(added, /^use kinds\.\{Env, Mode\}\nuse main\.\{Band, strip\}\n/);
  assert.match(added, /let strip1 = strip~\(0\.0, 1\.0, Mode\.Low, \[Band \{ freq: 1000\.0, gain: 0\.0 \}; 2\], \[false; 4\], Env \{ attack: 0\.01, mode: Mode\.High \}\)\n/);

  const out = step(plain, 'main.strip', { do: 'expose', to: { box: 'a', port: 1 }, called: shapes.find((s) => s.path === 'kinds.filter')! });
  assert.match(out['main.onsa']!, /@param\(default: Mode\.Band, id: "a\.mode"\)\s+a_mode: Mode at param,?\n\) -> [^]*let a = filter~\(x, a_mode, Env/);
  assert.match(out['top.onsa']!, /now\.env, Mode\.Band\)/);
  assert.match(out['top.onsa']!, /^use kinds\.Mode$/m);
  assert.throws(() => edit(shape, plain, { do: 'expose', to: { box: 'a', port: 2 }, called: strip }, shapes), Trouble);

  // An input goes, and what it began with stays in its place.
  const gone = step(plain, 'main.strip', { do: 'remove', box: 'env' });
  assert.match(gone['main.onsa']!, /let b = filter~\(a, mode, Env \{ attack: 0\.01, mode: Mode\.High \}, \[0\.5; 2\]\)/);
  const mode = step(plain, 'main.strip', { do: 'remove', box: 'mode' });
  assert.match(mode['main.onsa']!, /let b = filter~\(a, Mode\.Low, env, /);
});

test('in the GUI: a name is chosen, a step is switched, and both become the default', async () => {
  const page = await openPage();
  pages.push(page);
  const folder = new MemoryFolder('p', example('knobs'));
  await page.app.open(folder);
  await page.click('.window.front [role=tab]', 'GUI');
  await page.until(() => page.root.querySelector('.window.front .knob-frame') !== null);
  assert.deepEqual([...page.root.querySelectorAll('.window.front .knob-frame h4')].map((e) => e.textContent), ['帯 1', '帯 2', '帯 3']);
  const row = page.find('.window.front .knob-row');
  assert.deepEqual([row.getAttribute('aria-label'), [...row.querySelectorAll('.knob .name')].map((e) => e.textContent)], ['段', ['1', '2', '3', '4', '5', '6', '7', '8']]);
  const pick = (id: string) => page.find(`.window.front .knob[data-id="${id}"] select`) as HTMLSelectElement;
  assert.deepEqual([[...pick('eq.1.shape').options].map((o) => o.textContent), pick('eq.0.shape').value], [['山', '低い側', '高い側'], '1']);
  pick('eq.1.shape').value = '2';
  pick('eq.1.shape').dispatchEvent(new Event('change'));
  const tick = page.find('.window.front .knob[data-id="steps.1"] input') as HTMLInputElement;
  tick.checked = true;
  tick.dispatchEvent(new Event('change'));
  const other = page.find('.window.front .knob[data-id="steps.0"] input') as HTMLInputElement;
  other.checked = false;
  other.dispatchEvent(new Event('change'));
  await page.app.save();
  assert.deepEqual(readKnobFile(folder.files.get(KNOBS)!).flows, { 'knobs.knobs': { 'eq.1.shape': 2, 'steps.0': 0, 'steps.1': 1 } });

  // The button of the row writes all of it.
  page.find('.window.front .knob-row .heading button').click();
  await page.until(() => page.app.source('knobs.onsa')!.includes('default: [false, true, false, true, false, false, true, false]'));
  page.find('.window.front .knob[data-id="eq.1.shape"] .out').click();
  await page.until(() => page.app.source('knobs.onsa')!.includes('gain: -6.0, shape: Shape.High }'));
  await page.until(() => page.find('.window.front .knob[data-id="eq.1.shape"] .out').getAttribute('style')!.includes('hidden'));
  await page.until(() => page.app.unsaved);
  await new Promise((resolve) => setTimeout(resolve, 50));
  await page.app.save();
  assert.ok(!folder.files.get(KNOBS)?.includes('shape'));
});

test('in the diagram: an open box shows the knobs of its part, and of the input that goes in', async () => {
  const page = await openPage();
  pages.push(page);
  await page.app.open(new MemoryFolder('p', { ...example('knobs'), 'knobs.onsa': example('knobs')['knobs.onsa']!.replace('band~(low, eq[1])', 'band~(low, Band { freq: 900.0, gain: 3.0, shape: Shape.Low })') }));
  await page.click('.window.front button', '図');
  const open = async (id: string, first: string) => {
    page.root.querySelector<HTMLElement>(`.box[data-id=${id}] button`)!.click();
    await page.until(() => page.root.querySelector(`.box[data-id=${id}] .knob[data-id="${first}"]`) !== null);
  };
  await open('low', 'eq.0.freq');
  assert.deepEqual([...page.root.querySelectorAll('.box[data-id=low] .knob')].map((e) => (e as HTMLElement).dataset['id']), ['eq.0.freq', 'eq.0.gain', 'eq.0.shape']);
  await open('middle', '.middle.b.freq');
  const pick = page.root.querySelector<HTMLSelectElement>('.box[data-id=middle] .knob[data-id=".middle.b.shape"] select')!;
  assert.equal(pick.value, '1');
  pick.value = '2';
  pick.dispatchEvent(new Event('change'));
  await page.until(() => page.app.source('knobs.onsa')!.includes('band~(low, Band { freq: 900.0, gain: 3.0, shape: Shape.High })'));
});

test('boxes that take an array, a struct and an enum go into a flow of their own, and come back', () => {
  const files = example('knobs');
  const at = (tree: Tree) => {
    const { shapes, diagnostics } = check(tree);
    assert.deepEqual(diagnostics.map((d) => `${d.span.line}: ${d.message}`), [], tree['knobs.onsa']);
    return shapes;
  };
  const own = (tree: Tree) => at(tree).find((s) => s.path === 'knobs.knobs')!;
  for (const [ids, head] of [
    [['low', 'middle'], 'pub flow part(gated: F32 at sample, eq: [Band; 3] at param) -> F32 at sample {'],
    [['place', 'on'], 'pub flow part(speed: F32 at param, steps: [Bool; 8] at param) -> Bool at sample {'],
    [['src'], 'pub flow part(source: Source at param, phase: F32 at sample, r: U32 at sample) -> F32 at sample {'],
  ] as const) {
    const made = gather(own(files), files, ids, 'part');
    assert.ok(made.text.includes(head), made.text);
    const after = { ...files, 'knobs.onsa': made.text };
    assert.equal(scatter(own(after), after, made.box, at(after)).text, files['knobs.onsa']);
  }
  // Its struct is a value of its own then.
  const { text } = scatter(own(files), files, 'low', at(files));
  assert.match(text, /let b = eq\[0\]\n/);
  at({ ...files, 'knobs.onsa': text });
});
