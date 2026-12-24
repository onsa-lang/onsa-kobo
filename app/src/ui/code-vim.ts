// The keys of vim for the editor (KD-4). Loaded only when they are turned on. The package does the work;
// here is what it leaves to the page.
import { history, isolateHistory } from '@codemirror/commands';
import { indentService } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { Compartment, EditorState, Prec, StateEffect, StateField, Transaction } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { getCM, Vim, vim } from '@replit/codemirror-vim';
import { lookHere } from './code-look.ts';
import type { Asks } from './code-look.ts';
import { turnHere } from './code-number.ts';
import { letter, vimKeys } from './code-popup.ts';
import type { Around } from './editor.ts';
import { STEPS, WITH_CTRL } from '../window/steps.ts';
import type { Step } from '../window/steps.ts';

type OfPage = Pick<Around, 'save' | 'quit' | 'step'>;
const pages = new WeakMap<EditorView, OfPage>();
const asked = new WeakMap<EditorView, Asks>();
// The commands are of all editors at once.
const forPage = (run: (page: OfPage) => void) => (cm: { cm6: EditorView }) => {
  const page = pages.get(cm.cm6);
  // When vim is done with the key: the editor may be gone then.
  if (page) setTimeout(() => run(page));
};
Vim.defineEx('write', 'w', (cm: { cm6: EditorView }) => pages.get(cm.cm6)?.save());
// Also with `!`: what was typed is kept by the project and not by the window, so nothing is lost.
Vim.defineEx('quit', 'q', forPage((page) => page.quit(false)));
Vim.defineEx('close', 'clo', forPage((page) => page.quit(false)));
Vim.defineEx('wq', 'wq', forPage((page) => page.quit(true)));
Vim.defineEx('xit', 'x', forPage((page) => page.quit(true)));
// In the insert mode Ctrl+W goes on taking back a word.
Vim.unmap('<C-w>', 'normal');
Vim.defineAction('window', (cm: { cm6: EditorView }, args) => forPage((page) => page.step((args as unknown as { step: Step }).step))(cm));
for (const [key, step] of Object.entries(STEPS)) {
  const keys = key.startsWith('Arrow') ? [`<${key.slice(5)}>`] : WITH_CTRL.includes(key) ? [key, `<C-${key}>`] : [key];
  for (const k of keys) for (const context of ['normal', 'visual']) Vim.mapCommand(`<C-w>${k}`, 'action', 'window', { step }, { context });
}
const commands: [string, string[], (view: EditorView, asks: Asks) => void][] = [
  ['define', ['gd', '<C-]>'], (view, asks) => asks.define(view.state.selection.main.head)],
  ['back', ['<C-t>'], (_, asks) => asks.back()],
  ['look', ['K'], (view, asks) => { if (!turnHere(view, asks.numbers)) void lookHere(view, asks); }],
];
for (const [name, keys, run] of commands) {
  Vim.defineAction(name, (cm: { cm6: EditorView }) => run(cm.cm6, asked.get(cm.cm6)!));
  for (const key of keys) Vim.mapCommand(key, 'action', name, {}, { context: 'normal' });
}

/** `u` takes back all that was typed from `i` to Esc, as vim does. Each command is a step of its own. */
const oneInsert = history({
  newGroupDelay: Infinity,
  joinToEvent: (transaction, adjacent) => adjacent && transaction.annotation(Transaction.userEvent) !== 'input.type.compose.start',
});

/** For `o`, `O` and `==`. */
const indents = indentService.of((context, pos) => {
  const line = context.lineAt(pos, 1).text;
  const above = context.state.doc.lineAt(pos).number > 1 ? context.lineAt(pos, -1) : undefined;
  const before = above && above.from < pos ? above.text : '';
  const depth = /^ */.exec(before)![0].length + (/[{([]\s*(?:\/\/.*)?$/.test(before) ? 2 : 0);
  return Math.max(0, depth - (/^\s*[})\]]/.test(line) ? 2 : 0));
});

/** `cw` and `o` change the text before the typing begins; what is typed then belongs to that step. */
const joins = StateEffect.define<boolean>();
const join = StateField.define<boolean>({
  create: () => false,
  update: (was, transaction) => transaction.effects.find((e) => e.is(joins))?.value ?? (was && !transaction.docChanged),
});
const joinFirst = EditorState.transactionFilter.of((transaction) => {
  const { changes, selection, effects, scrollIntoView } = transaction;
  if (!transaction.docChanged || !transaction.startState.field(join) || !/^(?:input\.type|input\.type\.line)$/.test(transaction.annotation(Transaction.userEvent) ?? '')) return transaction;
  return { changes, selection, effects, scrollIntoView, annotations: [Transaction.userEvent.of('input.type.compose'), letter.of(true)] };
});

const editable = new Compartment();

/**
 * Out of the insert mode the keys are commands. The page then takes no text at all, so a Japanese
 * input method that is on does not catch them, and it is on again in the insert mode.
 */
const keysOnly = ViewPlugin.define((view) => {
  const cm = getCM(view)!;
  let doc = view.state.doc;
  let typing = true;
  let gone = false;
  const change = ({ mode }: { mode: string }) => {
    const now = mode === 'insert' || mode === 'replace';
    const before = doc;
    // The mode can change in the middle of an update.
    queueMicrotask(() => {
      if (now === typing || gone) return;
      typing = now;
      const alone = !now || view.state.doc === before;
      const focused = view.hasFocus;
      view.dispatch({ effects: [editable.reconfigure(EditorView.editable.of(now)), joins.of(!alone)], ...(alone ? { annotations: isolateHistory.of('full') } : {}) });
      if (focused && !view.hasFocus) view.focus();
    });
  };
  const keyDone = () => { doc = view.state.doc; };
  cm.on('vim-mode-change', change);
  cm.on('vim-keypress', keyDone);
  change({ mode: 'normal' });
  return {
    destroy() {
      gone = true;
      cm.off('vim-mode-change', change);
      cm.off('vim-keypress', keyDone);
    },
  };
});

export function vimWith(page: OfPage, asks: Asks): Extension {
  return [
    vim({ status: true }), Prec.lowest(keysOnly), oneInsert, join, joinFirst, indents, vimKeys.of(true),
    editable.of(EditorView.editable.of(true)),
    EditorView.contentAttributes.of({ tabindex: '0' }),
    ViewPlugin.define((view) => {
      pages.set(view, page);
      asked.set(view, asks);
      return {};
    }),
  ];
}
