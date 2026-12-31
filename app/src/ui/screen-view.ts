// Draws the picture that the screen of a flow gives (window/screen.ts, docs/design/screen.md), and tells it the hand. The
// letters, the numbers with their units, the keys and the screen reader are of the page.
import type { Screen } from '../window/screen.ts';
import type { FlowWindow } from '../window/flow-window.ts';
import { nameOf } from '../window/board.ts';
import { h, put, set } from './dom.ts';
import { show, stepped } from './knob.ts';
import { eachFrame } from './scope-view.ts';

/** `--ink-0` to `--ink-3` in style.css: quiet, strong, accent, alarm. */
const INKS = [0, 1, 2, 3];
/** The order of the numbers in a picture: `FORMAT` in the pen.onsa of the project has to be the same. */
const FORMAT = 1;
/** Words of each command, by its number. The last one goes on with two for each of its points. */
const LENGTHS = [0, 6, 6, 8, 6, 5, 6, 3];
const HEAD = 4;

/** `points`: of the lines in the picture that was drawn last. */
export interface Spent { frames: number; flow: number; drawn: number; drawing: number; points: number }

export interface ScreenView {
  element: HTMLElement;
  /** Begins to run, or rests. */
  run(on: boolean): void;
  /** Milliseconds of all the frames so far: the flow, and the drawing of those that were not the same as the one before. */
  readonly spent: Readonly<Spent>;
}

/** `other`: there is another screen, or none. */
export function screenView(screen: Screen, model: FlowWindow, turned: () => void, kept: () => void, other: () => void): ScreenView {
  const canvas = h('canvas', { class: 'paper', 'aria-hidden': 'true' });
  const inks = INKS.map((i) => h('i', { style: `color: var(--ink-${i})`, hidden: true }));
  const sliders = new Map<number, HTMLElement>();
  const page = h('div', { class: 'screen' }, canvas, ...inks);
  const trouble = h('p', { class: 'bad', role: 'status' });
  const element = h('section', { class: 'own-screen', hidden: true }, page, trouble);
  const pen = canvas.getContext('2d');
  let size = [1, 1] as [number, number];
  /** What the paper shows: the words, and what else it was drawn with. */
  let last = new Float32Array(0);
  let look = '';
  const spent: Spent = { frames: 0, flow: 0, drawn: 0, drawing: 0, points: 0 };

  // ---- the hand ----
  let finger: number | undefined;
  const touch = (kind: 'down' | 'move' | 'up', e: PointerEvent) => {
    const { left, top, width } = canvas.getBoundingClientRect();
    const scale = size[0] / (width || size[0]);
    screen.touch(kind, (e.clientX - left) * scale, (e.clientY - top) * scale);
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId !== finger) return;
    finger = undefined;
    touch('up', e);
  };
  set(canvas, {
    onpointerdown(e: PointerEvent) {
      if (finger !== undefined || e.button !== 0) return;
      finger = e.pointerId;
      touch('down', e);
      canvas.setPointerCapture(finger);
    },
    onpointermove(e: PointerEvent) { if (e.pointerId === finger) touch('move', e); },
    onpointerup: up,
    onpointercancel: up,
  });

  // ---- the keys and the screen reader ----
  const slider = (i: number, [x, y, w, tall]: number[], left: Set<number>) => {
    const knob = screen.knob(i);
    if (!knob) return;
    left.delete(i);
    let s = sliders.get(i);
    if (!s) {
      let keyed = false;
      s = h('div', { role: 'slider', tabindex: 0, onkeydown(e: KeyboardEvent) {
        const now = screen.knob(i);
        const way = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 1, PageDown: -1 }[e.key];
        if (!now || way === undefined) return;
        e.preventDefault();
        keyed = true;
        model.turn(now, stepped(now, model.value(now), way, e.key.startsWith('Page'), e.shiftKey));
        turned();
      }, onkeyup() {
        const now = screen.knob(i);
        if (keyed && now && !model.letGo(now)) kept();
        keyed = false;
      } });
      sliders.set(i, s);
      page.append(s);
    }
    const percent = (v: number, all: number) => `${100 * v / all}%`;
    Object.assign(s.style, { left: percent(x!, size[0]), top: percent(y!, size[1]), width: percent(w!, size[0]), height: percent(tall!, size[1]) });
    const value = model.value(knob);
    set(s, { 'aria-label': nameOf(knob), 'aria-valuemin': knob.min, 'aria-valuemax': knob.max, 'aria-valuenow': value, 'aria-valuetext': `${show(knob, value)} ${knob.unit}`.trim() });
  };

  // ---- the picture ----
  const draw = (words: Float32Array) => {
    const [format, used = 0, wide = 1, tall = 1] = words;
    if (format !== FORMAT) return say('絵の部品（pen.onsa）の版が、この Kobo と合いません。「画面の見本」の pen.onsa に替えてください');
    size = [Math.max(1, wide), Math.max(1, tall)];
    const width = canvas.clientWidth;
    const fine = width / size[0] * (globalThis.devicePixelRatio || 1);
    const colours = inks.map((i) => getComputedStyle(i).color);
    const now = [fine, colours, model.knobs.map((k) => k.label + k.unit)].join('|');
    if (now === look && same(words, last)) return;
    look = now;
    last = words.slice();
    spent.drawn++;
    spent.points = 0;
    set(canvas, { style: `width: ${size[0]}px; aspect-ratio: ${size[0]} / ${size[1]}` });
    if (pen && fine > 0) {
      Object.assign(canvas, { width: Math.round(size[0] * fine), height: Math.round(size[1] * fine) });
      pen.scale(fine, fine);
      pen.textAlign = 'center';
    }
    const left = new Set(sliders.keys());
    const end = Math.min(used, words.length);
    for (let at = HEAD; at < end;) {
      const op = words[at]!;
      const length = (LENGTHS[op] ?? 0) + (op === 7 ? 2 * words[at + 2]! : 0);
      // One that had no room was left out.
      if (length === 0 || at + length > words.length) break;
      if (op === 7) {
        spent.points += words[at + 2]!;
        if (pen) path(pen, colours[words[at + 1]!] ?? colours[1]!, words, at + 3, at + length);
        at += length;
        continue;
      }
      const [ink = 0, ...a] = words.subarray(at + 1, at + length);
      at += length;
      if (op === 6) slider(ink, a, left);
      else if (pen) stroke(pen, op, colours[ink] ?? colours[1]!, a);
    }
    for (const i of left) {
      sliders.get(i)!.remove();
      sliders.delete(i);
    }
    say(used > words.length ? `絵が ${words.length} 語に入り切らず、一部が出ていません。pen.onsa の WORDS を ${used} 以上にしてください` : undefined);
  };
  const path = (pen: CanvasRenderingContext2D, colour: string, words: Float32Array, from: number, to: number) => {
    pen.strokeStyle = colour;
    pen.lineWidth = 1.5;
    pen.lineJoin = 'round';
    pen.beginPath();
    for (let at = from; at < to; at += 2) pen.lineTo(words[at]!, words[at + 1]!);
    pen.stroke();
  };
  const stroke = (pen: CanvasRenderingContext2D, op: number, colour: string, a: number[]) => {
    const [x = 0, y = 0, c = 0, d = 0, e = 0, f = 0] = a;
    pen.strokeStyle = pen.fillStyle = colour;
    pen.beginPath();
    if (op === 1) {
      pen.lineWidth = 1.5;
      pen.moveTo(x, y);
      pen.lineTo(c, d);
      pen.stroke();
    } else if (op === 2) {
      pen.fillRect(x, y, c, d);
    } else if (op === 3) {
      pen.lineWidth = d;
      pen.arc(x, y, c, Math.PI * (0.5 + 2 * e), Math.PI * (0.5 + 2 * f));
      pen.stroke();
    } else {
      const knob = screen.knob(c);
      if (!knob) return;
      pen.font = op === 4 ? '600 18px system-ui, sans-serif' : '13px system-ui, sans-serif';
      pen.fillText(op === 4 ? `${show(knob, d)} ${knob.unit}`.trim() : knob.label, x, y);
    }
  };

  const say = (words: string | undefined) => {
    const all = screen.problem ?? words ?? '';
    if (trouble.textContent !== all) put(trouble, all);
  };
  const changed = () => {
    set(element, { hidden: !screen.there && screen.problem === undefined });
    set(page, { hidden: !screen.there });
    look = '';
    say(undefined);
    other();
  };
  const frames = eachFrame(() => {
    const begin = performance.now();
    const words = screen.frame(begin / 1000);
    const between = performance.now();
    if (!words) return;
    draw(words);
    spent.frames++;
    spent.flow += between - begin;
    spent.drawing += performance.now() - between;
  });
  let running = false;
  return {
    element,
    spent,
    run(on) {
      if (on === running) return;
      running = on;
      finger = undefined;
      if (on) screen.open({ changed, turned, kept });
      else screen.close();
      frames(on);
    },
  };
}

const same = (a: Float32Array, b: Float32Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
