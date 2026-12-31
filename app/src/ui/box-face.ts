// The GUI face of an open box: the knobs of this one part, in the order of its inputs. What a knob has when it is
// let go is written into the code, so that the code goes on saying all that is heard.
import type { Knob } from '../audio/table.ts';
import type { FlowWindow } from '../window/flow-window.ts';
import type { KnobView } from './knob.ts';
import { knobView } from './knob.ts';
import type { KnobHands } from './flow-knob.ts';
import { alongLines, flowKnob, lineMark } from './flow-knob.ts';
import { knobBoard } from './knob-board.ts';
import { h, put } from './dom.ts';

/** An input `at param` of the part. */
export interface Port {
  index: number;
  name: string;
  /** What the code has there. */
  text: string;
  /** The ids of the knobs that the code has a value for: itself, or what is in a struct or an array. */
  parts: string[];
  /** Beside those there are others, which the code says with a name or a sum. */
  more?: boolean;
  /** Wired to an input of the flow, or to a field of one, whose knobs it then has: the way to them. */
  input?: string;
}

/** The knobs that a port has. */
export const knobsAt = (model: FlowWindow, { parts, input }: Port): Knob[] =>
  (parts.length > 0 ? parts.flatMap((id) => model.part(id) ?? []) : input === undefined ? [] : model.knobs.filter((k) => k.path === input || k.path.startsWith(`${input}.`)));

export interface BoxFace {
  element: HTMLElement;
  /** The code or the build is another. */
  update(): void;
  close(): void;
}

export function boxFace(model: FlowWindow, ports: () => Port[], hands: KnobHands & { turned(index: number, knob: Knob, value: number): void; expose(index: number): void }): BoxFace {
  const element = h('div', { class: 'gui-face' });
  let shown: string | undefined;
  let views: KnobView[] = [];
  const along = alongLines(model, () => { for (const v of views) v.refresh(); });
  const update = () => {
    const now = ports().map((p) => ({ ...p, knobs: knobsAt(model, p) }));
    // The numbers are not in it: a knob that is held stays the same element.
    const form = JSON.stringify(now.map(({ text, knobs, ...p }) => (knobs.length > 0 ? { ...p, knobs: knobs.map((k) => ({ ...k, offset: 0 })) } : { ...p, text })));
    if (form !== shown) {
      shown = form;
      views = [];
      put(element, h('section', { class: 'knobs' }, ...now.flatMap((p) => {
        if (p.knobs.length === 0) return [h('div', { class: 'knob' }, h('span', { class: 'name', title: p.name }, p.name), h('code', { title: p.text }, p.text))];
        const board = knobBoard(p.knobs, (knob) => view(p.index, knob, p.parts.length > 0));
        views.push(...board.views);
        return [...board.elements, ...(p.more ? [h('p', { class: 'note' }, `${p.name} のほかの値は、コードにあります`)] : [])];
      })),
      now.length === 0 && h('p', { class: 'note' }, 'この部品には、つまみがありません'));
    }
    for (const v of views) v.refresh();
    along(model.face === 'diagram');
  };
  const view = (index: number, knob: Knob, own: boolean): KnobView => {
    if (!own) {
      const made = flowKnob(model, knob, hands);
      made.element.append(h('span', { class: 'note' }, `= ${knob.path}`));
      return made;
    }
    const made = knobView(knob, () => model.value(knob), (v) => model.turn(knob, v), () => { if (!model.letGo(knob)) hands.turned(index, knob, model.value(knob)); });
    // One of many goes out only with the others, and that is a matter of the code.
    if (!knob.path.includes('.')) made.element.append(h('button', { class: 'plain out', title: 'この flow のつまみにする', onclick: () => hands.expose(index) }, '外へ出す'));
    return { element: made.element, refresh: () => { made.refresh(); lineMark(model, knob, made.element); } };
  };
  return { element, update, close: () => along(false) };
}
