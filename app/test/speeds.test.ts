// Which speed each line has (KT-30).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { speedsOf } from '../src/wiring/speeds.ts';
import { check, example, single } from './compiler.ts';

const seen = (files: Record<string, string>, file: string) => {
  const { shapes, diagnostics } = check(files);
  const speeds = speedsOf(shapes, file, diagnostics.length === 0);
  return files[file]!.split('\n').map((text, i) => [speeds.get(i + 1) ?? '', text.trim()]).filter(([speed]) => speed).map(([speed, text]) => `${speed}: ${text}`);
};

test('the inputs, the lets and the output have the speed of their clock', () => {
  assert.deepEqual(seen(example('first'), 'keys.onsa').map((l) => l.split(/ =|: /).slice(0, 2).join(': ')), [
    'event: m', 'param: tone', 'param: release', 'param: octave_down',
    'event: let held', 'param: let shift', 'event: let f0', 'sample: let level', 'sample: let amp', 'sample: let src', 'sample: (0.3 * src + resonator~(src, tone, 200.0)) * amp',
  ]);
  const main = `pub flow m(x: F32 at sample, a: F32 at param) -> F32 at sample {
  let c = 0.25

  let slow = tick~(
    1.0,
  ).down~(4)
  let b = a * 2.0
  x * b + c + (slow at sample)
}

flow tick(v: F32 at sample) -> F32 at sample {
  prev~(v)
}
`;
  assert.deepEqual(seen(single(main), 'main.onsa'), [
    'sample: pub flow m(x: F32 at sample, a: F32 at param) -> F32 at sample {', 'fixed: let c = 0.25',
    'slow: let slow = tick~(', 'slow: 1.0,', 'slow: ).down~(4)', 'param: let b = a * 2.0', 'sample: x * b + c + (slow at sample)',
    'sample: flow tick(v: F32 at sample) -> F32 at sample {', 'sample: prev~(v)',
  ]);
  // What an error hides is not taken for a constant.
  assert.ok(!seen(single(main.replace('a * 2.0', 'zz * 2.0')), 'main.onsa').some((l) => /fixed/.test(l)));
});
