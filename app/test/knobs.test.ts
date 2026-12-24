import assert from 'node:assert/strict';
import { test } from 'node:test';
import { audition, check, example } from './compiler.ts';
import { attributeOf, numberOf, withKnobs } from '../src/wiring/knobs.ts';
import { edit } from '../src/wiring/edit.ts';
import type { Tree } from '../src/compiler/protocol.ts';

const files = (main: string): Tree => ({
  'onsa.toml': '[package]\nname = "p"\nedition = "2026"\n',
  'parts.onsa': `const TOP: F32 = 90.0

pub flow part(
  x: F32 at sample, // 音 @param(default: 1.0)
  @param(min: 1.0, max: 100.0, default: 10.0, unit: "a, (b)", scale: "log", label: "強さ", id: "old") // 強さ
  a: F32 at param,
  b: U32 at param,
  @param(default: true) on: Bool at param,
  @param(min: 0.0, max: TOP, default: 1.0) top: F32 at param,
) -> F32 at sample {
  if on { x * a + top + F32.from(b) } else { 0.0 }
}
`,
  'main.onsa': main,
});
const shapes = (t: Tree) => {
  const { diagnostics, shapes: all } = check(t);
  assert.deepEqual(diagnostics, []);
  return all;
};
const heard = (t: Tree, path = 'main.m') => withKnobs(shapes(t).find((s) => s.path === path)!, shapes(t), t);

test('the copy for the ear has an input for each number of a part, on the same lines', () => {
  const main = 'use parts.part\n\n@export\npub flow m(x: F32 at sample) -> F32 at sample {\n  let p = part~(x, 200.0, 3, false, 2.5)\n  let q = part~(p, 1.0 + 1.0, 3, true, -1.0)\n  part~(q, 5.0, 1, true, 1.0)\n}\n';
  const { files: made, parts } = heard(files(main));
  assert.deepEqual(parts.map((p) => [p.id.slice(1), p.value, p.knob.ranged]), [
    ['p.a', 200, true], ['p.b', 3, false], ['p.on', 0, true], ['p.top', 2.5, false],
    ['q.b', 3, false], ['q.on', 1, true], ['q.top', -1, false],
    ['_out.a', 5, true], ['_out.b', 1, false], ['_out.on', 1, true], ['_out.top', 1, false]]);
  const { min, max, unit, scale, label, initial } = parts[0]!.knob;
  assert.deepEqual([min, max, unit, scale, label, initial], [1, 100, 'a, (b)', 'log', '強さ', 10]);
  assert.equal(made['main.onsa']!.split('\n').length, main.split('\n').length);
  assert.match(made['main.onsa']!, /let q = part~\(p, 1\.0 \+ 1\.0, q_b, q_on, q_top\)/);
  assert.ok(audition(made, 'main.m').length > 0);
  // Another number, and the same copy: nothing has to be built anew.
  assert.deepEqual(heard(files(main.replace('200.0', '7.0'))).files, made);
  // No number, no change.
  const none = files('pub flow m(x: F32 at sample) -> F32 at sample { x }\n');
  assert.equal(heard(none).files, none);
  // A knob of the flow with the name that the part would have.
  const same = files(main.replace('m(x: F32 at sample)', 'm(x: F32 at sample, @param(min: 0.0, max: 1.0, default: 0.5, id: "p.a") p_a: F32 at param)'));
  assert.ok(audition(heard(same).files, 'main.m').length > 0);
  const tree = example('first');
  for (const { path } of shapes(tree)) audition(heard(tree, path).files, path);
});

test('a flow that others call sounds alone, with the numbers of its parts', () => {
  for (const name of ['first', 'song']) {
    const tree = example(name);
    for (const { path } of shapes(tree)) assert.ok(audition(heard(tree, path).files, path).length > 0, path);
  }
  const tree: Tree = { ...files(`use parts.part
use inner
use inner.{one, two}

// one~() is in the words too
pub flow m() -> F32 at sample {
  let a = one~()
  let b = two~(a) + 0.5 * inner.two~( 1.0 )
  one~( ) + b
}
`), 'inner.onsa': `use parts.part

pub flow one() -> F32 at sample {
  let p = part~(1.0, 200.0, 3, false, 2.5)
  p + 0.25
}

pub flow two(x: F32 at sample) -> F32 at sample {
  let p = part~(x, 200.0, 3, false, 2.5)
  p + one~()
}
` };
  for (const path of ['inner.one', 'inner.two', 'main.m']) assert.ok(audition(heard(tree, path).files, path).length > 0);
  // And while a hand has a number in it.
  const all = shapes(tree);
  const from = tree['inner.onsa']!.indexOf('0.25');
  const held = { id: 'x', file: 'inner.onsa', from, to: from + 4, knob: heard(tree, 'inner.one').parts[0]!.knob, value: 0.25, refused: new Set<string>() };
  for (const path of ['inner.one', 'inner.two', 'main.m']) {
    const made = withKnobs(all.find((s) => s.path === path)!, all, tree, held);
    assert.ok(made.held, path);
    assert.ok(audition(made.files, path).length > 0);
  }
});

test('who writes the knobs of the flow as a whole gets those of its parts too', () => {
  const tree: Tree = { ...files(`use parts.part

pub flow m(k: F32 at param) -> F32 at sample {
  part~(k, 200.0, 3, false, 2.5)
}
`), 'other.onsa': `use main.m

rt fn all_at(k: F32) -> m.Params { m.Params { k: k } }

test "one" {
  let o = m.render(m.Params { k: 1.0 }, 4, 10.0)
  assert all_at(2.0).k == 2.0 && o.out[0] == 0.0
}
` };
  const all = shapes(tree);
  const from = tree['parts.onsa']!.indexOf('0.0 }');
  const held = { id: 'x', file: 'parts.onsa', from, to: from + 3, knob: heard(tree, 'main.m').parts[0]!.knob, value: 0, refused: new Set<string>() };
  for (const hand of [undefined, held]) {
    const made = withKnobs(all.find((s) => s.path === 'main.m')!, all, tree, hand);
    assert.equal(made.held !== undefined, hand !== undefined);
    assert.ok(audition(made.files, 'main.m').length > 0);
  }
});

test('a knob goes out into the heading, however it is laid out', () => {
  for (const [head, want] of [
    ['m() ->', /m\(@param\(min: 1\.0, max: 200\.0, default: 200\.0, unit: "a, \(b\)", scale: "log", label: "強さ", id: "p\.a"\) p_a: F32 at param\) ->/],
    ['m(k: F32 at param) ->', /m\(k: F32 at param, @param\([^\n]*\) p_a: F32 at param\) ->/],
    ['m(\n  k: F32 at param // つまみ\n) ->', /k: F32 at param, \/\/ つまみ\n  @param\([^\n]*\)\n  p_a: F32 at param,\n\) ->/],
  ] as const) {
    const t = files(`use parts.part\n\npub flow ${head} F32 at sample {\n  let p = part~(0.0, 200.0, 3, false, 2.5)\n  p\n}\n`);
    const all = shapes(t);
    const { text } = edit(all.find((s) => s.name === 'm')!, t, { do: 'expose', to: { box: 'p', port: 1 }, called: all.find((s) => s.name === 'part')! });
    assert.match(text, want);
    assert.match(text, /part~\(0\.0, p_a, 3, false, 2\.5\)/);
    shapes({ ...t, 'main.onsa': text });
    // Without a range of its own it gets one.
    const { text: b } = edit(all.find((s) => s.name === 'm')!, t, { do: 'expose', to: { box: 'p', port: 2 }, called: all.find((s) => s.name === 'part')! });
    assert.match(b, /@param\(min: 0, max: 6, default: 3, id: "p\.b"\)/);
    shapes({ ...t, 'main.onsa': b });
  }
});

test('the attribute of an input, only when it is all written out', () => {
  const t = files('pub flow m() -> F32 at sample { 0.0 }\n');
  const part = shapes(t).find((s) => s.name === 'part')!;
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => Object.keys(attributeOf(part, i, t) ?? {}).join()), ['', 'min,max,default,unit,scale,label', '', 'default', '']);
});

test('a number for the code', () => {
  assert.deepEqual([800, 1234.56, 0.00123456, 0, -12.5, 99999.9].map((v) => numberOf(v, 'F32')), ['800.0', '1235.0', '0.001235', '0.0', '-12.5', '100000.0']);
  assert.deepEqual([numberOf(3.4, 'U32'), numberOf(1, 'Bool')], ['3', 'true']);
});
