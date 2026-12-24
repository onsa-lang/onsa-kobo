// The surface that holds the windows: where each one is, which is in front, and the hands that move them. They
// fill what is seen as a grid, or stand free on a surface as large as they want (KD-21). It knows nothing of what
// is in a window but that its bar has the class `bar`.
import type { Place } from '../project/layout.ts';
import type { Spot } from '../window/steps.ts';
import type { Grid, Share, Side } from './grid.ts';
import { evened, half, movedTo, pushed, shares, under, withCell, withoutCell } from './grid.ts';
import { h, put } from './dom.ts';
import { drag } from './drag.ts';
import { GAP, freePlace } from './free-place.ts';

const LEAST = { width: 260, height: 140 };
/** Of a window in the grid: pixels that a line between two leaves to each. */
const LEAST_CELL = { width: 160, height: 90 };
/** Between two windows of the grid. */
const LINE = 6;
/** Room kept beyond the last window, to move one there. */
const ROOM = 240;

interface Frame {
  element: HTMLElement;
  /** Where it stands when the windows stand free. */
  place: Place;
}

export interface Hands {
  /** A window was moved or sized by hand. */
  moved(): void;
  /** Another window, or none, is in front. */
  raised(): void;
}

export class Surface {
  readonly element: HTMLElement;
  #inner = h('div', { class: 'surface' });
  #empty = h('p', { class: 'note' });
  #hands: Hands;
  /** From the back to the front. */
  #frames = new Map<string, Frame>();
  #filled: string | undefined;
  /** Free room at the right and below, only while a hand moves a window. */
  #room = 0;
  #free = false;
  #grid: Grid = [];
  /** The lines between the windows, by column and cell. */
  #lines = new Map<string, HTMLElement>();
  /** Where a window would go. */
  #drop = h('div', { class: 'drop', hidden: true });

  constructor(hands: Hands) {
    this.#hands = hands;
    this.#inner.append(this.#drop);
    this.element = h('main', { class: 'stage grid' }, this.#empty, this.#inner);
  }

  /** What to say while there is no window. */
  set hint(words: string) {
    put(this.#empty, words);
  }

  /** The ids, from the front to the back. */
  get order(): string[] {
    return [...this.#frames.keys()].reverse();
  }

  get free(): boolean {
    return this.#free;
  }

  set free(on: boolean) {
    this.#free = on;
    this.element.classList.toggle('grid', !on);
    for (const frame of this.#frames.values()) this.#put(frame);
    this.#tile();
    this.#measure();
  }

  get grid(): Grid {
    return this.#grid;
  }

  /** Windows that are not in it find a place, and what is no window is left out. */
  set grid(grid: Grid) {
    const seen = new Set<string>();
    this.#grid = grid.map((c) => ({ ...c, cells: c.cells.filter(({ id }) => this.#frames.has(id) && !seen.has(id) && seen.add(id)) })).filter((c) => c.cells.length > 0);
    for (const id of this.#frames.keys()) if (!seen.has(id)) this.#grid = withCell(this.#grid, id, this.#view());
    this.#tile();
  }

  place(id: string): Place | undefined {
    return this.#frames.get(id)?.place;
  }

  /** Where the windows stand on the screen, from the front to the back. */
  get spots(): Spot[] {
    if (this.#free) return this.order.map((id) => ({ id, ...this.place(id)! }));
    const view = this.#view();
    const all = shares(this.#grid);
    return this.order.map((id) => {
      const { x, y, width, height } = all.get(id)!;
      return { id, x: x * view.width, y: y * view.height, width: width * view.width, height: height * view.height };
    });
  }

  /** In front of the others. Without a place it goes where nothing is yet. */
  add(id: string, element: HTMLElement, place?: Place): void {
    const frame: Frame = { element, place: place ? sound(place) : this.#beside() };
    this.#frames.set(id, frame);
    this.#grid = withCell(this.#grid, id, this.#view());
    const corner = h('div', { class: 'corner', title: '大きさを変える' });
    element.append(corner);
    const bar = element.querySelector<HTMLElement>('.bar')!;
    this.#drag(bar, id, (from, x, y) => ({ ...from, x: from.x + x, y: from.y + y }));
    this.#drag(corner, id, (from, x, y) => ({ ...from, width: from.width + x, height: from.height + y }));
    // Before what is pressed hears it: a key or a button of a window behind is of the window in front then.
    element.addEventListener('pointerdown', () => this.raise(id), { capture: true });
    element.addEventListener('focusin', () => this.raise(id));
    this.#inner.append(element);
    this.#put(frame);
    this.#tile();
    if (this.#filled !== undefined) this.fill(id, true);
    this.#stack();
    this.#hands.raised();
  }

  remove(id: string): void {
    const frame = this.#frames.get(id);
    if (!frame) return;
    if (this.#filled === id) this.fill(id, false);
    frame.element.remove();
    this.#frames.delete(id);
    this.#grid = withoutCell(this.#grid, id);
    this.#tile();
    this.#stack();
    this.#hands.raised();
  }

  move(id: string, place: Place): void {
    const frame = this.#frames.get(id);
    if (!frame) return;
    frame.place = sound(place);
    this.#put(frame);
  }

  raise(id: string): void {
    const frame = this.#frames.get(id);
    if (!frame || this.order[0] === id) return;
    this.#frames.delete(id);
    this.#frames.set(id, frame);
    if (this.#filled !== undefined) this.fill(id, true);
    this.#stack();
    this.#hands.raised();
  }

  /** In front, and inside what is seen. */
  show(id: string): void {
    this.raise(id);
    if (this.#free) this.#frames.get(id)?.element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  filled(id: string): boolean {
    return this.#filled === id;
  }

  /** One window over all that is seen. Its place stays, for when it is small again. */
  fill(id: string, on: boolean): void {
    this.#filled = on ? id : undefined;
    this.element.classList.toggle('filled', on);
    for (const [other, { element }] of this.#frames) element.classList.toggle('full', on && other === id);
    if (!on) this.show(id);
  }

  #put({ element, place }: Frame): void {
    if (!this.#free) return;
    Object.assign(element.style, { left: `${place.x}px`, top: `${place.y}px`, width: `${place.width}px`, height: `${place.height}px` });
    this.#measure();
  }

  // By number and not by the order of the elements: an element that is put in again loses the focus.
  #stack(): void {
    [...this.#frames.values()].forEach(({ element }, i, all) => {
      element.style.zIndex = String(i + 1);
      element.classList.toggle('front', i === all.length - 1);
    });
    this.#empty.hidden = this.#frames.size > 0;
    this.#measure();
  }

  #measure(): void {
    const places = this.#free ? this.#places() : [];
    const end = (far: (p: Place) => number) => places.length ? `${Math.max(...places.map(far)) + GAP + this.#room}px` : '';
    Object.assign(this.#inner.style, { width: end((p) => p.x + p.width), height: end((p) => p.y + p.height) });
  }

  // A page without a layout (the tests) has no size.
  #view(): { width: number; height: number } {
    return { width: this.element.clientWidth || 1200, height: this.element.clientHeight || 700 };
  }

  #beside(): Place {
    const view = this.#view();
    const wide = (view.width - 3 * GAP) / 2;
    const size = {
      width: Math.round(wide >= 420 ? wide : Math.max(LEAST.width, view.width - 2 * GAP)),
      height: Math.max(LEAST.height, Math.min(720, view.height - 2 * GAP)),
    };
    return freePlace(this.#places(), size, view.width);
  }

  #places(): Place[] {
    return [...this.#frames.values()].map((f) => f.place);
  }

  #drag(handle: HTMLElement, id: string, to: (from: Place, x: number, y: number) => Place): void {
    drag(handle, (e) => {
      const from = this.place(id);
      if (!from || this.#filled !== undefined) return undefined;
      if (!this.#free) return handle.classList.contains('corner') ? undefined : this.#carry(id, e);
      this.#room = ROOM;
      return {
        move: (x, y) => this.move(id, to(from, x, y)),
        end: () => {
          this.#room = 0;
          this.#measure();
          const now = this.place(id);
          if (now && (['x', 'y', 'width', 'height'] as const).some((k) => now[k] !== from[k])) this.#hands.moved();
        },
      };
    });
  }

  // ---- the grid ----

  /** A window in the hand: it goes beside the one that it is let go on, or they change places. */
  #carry(id: string, e: PointerEvent) {
    const { left, top } = this.element.getBoundingClientRect();
    const { width, height } = this.#view();
    let to: { id: string; side: Side } | undefined;
    return {
      move: (x: number, y: number) => {
        to = Math.hypot(x, y) < 8 ? undefined : under(this.#grid, (e.clientX + x - left) / width, (e.clientY + y - top) / height);
        if (to?.id === id) to = undefined;
        this.#drop.hidden = !to;
        if (to) Object.assign(this.#drop.style, styleOf(half(shares(this.#grid).get(to.id)!, to.side)));
      },
      end: () => {
        this.#drop.hidden = true;
        if (!to || !this.#frames.has(to.id)) return;
        this.#grid = movedTo(this.#grid, id, to.id, to.side);
        this.#tile();
        this.#hands.moved();
      },
    };
  }

  #tile(): void {
    const all = this.#free ? new Map<string, Share>() : shares(this.#grid);
    for (const [id, share] of all) Object.assign(this.#frames.get(id)!.element.style, styleOf(share));
    const wanted = new Set<string>();
    if (!this.#free) this.#grid.forEach((column, c) => {
      const first = all.get(column.cells[0]!.id)!;
      if (c > 0) this.#line(`${c - 1}`, wanted, { x: first.x, y: 0, width: 0, height: 1 });
      column.cells.forEach(({ id }, r) => {
        const { x, y, width } = all.get(id)!;
        if (r > 0) this.#line(`${c} ${r - 1}`, wanted, { x, y, width, height: 0 });
      });
    });
    for (const [key, line] of this.#lines) {
      if (wanted.has(key)) continue;
      line.remove();
      this.#lines.delete(key);
    }
  }

  #line(key: string, wanted: Set<string>, { x, y, width, height }: Share): void {
    wanted.add(key);
    const [column = 0, cell] = key.split(' ').map(Number);
    const upright = cell === undefined;
    let line = this.#lines.get(key);
    if (!line) {
      line = h('div', { class: `divider ${upright ? 'upright' : 'flat'}`, title: '引いて大きさを変える。二度押すと、全てを同じ大きさにする', ondblclick: () => {
        this.#grid = evened(this.#grid);
        this.#tile();
        this.#hands.moved();
      } });
      drag(line, () => {
        if (this.#filled !== undefined) return undefined;
        const from = this.#grid;
        const view = this.#view();
        return {
          move: (dx, dy) => {
            this.#grid = upright ? pushed(from, column, undefined, dx / view.width, LEAST_CELL.width / view.width) : pushed(from, column, cell, dy / view.height, LEAST_CELL.height / view.height);
            this.#tile();
          },
          end: () => { if (this.#grid !== from) this.#hands.moved(); },
        };
      });
      this.#lines.set(key, line);
      this.#inner.append(line);
    }
    Object.assign(line.style, upright
      ? { left: `calc(${percent(x)} - ${LINE / 2}px)`, top: '0', width: `${LINE}px`, height: percent(height) }
      : { left: percent(x), top: `calc(${percent(y)} - ${LINE / 2}px)`, width: percent(width), height: `${LINE}px` });
  }
}

const percent = (share: number) => `${Number((100 * share).toFixed(4))}%`;
const styleOf = ({ x, y, width, height }: Share) => ({
  left: `calc(${percent(x)} + ${LINE / 2}px)`, top: `calc(${percent(y)} + ${LINE / 2}px)`, width: `calc(${percent(width)} - ${LINE}px)`, height: `calc(${percent(height)} - ${LINE}px)`,
});

/** Whole numbers, not off the edges at the left and the top, and never too small to take hold of. */
function sound({ x, y, width, height }: Place): Place {
  return {
    x: Math.max(0, Math.round(x)), y: Math.max(0, Math.round(y)),
    width: Math.max(LEAST.width, Math.round(width)), height: Math.max(LEAST.height, Math.round(height)),
  };
}
