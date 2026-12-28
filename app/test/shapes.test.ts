import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toRange } from '../src/compiler/places.ts';
import type { At, FlowShape, ReadShape, Tree } from '../src/compiler/protocol.ts';
import { edit } from '../src/wiring/edit.ts';
import { callersOf, childrenIn } from '../src/wiring/family.ts';
import { gather, readsOf } from '../src/wiring/gather.ts';
import { check } from './compiler.ts';

const parts = `pub struct Level {
  now: F32,
}

pub struct Wide {
  l: F32,
  r: F32,
  priv level: Level,
}

pub struct Pair {
  one: Level,
  two: F32,
}

pub flow gain(x: F32 at sample, k: F32 at param) -> F32 at sample {
  x * k
}

pub flow noise() -> F32 at sample {
  0.1
}

pub struct Both {
  one: F32,
  two: F32,
}

pub flow both(x: F32 at sample) -> Both at sample {
  Both { one: x, two: x }
}

pub rt fn pair(x: F32) -> Pair {
  Pair { one: Level { now: x }, two: x }
}

pub rt fn wide(x: F32) -> Wide {
  Wide { l: x, r: x, level: Level { now: x } }
}
`;
const tree = (body: string, uses = 'use parts.{both, gain, noise, pair, wide}'): Tree => ({
  'onsa.toml': '[package]\nname = "p"\nedition = "2026"\n',
  'parts.onsa': parts,
  'main.onsa': `${uses}\n\npub flow m(x: F32 at sample, k: F32 at param) -> F32 at sample {\n${body}}\n`,
});
function shapeOf(files: Tree, clean = true): FlowShape {
  const { shapes, diagnostics } = check(files);
  if (clean) assert.deepEqual(diagnostics, []);
  return shapes.find((s) => s.path === 'main.m')!;
}
const words = (files: Tree, [line, col, end_line, end_col]: At) => {
  const { from, to } = toRange(files['main.onsa']!, { line, col, end_line, end_col });
  return files['main.onsa']!.slice(from, to);
};
/** `^low!~` of a read of `low` that is all of its argument and heard later. */
const says = (files: Tree, reads: readonly ReadShape[]) => reads.map((r) => `${words(files, r.span)}${r.whole ? '!' : ''}${r.back ? '~' : ''}`);

test('what the calls inside an expression read belongs to where they stand', () => {
  const files = tree(`  let a = gain~(0.5 * prev~(^low) + gain~(x, k), 2.0)
  let low = 0.5 * noise~() + gain~(a, k) * x
  gain~(low, k) + prev~(prev~(x) * a)
`);
  const { lets: [a, low], output } = shapeOf(files);
  assert.ok(a!.value.kind === 'flow' && low!.value.kind === 'expr' && output!.kind === 'expr');
  assert.deepEqual(a!.value.args.map((g) => says(files, g.reads)), [['^low~', 'x', 'k'], []]);
  assert.deepEqual(says(files, low!.value.reads), ['a', 'k', 'x']);
  assert.deepEqual(says(files, output!.reads), ['low', 'k', 'x~', 'a~']);
});

test('the place of ^low begins at its ^, and the ^ between two values is none', () => {
  const files = tree('  let a = prev~(^low)\n  let low = a + x\n  low\n');
  const { lets: [a] } = shapeOf(files, false);
  assert.ok(a!.value.kind === 'delay');
  assert.deepEqual(says(files, a!.value.args[0]!.reads), ['^low!~']);
  const bits = tree('  let a = prev~(3 ^ low)\n  let low = 5\n  x\n');
  const { lets: [first] } = shapeOf(bits, false);
  assert.ok(first!.value.kind === 'delay');
  assert.deepEqual(says(bits, first!.value.args[0]!.reads), ['low~']);
});

test('the brackets around a name belong to its place, and what is written there finds the name in them', () => {
  const files = tree(`  let a = prev~((^low)) + (x)
  let low = gain~(a, k)
  let b = both~((low))
  // no brackets around the whole
  (b).one + ( low ) + prev~((low), 0.0)
`);
  const shape = shapeOf(files);
  assert.deepEqual(says(files, readsOf(shape.lets[0]!.value)), ['(^low)~', '(x)']);
  assert.deepEqual(says(files, readsOf(shape.output!)), ['(b).one', '( low )', '(low)~']);
  const step = (done: Parameters<typeof edit>[2]) => {
    const { text } = edit(shape, files, done);
    shapeOf({ ...files, 'main.onsa': text });
    return text;
  };
  const other = step({ do: 'rename', box: 'low', name: 'deep' });
  assert.match(other, /prev~\(\(\^deep\)\) \+ \(x\)/);
  assert.match(other, /\(b\)\.one \+ \( deep \) \+ prev~\(\(deep\), 0\.0\)/);
  const { text } = gather(shape, files, ['b', 'low'], 'group');
  shapeOf({ ...files, 'main.onsa': text });
});

test('a let of a struct has its fields, however it came to it', () => {
  const files = tree(`  let made = wide(x)
  let two = pair(x)
  let same = two
  made.l + made.r + same.one.now
`);
  const { lets: [made, two, same] } = shapeOf(files);
  // The one that this file cannot read is not there.
  assert.deepEqual([made!.ty, made!.fields], ['parts.Wide', [['l', 'F32'], ['r', 'F32']]]);
  // The type of a field is written as this file sees it too.
  for (const l of [two, same]) assert.deepEqual([l!.ty, l!.fields], ['parts.Pair', [['one', 'parts.Level'], ['two', 'F32']]]);
});

test('a flow is the parent of those that it calls in a branch or in a formula', () => {
  const files = tree(`  let a = if k > 0.0 { gain~(noise~(), k) } else { x }
  let b = match k > 1.0 { true => parts.both~(a).reset_if~(a > 2.0), false => both~(x) }
  let c = par i in 0 ..< 2 { gain~(b.one, k) }
  c[0] + c[1]
`, 'use parts\nuse parts.{both, gain, noise}');
  const { shapes, diagnostics } = check(files);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(childrenIn(shapes).get('main.m'), ['parts.gain', 'parts.noise', 'parts.both']);
  assert.deepEqual(callersOf('parts.noise', shapes).map((s) => s.path), ['main.m']);
  assert.deepEqual(shapes.find((s) => s.path === 'main.m')!.calls.slice(0, 3).map((c) => [words(files, c.span), c.args.map((a) => words(files, a))]), [
    ['gain~(noise~(), k)', ['noise~()', 'k']], ['noise~()', []], ['parts.both~(a).reset_if~(a > 2.0)', ['a']],
  ]);
});

test('with an error in the flow the called one still says what it gives', () => {
  const files = tree('  let a = both~(x)\n  let b = nothing~(a.two)\n  let c = both~(b)\n  c.two\n');
  const { lets } = shapeOf(files, false);
  for (const l of [lets[0]!, lets[2]!]) assert.deepEqual([l.ty, l.clock, l.fields?.length], ['parts.Both', 'sample', 2]);
});

test('the type of another module is written as the file says it', () => {
  const loop = '  let a = gain~(x, k)\n  let made = wide(a)\n  made.l\n';
  const wire = (files: Tree) => edit(shapeOf(files), files, { do: 'connect', from: { box: 'made', port: 1 }, to: { box: 'a', port: 0 } }).text;
  const say = (uses: string, body = loop) => /let made: ([\w.]+) =/.exec(wire(tree(body, uses)))?.[1];
  assert.equal(say('use parts.{Wide, gain, wide}'), 'Wide');
  assert.equal(say('use parts', loop.replaceAll(/\b(gain|wide)\b/g, 'parts.$1')), 'parts.Wide');
  assert.equal(say('use parts.{gain, wide}'), undefined);
});
