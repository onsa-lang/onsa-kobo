// The GUI face of an open box: the knobs of this one part, in the order of its inputs. What a knob has when it is
// let go is written into the code, so that the code goes on saying all that is heard.
import type { Knob } from '../audio/table.ts';
import type { FlowWindow } from '../window/flow-window.ts';
import { numberOf } from '../wiring/knobs.ts';
import type { KnobView } from './knob.ts';
import { knobView } from './knob.ts';
import type { KnobHands } from './flow-knob.ts';
import { alongLines, flowKnob, lineMark } from './flow-knob.ts';
import { h, put } from './dom.ts';

/** An input `at param` of the part. */
export interface Port {
  index: number;
  name: string;
  /** What the code has there. */
  text: string;
  /** A number of the code: the id of its knob. */
  part?: string;
  /** Wired to an input of the flow, whose knob it then is. */
  input?: string;
}

export interface BoxFace {
  element: HTMLElement;
  /** The code or the build is another. */
  update(): void;
  close(): void;
}

export function boxFace(model: FlowWindow, ports: () => Port[], hands: KnobHands & { write(index: number, text: string): void; expose(index: number): void }): BoxFace {
  const element = h('div', { class: 'gui-face' });
  let shown: string | undefined;
  let views: KnobView[] = [];
  const along = alongLines(model, () => { for (const v of views) v.refresh(); });
  const update = () => {
    const now = ports().map((p) => ({ ...p, knob: (p.part === undefined ? undefined : model.part(p.part)) ?? model.knobs.find((k) => k.input === p.input) }));
    // The numbers are not in it: a knob that is held stays the same element.
    const form = JSON.stringify(now.map(({ text, ...p }) => (p.knob ? p : { ...p, text })));
    if (form !== shown) {
      shown = form;
      const all = now.map((p) => ({ p, view: p.knob && view(p.index, p.knob, p.part !== undefined) }));
      views = all.flatMap(({ view: v }) => v ?? []);
      put(element, h('section', { class: 'knobs' }, ...all.map(({ p, view: v }) => (v ? v.element
        : h('div', { class: 'knob' }, h('span', { class: 'name', title: p.name }, p.name), h('code', { title: p.text }, p.text))))),
      now.length === 0 && h('p', { class: 'note' }, 'この部品には、つまみがありません'));
    }
    for (const v of views) v.refresh();
    along(model.face === 'diagram');
  };
  const view = (index: number, knob: Knob, own: boolean): KnobView => {
    if (!own) {
      const made = flowKnob(model, knob, hands);
      made.element.append(h('span', { class: 'note' }, `= ${knob.input}`));
      return made;
    }
    const made = knobView(knob, () => model.value(knob), (v) => model.turn(knob, v), () => { if (!model.letGo(knob)) hands.write(index, numberOf(model.value(knob), knob.ty)); });
    made.element.append(h('button', { class: 'plain out', title: 'この flow のつまみにする', onclick: () => hands.expose(index) }, '外へ出す'));
    return { element: made.element, refresh: () => { made.refresh(); lineMark(model, knob, made.element); } };
  };
  return { element, update, close: () => along(false) };
}
