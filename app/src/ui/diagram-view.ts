// The boxes and the wires on the surface, under the windows (KD-19). It draws a diagram at its places and tells
// when a hand moved them; it changes no code.
import type { Box, BoxPlace, Diagram, Places } from '../wiring/diagram.ts';
import { inletAt, outletAt, sizeOf } from '../wiring/diagram.ts';
import { h, put, set, svg } from './dom.ts';
import { drag } from './drag.ts';

/** What stands in an open box. */
export interface Inside {
  element: HTMLElement;
  close(): void;
}

export interface Around {
  /** The code of the flow that the box calls. `undefined`: there is none to show, as `opens` says. */
  inside(box: Box): Inside | undefined;
  opens(box: Box): boolean;
  /** Shows where the box is in the code. */
  reveal(id: string): void;
  /** A box was moved, sized, opened or closed. */
  moved(): void;
  /** Another size, also while a box moves: `room` is wanted beyond the last box. */
  grown(room: boolean): void;
}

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
  readonly element = h('div', { class: 'diagram' });
  places: Places = {};
  #around: Around;
  #wires = svg('svg', { class: 'wires', 'aria-hidden': 'true' });
  #diagram: Diagram = { boxes: [], wires: [] };
  #drawn = new Map<string, Drawn>();

  constructor(around: Around) {
    this.#around = around;
    this.element.append(this.#wires);
  }

  get diagram(): Diagram {
    return this.#diagram;
  }

  /** What the open boxes show. */
  get insides(): Inside[] {
    return [...this.#drawn.values()].flatMap((d) => d.inside ?? []);
  }

  /** The places that boxes take on the surface. */
  get taken(): { x: number; y: number; width: number; height: number }[] {
    return this.#diagram.boxes.map((box) => ({ ...this.places[box.id]!, ...sizeOf(box, this.places[box.id]) }));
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
      if (!(e.target as Element).closest('button, .body')) this.#around.reveal(drawn.box.id);
    } }, head, rows, body, corner);
    this.element.append(element);
    const hold = (to: (from: BoxPlace, x: number, y: number) => BoxPlace) => () => {
      const { id } = drawn.box;
      const from = this.places[id]!;
      this.#around.grown(true);
      return {
        // The code may have changed under the hand.
        move: (x: number, y: number) => { if (this.places[id]) this.#move(id, to(from, x, y)); },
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
        const inside = this.#around.inside(box);
        if (inside) {
          drawn.inside = inside;
          put(body, inside.element);
        }
      } else if (!open && drawn.inside) {
        drawn.inside.close();
        delete drawn.inside;
        put(body);
      }
      const { width, height } = sizeOf(box, place);
      Object.assign(element.style, { left: `${place.x}px`, top: `${place.y}px`, width: `${width}px`, height: `${height}px` });
      set(element, { class: `box ${box.kind}`, 'data-id': box.id, 'aria-label': box.title });
      set(body, { hidden: !open });
      set(corner, { hidden: !open });
      put(head,
        h('strong', { title: box.title }, box.title), box.calls !== undefined && h('span', { class: 'calls', title: box.flow }, `${box.calls}~`),
        (open || this.#around.opens(box)) && h('button', {
          class: 'plain', 'aria-expanded': open ? 'true' : 'false', 'aria-label': open ? '箱を閉じる' : '箱を開く', title: open ? '箱を閉じる' : '箱を開く',
          onclick: () => this.#open(box.id, !open),
        }, open ? '▾' : '▸'));
      const count = Math.max(box.ins.length, box.outs.length - 1);
      put(rows, ...Array.from({ length: count }, (_, i) => {
        const [inlet, outlet] = [box.ins[i], box.outs[i + 1]];
        return h('div', { class: 'row' },
          inlet && h('span', { class: 'inlet' }, inlet.label, inlet.text !== undefined && h('code', { title: inlet.text }, inlet.text)),
          outlet && h('span', { class: 'outlet' }, outlet.name));
      }));
    } };
    return drawn;
  }

  #drawWires(): void {
    const boxes = new Map(this.#diagram.boxes.map((b) => [b.id, b]));
    const { width, height } = this.size;
    set(this.#wires, { width, height });
    this.#wires.replaceChildren(...this.#diagram.wires.map((w) => {
      const from = outletAt(boxes.get(w.from)!, this.places[w.from]!, w.outlet);
      const to = inletAt(this.places[w.to]!, w.inlet);
      // Leaves to the right and comes from the left, also when the box is on the other side.
      const bend = Math.max(30, Math.min(160, Math.abs(to.x - from.x) / 2));
      const kind = ['wire', w.back && 'back', w.clock === 'param' && 'param', w.clock === 'event' && 'event'].filter((c) => c).join(' ');
      return svg('path', { class: kind, 'data-from': w.from, 'data-to': w.to, d: `M${from.x} ${from.y} C${from.x + bend} ${from.y} ${to.x - bend} ${to.y} ${to.x} ${to.y}` });
    }));
  }

  get size(): { width: number; height: number } {
    const end = (far: (p: { x: number; y: number; width: number; height: number }) => number) => Math.max(0, ...this.taken.map(far));
    return { width: end((p) => p.x + p.width), height: end((p) => p.y + p.height) };
  }
}
