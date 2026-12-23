import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProjectEvent } from '../src/project/project.ts';
import { Project } from '../src/project/project.ts';
import { MemoryFolder } from '../src/project/memory.ts';

async function open(files: Record<string, string> = { 'onsa.toml': '[package]\n', 'a.onsa': 'a1', 'sub/b.onsa': 'b1' }) {
  const folder = new MemoryFolder('p', files);
  const project = await Project.open(folder);
  const events: ProjectEvent[] = [];
  project.listen((e) => events.push(e));
  return { folder, project, events };
}

test('edits are seen at once by the compiler, and by the disk after a save', async () => {
  const { folder, project, events } = await open();
  assert.deepEqual(project.paths, ['a.onsa', 'onsa.toml', 'sub/b.onsa']);
  project.edit('sub/b.onsa', 'b2', 'me');
  assert.equal(project.tree()['sub/b.onsa'], 'b2');
  assert.equal(folder.files.get('sub/b.onsa'), 'b1');
  assert.deepEqual(events, [{ type: 'text', path: 'sub/b.onsa', by: 'me' }, { type: 'files' }]);
  assert.deepEqual(await project.save(), []);
  assert.equal(folder.files.get('sub/b.onsa'), 'b2');
  assert.equal(folder.writes, 1, 'only the file that changed');
  assert.equal(project.unsaved('sub/b.onsa'), false);
});

test('what others wrote is read, and new and removed files are seen', async () => {
  const { folder, project, events } = await open();
  folder.files.set('a.onsa', 'a2');
  folder.files.set('c.onsa', 'c1');
  folder.files.delete('sub/b.onsa');
  await project.refresh();
  assert.deepEqual(project.tree(), { 'onsa.toml': '[package]\n', 'a.onsa': 'a2', 'c.onsa': 'c1' });
  assert.deepEqual(events, [{ type: 'text', path: 'a.onsa', by: undefined }, { type: 'files' }]);
  events.length = 0;
  await project.refresh();
  assert.deepEqual(events, [], 'nothing to tell when nothing changed');
});

test('a file changed on both sides is written only after a choice', async () => {
  for (const choice of ['mine', 'theirs'] as const) {
    const { folder, project } = await open();
    project.edit('a.onsa', 'mine');
    folder.files.set('a.onsa', 'theirs');
    assert.deepEqual(await project.save(), ['a.onsa']);
    assert.equal(folder.files.get('a.onsa'), 'theirs', 'not written over');
    assert.equal(project.file('a.onsa')!.text, 'mine', 'not lost');
    assert.equal(project.file('a.onsa')!.theirs, 'theirs');
    project.settle('a.onsa', choice);
    assert.deepEqual(await project.save(), []);
    assert.equal(folder.files.get('a.onsa'), choice);
    assert.equal(project.file('a.onsa')!.text, choice);
    assert.equal(project.unsaved('a.onsa'), false);
  }
});

test('both sides changed to the same text: nothing to choose', async () => {
  const { folder, project } = await open();
  project.edit('a.onsa', 'same');
  folder.files.set('a.onsa', 'same');
  assert.deepEqual(await project.save(), []);
  assert.equal(project.unsaved('a.onsa'), false);
});

test('a file removed on the disk while it has unsaved text', async () => {
  for (const choice of ['mine', 'theirs'] as const) {
    const { folder, project } = await open();
    project.edit('a.onsa', 'mine');
    folder.files.delete('a.onsa');
    await project.refresh();
    assert.equal(project.file('a.onsa')!.theirs, null);
    project.settle('a.onsa', choice);
    assert.deepEqual(await project.save(), []);
    assert.equal(folder.files.get('a.onsa'), choice === 'mine' ? 'mine' : undefined);
    assert.equal(project.file('a.onsa')?.text, choice === 'mine' ? 'mine' : undefined);
    await project.refresh();
    assert.deepEqual(project.conflicts, []);
  }
});

test('typing during a save stays unsaved', async () => {
  const { folder, project } = await open();
  project.edit('a.onsa', 'one');
  folder.beforeWrite = () => project.edit('a.onsa', 'two');
  await project.save();
  assert.equal(folder.files.get('a.onsa'), 'one');
  assert.equal(project.file('a.onsa')!.text, 'two');
  assert.equal(project.unsaved('a.onsa'), true);
});

test('a failed write keeps the text unsaved and later saves work', async () => {
  const { folder, project } = await open();
  project.edit('a.onsa', 'one');
  folder.beforeWrite = () => { throw new Error('disk full'); };
  await assert.rejects(project.save(), /disk full/);
  assert.equal(project.unsaved('a.onsa'), true);
  folder.beforeWrite = undefined;
  await project.save();
  assert.equal(folder.files.get('a.onsa'), 'one');
});

test('files are made, renamed and removed on the disk at once', async () => {
  const { folder, project } = await open();
  await project.create('new/c.onsa');
  assert.equal(folder.files.get('new/c.onsa'), '');
  project.edit('a.onsa', 'unsaved');
  await project.rename('a.onsa', 'z.onsa');
  assert.deepEqual([...folder.files.keys()].sort(), ['new/c.onsa', 'onsa.toml', 'sub/b.onsa', 'z.onsa']);
  assert.equal(folder.files.get('z.onsa'), 'a1', 'a rename is not a save');
  assert.equal(project.file('z.onsa')!.text, 'unsaved');
  await project.save();
  assert.equal(folder.files.get('z.onsa'), 'unsaved');
  await project.remove('new/c.onsa');
  assert.equal(folder.files.has('new/c.onsa'), false);
  assert.deepEqual(project.paths, ['onsa.toml', 'sub/b.onsa', 'z.onsa']);
});

test('no file is written over, and none that others changed is removed', async () => {
  const { folder, project } = await open();
  folder.files.set('theirs.onsa', 't');
  for (const path of ['a.onsa', 'A.onsa', 'theirs.onsa', '../x.onsa', 'x.txt', '.x.onsa', 'a//b.onsa', 'target/x.onsa', 'a\\b.onsa']) {
    await assert.rejects(project.create(path), path);
    await assert.rejects(project.rename('sub/b.onsa', path), path);
  }
  folder.files.set('a.onsa', 'a2');
  await assert.rejects(project.remove('a.onsa'), /ほかのエディタ/);
  assert.equal(folder.files.get('a.onsa'), 'a2');
  assert.equal(folder.files.get('theirs.onsa'), 't');
  assert.equal(folder.files.get('sub/b.onsa'), 'b1');
  await project.remove('a.onsa');
  assert.equal(folder.files.has('a.onsa'), false);
});
