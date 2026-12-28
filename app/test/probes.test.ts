// The values of the lines (KT-32): what is read out of the state of a flow that sounds.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Tree } from '../src/compiler/protocol.ts';
import { FlowWindow } from '../src/window/flow-window.ts';
import type { Want } from '../src/wiring/probes.ts';
import { insideOf, instancesOf, isFine, keyOf, leavesOf, readingOf, signalOf, sizeOf } from '../src/wiring/probes.ts';
import { check, example, request, single } from './compiler.ts';
import { NodeAudio } from './node-audio.ts';

const open: NodeAudio[] = [];
after(() => Promise.all(open.map((a) => a.close())));

/** Every kind of value and of place. Each number of it is known. */
const ALL = single(`pub struct Pair { a: F32, b: [F32; 3] }
flow count(by: F32 at param) -> F32 at sample {
  let n = prev~(^n) + by
  n
}
flow both(x: F32 at (sample * 2)) -> F32 at sample {
  let s = x[0] * 100.0 + x[1]
  s
}
flow walk() -> F32 at sample {
  let many = par i in 0 ..< 3 { count~(1.0 + 0.5) }
  let (one, two) = (many[0], many[1])
  one + two
}
@export
pub flow m(@param(min: 0.0, max: 4.0, default: 0.5) g: F32 at param) -> F32 at sample {
  let up = count~(1.0)
  let pair = Pair { a: up, b: [up + 1.0, up + 2.0, g] }
  let slow = count~(1.0).down~(32)
  let twice = count~(1.0).up~(2)
  let back = both~(twice)
  let on = up > 100.0
  let zero = g - g
  let lost = zero / zero * up
  let w = walk~()
  let _ = on
  let _ = lost
  pair.a + pair.b[2] + (slow at sample) + back + w
}
`);

function insideAll(files: Tree, flow: string) {
  const { shapes, diagnostics } = check(files);
  assert.deepEqual(diagnostics, []);
  const answer = request({ cmd: 'audition', files, flow, probes: true });
  return insideOf(answer.probes!, shapes);
}

test('each part of a flow is found, with the flow that it is of', () => {
  const voice = insideAll(example('first'), 'voice.voice');
  assert.deepEqual(instancesOf(voice, 'voice.voice').map((i) => i.path), ['']);
  assert.deepEqual(instancesOf(voice, 'parts.resonator').map((i) => i.path), ['f1', 'f2']);
  assert.deepEqual(instancesOf(voice, 'parts.saw').map((i) => i.path), ['src']);
  assert.deepEqual(instancesOf(voice, 'keys.keys'), []);
  const all = insideAll(ALL, 'main.m');
  assert.deepEqual(instancesOf(all, 'main.count').map((i) => i.path), ['up', 'slow.count_0', 'twice.count_0', 'w.many.0.count_0', 'w.many.1.count_0', 'w.many.2.count_0']);
  assert.deepEqual(instancesOf(all, 'main.walk').map((i) => i.path), ['w']);
});

test('the numbers in a value have names, and those that are of this build have a place', () => {
  const all = insideAll(ALL, 'main.m');
  const [root] = instancesOf(all, 'main.m');
  const pair = signalOf(all, root!, 'pair')!;
  assert.equal(sizeOf(pair), 4);
  assert.deepEqual(leavesOf(pair, 0, 9), ['a', 'b.0', 'b.1', 'b.2']);
  assert.deepEqual(leavesOf(pair, 2, 2), ['b.1', 'b.2']);
  const at = (path: string, signal: string, leaf = '') => readingOf(all, { path, signal, leaf });
  assert.equal(at('', 'pair', 'b.1')!.offset - at('', 'pair', 'a')!.offset, 8);
  assert.equal(at('', 'twice')!.count, 2);
  assert.equal(at('', 'on')!.ty, 'Bool');
  for (const [path, signal, leaf] of [['', 'gone', ''], ['gone', 'n', ''], ['w.many.3.count_0', 'n', ''], ['w.many', 'n', ''], ['', 'pair', ''], ['', 'pair', 'b.3'], ['', 'pair', 'c'], ['', 'up', 'x']]) assert.equal(at(path!, signal!, leaf), undefined, `${path} ${signal} ${leaf}`);
  assert.deepEqual(['sample', 'sample * 2', 'sample / 32', 'sample / 512', 'param', 'event', 'init', 'constant'].map(isFine), [true, true, true, false, false, false, false, false]);
  const keys = insideAll(example('first'), 'keys.keys');
  const [flow] = instancesOf(keys, 'keys.keys');
  assert.deepEqual(['m', 'held', 'octave_down'].map((name) => leavesOf(signalOf(keys, flow!, name)!, 0, 9)), [[], ['key', 'level'], ['']]);
});

async function playing(files: Tree, flow: string) {
  const audio = new NodeAudio();
  open.push(audio);
  let now = files;
  const asked: boolean[] = [];
  const window = new FlowWindow(flow, { request: async (q) => {
    if (q.cmd === 'audition') asked.push(q.probes === true);
    return request(q);
  } }, audio, async () => ({ files: now, parts: [], shapes: check(now).shapes }));
  const rest = () => new Promise((resolve) => setTimeout(resolve, 20));
  return {
    audio, window, asked,
    blocks: async (n: number) => {
      const [[left] = []] = (await audio.render(n)).values();
      await rest();
      return left!;
    },
    edit: async (next: Tree) => {
      now = next;
      await window.rebuild();
      await rest();
    },
  };
}
type Run = Awaited<ReturnType<typeof playing>>;
const want = (path: string, signal: string, leaf = ''): Want => ({ path, signal, leaf });

test('each number is read when it is computed, also inside of the parts', async () => {
  const { window, blocks } = await playing(ALL, 'main.m');
  window.watch(true);
  await window.play();
  const wants = [want('', 'up'), want('', 'g'), want('', 'pair', 'b.1'), want('', 'slow'), want('', 'twice'), want('', 'on'), want('', 'lost'), want('up', 'n'), want('w.many.2.count_0', 'n'), want('w', 'two'), want('', 'gone')];
  window.look(wants);
  await blocks(4);
  const seen = (w: Want) => window.glimpses.get(keyOf(w));
  const last = () => Object.fromEntries(wants.map((w) => [keyOf(w), seen(w)?.scope.last]));
  assert.deepEqual(last(), {
    '/up/': 512, '/g/': 0.5, '/pair/b.1': 514, '/slow/': 16, '/twice/': 1024, '/on/': 1, '/lost/': NaN,
    'up/n/': 512, 'w.many.2.count_0/n/': 768, 'w/two/': 768, '/gone/': undefined,
  });
  assert.ok([...window.glimpses.values()].every((g) => !g.unknown));
  // Each of its samples, and both of each.
  const ramp = (w: Want, span: number) => [...seen(w)!.scope.trace(span, span, true).high];
  assert.deepEqual(ramp(want('', 'up'), 4), [509, 510, 511, 512]);
  assert.equal(seen(want('', 'lost'))!.scope.broken, true);
  assert.equal(seen(want('', 'up'))!.scope.broken, false);
  assert.deepEqual([seen(want('', 'up'))!.fine, seen(want('', 'g'))!.fine], [true, false]);
  // The same, with fewer of them.
  const before = seen(want('', 'up'));
  window.look(wants.slice(0, 2));
  await blocks(4);
  assert.equal(window.glimpses.size, 2);
  assert.equal(seen(want('', 'up')), before, 'its line goes on');
  assert.equal(before!.scope.last, 1024);
  window.stop();
  assert.equal(window.glimpses.size, 0);
});

test('a part in a branch keeps its values while another one is chosen, and has none before it was', async () => {
  const { window, blocks } = await playing(single(`flow count(by: F32 at param) -> F32 at sample {
  let n = prev~(^n) + by
  n
}
@export
pub flow m(@param(min: 0, max: 2, default: 0) which: U8 at param) -> F32 at sample {
  match which {
    0 => count~(1.0),
    1 => 0.5 * count~(2.0),
    _ => 0.0,
  }
}
`), 'main.m');
  window.watch(true);
  await window.play();
  const [one, two] = [want('_out.count_0', 'n'), want('_out.count_1', 'n')];
  window.look([one, two]);
  const seen = () => [one, two].map((w) => window.glimpses.get(keyOf(w))!).map((g) => (g.unknown ? undefined : g.scope.last));
  await blocks(4);
  assert.deepEqual(seen(), [512, undefined]);
  const turn = (value: number) => window.turn(window.knobs[0]!, value);
  turn(1);
  await blocks(4);
  assert.deepEqual(seen(), [512, 1024]);
  turn(2);
  await blocks(4);
  assert.deepEqual(seen(), [512, 1024]);
  turn(0);
  await blocks(4);
  assert.deepEqual(seen(), [1024, 1024]);
});

test('to look inside changes no sample, and neither does to begin and to end it', async () => {
  for (const [files, flow, looked] of [
    [example('first'), 'voice.voice', [want('', 'src'), want('', 'gain'), want('f1', 'y'), want('f2', 'b1')]],
    [example('first'), 'echo.echo', [want('', 'x'), want('', 'line'), want('', 'd')]],
    [ALL, 'main.m', [want('', 'twice'), want('w', 'one')]],
  ] as const) {
    const runs = await Promise.all([0, 1, 2].map(() => playing(files, flow)));
    const [plain, all, some] = runs as [Run, Run, Run];
    all.window.watch(true);
    for (const { window } of runs) {
      window.choose('x', { kind: 'noise', value: 0 });
      await window.play();
    }
    all.window.look(looked);
    const sound = async (run: Run) => {
      const parts: Float32Array[] = [];
      for (let i = 0; i < 6; i++) parts.push(await run.blocks(20));
      return parts;
    };
    const expected = await sound(plain);
    assert.deepEqual(await sound(all), expected, flow);
    assert.deepEqual([plain.asked, all.asked], [[false], [true]]);
    assert.ok(all.window.glimpses.size === looked.length && [...all.window.glimpses.values()].every((g) => !g.unknown));
    // Each change is another version, which takes over the state of the one before in the middle of the sound.
    some.audio.goesOn = false;
    const got: number[] = [];
    const more = async () => { got.push(...await some.blocks(5)); };
    for (let i = 0; i < 6; i++) {
      let done = false;
      if (i > 0) {
        some.window.watch(i % 2 === 1);
        some.window.look(looked);
      }
      void some.window.rebuild().then(() => { done = true; });
      while (!done) await more();
      await more();
    }
    const whole = [...expected.flatMap((part) => [...part])];
    while (whole.length < got.length) whole.push(...await plain.blocks(20));
    assert.deepEqual(got, whole.slice(0, got.length), `${flow}, on and off`);
    assert.deepEqual(some.asked, [false, true, false, true, false, true]);
    assert.equal(some.window.anew, undefined);
  }
});

test('after a change of the code the same names are read, wherever they are', async () => {
  const before = single('pub flow m() -> F32 at sample {\n  let a: F32 = prev~(^a) + 1.0\n  a * 0.0\n}\n');
  const { window, blocks, edit } = await playing(before, 'main.m');
  window.watch(true);
  await window.play();
  window.look([want('', 'a'), want('', 'b')]);
  await blocks(4);
  assert.deepEqual([...window.glimpses].map(([k, g]) => [k, g.scope.last]), [['/a/', 512]]);
  await edit(single('pub flow m() -> F32 at sample {\n  // One more.\n  let b: F32 = prev~(^b) + 2.0\n  let a: F32 = prev~(^a) + 1.0\n  (a + b) * 0.0\n}\n'));
  await blocks(8);
  const [a, b] = ['/a/', '/b/'].map((k) => window.glimpses.get(k)!.scope.last);
  // It goes on, and the other one began with the new version.
  assert.ok(a! > 1024 && b! > 1000 && a! - b! / 2 === 512, `${a} ${b}`);
  // What cannot be built leaves what sounds, and what is seen of it.
  await edit(single('pub flow m() -> F32 at sample {\n  let a: F32 = prev~(^a) + 1.0 +\n  a\n}\n'));
  await blocks(4);
  assert.ok(window.glimpses.get('/a/')!.scope.last > a!);
});

test('a value that was never computed is not shown as one', async () => {
  const { window, blocks } = await playing(single(`flow part() -> F32 at sample {
  let n = prev~(^n) + 1.0
  n
}
@export
pub flow m(@param(default: false) on: Bool at param) -> F32 at sample {
  let a = part~().when~(on)
  a
}
`), 'main.m');
  window.watch(true);
  await window.play();
  const path = window.inside!.table[0]!.parts[0]!.name;
  window.look([want('', 'a'), want(path, 'n')]);
  await blocks(4);
  assert.deepEqual([...window.glimpses.values()].map((g) => g.unknown), [false, true]);
  window.turn(window.knobs[0]!, 1);
  await blocks(4);
  assert.deepEqual([...window.glimpses.values()].map((g) => [g.unknown, g.scope.last]), [[false, 512], [false, 512]]);
});

test('what cannot be built with its signals sounds without them', async () => {
  const audio = new NodeAudio();
  open.push(audio);
  const files = example('first');
  const asked: boolean[] = [];
  const window = new FlowWindow('voice.voice', { request: async (q) => {
    if (q.cmd !== 'audition') return request(q);
    asked.push(q.probes === true);
    return q.probes ? { exit: 1, diagnostics: [] } : request(q);
  } }, audio, async () => ({ files, parts: [], shapes: check(files).shapes }));
  window.watch(true);
  await window.play();
  assert.deepEqual([window.sounding, window.problem, window.inside, asked], [true, undefined, undefined, [true, false]]);
  await window.rebuild();
  assert.equal(asked.length, 2, 'and is not tried again');
});

test('a flow that takes too long sample by sample is read once a block', async () => {
  const { window, blocks } = await playing(single(`use std.math.exp
pub flow m() -> F32 at sample {
  let a: F32 = prev~(^a) + 1.0
  let many = par i in 0 ..< 4000 { exp(a * 0.0001) }
  a * 0.0 + many[0] + many[3999]
}
`), 'main.m');
  window.watch(true);
  await window.play();
  window.look([want('', 'a')]);
  const all: boolean[] = [];
  for (let i = 0; i < 4; i++) {
    await blocks(60);
    all.push(window.glimpses.get('/a/')!.fine);
  }
  // It is known after half a second of the sound.
  assert.deepEqual([all[0], all[3]], [true, false]);
  assert.equal(window.glimpses.get('/a/')!.scope.last, 240 * 128);
});
