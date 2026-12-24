// What a name is, beside it: under a mouse that rests, or at the cursor when it is asked for (KT-27).
import type { Extension } from '@codemirror/state';
import { StateEffect, StateField } from '@codemirror/state';
import type { Tooltip } from '@codemirror/view';
import { EditorView, hoverTooltip, keymap, showTooltip } from '@codemirror/view';
import type { Look } from '../compiler/look.ts';
import { h } from './dom.ts';
import type { Numbers } from './code-number.ts';
import { colours } from '../compiler/highlight.ts';

/** What the editor asks of the page. All places are of the text of now. */
export interface Asks {
  look(at: number): Promise<Look | undefined>;
  readonly numbers: Numbers;
  /** Goes to where the name is declared. */
  define(at: number): void;
  /** To where the last `define` began. */
  back(): void;
}

const show = StateEffect.define<Tooltip | undefined>();
const field = StateField.define<Tooltip | undefined>({
  create: () => undefined,
  update(shown, transaction) {
    for (const effect of transaction.effects) if (effect.is(show)) return effect.value;
    return transaction.docChanged || transaction.selection ? undefined : shown;
  },
  provide: (f) => showTooltip.from(f, (tooltip) => tooltip ?? null),
});

const MAC = /Mac/.test(globalThis.navigator?.platform ?? '');
const HOW = MAC ? '⌘クリックか F12 で定義へ、⌃- で戻る' : 'Ctrl+クリックか F12 で定義へ、Alt+← で戻る';

function tooltip({ from, to, head, doc }: Look): Tooltip & { end: number } {
  return { pos: from, end: to, above: true, create: () => ({ dom: h('div', { class: 'cm-look' },
    h('pre', {}, ...head.split('\n').flatMap((line, i) => [i > 0 && '\n', ...coloured(line)])),
    doc !== '' && h('p', {}, doc), h('p', { class: 'how' }, HOW)) }) };
}

function coloured(line: string): (Node | string)[] {
  let at = 0;
  const parts = colours(line).flatMap(({ from, to, colour }) => {
    const before = line.slice(at, from);
    at = to;
    return [before, h('span', { class: `cm-${colour}` }, line.slice(from, to))];
  });
  return [...parts, line.slice(at)];
}

/** At the cursor. */
export async function lookHere(view: EditorView, asks: Asks): Promise<void> {
  const { doc, selection } = view.state;
  const look = await asks.look(selection.main.head);
  if (look && view.state.doc === doc && view.state.selection.eq(selection)) view.dispatch({ effects: show.of(tooltip(look)) });
}

export function looks(asks: Asks): Extension {
  return [
    field,
    hoverTooltip(async (view, pos) => {
      const { doc } = view.state;
      const look = await asks.look(pos);
      return look && view.state.doc === doc ? tooltip(look) : null;
    }, { hideOnChange: true, hoverTime: 400 }),
    // ⌘ or Ctrl is for the definition, as in other editors, and Alt for one more cursor.
    EditorView.clickAddsSelectionRange.of((e) => e.altKey),
    EditorView.domEventHandlers({
      mousedown(e, view) {
        if (e.button !== 0 || !(MAC ? e.metaKey : e.ctrlKey)) return false;
        const at = view.posAtCoords(e);
        if (at === null) return false;
        e.preventDefault();
        asks.define(at);
        return true;
      },
    }),
    keymap.of([
      { key: 'F12', run: (view) => (asks.define(view.state.selection.main.head), true) },
      { key: 'Alt-ArrowLeft', mac: 'Ctrl--', run: () => (asks.back(), true) },
      { key: 'Mod-i', run: (view) => (void lookHere(view, asks), true) },
      { key: 'Escape', run: (view) => (view.state.field(field) ? (view.dispatch({ effects: show.of(undefined) }), true) : false) },
    ]),
  ];
}
