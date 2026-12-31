// The lines of the knobs (KT-38): that a knob is where its line is at each frame, however the blocks are cut, and that a hand has it for as long as it holds it.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { Course } from '../src/audio/clock.ts';
import { Clock } from '../src/audio/clock.ts';
import type { Point } from '../src/audio/lines.ts';
import { LineRunner, valueAt } from '../src/audio/lines.ts';
import type { Knob } from '../src/audio/table.ts';
import { joined } from '../src/project/line-edit.ts';
import { FlowWindow } from '../src/window/flow-window.ts';
import { withKnobs } from '../src/wiring/knobs.ts';
import type { Tree } from '../src/compiler/protocol.ts';
import { check, request, single } from './compiler.ts';
import { NodeAudio } from './node-audio.ts';

const open: NodeAudio[] = [];
after(() => Promise.all(open.map((a) => a.close())));
const knob = (more: Partial<Knob> = {}): Knob => ({ id: 'k', label: 'k', group: '', path: 'k', unit: '', kind: 'float', ranged: true, min: 0, max: 10, initial: 0, scale: 'linear', ty: 'F32', offset: 0, input: 'k', ...more });

test('a line is straight on the way of the knob, and jumps where two points are at one place', () => {
  const points: Point[] = [[1, 2], [3, 6], [3, 1], [5, 1]];
  assert.deepEqual([0, 1, 2, 2.999, 3, 4, 9].map((b) => Number(valueAt(points, knob(), b).toFixed(3))), [2, 2, 4, 5.998, 1, 1, 1]);
  const log = knob({ min: 100, max: 10000, scale: 'log' });
  assert.equal(valueAt([[0, 100], [2, 10000]], log, 1), 1000);
  assert.deepEqual([0, 0.9, 1, 1.2].map((b) => valueAt([[0, 0], [1, 1]], knob({ kind: 'bool', max: 1, step: 1 }), b)), [0, 0, 1, 1]);
  assert.deepEqual([0, 0.4, 0.6].map((b) => valueAt([[0, 0], [1, 1]], knob({ kind: 'integer', step: 1 }), b)), [0, 0, 1]);
});

/** What the knob is at each frame. */
function along(points: readonly Point[], course: Course, frames: number, block: number, rate: number, of = knob()): Float64Array {
  const clock = new Clock(rate);
  clock.tell({ playing: true, ...course });
  const line = new LineRunner(of, points);
  const out = new Float64Array(frames);
  for (let at = 0; at < frames; at += block) {
    clock.advance(block);
    for (let i = 0; i < clock.count; i++) {
      const span = clock.spans[i]!;
      for (let f = 0; f < span.frames;) {
        const value = line.at(clock, span, f);
        const to = Math.min(span.frames, line.until);
        assert.ok(to > f, 'it goes on');
        out.fill(value, at + span.from + f, at + span.from + to);
        f = to;
      }
    }
  }
  return out;
}

test('the knob is the same at each frame for every way to cut the blocks, and a jump is at its own frame', () => {
  const points: Point[] = [[0.5, 1], [1.3, 9], [2, 3], [2, 7], [3.1, 7], [3.7, 0]];
  for (const rate of [44100, 48000, 96000]) {
    for (const tempo of [61.7, 120, 174]) {
      for (const loop of [null, [0.7, 3.3]] as const) {
        const [a, b] = [along(points, { tempo, loop }, 1021 * 128, 128, rate), along(points, { tempo, loop }, 1021 * 128, 1021, rate)];
        assert.ok(a.every((v, i) => v === b[i]), `${rate} Hz, ${tempo}, ${loop}`);
        const jump = Math.ceil(2 * 60 * rate / tempo - 1e-3);
        if (jump < a.length) assert.ok(a[jump - 1]! < 4 && a[jump] === 7, `${a[jump - 1]} ${a[jump]}`);
      }
    }
  }
});

const TEXT = `@export
pub flow main(
  @param(min: 0.0, max: 1.0, default: 0.25)
  level: F32 at param,
) -> F32 at sample {
  let part1 = part~(0.5)
  level + part1
}

pub flow part(
  @param(min: 0.0, max: 100.0, default: 0.0)
  more: F32 at param,
) -> F32 at sample {
  let slow = prev~(^slow) * 0.0 + more
  slow
}
`;
async function sounding(text = TEXT) {
  const audio = new NodeAudio(48000);
  open.push(audio);
  audio.goesOn = false;
  let files: Tree = single(text);
  const model: FlowWindow = new FlowWindow('main.main', { request: async (q) => request(q) }, audio, async () => {
    const { shapes, diagnostics } = check(files);
    assert.deepEqual(diagnostics, []);
    return withKnobs(shapes.find((s) => s.path === model.flow)!, shapes, files);
  });
  const hear = async (blocks: number) => {
    const out: number[] = [];
    for (const [left] of (await audio.render(blocks)).values()) out.push(...left);
    return out;
  };
  return { audio, model, hear, edit: (next: string) => { files = single(next); return model.rebuild(); } };
}
const near = (a: number, b: number, what = '') => assert.ok(Math.abs(a - b) < 3e-3, `${what} ${a} ${b}`);

test('a knob of the flow and a number of a part follow their lines, a hand has them while it holds them, and without a line all is as before', async () => {
  const { audio, model, hear } = await sounding();
  await model.play();
  const level = model.knobs[0]!;
  const more = model.inner[0]!;
  await hear(8);
  near((await hear(1))[0]!, 0.75);
  // 120 in a minute: a quarter is 24000 frames.
  model.compose(new Map(), new Map([[level.id, [[0, 0], [1, 1]]], [more.id, [[0, 10], [1, 10], [1, 20]]]]));
  near((await hear(1))[127]!, 10, 'the head of the song, while it stands');
  audio.conduct({ playing: true, tempo: 120 });
  const all = await hear(200);
  near(all[12032]!, 10.5, 'half of the way');
  near(all[23999]!, 11, 'before the jump');
  near(all[24000]!, 21, 'after it');
  assert.ok(all.slice(1, 23999).every((v, i) => Math.abs(v - all[i]!) < 0.007), 'in small steps');
  model.turn(level, 0.3);
  assert.equal(model.value(level), 0.3);
  near((await hear(2))[200]!, 20.3, 'in the hand');
  assert.equal(model.letGo(level), true);
  near((await hear(2))[200]!, 21, 'back on the line');
  assert.deepEqual(model.turned, {}, 'the hand leaves nothing behind');
  model.compose(new Map(), new Map());
  near((await hear(2))[200]!, 0.75, 'without the lines');
  assert.equal(model.letGo(level), false);
});

test('the line goes on through another version, and follows the names of the code', async () => {
  const { audio, model, hear, edit } = await sounding();
  const names: [string, string][][] = [];
  let lines = new Map<string, readonly Point[]>();
  model.renamed = (_, knobs) => {
    names.push([...knobs]);
    model.compose(new Map(), lines = new Map([...lines].map(([id, points]) => [knobs.get(id) ?? id, points])));
  };
  await model.play();
  await hear(8);
  model.compose(new Map(), lines = new Map([[model.knobs[0]!.id, [[0, 1]]], [model.inner[0]!.id, [[0, 30]]]]));
  audio.conduct({ playing: true, tempo: 120 });
  near((await hear(4))[500]!, 31);
  let done = false;
  const step = async (text: string) => {
    done = false;
    const built = edit(text).finally(() => { done = true; });
    for (let i = 0; !done && i < 2000; i++) {
      await hear(1);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    await built;
    return (await hear(12)).at(-1)!;
  };
  near(await step(TEXT.replace('level + part1', 'level + part1 + 100.0')), 131, 'the next version');
  near(await step(TEXT.replaceAll('part1', 'low').replaceAll('level', 'loud')), 31, 'other names');
  assert.deepEqual(names.flat().map(([a, b]) => `${a} ${b}`).sort().reverse(), ['level loud', '.part1.more .low.more']);
});

test('a point that comes to another makes a jump, on the side from which it came', () => {
  const points: Point[] = [[0, 1], [2, 2], [4, 3]];
  const go = (was: number, to: Point) => joined(points, [{ was, from: points[was]!, to }]);
  assert.deepEqual(go(0, [2, 9]), { points: [[2, 9], [2, 2], [4, 3]], moved: [0] });
  assert.deepEqual(go(2, [2, 9]), { points: [[0, 1], [2, 2], [2, 9]], moved: [2] });
  assert.deepEqual(go(0, [3, 9]).points, [[2, 2], [3, 9], [4, 3]]);
  assert.deepEqual(joined([[0, 1], [2, 2], [2, 5]], [{ from: [2, 7], to: [2, 7] }]).points, [[0, 1], [2, 2], [2, 7]]);
});
