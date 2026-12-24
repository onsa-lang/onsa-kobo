// A knob of a flow itself, the same in its window and in the boxes that are wired to it. Where it stands is kept
// beside the code, and can become the `default` in the code (KD-6).
import type { Knob } from '../audio/table.ts';
import type { FlowWindow } from '../window/flow-window.ts';
import type { KnobView } from './knob.ts';
import { knobView } from './knob.ts';
import { h, set } from './dom.ts';

export interface KnobHands {
  /** The hand is off a knob of the flow. */
  kept(model: FlowWindow): void;
  asDefault(model: FlowWindow, knob: Knob): void | Promise<void>;
}

export function flowKnob(model: FlowWindow, knob: Knob, hands: KnobHands): KnobView {
  const view = knobView(knob, () => model.value(knob), (v) => { model.turn(knob, v); mark(); }, () => hands.kept(model));
  const button = h('button', { class: 'plain out', title: `コードの default を、今の値にする（今の default は ${knob.initial}）`, onclick: (e: Event) => { e.preventDefault(); void hands.asDefault(model, knob); } }, 'default にする');
  // Its place stays, so that nothing moves under the hand.
  const mark = () => set(button, { style: `visibility: ${knob.ranged && model.value(knob) !== knob.initial ? 'visible' : 'hidden'}` });
  if (knob.ranged) view.element.append(button);
  mark();
  return { element: view.element, refresh: () => { view.refresh(); mark(); } };
}
