import assert from 'node:assert/strict';
import { test } from 'node:test';
import './page.ts';
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { toRange } from '../src/compiler/places.ts';
import { changes } from '../src/project/changes.ts';
import { MemoryFolder } from '../src/project/memory.ts';
import { Project } from '../src/project/project.ts';
import { codeEditor } from '../src/ui/code-editor.ts';
import { colours } from '../src/compiler/highlight.ts';
import { example, request, single } from './compiler.ts';

const apply = (text: string, list: ReturnType<typeof changes>) =>
  list.toReversed().reduce((t, c) => t.slice(0, c.from) + c.insert + t.slice(c.to), text);

test('small changes make the new text', () => {
  const pairs: [string, string, number][] = [
    ['', '', 0], ['', 'a', 1], ['a', '', 1], ['aba', 'aa', 1], ['aa', 'aba', 1],
    ['let  a=1\nlet b = 2\n', 'let a = 1\n\nlet b = 2\n', 4], ['a b', 'a b\n', 1], ['  a', 'a', 1],
    ['x😀y', 'x😁y', 1], ['😀', '😀😀', 1], ['a\r\nb', 'a\nb', 1],
  ];
  for (const [old, now, count] of pairs) {
    const list = changes(old, now);
    assert.equal(apply(old, list), now, JSON.stringify([old, now, list]));
    assert.equal(list.length, count, JSON.stringify([old, now, list]));
    for (const c of list) assert.ok(!/^[\udc00-\udfff]|[\ud800-\udbff]$/.test(c.insert), 'no half of a character');
  }
});

test('a place of the compiler is the same characters in the editor', () => {
  // The column counts characters: the kanji is one, and the emoji too, which JavaScript counts as two.
  const files = single('/// 音\nfn f() {\n  let s = "音😀𝄞"; let t = zz\n}\n');
  const text = files['main.onsa']!;
  const places = request({ cmd: 'check', files }).diagnostics!.map((d) => {
    const { from, to } = toRange(text, d.span);
    return text.slice(from, to);
  });
  assert.ok(places.includes('zz') || places.includes(';'), JSON.stringify(places));
  assert.deepEqual(toRange('a😀b\nc', { line: 1, col: 3, end_line: 1, end_col: 4 }), { from: 3, to: 4 });
  assert.deepEqual(toRange('ab', { line: 9, col: 9, end_line: 9, end_col: 9 }), { from: 2, to: 2 });
});

test('the colours', () => {
  const of = (line: string) => colours(line).map(({ from, to, colour }) => `${colour}:${line.slice(from, to)}`);
  assert.deepEqual(of('  let y = saw~(f0) at sample // 音 "a"'), ['keyword:let', 'instance:saw~', 'keyword:at', 'comment:// 音 "a"']);
  assert.deepEqual(of('@param(min: -6.5e-3, unit: "a\\"//") x: F32 at param'),
    ['attribute:@param', 'number:6.5e-3', 'string:"a\\"//"', 'type:F32', 'keyword:at']);
  assert.deepEqual(of('for i in 0 ..< 0x1F { m.at(i) }'), ['keyword:for', 'keyword:in', 'number:0', 'number:0x1F']);
  assert.deepEqual(of('"open'), ['string:"open']);
});

const around = { complete: () => undefined, look: async () => undefined, number: async () => undefined, knobs: () => false, define() {}, back() {}, save() {}, quit() {}, step() {} };

async function open(path = 'voice.onsa') {
  const project = await Project.open(new MemoryFolder('p', example('first')));
  const editor = codeEditor(project, around);
  document.body.replaceChildren(editor.element);
  editor.open(path);
  return { project, editor, view: EditorView.findFromDOM(editor.element.querySelector<HTMLElement>('.cm-editor')!)! };
}

test('what is typed goes to the project, and what the project gets comes to the editor', async () => {
  const { project, view } = await open();
  const text = view.state.sliceDoc();
  view.dispatch({ changes: { from: 0, insert: '// 音\n' }, selection: { anchor: 5 } });
  assert.equal(project.file('voice.onsa')!.text, `// 音\n${text}`);

  // A change far away leaves the cursor, and one undo takes it back.
  const changed = project.file('voice.onsa')!.text.replace('default: 0.5', 'default: 0.25');
  project.edit('voice.onsa', changed);
  assert.equal(view.state.sliceDoc(), changed);
  assert.equal(view.state.selection.main.head, 5);
  undo(view);
  assert.equal(project.file('voice.onsa')!.text, `// 音\n${text}`);
  undo(view);
  assert.equal(project.file('voice.onsa')!.text, text);
});

test('two editors of one file: each takes back what was typed in it', async () => {
  const { project, view } = await open();
  const other = codeEditor(project, around);
  document.body.append(other.element);
  other.open('voice.onsa');
  const second = EditorView.findFromDOM(other.element.querySelector<HTMLElement>('.cm-editor')!)!;
  const text = view.state.sliceDoc();
  view.dispatch({ changes: { from: 0, insert: 'A' }, userEvent: 'input' });
  second.dispatch({ changes: { from: second.state.doc.length, insert: 'B' }, userEvent: 'input' });
  assert.equal(view.state.sliceDoc(), `A${text}B`);
  undo(view);
  assert.equal(second.state.sliceDoc(), `${text}B`);
  assert.equal(project.file('voice.onsa')!.text, `${text}B`);
  undo(view);
  assert.equal(project.file('voice.onsa')!.text, `${text}B`, 'not what the other one typed');
});

test('errors are underlined, move with the text, and an empty place is seen', async () => {
  const { editor, view } = await open('onsa.toml');
  const at = view.state.sliceDoc().indexOf('first');
  editor.mark([{ from: at, to: at + 5, message: 'E1 音' }]);
  const shown = () => [...editor.element.querySelectorAll('.cm-error')].map((e) => [e.textContent, e.getAttribute('title')]);
  assert.deepEqual(shown(), [['first', 'E1 音']]);
  view.dispatch({ changes: { from: 0, insert: 'xx' } });
  assert.deepEqual(shown(), [['first', 'E1 音']]);
  editor.mark([{ from: 9999, to: 9999, message: 'end' }]);
  assert.equal(editor.element.querySelectorAll('.cm-error-line, .cm-error').length, 1);
  editor.mark([]);
  assert.equal(editor.element.querySelectorAll('.cm-error-line, .cm-error').length, 0);
});

test('Enter goes in after a bracket and keeps the depth', async () => {
  const { view, project } = await open();
  project.edit('voice.onsa', 'fn f() {}');
  view.dispatch({ selection: { anchor: 8 } });
  const enter = () => view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  enter();
  assert.equal(view.state.sliceDoc(), 'fn f() {\n  \n}');
  assert.equal(view.state.selection.main.head, 11);
  view.dispatch({ changes: { from: 11, insert: 'x' }, selection: { anchor: 12 } });
  enter();
  assert.equal(view.state.sliceDoc(), 'fn f() {\n  x\n  \n}');
});

test('the keys of the page are not keys of the editor', async () => {
  const { view } = await open();
  const text = view.state.sliceDoc();
  for (const init of [{ key: 'Enter' }, { key: 's', code: 'KeyS' }]) {
    const e = new KeyboardEvent('keydown', { ...init, ctrlKey: true, bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(e);
    assert.equal(e.defaultPrevented, false, init.key);
  }
  assert.equal(view.state.sliceDoc(), text);
});
