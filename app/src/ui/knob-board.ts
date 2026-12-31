// Many knobs, laid out as window/board.ts says.
import type { Knob } from '../audio/table.ts';
import { framesOf } from '../window/board.ts';
import { h, put } from './dom.ts';
import type { KnobView } from './knob.ts';

/** `beside`: what stands next to the name of a row, for all of its knobs. `turned`: one of the row was. */
export function knobBoard(knobs: readonly Knob[], view: (knob: Knob, turned?: () => void) => KnobView, beside?: (knobs: readonly Knob[]) => KnobView): { elements: HTMLElement[]; views: KnobView[] } {
  const views: KnobView[] = [];
  const made = <T extends KnobView>(one: T): T => (views.push(one), one);
  const elements = framesOf(knobs).flatMap(({ title, rows }): HTMLElement[] => {
    const all = rows.map(({ knobs, title: name, marks }) => {
      const all = marks && beside && made(beside(knobs));
      const each = knobs.map((knob) => made(view(knob, all?.refresh)).element);
      if (!marks) return each[0]!;
      each.forEach((element, i) => put(element.querySelector('.name')!, marks[i]!));
      return h('div', { class: 'knob-row', role: 'group', 'aria-label': name }, h('div', { class: 'heading' }, h('span', { class: 'name' }, name), all?.element), h('div', { class: 'cells' }, ...each));
    });
    return title === '' ? all : [h('div', { class: 'knob-frame', role: 'group', 'aria-label': title }, h('h4', {}, title), h('div', { class: 'knobs' }, ...all))];
  });
  return { elements, views };
}
