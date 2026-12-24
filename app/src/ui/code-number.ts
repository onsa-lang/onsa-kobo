// A knob over a number of the code (KT-29): it comes when the mouse rests on the number, or when it is asked for at
// the cursor. It floats over the text and puts nothing into it, so no letter moves until a hand turns the knob.
import { isolateHistory } from '@codemirror/commands';
import type { Extension } from '@codemirror/state';
import { Annotation, StateEffect, StateField } from '@codemirror/state';
import type { DecorationSet, Tooltip } from '@codemirror/view';
import { Decoration, EditorView, keymap, showTooltip, ViewPlugin, WidgetType } from '@codemirror/view';
import { wordAt } from '../wiring/numbers.ts';
import type { Turning } from '../window/live.ts';
import { h, put } from './dom.ts';
import { knobView } from './knob.ts';

export interface Numbers {
  /** The number at a place of the text of now. `undefined`: none that can be turned, or nobody wants the knobs. */
  number(at: number): Promise<Turning | undefined>;
  readonly wanted: boolean;
}

/** Milliseconds that the mouse rests before the knob comes, and that it may be beside it before the knob goes. */
const REST = 300;
const AWAY = 250;

interface Shown {
  from: number;
  to: number;
  number: Turning;
  /** What stands in the place of the number while a hand has it. */
  text?: string;
  tooltip: Tooltip;
}

const show = StateEffect.define<Shown | undefined>();
const turned = StateEffect.define<string | undefined>();
/** The number itself was written, by its knob. */
const written = Annotation.define<boolean>();

const field = StateField.define<Shown | undefined>({
  create: () => undefined,
  update(shown, transaction) {
    // What is typed, here or in another window, sends the knob away.
    if (shown && transaction.docChanged) {
      const [from, to] = [transaction.changes.mapPos(shown.from, -1), transaction.changes.mapPos(shown.to, 1)];
      shown = transaction.annotation(written) ? { ...shown, from, to, tooltip: { ...shown.tooltip, pos: from } } : undefined;
    }
    for (const effect of transaction.effects) {
      if (effect.is(show)) shown = effect.value;
      else if (effect.is(turned) && shown) {
        const { text: _, ...rest } = shown;
        shown = effect.value === undefined ? rest : { ...rest, text: effect.value };
      }
    }
    return shown;
  },
  provide: (f) => [
    showTooltip.from(f, (shown) => shown?.tooltip ?? null),
    EditorView.decorations.from(f, (shown) => (shown ? inPlace(shown) : Decoration.none)),
  ],
});

class Reading extends WidgetType {
  readonly text: string;
  constructor(text: string) {
    super();
    this.text = text;
  }
  override eq(other: Reading) { return other.text === this.text; }
  toDOM() { return h('span', { class: 'cm-number cm-turning' }, this.text); }
}

function inPlace({ from, to, text }: Shown): DecorationSet {
  return Decoration.set((text === undefined ? Decoration.mark({ class: 'cm-turning' }) : Decoration.replace({ widget: new Reading(text) })).range(from, to));
}

function shownOf(number: Turning): Shown {
  const create = (view: EditorView) => {
    const late = h('p', { class: 'note' });
    let turns = false;
    let asked = 0;
    // Whether it can be heard is known a moment after the first turn.
    const tell = () => {
      put(late, number.late === true && '放すと聞こえます');
      clearTimeout(asking);
      if (turns && asked++ < 40) asking = setTimeout(tell, 100);
    };
    let asking: ReturnType<typeof setTimeout> | undefined;
    const knob = knobView(number.knob, () => number.value, (value) => {
      turns = true;
      number.turn(value);
      view.dispatch({ effects: turned.of(number.text) });
      tell();
    }, () => {
      if (!turns) return;
      turns = false;
      const { from, to } = view.state.field(field) ?? {};
      if (from === undefined || to === undefined) return;
      void number.write(from, (insert) => {
        const same = view.state.sliceDoc(from, to) === insert;
        view.dispatch({ ...(!same && { changes: { from, to, insert } }), effects: turned.of(undefined), annotations: [written.of(true), isolateHistory.of('full')] });
      }).then(tell);
    });
    const dom = h('div', { class: 'cm-knob' }, knob.element, late);
    dom.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' && (e.key !== 'Enter' || (e.target as Element).closest('input'))) return;
      e.preventDefault();
      close(view);
    });
    tell();
    return { dom, destroy: () => clearTimeout(asking) };
  };
  return { from: number.from, to: number.to, number, tooltip: { pos: number.from, above: true, create } };
}

function close(view: EditorView): void {
  if (!view.state.field(field, false)) return;
  const inside = knobIn(view)?.contains(document.activeElement);
  view.dispatch({ effects: show.of(undefined) });
  if (inside) view.focus();
}

const knobIn = (view: EditorView): HTMLElement | null => view.dom.querySelector<HTMLElement>('.cm-knob');

/** The number at the cursor, with the keys on its knob. False when there is none. */
export function turnHere(view: EditorView, numbers: Numbers): boolean {
  const { doc, selection: { main: { head } } } = view.state;
  if (!numbers.wanted || !wordAt(doc.toString(), head)) return false;
  void numbers.number(head).then((number) => {
    if (!number || view.state.doc !== doc) return;
    view.dispatch({ effects: show.of(shownOf(number)) });
    // The tooltip is there after the view has drawn it.
    knobIn(view)?.querySelector<HTMLElement | SVGElement>('[tabindex], input')?.focus();
  });
  return true;
}

export function numberKnobs(numbers: Numbers): Extension {
  const mouse = ViewPlugin.define((view) => {
    let over: { from: number; to: number } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** A button is down since it was pressed on the knob. */
    let holds = false;
    const at = (e: MouseEvent) => {
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos === null) return undefined;
      const line = view.state.doc.lineAt(pos);
      const word = wordAt(line.text, pos - line.from);
      if (!word) return undefined;
      const place = { from: line.from + word.from, to: line.from + word.to };
      // Beside the end of a line the nearest place is its last letter.
      const [a, b] = [view.coordsAtPos(place.from, 1), view.coordsAtPos(place.to, -1)];
      return a && b && e.clientX >= a.left - 1 && e.clientX <= b.right + 1 && e.clientY >= a.top - 1 && e.clientY <= b.bottom + 1 ? place : undefined;
    };
    const wait = (run: () => void, ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(run, ms);
    };
    const move = (e: MouseEvent) => {
      if (holds || !numbers.wanted) return;
      const shown = view.state.field(field, false);
      const knob = knobIn(view);
      // Its own keys keep it, and so does a mouse on it.
      if (knob && (knob.contains(e.target as Node) || knob.contains(document.activeElement))) return clearTimeout(timer);
      const word = e.buttons === 0 ? at(e) : undefined;
      if (word && over && word.from === over.from && word.to === over.to) return;
      over = word;
      if (shown && word?.from === shown.from) return clearTimeout(timer);
      if (!word) {
        if (shown) wait(() => close(view), AWAY);
        else clearTimeout(timer);
        return;
      }
      wait(() => {
        const { doc } = view.state;
        void numbers.number(word.from).then((number) => {
          if (number && over === word && view.state.doc === doc && !holds) view.dispatch({ effects: show.of(shownOf(number)) });
        });
      }, REST);
    };
    const leave = () => {
      over = undefined;
      if (!holds && !knobIn(view)?.contains(document.activeElement)) wait(() => close(view), AWAY);
    };
    const down = (e: PointerEvent) => {
      if (knobIn(view)?.contains(e.target as Node)) holds = true;
      else close(view);
    };
    const up = () => {
      if (!holds) return;
      holds = false;
      // The keys go back to the text, but not from under who types a value.
      if (knobIn(view)?.contains(document.activeElement) && !document.activeElement!.matches('input')) view.focus();
    };
    view.dom.addEventListener('mousemove', move);
    view.dom.addEventListener('mouseleave', leave);
    view.dom.addEventListener('pointerdown', down);
    for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, up);
    return {
      destroy() {
        clearTimeout(timer);
        view.dom.removeEventListener('mousemove', move);
        view.dom.removeEventListener('mouseleave', leave);
        view.dom.removeEventListener('pointerdown', down);
        for (const type of ['pointerup', 'pointercancel']) document.removeEventListener(type, up);
      },
    };
  });
  return [field, mouse, keymap.of([
    { key: 'Mod-i', run: (view) => turnHere(view, numbers) },
    { key: 'Escape', run: (view) => (view.state.field(field) ? (close(view), true) : false) },
  ])];
}
