import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Completer } from '../src/compiler/complete.ts';
import { namesOf } from '../src/compiler/names.ts';
import { example, request, single } from './compiler.ts';
import { std } from '../tools/serve.ts';

const files = example('first');
const completer = new Completer(() => files);
completer.std = std();

/** `|` is the cursor. */
function at(text: string, path = 'voice.onsa', asked = false) {
  const place = text.indexOf('|');
  const found = completer.at(path, text.replace('|', ''), place, asked);
  return { found, labels: found?.choices.map((c) => c.label) ?? [] };
}
/** The text after the first choice, or the one with this label. */
function take(text: string, label?: string, path?: string) {
  const { found } = at(text, path);
  const plain = text.replace('|', '');
  const c = found!.choices.find((x) => label === undefined || x.label === label)!;
  const done = plain.slice(0, found!.from) + c.insert + plain.slice(text.indexOf('|'));
  return c.also ? done.slice(0, c.also.from) + c.also.insert + done.slice(c.also.to) : done;
}
const flow = (body: string) => `use parts.{resonator, saw}\nuse std.midi\n\npub flow v(\n  @param(min: 20.0, max: 2000.0, default: 110.0, unit: "Hz")\n  f0: F32 at param,\n  m: midi.Message at event,\n) -> F32 at sample {\n  let src = saw~(f0)\n  ${body}\n  let later = src\n}\n`;

test('the names of the sources are those that the compiler sees', () => {
  const answer = request({ cmd: 'interface', files }).interface!;
  for (const { path, items } of answer.modules) {
    const read = namesOf(files[`${path}.onsa`]!).items.filter((i) => i.kind !== 'type').map((i) => `${i.kind} ${i.name}`);
    assert.deepEqual(read.sort(), items.map((i) => `${i.kind} ${i.name}`).sort(), path);
  }
  const saw = namesOf(files['parts.onsa']!).items.find((i) => i.name === 'saw')!;
  assert.deepEqual([saw.head, saw.doc, saw.visible], ['(f0: F32 at sample) -> F32 at sample', '素朴なのこぎり波（エイリアシングあり）。', 'pub']);
  const keys = namesOf(files['keys.onsa']!).items.find((i) => i.name === 'keys')!;
  assert.equal(keys.head, '(m: midi.Message at event, tone: F32 at param, release: F32 at param, octave_down: Bool at param) -> F32 at sample');
});

test('fields, variants and the names of an impl', () => {
  const { items } = namesOf('struct P: Default {\n  /// 横\n  a: F32, // x, y\n  priv b: [F32; 4],\n}\nenum E { A, B(I32, F32) }\nimpl P {\n  pub const ONE: P = P { a: 1.0 }\n  /// 倍\n  pub rt fn twice(self) -> P {\n    self\n  }\n}\nimpl[T: Copy] Show for P { fn show(self) {} }\n');
  assert.deepEqual(items.map((i) => [i.name, i.members.map((m) => `${m.kind} ${m.name}${m.head}`)]), [
    ['P', ['field a: F32', 'field b: [F32; 4]', 'const ONE: P', 'fn twice(self) -> P', 'fn show(self)']], ['E', ['variant A', 'variant B(I32, F32)']],
  ]);
  assert.equal(items[0]!.members[0]!.doc, '横');
});

test('half-written code still has its names', () => {
  const { items } = namesOf('pub flow a(x: F32 at \n\npub fn b(y: \nstruct C {\n  d: F32,\n\nfn e() -> F32 {\n  let = \n');
  assert.deepEqual(items.map((i) => i.name), ['a', 'b', 'C', 'e']);
});

test('in the body: what is near comes first, and later lets only after ^', () => {
  assert.deepEqual(at(flow('let y = s|')).labels.slice(0, 2), ['src', 'saw']);
  assert.ok(at(flow('let y = f|')).labels.includes('f0'));
  assert.ok(!at(flow('let y = l|')).labels.includes('later'));
  assert.deepEqual(at(flow('let y = prev~(^|)')).labels, ['later', 'y', 'src']);
  assert.match(take(flow('let y = sa|')), /let y = saw~\n/);
  assert.match(take(flow('let y = sa|~(f0)')), /let y = saw~\(f0\)\n/);
  assert.match(take(flow('let y = pre|')), /let y = prev~\n/);
  assert.equal(at('fn f(x: F32) -> F32 {\n  prev|\n}\n').labels[0], undefined, 'a function keeps no state');
});

test('a name from elsewhere brings its use', () => {
  assert.match(take(flow('let y = sa|').replace('{resonator, saw}', '{resonator}').replace('saw~(f0)', 'f0'), 'saw'), /^use parts\.\{resonator, saw\}\n/);
  assert.match(take(flow('let y = db_|')), /^use parts\.\{resonator, saw\}\nuse std\.midi\nuse std\.dsp\.db_to_amp\n\npub[^]*let y = db_to_amp\n/);
  assert.deepEqual(at(flow('let y = amp|')).labels, ['amp_to_db', 'db_to_amp'], 'also by a later part of the name');
  assert.equal(take('fn f(x: F32) -> F32 {\n  sin|\n}\n'), 'use std.math.sin\n\nfn f(x: F32) -> F32 {\n  sin\n}\n');
  assert.equal(take('//! 説明\n\nfn f(x: F32) -> F32 {\n  sin|(x)\n}\n'), '//! 説明\n\nuse std.math.sin\n\nfn f(x: F32) -> F32 {\n  sin(x)\n}\n');
  const done = take('pub fn f(x: F32) -> F32 {\n  sin|(x)\n}\n');
  assert.deepEqual(request({ cmd: 'check', files: single(done) }).diagnostics, []);
  assert.equal(request({ cmd: 'fmt', files: single(done), path: 'main.onsa' }).text, done);
  assert.equal(at(flow('let y = d|')).labels.includes('db_to_amp'), false, 'not at one letter');
});

test('after a dot', () => {
  assert.ok(at(flow('let y = midi.|')).labels.includes('is_note_on'));
  assert.deepEqual(at(flow('let y = F32.P|')).labels.slice(0, 1), ['PI']);
  assert.deepEqual(at(flow('let y = m.|')).labels, at(flow('let y = m.|')).labels.filter((l) => !['w'].includes(l)), 'no hidden field');
  assert.deepEqual(at(flow('let y = src.|')).labels, [], 'the type is not written');
  assert.deepEqual(at(flow('let y = 1.|')).labels, []);
  const held = files['keys.onsa']!.replace('key: was.key, level', 'key: was.|, level');
  assert.deepEqual(at(held, 'keys.onsa').labels, ['key', 'level']);
  const self = 'struct P { a: F32 }\nenum E { A, B(I32) }\nimpl P {\n  const ONE: P = P { a: 1.0 }\n  fn twice(self) -> F32 {\n    XX\n  }\n}\n';
  assert.deepEqual(at(self.replace('XX', 'self.|')).labels, ['a', 'twice']);
  assert.deepEqual(at(self.replace('XX', 'E.|')).labels, ['A', 'B']);
  assert.deepEqual(at(self.replace('XX', 'Self.|')).labels, ['ONE']);
});

test('a use, an attribute, a clock, a type', () => {
  assert.deepEqual(at('use |').labels, ['echo', 'keys', 'parts', 'std']);
  assert.ok(['dsp', 'math', 'midi'].every((m) => at('use std.|').labels.includes(m)));
  assert.deepEqual(at('use parts.|').labels, ['saw', 'resonator']);
  assert.deepEqual(at('use parts.{saw, |').labels, ['resonator']);
  assert.equal(take('use parts.re|'), 'use parts.resonator');
  assert.ok(at('use std.dsp.|').labels.includes('test'));
  assert.deepEqual(at('@|').labels, ['export', 'param', 'host', 'latency', 'mem', 'fp', 'repr']);
  assert.deepEqual(at('pub flow a(\n  @param(min: 0.0, |').labels, ['max', 'default', 'unit', 'scale', 'step', 'label', 'id']);
  assert.deepEqual(at('pub flow a(\n  @param(min: |').labels, []);
  assert.deepEqual(at('pub flow a(x: F32 at |').labels, ['sample', 'param', 'event', 'init']);
  assert.deepEqual(at(flow('let y = src at |')).labels, ['sample', 'param', 'event', 'init']);
  assert.equal(at('pub flow a(x: F|').labels[0], 'F32');
  assert.equal(at('pub flow a(x: Mes|').found!.choices[0]!.detail, 'use std.midi.Message');
  assert.equal(at('pub fl|').labels[0], 'flow');
});

test('the keys of a @param go by what it stands before, and a default is one of the names', () => {
  const inside = (what: string) => at(what).labels;
  const all = ['min', 'max', 'default', 'unit', 'scale', 'step', 'label', 'id'];
  assert.deepEqual(inside('pub flow a(\n  @param(|)\n  x: F32 at param,\n) {}\n'), all);
  assert.deepEqual(inside('pub flow a(\n  @param(|)\n  x: [[F32; 2]; 2] at param,\n) {}\n'), all);
  assert.deepEqual(inside('pub flow a(@param(|) on: Bool at param) {}\n'), ['default', 'unit', 'label', 'id']);
  assert.deepEqual(inside('pub struct P {\n  @param(default: Mode.A, |) // x\n  mode: Mode,\n}\n'), ['label', 'id']);
  assert.deepEqual(inside('pub enum Mode: Ordinal {\n  @param(|)\n  Low,\n  High,\n}\n'), ['label']);
  const mode = 'pub enum Mode: Ordinal {\n  @param(label: "x")\n  Low,\n  High,\n}\n';
  assert.deepEqual(inside(`${mode}pub struct P {\n  @param(default: |)\n  mode: Mode,\n}\n`), ['Mode.Low', 'Mode.High']);
  assert.deepEqual(inside(`${mode}pub struct P {\n  @param(label: "a", default: Mode.|)\n  mode: Mode,\n}\n`), ['Low', 'High']);
  assert.match(take(`${mode}pub flow a(@param(default: M|) mode: Mode at param) {}\n`, 'Mode.High'), /@param\(default: Mode\.High\) mode/);
  assert.deepEqual(inside('pub flow a(@param(default: |) on: Bool at param) {}\n'), ['true', 'false']);
  assert.deepEqual(inside('pub flow a(@param(default: |) x: F32 at param) {}\n'), []);
});

test('no list where no name can be', () => {
  for (const text of ['// sa|', '/// a sa|', 'pub flow a|', 'struct P|', flow('let s|'), flow('// sa|'), flow('let y = 0.5|'), flow('let y = "sa|"'), flow('let y = |'), 'pub flow a(x|']) {
    assert.deepEqual(at(text).labels, [], text);
  }
  assert.deepEqual(at('name = "sa|', 'onsa.toml').labels, []);
  assert.ok(at(flow('let y = |'), undefined, true).labels.length > 10, 'but a key brings it');
});
