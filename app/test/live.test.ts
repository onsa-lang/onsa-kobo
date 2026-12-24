// When the code is checked and heard, without a screen.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Answer, Query } from '../src/compiler/protocol.ts';
import { MemoryFolder } from '../src/project/memory.ts';
import { Project } from '../src/project/project.ts';
import { SongFile } from '../src/project/song-file.ts';
import { Live } from '../src/window/live.ts';
import { example, request } from './compiler.ts';
import { NodeAudio } from './node-audio.ts';

const open: NodeAudio[] = [];
after(() => Promise.all(open.map((a) => a.close())));

/** A project of which these flows are shown, and all that the compiler was asked for. */
async function live(files: Record<string, string>, ...shown: string[]) {
  const audio = new NodeAudio();
  open.push(audio);
  const asked: Query[] = [];
  let checks = 0;
  const compiler = { request: async (query: Query): Promise<Answer> => {
    asked.push(query);
    return request(query);
  } };
  const it = new Live(compiler, audio, { shown: () => shown, checked: () => checks++, recalled() {} });
  const project = await Project.open(new MemoryFolder('p', files));
  await it.open(project, new SongFile(project));
  await it.rebuild();
  return {
    live: it, project, audio,
    get checks() { return checks; },
    builds: () => asked.splice(0).flatMap((q) => (q.cmd === 'audition' ? [q.flow] : [])),
    edit(path: string, from: string, to: string) {
      const { text } = project.file(path)!;
      assert.ok(text.includes(from), from);
      project.edit(path, text.replace(from, to));
    },
  };
}

/** The clock goes on by hand, and what comes after a wait gets the real time that it needs. */
function clock(t: TestContext) {
  let now = performance.now();
  const real = setTimeout;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return async (ms: number, holds?: () => boolean) => {
    now += ms;
    t.mock.timers.tick(ms);
    for (let i = 0; i < (holds ? 200 : 3) && !holds?.(); i++) await new Promise((resolve) => real(resolve, 10));
    if (holds) assert.ok(holds(), holds.toString());
  };
}

test('the errors come soon and the sound later, or at once when it is asked for', async (t) => {
  const p = await live(example('first'), 'voice.voice');
  await p.live.model('voice.voice').play();
  assert.equal(p.audio.sounds.length, 1);
  const pass = clock(t);
  p.edit('voice.onsa', 'gain, 0.01', 'gain, 0.02');
  const before = p.checks;
  await pass(499);
  assert.equal(p.checks, before);
  await pass(1, () => p.checks > before);
  await pass(1499);
  assert.equal(p.audio.sounds.length, 1);
  await pass(1, () => p.audio.sounds.length === 2);

  // Typing on begins the wait anew, and an error never reaches the sound.
  p.edit('voice.onsa', 'gain, 0.02', 'gain, 0.03');
  await pass(1900);
  p.edit('voice.onsa', 'gain, 0.03', 'gain, "a"');
  await pass(500, () => p.live.check.diagnostics.length === 1);
  await pass(5000);
  assert.equal(p.audio.sounds.length, 2);

  p.edit('voice.onsa', 'gain, "a"', 'gain, 0.03');
  await p.live.hear();
  await pass(0, () => p.audio.sounds.length === 3);
});

test('only what is shown is built, what sounds first, and nothing more for an old text', async () => {
  const p = await live(example('first'), 'echo.echo', 'voice.voice', 'parts.saw');
  assert.deepEqual(p.builds(), ['echo.echo', 'voice.voice', 'parts.saw']);
  await p.live.model('voice.voice').play();
  await p.live.model('parts.saw').play();
  p.builds();
  p.edit('parts.onsa', '2.0 * phase - 1.0', '1.9 * phase - 1.0');
  await p.live.hear();
  // It is at the first of them when the text changes again.
  assert.deepEqual(p.builds(), ['voice.voice', 'echo.echo']);
  p.edit('parts.onsa', '1.9 * phase - 1.0', '1.8 * phase - 1.0');
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(p.builds().includes('parts.saw'), false);
  await p.live.hear();
  for (let i = 0; i < 100 && !p.builds().includes('parts.saw'); i++) {
    if (i === 99) assert.fail('never built');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
});

test('another number for a part is heard without a new build', async () => {
  const p = await live(example('first'), 'voice.voice');
  const model = p.live.model('voice.voice');
  await model.play();
  p.builds();
  p.edit('voice.onsa', 'vowel_f1, 80.0', 'vowel_f1, 90.0');
  await p.live.hear();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(p.builds(), []);
  assert.equal(model.value(model.part('.f1.bw')!), 90);
  // Between the check and the new sound, the knob of a part that is gone is none of the flow.
  const own = model.knobs.map((k) => k.id);
  p.edit('voice.onsa', 'vowel_f1, 90.0', 'vowel_f1, 90.0 + gain');
  await p.live.recheck();
  assert.equal(model.part('.f1.bw'), undefined);
  assert.deepEqual(model.knobs.map((k) => k.id), own);
});

test('a flow keeps its knobs when its file gets another name', async () => {
  const p = await live(example('first'), 'voice.voice');
  const model = p.live.model('voice.voice');
  model.turn(model.knobs.find((k) => k.id === 'gain')!, 0.25);
  p.live.keepKnobs(model);
  await p.project.rename('voice.onsa', 'song.onsa');
  p.live.move((flow) => flow.replace('voice.voice', 'song.voice'));
  assert.equal(p.live.model('song.voice'), model);
  assert.match(p.project.file('onsa-kobo.knobs.json')!.text, /"song\.voice": \{\s*"gain": 0\.25/);
});
