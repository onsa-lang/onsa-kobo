// The editor of the code: CodeMirror 6 with only the parts we use (KD-4). Nothing outside this file and the
// others that begin with `code-` knows of CodeMirror.
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory, redo, undo } from '@codemirror/commands';
import type { Extension, Range } from '@codemirror/state';
import { Annotation, Compartment, EditorSelection, EditorState, StateEffect, StateField, Transaction } from '@codemirror/state';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { Decoration, drawSelection, EditorView, highlightActiveLine, keymap, lineNumbers, ViewPlugin, WidgetType } from '@codemirror/view';
import { changes } from '../project/changes.ts';
import type { Project } from '../project/project.ts';
import type { Around, Beside, Editor, Mark } from './editor.ts';
import { completeBy, offer, popups, vimKeys } from './code-popup.ts';
import { looks } from './code-look.ts';
import type { Asks } from './code-look.ts';
import { numberKnobs } from './code-number.ts';
import type { Speed } from '../wiring/speeds.ts';
import { h } from './dom.ts';
import { colours } from '../compiler/highlight.ts';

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

const setSpeeds = StateEffect.define<ReadonlyMap<number, Speed>>();
/** On the edge of the lines, where no letter is. They go along with the text until the next check. */
const speeds = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(shown, transaction) {
    let now = shown.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(setSpeeds)) continue;
      const { doc } = transaction.state;
      now = Decoration.set([...effect.value].filter(([line]) => line <= doc.lines)
        .map(([line, speed]) => Decoration.line({ class: `cm-speed speed-${speed}` }).range(doc.line(line).from)), true);
    }
    return now;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const setBeside = StateEffect.define<readonly Beside[]>();
const besides = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(shown, transaction) {
    let now = shown.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(setBeside)) continue;
      const { doc } = transaction.state;
      const moved = new Set(effect.value.map(([element]) => element));
      const add = effect.value.flatMap(([element, line, first]) => (line === undefined || line > doc.lines ? [] : [Decoration.widget({ widget: new BesideWidget(element), side: first ? 1 : 2 }).range(doc.line(line).to)]));
      now = now.update({ filter: (_a, _b, d) => !moved.has((d.spec.widget as BesideWidget).element), add, sort: true });
    }
    return now;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** The element is of someone else, who draws in it. */
class BesideWidget extends WidgetType {
  readonly element: HTMLElement;
  constructor(element: HTMLElement) {
    super();
    this.element = element;
  }
  override eq(other: BesideWidget) { return other.element === this.element; }
  toDOM() { return h('span', { class: 'cm-beside' }, this.element); }
  override ignoreEvent() { return true; }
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
  }), { scrollIntoView: true, userEvent: 'input.type.line' });
  return true;
}

/** The history, and before it the keys of vim when they are on. */
const plain: Extension = history();

export function codeEditor(project: Project, around: Around): Editor {
  let path = '';
  let vim = false;
  let closed = false;
  let keysNow = plain;
  const keysOf = new Compartment();
  const text = () => project.file(path)?.text ?? '';
  const view = new EditorView({ parent: h('div', { class: 'code-editor' }) });
  const element = view.dom.parentElement!;

  const numbers = { number: (at: number) => around.number(path, at), get wanted() { return !around.readonly && around.knobs(); } };
  const asks: Asks = { numbers, look: (at) => around.look(path, at), define: (at) => around.define(path, at), back: around.back };

  // While a Japanese conversion goes on, a change of what is drawn beside it could cut it short.
  const waiting = new Map<string, () => void>();
  const draw = (what: string, run: () => void) => {
    if (view.composing) waiting.set(what, run);
    else run();
  };
  view.dom.addEventListener('compositionend', () => setTimeout(() => {
    for (const run of waiting.values()) run();
    waiting.clear();
  }));
  const besideNext = new Map<HTMLElement, Beside>();
  const mark = (list: readonly Mark[]) => draw('marks', () => {
    const end = view.state.doc.length;
    view.dispatch({ effects: setMarks.of(list.map((m) => ({ ...m, from: Math.min(m.from, end), to: Math.min(m.to, end) }))) });
  });

  const start = () => EditorState.create({
    doc: text(),
    extensions: [
      // First, so that vim sees a key before the keymaps do.
      keysOf.of(keysNow), popups, numberKnobs(numbers), looks(asks), around.readonly ? [EditorState.readOnly.of(true), EditorState.changeFilter.of(() => false)] : [], completeBy.of((all, at, asked) => around.complete(path, all, at, asked)),
      EditorState.languageData.of(() => [{ commentTokens: { line: '//' } }]),
      lineNumbers(), drawSelection(), highlightActiveLine(), marks, speeds, besides, colouring,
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
      annotations: [
        fromProject.of(true), Transaction.addToHistory.of(e.by === undefined),
        // One step to take back, also right after something was typed.
        ...(e.by === undefined ? [isolateHistory.of('full')] : []),
      ],
    });
  });

  return {
    element,
    get cursor() { return view.state.selection.main.head; },
    open(next) {
      path = next;
      view.setState(start());
    },
    replace(next) {
      view.dispatch({ changes: changes(view.state.sliceDoc(), next), annotations: isolateHistory.of('full') });
    },
    undo: () => undo(view),
    redo: () => redo(view),
    mark,
    colour: (lines) => draw('speeds', () => view.dispatch({ effects: setSpeeds.of(lines) })),
    beside: (places) => {
      // Those of two callers may wait at the same time.
      for (const place of places) besideNext.set(place[0], place);
      draw('beside', () => {
        view.dispatch({ effects: setBeside.of([...besideNext.values()]) });
        besideNext.clear();
      });
    },
    get seen() {
      const { scrollTop, clientHeight } = view.scrollDOM;
      if (clientHeight === 0) return undefined;
      const line = (height: number): number => view.state.doc.lineAt(view.lineBlockAtHeight(height).from).number;
      return [line(scrollTop), line(scrollTop + clientHeight)] as const;
    },
    reveal(from, to) {
      // In vim a selection is a mode of its own.
      const head = view.state.facet(vimKeys) ? from : to;
      view.dispatch({ selection: { anchor: from, head }, effects: EditorView.scrollIntoView(from, { y: 'center' }) });
      view.focus();
    },
    focus: () => view.focus(),
    offer(labels, take) {
      offer(view, labels, take);
      view.focus();
    },
    async setVim(on) {
      vim = on;
      const extension = on ? (await import('./code-vim.ts')).vimWith(around, asks) : plain;
      // Changed again, or closed, while it was loaded.
      if (vim !== on || closed) return;
      view.dispatch({ effects: keysOf.reconfigure(keysNow = extension) });
    },
    close() {
      closed = true;
      stop();
      view.destroy();
    },
  };
}
