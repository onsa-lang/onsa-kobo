// The wide surface that holds the windows: where each one is, which is in front, and the hands that move
// them. It knows nothing of what is in a window but that its bar has the class `bar`. Under the windows there may be
// one thing more, which has its own places.
import type { Place } from '../project/layout.ts';
import { h, put } from './dom.ts';
import { drag } from './drag.ts';

const GAP = 12;
const LEAST = { width: 260, height: 140 };
/** Room kept beyond the last window, to move one there. */
const ROOM = 240;

interface Frame {
  element: HTMLElement;
  place: Place;
}

export interface Hands {
  /** A window was moved or sized by hand. */
  moved(): void;
  /** Another window, or none, is in front. */
  raised(): void;
}

/** What stands under the windows. */
export interface Under {
  element: HTMLElement;
  /** Stays at the top while the surface moves. */
  bar: HTMLElement;
  /** The places that it takes, which a new window leaves free. */
  readonly taken: readonly Place[];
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
  #under: Under | undefined;
  #bar = h('div', { class: 'under-bar', hidden: true });

  constructor(hands: Hands) {
    this.#hands = hands;
    this.element = h('main', { class: 'stage' }, this.#empty, this.#bar, this.#inner);
  }

  /** What to say while there is no window. */
  set hint(words: string) {
    put(this.#empty, words);
  }

  set under(under: Under | undefined) {
    this.#under?.element.remove();
    this.#under = under;
    put(this.#bar, under?.bar);
    this.#bar.hidden = !under;
    if (under) this.#inner.prepend(under.element);
    this.#stack();
  }

  /** What is under the windows has another size. */
  grown(room: boolean): void {
    this.#room = room ? ROOM : 0;
    this.#measure();
  }

  /** Beside the windows, at the top. */
  beside(size: { width: number; height: number }): Place {
    return freePlace(this.#places(), size, Infinity);
  }

  /** A place in what is seen now, as near to its middle as can be, where nothing is. */
  spot(size: { width: number; height: number }): { x: number; y: number } {
    const { scrollLeft: left, scrollTop: top, clientWidth: width, clientHeight: height } = this.element;
    const taken = [...this.#places(), ...this.#under?.taken ?? []];
    const free = (x: number, y: number) => !taken.some((p) => x < p.x + p.width + GAP && p.x < x + size.width + GAP && y < p.y + p.height + GAP && p.y < y + size.height + GAP);
    let best: { x: number; y: number; far: number } | undefined;
    for (let y = top + 48; y + size.height <= top + height; y += 16) {
      for (let x = left + 16; x + size.width <= left + width; x += 16) {
        const far = Math.hypot(x + size.width / 2 - left - width / 2, y + size.height / 2 - top - height / 2);
        if ((!best || far < best.far) && free(x, y)) best = { x, y, far };
      }
    }
    const { x, y } = best ?? freePlace(taken, size, Infinity);
    return { x: Math.round(x), y: Math.round(y) };
  }

  /** The ids, from the front to the back. */
  get order(): string[] {
    return [...this.#frames.keys()].reverse();
  }

  place(id: string): Place | undefined {
    return this.#frames.get(id)?.place;
  }

  /** In front of the others. Without a place it goes where nothing is yet. */
  add(id: string, element: HTMLElement, place?: Place): void {
    const frame: Frame = { element, place: place ? sound(place) : this.#free() };
    this.#frames.set(id, frame);
    const corner = h('div', { class: 'corner', title: '大きさを変える' });
    element.append(corner);
    this.#drag(element.querySelector<HTMLElement>('.bar')!, id, (from, x, y) => ({ ...from, x: from.x + x, y: from.y + y }));
    this.#drag(corner, id, (from, x, y) => ({ ...from, width: from.width + x, height: from.height + y }));
    // Before what is pressed hears it: a key or a button of a window behind is of the window in front then.
    element.addEventListener('pointerdown', () => this.raise(id), { capture: true });
    element.addEventListener('focusin', () => this.raise(id));
    this.#inner.append(element);
    this.#put(frame);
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
    this.#frames.get(id)?.element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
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
    Object.assign(element.style, { left: `${place.x}px`, top: `${place.y}px`, width: `${place.width}px`, height: `${place.height}px` });
    this.#measure();
  }

  // By number and not by the order of the elements: an element that is put in again loses the focus.
  #stack(): void {
    [...this.#frames.values()].forEach(({ element }, i, all) => {
      element.style.zIndex = String(i + 1);
      element.classList.toggle('front', i === all.length - 1);
    });
    this.#empty.hidden = this.#frames.size > 0 || this.#under !== undefined;
    this.#measure();
  }

  #measure(): void {
    const places = [...this.#places(), ...this.#under?.taken ?? []];
    const end = (far: (p: Place) => number) => places.length ? `${Math.max(...places.map(far)) + GAP + this.#room}px` : '0';
    Object.assign(this.#inner.style, { width: end((p) => p.x + p.width), height: end((p) => p.y + p.height) });
  }

  #free(): Place {
    // A page without a layout (the tests) has no size.
    const view = { width: this.element.clientWidth || 1200, height: this.element.clientHeight || 700 };
    const half = (view.width - 3 * GAP) / 2;
    const size = {
      width: Math.round(half >= 420 ? half : Math.max(LEAST.width, view.width - 2 * GAP)),
      height: Math.max(LEAST.height, Math.min(720, view.height - 2 * GAP)),
    };
    return freePlace([...this.#places(), ...this.#under?.taken ?? []], size, view.width);
  }

  #places(): Place[] {
    return [...this.#frames.values()].map((f) => f.place);
  }

  #drag(handle: HTMLElement, id: string, to: (from: Place, x: number, y: number) => Place): void {
    drag(handle, () => {
      const from = this.place(id);
      if (!from || this.#filled !== undefined) return undefined;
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
}

/** Whole numbers, not off the edges at the left and the top, and never too small to take hold of. */
function sound({ x, y, width, height }: Place): Place {
  return {
    x: Math.max(0, Math.round(x)), y: Math.max(0, Math.round(y)),
    width: Math.max(LEAST.width, Math.round(width)), height: Math.max(LEAST.height, Math.round(height)),
  };
}

/** The highest and then the leftmost place beside or below the others that covers none of them. */
export function freePlace(taken: readonly Place[], size: { width: number; height: number }, width: number): Place {
  const xs = [GAP, ...taken.map((p) => p.x + p.width + GAP)].filter((x) => x === GAP || x + size.width <= width).sort((a, b) => a - b);
  const ys = [GAP, ...taken.map((p) => p.y + p.height + GAP)].sort((a, b) => a - b);
  for (const y of ys) {
    for (const x of xs) {
      const hits = taken.some((p) => x < p.x + p.width && p.x < x + size.width && y < p.y + p.height && p.y < y + size.height);
      if (!hits) return { x, y, ...size };
    }
  }
  // The lowest of `ys` is below all of them.
  return { x: GAP, y: ys.at(-1)!, ...size };
}
