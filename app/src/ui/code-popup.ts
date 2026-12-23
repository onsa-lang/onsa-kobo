// The list at the cursor: the words that may come next, or the ways to mend an error.
import type { EditorState, Extension } from '@codemirror/state';
import { Annotation, Facet, Prec, StateEffect, StateField, Transaction } from '@codemirror/state';
import type { Tooltip, TooltipView } from '@codemirror/view';
import { EditorView, showTooltip } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import type { Choice, Completion } from '../compiler/complete.ts';
import { h, put, set } from './dom.ts';

export type Complete = (text: string, at: number, asked: boolean) => Completion | undefined;

interface Popup {
  /** The place that the list hangs on. */
  from: number;
  choices: Choice[];
  now: number;
  take(view: EditorView, choice: Choice): void;
}

const show = StateEffect.define<Popup | undefined>();
/** On the change that a choice makes. */
const chosen = Annotation.define<boolean>();

/** What answers for the words. */
export const completeBy = Facet.define<Complete>();
/** On a letter that `vimWith` joins to the command before it. */
export const letter = Annotation.define<boolean>();
/** Whether the keys are those of vim. */
export const vimKeys = Facet.define<boolean, boolean>({ combine: (values) => values.includes(true) });

const field = StateField.define<Popup | undefined>({
  create: () => undefined,
  update(popup, transaction) {
    for (const effect of transaction.effects) if (effect.is(show)) return effect.value;
    if (!transaction.docChanged && !transaction.selection) return popup;
    // Only what is typed letter by letter opens it: no conversion, no paste, no command of vim.
    const typed = transaction.annotation(Transaction.userEvent) === 'input.type' || transaction.annotation(letter);
    const erased = transaction.isUserEvent('delete.backward') && popup?.take === insert;
    return (typed || erased) && !transaction.annotation(chosen) ? words(transaction.state, false) : undefined;
  },
  // `list` is one function, so CodeMirror keeps the element while the list lives.
  provide: (f) => showTooltip.from(f, (popup): Tooltip | null => popup ? { pos: popup.from, create: list } : null),
});

const open = (state: EditorState): Popup | undefined => state.field(field);

function words(state: EditorState, asked: boolean): Popup | undefined {
  const { main, ranges } = state.selection;
  if (!main.empty || ranges.length > 1) return undefined;
  const found = state.facet(completeBy)[0]?.(state.sliceDoc(), main.head, asked);
  if (!found) return undefined;
  // The word is there already.
  const [only] = found.choices;
  if (!asked && found.choices.length === 1 && same(state, found.from, only!)) return undefined;
  return { ...found, now: 0, take: insert };
}

const same = (state: EditorState, from: number, choice: Choice) =>
  !choice.also && state.sliceDoc(from, state.selection.main.head) === choice.insert;

function insert(view: EditorView, choice: Choice): void {
  const { from } = open(view.state)!;
  const { head } = view.state.selection.main;
  const shift = choice.also && choice.also.from <= from ? choice.also.insert.length - (choice.also.to - choice.also.from) : 0;
  view.dispatch({
    changes: [{ from, to: head, insert: choice.insert }, ...(choice.also ? [choice.also] : [])],
    selection: { anchor: from + shift + (choice.cursor ?? choice.insert.length) },
    scrollIntoView: true,
    // Vim takes back a whole time of typing at once; elsewhere the choice is a step of its own.
    annotations: [chosen.of(true), Transaction.userEvent.of('input.type'), ...(view.state.facet(vimKeys) ? [] : [isolateHistory.of('full')])],
  });
  if (/[(.]$/.test(choice.insert.slice(0, choice.cursor))) ask(view, false);
}

function ask(view: EditorView, asked: boolean): boolean {
  const popup = words(view.state, asked);
  if (popup || open(view.state)) view.dispatch({ effects: show.of(popup) });
  return !!popup;
}

/** Shows a list of the caller's own at the cursor. */
export function offer(view: EditorView, labels: readonly string[], take: (index: number) => void): void {
  const choices = labels.map((label): Choice => ({ label, kind: 'fix', detail: '', doc: '', insert: '' }));
  view.dispatch({ effects: show.of({
    from: view.state.selection.main.head, choices, now: 0,
    take(from, choice) {
      from.dispatch({ effects: show.of(undefined) });
      take(choices.indexOf(choice));
    },
  }) });
}

const KINDS: Record<string, string> = {
  flow: '〜', fn: 'ƒ', local: 'x', const: 'C', struct: 'S', enum: 'E', type: 'T', trait: 'T', effect: '!', field: '.', variant: 'E',
  module: 'M', keyword: 'k', clock: '♪', attribute: '@', key: '=', fix: '✓', handler: '!',
};

function list(view: EditorView): TooltipView {
  const options = h('ul', { role: 'listbox', 'aria-label': '候補' });
  const doc = h('p', { class: 'doc' });
  const dom = h('div', { class: 'cm-choices' }, options, doc);
  // The editor keeps the keys.
  dom.addEventListener('mousedown', (e) => e.preventDefault());
  let shown: Choice[] | undefined;
  const draw = () => {
    const popup = open(view.state);
    if (!popup) return;
    if (shown !== popup.choices) {
      shown = popup.choices;
      put(options, ...shown.map((choice) => h('li', { role: 'option', onclick: () => popup.take(view, choice) },
        h('span', { class: `kind kind-${choice.kind}`, 'aria-hidden': 'true' }, KINDS[choice.kind] ?? ''),
        h('span', { class: 'label' }, choice.label), h('span', { class: 'detail' }, choice.detail))));
    }
    [...options.children].forEach((option, i) => set(option, { 'aria-selected': i === popup.now ? 'true' : 'false' }));
    options.children[popup.now]?.scrollIntoView?.({ block: 'nearest' });
    const text = popup.choices[popup.now]?.doc ?? '';
    put(doc, text);
    set(doc, { hidden: !text });
  };
  draw();
  return { dom, update: draw };
}

function key(e: KeyboardEvent, view: EditorView): boolean {
  if (e.isComposing || e.metaKey) return false;
  const plain = !e.ctrlKey && !e.altKey && !e.shiftKey;
  const popup = open(view.state);
  const control = e.ctrlKey && !e.altKey && !e.shiftKey ? e.key : '';
  if (e.ctrlKey && e.code === 'Space' || e.altKey && e.key === 'Escape') return ask(view, true) || true;
  if (!popup) {
    // As in vim: both open the list. Where no text can be written, in vim's other modes, they are vim's.
    if (control !== 'p' && control !== 'n' || !view.state.facet(EditorView.editable)) return false;
    ask(view, true);
    return true;
  }
  const step = plain && e.key === 'ArrowDown' || control === 'n' ? 1 : plain && e.key === 'ArrowUp' || control === 'p' ? -1 : 0;
  if (step) {
    const { length } = popup.choices;
    view.dispatch({ effects: show.of({ ...popup, now: (popup.now + step + length) % length }) });
    return true;
  }
  const choice = popup.choices[popup.now]!;
  if (plain && (e.key === 'Enter' || e.key === 'Tab')) {
    // The whole word stands there: Enter is a new line.
    if (e.key === 'Enter' && popup.take === insert && same(view.state, popup.from, choice)) {
      view.dispatch({ effects: show.of(undefined) });
      return false;
    }
    popup.take(view, choice);
    return true;
  }
  if (e.key === 'Escape') {
    view.dispatch({ effects: show.of(undefined) });
    // In vim the same key also ends the typing.
    return !view.state.facet(vimKeys) || popup.take !== insert;
  }
  return false;
}

export const popups: Extension = [
  field,
  Prec.highest(EditorView.domEventHandlers({
    keydown(e, view) {
      if (!key(e, view)) return false;
      e.preventDefault();
      // Not for the page, and not for the handlers of vim.
      e.stopPropagation();
      return true;
    },
    blur(_, view) {
      if (open(view.state)) setTimeout(() => { if (open(view.state)) view.dispatch({ effects: show.of(undefined) }); });
    },
  })),
];
