// The boxes and the wires of a diagram. It draws a diagram at its places, and tells
// what a hand does in it: it changes no code itself.
import type { Box, BoxPlace, Diagram, Face, Places, Wire } from '../wiring/diagram.ts';
import { BOX, inletAt, inletNear, outletAt, outletNear, sizeOf } from '../wiring/diagram.ts';
import type { End, Step } from '../wiring/edit.ts';
import { Router, pathOf } from '../wiring/route.ts';
import { speedOf } from '../wiring/speeds.ts';
import { h, mark, put, set, svg } from './dom.ts';
import { drag } from './drag.ts';

/** What stands in an open box. */
export interface Inside {
  element: HTMLElement;
  /** The code was checked again, or another face is wanted. */
  update(): void;
  close(): void;
}

export interface Around {
  /** The code of the flow that the box calls. `undefined`: there is none to show, as `opens` says. */
  inside(box: Box, face: () => Face | undefined, show: (face: Face) => void): Inside | undefined;
  opens(box: Box): boolean;
  /** The colour of the flow that the box calls. */
  hue(box: Box): number | undefined;
  /** A change that is wanted in the code. */
  step(step: Step): void;
  /** Another box or wire is chosen, or none. */
  chosen(): void;
  /** A box was moved, sized, opened or closed. */
  moved(): void;
  /** Another size, also while a box moves: `room` is wanted beyond the last box. */
  grown(room: boolean): void;
}

type Ends = Pick<Wire, 'from' | 'outlet' | 'to' | 'inlet'>;
export type Chosen = { box: string } | { wire: Ends };

interface Drawn {
  element: HTMLElement;
  box: Box;
  inside?: Inside;
  /** From the box as it is now, at its place. */
  draw(): void;
}

const OPEN = { width: 440, height: 280 };
const LEAST = { width: 220, height: 80 };

export class DiagramView {
  /** Takes the keys while something in it is chosen. */
  readonly element = h('div', { class: 'diagram', tabindex: '-1' });
  places: Places = {};
  /** How large it is seen. The hand moves in the pixels of the screen, and the places are those of a scale of 1. */
  scale = 1;
  #around: Around;
  #wires = svg('svg', { class: 'wires', 'aria-hidden': 'true' });
  #diagram: Diagram = { boxes: [], wires: [] };
  #drawn = new Map<string, Drawn>();
  #chosen: Chosen | undefined;
  /** The wire in the hand. It is in the page only as long as a hand has it. */
  #loose = svg('path', { class: 'loose' });
  #held = false;
  #field: { element: HTMLInputElement; close(): void } | undefined;

  constructor(around: Around) {
    this.#around = around;
    this.element.append(this.#wires);
    // Beside all boxes and wires.
    this.element.addEventListener('click', (e) => { if (e.target === this.element) this.choose(undefined); });
  }

  get diagram(): Diagram {
    return this.#diagram;
  }

  /** What the open boxes show. */
  get insides(): Inside[] {
    return [...this.#drawn.values()].flatMap((d) => d.inside ?? []);
  }

  /** The box that this is in now: it may have got another name. */
  idOf(inside: Inside): string | undefined {
    return [...this.#drawn.values()].find((d) => d.inside === inside)?.box.id;
  }

  /** The places that the boxes take. */
  get taken(): { x: number; y: number; width: number; height: number }[] {
    return this.#diagram.boxes.map((box) => ({ ...this.places[box.id]!, ...sizeOf(box, this.places[box.id]) }));
  }

  get chosen(): Chosen | undefined {
    return this.#chosen;
  }

  choose(chosen: Chosen | undefined): void {
    this.#chosen = chosen;
    for (const [id, { element }] of this.#drawn) element.classList.toggle('chosen', !!chosen && 'box' in chosen && chosen.box === id);
    this.#drawWires();
    if (chosen) this.element.focus({ preventScroll: true });
    this.#around.chosen();
  }

  /** `places` has one for each box. */
  show(diagram: Diagram, places: Places): void {
    const before = this.#drawn;
    // A box that has only another name goes on, with what is open in it.
    const renamed = new Map([...before.keys()].filter((id) => !places[id]).map((id) => [this.places[id], id]));
    this.#diagram = diagram;
    this.places = places;
    this.#drawn = new Map();
    for (const box of diagram.boxes) {
      const old = before.has(box.id) ? box.id : renamed.get(places[box.id]);
      const kept = old === undefined ? undefined : before.get(old);
      if (old !== undefined) before.delete(old);
      const drawn = kept && kept.box.flow === box.flow ? kept : this.#make(box);
      if (kept && drawn !== kept) this.#drop(kept);
      drawn.box = box;
      this.#drawn.set(box.id, drawn);
    }
    for (const gone of before.values()) this.#drop(gone);
    for (const drawn of this.#drawn.values()) drawn.draw();
    const chosen = this.#chosen;
    if (chosen && !('box' in chosen ? this.#drawn.has(chosen.box) : diagram.wires.some((w) => same(w, chosen.wire)))) {
      this.#chosen = undefined;
      this.#around.chosen();
    }
    this.#drawWires();
    this.#around.grown(false);
  }

  /** Closes what is in the boxes that this holds for. */
  shut(which: (inside: Inside) => boolean): void {
    for (const { box, inside } of this.#drawn.values()) if (inside && which(inside)) this.#open(box.id, false);
  }

  close(): void {
    for (const drawn of this.#drawn.values()) this.#drop(drawn);
    this.#drawn.clear();
    this.element.remove();
  }

  #drop(drawn: Drawn): void {
    drawn.inside?.close();
    drawn.element.remove();
  }

  #move(id: string, place: BoxPlace): void {
    this.places = { ...this.places, [id]: place };
    this.#drawn.get(id)!.draw();
    this.#drawWires();
  }

  #open(id: string, on: boolean): void {
    const { x, y } = this.places[id]!;
    this.#move(id, on ? { x, y, ...OPEN } : { x, y });
    this.#around.grown(false);
    this.#around.moved();
  }

  #make(first: Box): Drawn {
    const head = h('div', { class: 'head' });
    const rows = h('div', { class: 'rows' });
    const body = h('div', { class: 'body', hidden: true });
    const corner = h('div', { class: 'corner', title: '大きさを変える', hidden: true });
    const element = h('section', { ondblclick: (e: Event) => {
      const row = (e.target as Element).closest('.row');
      if (row) this.write(drawn.box.id, [...rows.children].indexOf(row));
      else if ((e.target as Element).closest('.head') && !(e.target as Element).closest('button')) this.rename(drawn.box.id);
    }, onclick: (e: Event) => {
      if (!(e.target as Element).closest('button, .body, input')) this.choose({ box: drawn.box.id });
    } }, head, rows, body, corner);
    this.element.append(element);
    const hold = (to: (from: BoxPlace, x: number, y: number) => BoxPlace) => () => {
      const { id } = drawn.box;
      const from = this.places[id]!;
      this.#around.grown(true);
      return {
        // The code may have changed under the hand.
        move: (x: number, y: number) => { if (this.places[id]) this.#move(id, to(from, x / this.scale, y / this.scale)); },
        end: () => {
          this.#around.grown(false);
          const now = this.places[id];
          if (now && JSON.stringify(now) !== JSON.stringify(from)) this.#around.moved();
        },
      };
    };
    const side = (n: number) => Math.max(0, Math.round(n));
    for (const handle of [head, rows]) drag(handle, hold((from, x, y) => ({ ...from, x: side(from.x + x), y: side(from.y + y) })));
    drag(corner, hold((from, x, y) => ({ ...from, width: Math.max(LEAST.width, side(from.width! + x)), height: Math.max(LEAST.height, side(from.height! + y)) })));
    const drawn: Drawn = { element, box: first, draw: () => {
      const { box } = drawn;
      const place = this.places[box.id]!;
      const open = place.height !== undefined;
      if (open && !drawn.inside) {
        const inside = this.#around.inside(box, () => this.places[drawn.box.id]?.face, (face) => {
          this.#move(drawn.box.id, { ...this.places[drawn.box.id]!, face });
          this.#around.moved();
        });
        if (inside) {
          drawn.inside = inside;
          put(body, inside.element);
        }
      } else if (!open && drawn.inside) {
        drawn.inside.close();
        delete drawn.inside;
        put(body);
      }
      drawn.inside?.update();
      const { width, height } = sizeOf(box, place);
      Object.assign(element.style, { left: `${place.x}px`, top: `${place.y}px`, width: `${width}px`, height: `${height}px` });
      const chosen = this.#chosen && 'box' in this.#chosen && this.#chosen.box === box.id;
      set(element, { class: `box ${box.kind}${chosen ? ' chosen' : ''}`, 'data-id': box.id, 'aria-label': box.title });
      set(body, { hidden: !open });
      set(corner, { hidden: !open });
      put(head,
        mark(this.#around.hue(box)),
        h('strong', { title: box.title }, box.title), box.calls !== undefined && h('span', { class: 'calls', title: box.flow }, `${box.calls}~`),
        (open || this.#around.opens(box)) && h('button', {
          class: 'plain', 'aria-expanded': open ? 'true' : 'false', 'aria-label': open ? '箱を閉じる' : '箱を開く', title: open ? '箱を閉じる' : '箱を開く',
          onclick: () => this.#open(box.id, !open),
        }, open ? '▾' : '▸'),
        box.outs.length > 0 && this.#dot(box.id, 'out', 0));
      const count = Math.max(box.ins.length, box.outs.length - 1);
      put(rows, ...Array.from({ length: count }, (_, i) => {
        const [inlet, outlet] = [box.ins[i], box.outs[i + 1]];
        return h('div', { class: 'row' },
          inlet && this.#dot(box.id, 'in', i),
          inlet && h('span', { class: 'inlet' }, inlet.label, !inlet.wired && h('code', { title: inlet.text }, inlet.text)),
          outlet && h('span', { class: 'outlet' }, outlet.name),
          outlet && this.#dot(box.id, 'out', i + 1));
      }));
    } };
    return drawn;
  }

  /** Where a wire begins or ends. A wire can be drawn from both. */
  #dot(id: string, side: 'in' | 'out', port: number): HTMLElement {
    const dot = h('span', { class: `dot ${side}`, title: side === 'out' ? '引いて、つなぐ先の入力で放す' : '引いて、つなぐ元の出力で放す' });
    drag(dot, () => {
      const box = this.#drawn.get(id)?.box;
      if (!box) return undefined;
      const start = side === 'out' ? outletAt(box, this.places[id]!, port) : inletAt(this.places[id]!, port);
      let other: End | undefined;
      this.#around.grown(true);
      return {
        move: (x, y) => {
          const end = { x: start.x + x / this.scale, y: start.y + y / this.scale };
          other = side === 'out' ? inletNear(this.#diagram, this.places, end) : outletNear(this.#diagram, this.places, end);
          this.#aim(other, side === 'out' ? 'in' : 'out');
          const [a, b] = side === 'out' ? [start, end] : [end, start];
          const bend = Math.max(30, Math.abs(b.x - a.x) / 2);
          set(this.#loose, { d: pathOf([a, { x: a.x + bend, y: a.y }, { x: b.x - bend, y: b.y }, b]) });
          this.#held = true;
          this.#wires.append(this.#loose);
        },
        end: () => {
          this.#aim(undefined, 'in');
          this.#held = false;
          this.#loose.remove();
          this.#around.grown(false);
          const own = { box: id, port };
          if (other) this.#around.step({ do: 'connect', ...(side === 'out' ? { from: own, to: other } : { from: other, to: own }) });
        },
      };
    });
    return dot;
  }

  /** Marks the dot where the wire in the hand would end. */
  #aim(end: End | undefined, side: 'in' | 'out'): void {
    for (const dot of this.element.querySelectorAll('.dot.aim')) dot.classList.remove('aim');
    if (end) this.#drawn.get(end.box)?.element.querySelectorAll(`.dot.${side}`)[end.port]?.classList.add('aim');
  }

  /** A field over the name of a box. */
  rename(id: string): void {
    const box = this.#drawn.get(id)?.box;
    if (!box || box.kind === 'output') return;
    this.#ask(id, box.kind === 'input' ? '入力の名前' : '箱の名前', 0, BOX.head, box.id.startsWith('_') ? '' : box.id, (name) => this.#around.step({ do: 'rename', box: id, name: name.trim() }));
  }

  /** A field over what goes into an inlet. */
  write(id: string, inlet: number): void {
    const now = this.#drawn.get(id)?.box.ins[inlet];
    if (now) this.#ask(id, now.label ? `${now.label} に入る値か式` : '式', BOX.head + BOX.row * inlet, BOX.row, now.text, (text) => this.#around.step({ do: 'write', to: { box: id, port: inlet }, text }));
  }

  /** Enter and a press elsewhere take what is in the field, Esc nothing. */
  #ask(id: string, label: string, top: number, height: number, value: string, take: (value: string) => void): void {
    this.#field?.close();
    const element = h('input', { class: 'ask', 'aria-label': label, spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', style: `top: ${top}px; height: ${height}px` });
    element.value = value;
    let done = false;
    const close = (taken = false) => {
      if (done) return;
      done = true;
      element.remove();
      this.#field = undefined;
      if (taken && element.value !== value) take(element.value);
    };
    element.addEventListener('keydown', (e) => {
      // Enter also ends a Japanese conversion.
      if (e.isComposing || e.key !== 'Enter' && e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      close(e.key === 'Enter');
      this.element.focus({ preventScroll: true });
    });
    element.addEventListener('blur', () => close(true));
    this.#field = { element, close: () => close() };
    this.#drawn.get(id)!.element.append(element);
    element.focus();
    element.select();
  }

  #drawWires(): void {
    const boxes = new Map(this.#diagram.boxes.map((b) => [b.id, b]));
    const { width, height } = this.size;
    set(this.#wires, { width, height });
    const router = new Router(this.taken);
    this.#wires.replaceChildren(...this.#diagram.wires.flatMap((w) => {
      const from = outletAt(boxes.get(w.from)!, this.places[w.from]!, w.outlet);
      const to = inletAt(this.places[w.to]!, w.inlet);
      const kind = ['wire', speedOf(w.clock), w.back && 'back'].filter((c) => c).join(' ');
      const d = pathOf(router.route(from, to, `${w.from} ${w.outlet}`));
      const chosen = this.#chosen && 'wire' in this.#chosen && same(w, this.#chosen.wire);
      return [
        svg('path', { class: `${kind}${chosen ? ' chosen' : ''}`, 'data-from': w.from, 'data-to': w.to, d }),
        // Wide enough to be met by a hand.
        svg('path', { class: 'grip', 'data-from': w.from, 'data-to': w.to, d, onclick: () => this.choose({ wire: w }) }),
      ];
    }), ...(this.#held ? [this.#loose] : []));
  }

  get size(): { width: number; height: number } {
    const end = (far: (p: { x: number; y: number; width: number; height: number }) => number) => Math.max(0, ...this.taken.map(far));
    return { width: end((p) => p.x + p.width), height: end((p) => p.y + p.height) };
  }
}

const same = (a: Ends, b: Ends) => a.from === b.from && a.outlet === b.outlet && a.to === b.to && a.inlet === b.inlet;
