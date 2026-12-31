// A knob of a flow itself, the same in its window and in the boxes that are wired to it. Where it stands is kept
// beside the code, and can become the `default` in the code (KD-6).
import type { Knob } from '../audio/table.ts';
import type { FlowWindow } from '../window/flow-window.ts';
import type { KnobView } from './knob.ts';
import { knobView, show } from './knob.ts';
import { h, set } from './dom.ts';
import { eachFrame } from './scope-view.ts';

export interface KnobHands {
  /** The hand is off a knob of the flow. */
  kept(model: FlowWindow): void;
  asDefault(model: FlowWindow, knob: Knob): void | Promise<void>;
}

export function flowKnob(model: FlowWindow, knob: Knob, hands: KnobHands, turned?: () => void): KnobView {
  const view = knobView(knob, () => model.value(knob), (v) => { model.turn(knob, v); mark(); turned?.(); }, () => { if (!model.letGo(knob)) hands.kept(model); });
  const button = h('button', { class: 'plain out', title: `コードの default を、今の値にする（今の default は ${show(knob, knob.initial)}）`, onclick: (e: Event) => { e.preventDefault(); void hands.asDefault(model, knob); } }, 'default にする');
  // Its place stays, so that nothing moves under the hand.
  const mark = () => set(button, { style: `visibility: ${isTurned(model, knob) ? 'visible' : 'hidden'}` });
  if (knob.ranged) view.element.append(button);
  mark();
  return { element: view.element, refresh: () => { view.refresh(); mark(); lineMark(model, knob, view.element); } };
}

const isTurned = (model: FlowWindow, knob: Knob): boolean => knob.ranged && !model.lined(knob) && model.value(knob) !== knob.initial;

/** For the knobs of an array, which have no room for a button each. */
export function rowDefault(model: FlowWindow, knobs: readonly Knob[], hands: KnobHands): KnobView {
  const button = h('button', { class: 'plain', title: 'コードの default を、この並びの今の値にする', onclick: () => void write() }, 'default にする');
  const write = async () => {
    // Each of them is a change of the code, and the next one is of the code after it.
    for (const { id } of knobs) {
      const knob = model.knobs.find((k) => k.id === id);
      if (knob && isTurned(model, knob)) await hands.asDefault(model, knob);
    }
  };
  const refresh = () => set(button, { style: `visibility: ${knobs.some((k) => isTurned(model, k)) ? 'visible' : 'hidden'}` });
  refresh();
  return { element: button, refresh };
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
