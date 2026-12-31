// The line of a knob on the timeline (KT-38): its points, between which it goes as the knob does. What a hand does to
// them is one step of `Composer`.
import type { Point } from '../audio/lines.ts';
import type { Knob } from '../audio/table.ts';
import { fit, jumps } from '../audio/table.ts';
import { onLine } from '../project/note-edit.ts';
import { joined } from '../project/line-edit.ts';
import type { Moved } from '../project/line-edit.ts';
import type { Composer } from '../window/composer.ts';
import type { FlowWindow } from '../window/flow-window.ts';
import type { Transport } from '../window/transport.ts';
import { placeOf } from '../window/transport.ts';
import { drag } from './drag.ts';
import { h, put, set, svg } from './dom.ts';
import { fromPlace, show, stepped, toPlace } from './knob.ts';

export interface LineView {
  scale: HTMLElement;
  field: HTMLElement;
  /** Shows where the song is. */
  head: HTMLElement;
  /** The value of the one point that is chosen. */
  typed: HTMLElement;
  /** `undefined`: it is not shown. */
  draw(knob: Knob | undefined): void;
  key(e: KeyboardEvent, command: boolean): boolean;
  /** A hand is on it. */
  held(): boolean;
}

/** As far as it goes up and down, where the knob is on its way. */
const wayOf = (knob: Knob, value: number): number => Math.min(1, Math.max(0, toPlace(knob, value) || 0));

/** The corners of a line, from the head of the song to `beats`. The top is 0. */
export function cornersOf(points: readonly Point[], knob: Knob, beats: number): [number, number][] {
  const [first, last] = [points[0], points.at(-1)];
  if (!first || !last) return [];
  const all = [[0, first[1]] as Point, ...points, [Math.max(beats, last[0]), last[1]] as Point];
  return all.flatMap(([at, value], i): [number, number][] => {
    const y = 1 - wayOf(knob, value);
    const before = all[i - 1];
    // A switch, or one of some names, stays where it is until the next point.
    return jumps(knob) && before ? [[at, 1 - wayOf(knob, before[1])], [at, y]] : [[at, y]];
  });
}

export function lineView(model: FlowWindow, composer: Composer, time: Transport, sizes: { width(): number; grid(): number; beats(): number }): LineView {
  let knob: Knob | undefined;
  /** Their places in the list. */
  let chosen = new Set<number>();
  let draft: readonly Point[] | undefined;
  let of: readonly Point[] = [];

  const scale = h('div', { class: 'scale', 'aria-hidden': 'true' });
  const way = svg('polyline', { 'vector-effect': 'non-scaling-stroke' });
  const picture = svg('svg', { preserveAspectRatio: 'none', 'aria-hidden': 'true' }, way);
  const dots = h('div', {});
  const plane = h('div', { class: 'plane' }, picture, dots);
  const band = h('div', { class: 'choice', hidden: true });
  const head = h('i', { class: 'playline' });
  const field = h('div', { class: 'curve', tabindex: '0', role: 'application' }, plane, band, head);
  const say = (to: number) => {
    const [index] = chosen;
    if (index === undefined || !knob || !Number.isFinite(to)) return draw(knob);
    composer.setLine(knob.id, now().map((p, i) => (i === index ? [p[0], fit(knob!, to)] : p)));
  };
  const value: HTMLInputElement = h('input', { type: 'number', step: 'any', 'aria-label': '点の値', onchange: () => say(value.valueAsNumber) });
  /** In its place for a knob that stands at one of some names. */
  const names: HTMLSelectElement = h('select', { 'aria-label': '点の値', onchange: () => say(Number(names.value)) });
  const unit = h('span', {});
  const typed = h('label', { hidden: true }, '点の値', value, names, unit);

  const now = (): readonly Point[] => draft ?? (knob ? composer.line(knob.id) : []);
  const words = (v: number) => (knob!.kind === 'bool' ? (v ? '入' : '切') : `${show(knob!, v)} ${knob!.unit}`.trim());
  const draw = (next: Knob | undefined) => {
    if (next?.id !== knob?.id) [chosen, draft] = [new Set(), undefined];
    if (next?.choices !== knob?.choices) put(names, ...(next?.choices ?? []).map((c) => h('option', { value: c.value }, c.label)));
    knob = next;
    set(typed, { hidden: !knob || chosen.size !== 1 });
    if (!knob) return;
    const points = now();
    // Someone took a step back, or the file is another one: a choice is of places in the list.
    if (points.length !== of.length && !draft) chosen = new Set([...chosen].filter((i) => i < points.length));
    of = points;
    const [px, beats] = [sizes.width(), sizes.beats()];
    set(picture, { viewBox: `0 0 ${beats} 1` });
    set(way, { points: cornersOf(points, knob, beats).map((p) => p.join()).join(' ') });
    put(dots, ...points.map(([at, v], i) => h('div', {
      class: `point${chosen.has(i) ? ' chosen' : ''}`, 'data-index': i, style: `left: ${at * px}px; top: ${100 * (1 - wayOf(knob!, v))}%`,
      title: `${placeOf(at, time.meter)}、${words(v)}`,
    }, draft && chosen.has(i) && h('span', { class: wayOf(knob!, v) > 0.8 ? 'below' : '' }, words(v)))));
    put(scale, h('span', {}, words(knob.max)), h('span', {}, words(knob.min)));
    set(field, { 'aria-label': `${knob.label} の線。点は ${points.length} 個` });
    const [one] = chosen;
    set(typed, { hidden: chosen.size !== 1 });
    set(value, { hidden: knob.choices !== undefined });
    set(names, { hidden: knob.choices === undefined });
    for (const box of [value, names]) if (chosen.size === 1 && points[one!] && document.activeElement !== box) box.value = String(points[one!]![1]);
    put(unit, knob.unit);
  };

  const beatAt = (clientX: number) => (clientX - field.getBoundingClientRect().left) / sizes.width();
  const tall = () => plane.clientHeight || 100;
  const wayAt = (clientY: number) => 1 - (clientY - plane.getBoundingClientRect().top) / tall();
  const chosenOf = (all: readonly Point[]): Moved[] => [...chosen].map((i) => ({ was: i, from: all[i]!, to: all[i]! }));
  /** The points of now with others in the place of those that are chosen, which stay chosen. */
  const placed = (all: readonly Point[], moved: readonly Moved[]) => {
    const next = joined(all, moved);
    chosen = new Set(next.moved);
    return next.points;
  };

  drag(field, (e) => {
    if (!knob) return undefined;
    const k = knob;
    field.focus({ preventScroll: true });
    const at = (e.target as Element).closest<HTMLElement>('.point');
    const all = composer.line(k.id);
    if (!at && e.shiftKey) {
      const before = new Set(chosen);
      const { left, top } = field.getBoundingClientRect();
      return {
        move(x, y) {
          const [a, b] = [Math.min(e.clientX, e.clientX + x), Math.max(e.clientX, e.clientX + x)];
          const [c, d] = [Math.min(e.clientY, e.clientY + y), Math.max(e.clientY, e.clientY + y)];
          set(band, { hidden: false, style: `left: ${a - left}px; top: ${c - top}px; width: ${b - a}px; height: ${d - c}px` });
          chosen = new Set([...before, ...all.flatMap((p, i) => (p[0] >= beatAt(a) && p[0] <= beatAt(b) && wayOf(k, p[1]) <= wayAt(c) && wayOf(k, p[1]) >= wayAt(d) ? [i] : []))]);
          draw(k);
        },
        end: () => set(band, { hidden: true }),
      };
    }
    let from: Moved[];
    let held: Point;
    if (at) {
      const index = Number(at.dataset.index);
      if (e.shiftKey) {
        if (!chosen.delete(index)) chosen.add(index);
        draw(k);
        return undefined;
      }
      if (!chosen.has(index)) chosen = new Set([index]);
      [from, held] = [chosenOf(all), all[index]!];
    } else {
      held = [Math.max(0, onLine(beatAt(e.clientX), sizes.grid())), fit(k, fromPlace(k, wayAt(e.clientY)))];
      from = [{ from: held, to: held }];
    }
    let moved = from;
    const step = () => {
      draft = placed(all, moved);
      draw(k);
      // While the song stands, the hand is heard. While it plays, the line is, once the hand is off.
      if (model.sounding && !time.playing) model.turn(k, moved[at ? from.findIndex((m) => m.from === held) : 0]!.to[1]);
    };
    step();
    return {
      move(x, y) {
        const beats = Math.abs(x) < 4 ? 0 : onLine(held[0] + x / sizes.width(), sizes.grid()) - held[0];
        const by = Math.max(beats, -Math.min(...from.map((m) => m.from[0])));
        const up = Math.abs(y) < 3 ? 0 : -y / tall();
        moved = from.map((m) => ({ ...m, to: [m.from[0] + by, up === 0 ? m.from[1] : fit(k, fromPlace(k, wayOf(k, m.from[1]) + up))] }));
        step();
      },
      end() {
        const points = draft!;
        draft = undefined;
        if (!at || moved.some((m) => m.to[0] !== m.from[0] || m.to[1] !== m.from[1])) composer.setLine(k.id, points.map(([beat, v]) => [beat, Number(v.toPrecision(4))]));
        else draw(k);
        model.letGo(k);
      },
    };
  });
  const remove = () => {
    if (!knob || chosen.size === 0) return;
    const rest = now().filter((_, i) => !chosen.has(i));
    chosen = new Set();
    composer.setLine(knob.id, rest);
  };
  field.addEventListener('dblclick', (e) => {
    const at = (e.target as Element).closest<HTMLElement>('.point');
    // The second press of a double click that made it does not take it away.
    if (!at || performance.now() - made < 600) return;
    chosen = new Set([Number(at.dataset.index)]);
    remove();
  });
  let made = -Infinity;
  field.addEventListener('pointerdown', (e) => { if (!(e.target as Element).closest('.point')) made = performance.now(); }, true);

  return {
    scale, field, head, typed, draw,
    held: () => draft !== undefined,
    key(e, command) {
      if (!knob) return false;
      const k = knob;
      if (command) {
        if (e.code !== 'KeyA') return false;
        chosen = new Set(now().keys());
      } else if (e.altKey) return false;
      else if (e.key === 'Delete' || e.key === 'Backspace') remove();
      else if (e.key === 'Escape') chosen = new Set();
      else {
        const x = { ArrowLeft: -1, ArrowRight: 1 }[e.key] ?? 0;
        const y = { ArrowUp: 1, ArrowDown: -1 }[e.key] ?? 0;
        if (x === 0 && y === 0 || chosen.size === 0) return false;
        const all = now();
        const by = Math.max(x * (sizes.grid() || 1 / 16), -Math.min(...[...chosen].map((i) => all[i]![0])));
        composer.setLine(k.id, placed(all, chosenOf(all).map((m) => ({ ...m, to: [m.from[0] + by, y === 0 ? m.from[1] : Number(fit(k, stepped(k, m.from[1], y, e.shiftKey, false)).toPrecision(4))] }))));
      }
      draw(k);
      return true;
    },
  };
}
