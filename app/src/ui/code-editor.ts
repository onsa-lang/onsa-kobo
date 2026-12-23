// The editor of the code: CodeMirror 6 with only the parts we use (KD-4). Nothing outside this file knows
// of CodeMirror.
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import type { Range } from '@codemirror/state';
import { Annotation, EditorSelection, EditorState, StateEffect, StateField, Transaction } from '@codemirror/state';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { Decoration, drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers, ViewPlugin } from '@codemirror/view';
import { changes } from '../project/changes.ts';
import type { Project } from '../project/project.ts';
import type { Editor, Mark } from './editor.ts';
import { h } from './dom.ts';
import { colours } from './highlight.ts';

/** On a change that came from the project: the project need not hear it again. */
const fromProject = Annotation.define<boolean>();

const setMarks = StateEffect.define<readonly Mark[]>();
const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(shown, transaction) {
    let now = shown.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (effect.is(setMarks)) now = underline(transaction.state, effect.value);
    }
    return now;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function underline(state: EditorState, list: readonly Mark[]): DecorationSet {
  return Decoration.set(list.map(({ from, to, message }): Range<Decoration> => {
    const line = state.doc.lineAt(from);
    // A place between two characters is shown on the one after it, or before it at the end of a line.
    const [a, b] = to > from ? [from, to] : from < line.to ? [from, from + 1] : [Math.max(line.from, from - 1), from];
    return a === b
      ? Decoration.line({ class: 'cm-error-line', attributes: { title: message } }).range(line.from)
      : Decoration.mark({ class: 'cm-error', attributes: { title: message } }).range(a, b);
  }), true);
}

const colouring = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) {
    this.decorations = colour(view);
  }
  update(update: ViewUpdate) {
    if (update.docChanged || update.viewportChanged) this.decorations = colour(update.view);
  }
}, { decorations: (plugin) => plugin.decorations });

function colour({ state, visibleRanges }: EditorView): DecorationSet {
  const found: Range<Decoration>[] = [];
  for (const { from, to } of visibleRanges) {
    for (let at = from; at <= to;) {
      const line = state.doc.lineAt(at);
      for (const c of colours(line.text)) {
        found.push(Decoration.mark({ class: `cm-${c.colour}` }).range(line.from + c.from, line.from + c.to));
      }
      at = line.to + 1;
    }
  }
  // Two ranges may share a line.
  return Decoration.set(found, true);
}

// The page plays and stops with ⌘Enter.
const keys = defaultKeymap.filter(({ key }) => key !== 'Mod-Enter');

/** The new line starts under the text of this one, and one step in after an open bracket. */
function newLine(view: EditorView): boolean {
  view.dispatch(view.state.changeByRange(({ from, to }) => {
    const line = view.state.doc.lineAt(from);
    const before = line.text.slice(0, from - line.from);
    const indent = /^ */.exec(before)![0];
    const opens = /[{([]\s*$/.test(before);
    const closes = opens && /^\s*[})\]]/.test(view.state.sliceDoc(to, line.to));
    const head = `\n${indent}${opens ? '  ' : ''}`;
    return {
      changes: { from, to, insert: head + (closes ? `\n${indent}` : '') },
      range: EditorSelection.cursor(from + head.length),
    };
  }), { scrollIntoView: true, userEvent: 'input' });
  return true;
}

export function codeEditor(project: Project): Editor {
  let path = '';
  const text = () => project.file(path)?.text ?? '';
  const view = new EditorView({ parent: h('div', { class: 'code-editor' }) });
  const element = view.dom.parentElement!;

  // While a Japanese conversion goes on, a change of the marks beside it could cut it short.
  let waiting: readonly Mark[] | undefined;
  const mark = (list: readonly Mark[]) => {
    if (view.composing) {
      waiting = list;
      return;
    }
    waiting = undefined;
    const end = view.state.doc.length;
    view.dispatch({ effects: setMarks.of(list.map((m) => ({ ...m, from: Math.min(m.from, end), to: Math.min(m.to, end) }))) });
  };
  view.dom.addEventListener('compositionend', () => setTimeout(() => { if (waiting) mark(waiting); }));

  const start = () => EditorState.create({
    doc: text(),
    extensions: [
      lineNumbers(), history(), drawSelection(), highlightActiveLine(), marks, colouring,
      EditorState.tabSize.of(2),
      EditorState.lineSeparator.of('\n'),
      EditorState.allowMultipleSelections.of(true),
      EditorView.contentAttributes.of({ 'aria-label': `${path} のコード`, autocapitalize: 'off', spellcheck: 'false' }),
      keymap.of([{ key: 'Enter', run: newLine }, ...historyKeymap, ...keys, indentWithTab]),
      EditorView.updateListener.of((update) => {
        if (!update.docChanged || update.transactions.every((t) => t.annotation(fromProject))) return;
        project.edit(path, update.state.sliceDoc(), view);
      }),
    ],
  });

  const stop = project.listen((e) => {
    if (e.type !== 'text' || e.path !== path || e.by === view) return;
    view.dispatch({
      changes: changes(view.state.sliceDoc(), text()),
      // What another editor of the same file wrote is undone there; what the app wrote, here too.
      annotations: [fromProject.of(true), Transaction.addToHistory.of(e.by === undefined)],
    });
  });

  return {
    element,
    open(next) {
      path = next;
      view.setState(start());
    },
    mark,
    reveal(from, to) {
      view.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, { y: 'center' }) });
      view.focus();
    },
    close() {
      stop();
      view.destroy();
    },
  };
}
