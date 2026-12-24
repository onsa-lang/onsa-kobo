// A knob of a flow itself, the same in its window and in the boxes that are wired to it. Where it stands is kept
// beside the code, and can become the `default` in the code (KD-6).
import type { Knob } from '../audio/table.ts';
import type { FlowWindow } from '../window/flow-window.ts';
import type { KnobView } from './knob.ts';
import { knobView } from './knob.ts';
import { h, set } from './dom.ts';
import { eachFrame } from './scope-view.ts';

export interface KnobHands {
  /** The hand is off a knob of the flow. */
  kept(model: FlowWindow): void;
  asDefault(model: FlowWindow, knob: Knob): void | Promise<void>;
}

export function flowKnob(model: FlowWindow, knob: Knob, hands: KnobHands): KnobView {
  const view = knobView(knob, () => model.value(knob), (v) => { model.turn(knob, v); mark(); }, () => { if (!model.letGo(knob)) hands.kept(model); });
  const button = h('button', { class: 'plain out', title: `コードの default を、今の値にする（今の default は ${knob.initial}）`, onclick: (e: Event) => { e.preventDefault(); void hands.asDefault(model, knob); } }, 'default にする');
  // Its place stays, so that nothing moves under the hand.
  const mark = () => set(button, { style: `visibility: ${knob.ranged && !model.lined(knob) && model.value(knob) !== knob.initial ? 'visible' : 'hidden'}` });
  if (knob.ranged) view.element.append(button);
  mark();
  return { element: view.element, refresh: () => { view.refresh(); mark(); lineMark(model, knob, view.element); } };
}

/** A knob that has a line is seen to have one: where a hand puts it is not where it stays. */
export function lineMark(model: FlowWindow, knob: Knob, element: HTMLElement): void {
  element.classList.toggle('on-line', model.lined(knob));
}

/** The knobs that have a line move with the song for as long as they are seen. */
export function alongLines(model: FlowWindow, refresh: () => void): (shown: boolean) => void {
  let last = NaN;
  const run = eachFrame(() => {
    const now = model.place();
    if (now === last) return;
    last = now;
    refresh();
  });
  return (shown) => run(shown && model.anyLine);
}
