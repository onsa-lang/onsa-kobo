// One knob of the GUI face. The value lives in the window; this shows it and tells the turns.
import type { Knob } from '../audio/table.ts';
import { h, set, svg } from './dom.ts';
import { drag } from './drag.ts';

/** Pixels of a drag from one end to the other. */
const TRAVEL = 180;
/** Degrees from one end to the other. */
const SWEEP = 270;

/** Told when the hand is off the knob again, and when the keys that turned it are up. */
type Done = ((by?: 'keys') => void) | undefined;

/** As in vim: `k` and `l` are more, `j` and `h` less, and the sideways ones go far. */
const LETTERS: Record<string, { way: number; far: boolean }> = { k: { way: 1, far: false }, j: { way: -1, far: false }, l: { way: 1, far: true }, h: { way: -1, far: true } };

/** The value one step on: a hundredth of the way around, or a tenth when it goes `far`. A stepped knob goes by its steps, and by two at least when it goes far. */
export function stepped(k: Knob, value: number, way: number, far: boolean, fine: boolean): number {
  if (k.step !== undefined) {
    const next = value + way * k.step * (far ? Math.max(2, Math.round((k.max - k.min) / k.step / 10)) : 1);
    // `fit` takes no number over the end for the one at the end: it is no variant.
    return k.choices ? Math.min(k.max, Math.max(k.min, next)) : next;
  }
  return fromPlace(k, (toPlace(k, value) || 0) + way * (far ? 0.1 : 0.01) * (fine ? 0.1 : 1));
}

/** 0 to 1 on the way around, by the scale of the knob. */
export function toPlace(k: Knob, value: number): number {
  return k.scale === 'log' ? Math.log(value / k.min) / Math.log(k.max / k.min) : (value - k.min) / (k.max - k.min);
}

export function fromPlace(k: Knob, place: number): number {
  const p = Math.min(1, Math.max(0, place));
  return k.scale === 'log' ? k.min * (k.max / k.min) ** p : k.min + p * (k.max - k.min);
}

/** Three figures are enough to read; a stepped value is shown as it is, and a variant by its name. */
export function show(k: Knob, value: number): string {
  if (k.choices) return k.choices.find((c) => c.value === value)?.label ?? String(value);
  if (k.kind === 'integer' || k.step !== undefined) return String(value);
  const digits = value === 0 ? 2 : Math.min(4, Math.max(0, 2 - Math.floor(Math.log10(Math.abs(value)))));
  return value.toFixed(digits);
}

export interface KnobView {
  element: HTMLElement;
  /** Shows the value again. */
  refresh(): void;
}

/** `letters`: `h`, `j`, `k` and `l` turn it too. Not where the letters of the computer play notes. */
export function knobView(k: Knob, get: () => number, turn: (value: number) => void, done?: Done, letters = false): KnobView {
  if (k.kind === 'bool') return switchView(k, get, turn, done);
  if (k.kind === 'choice') return choiceView(k, get, turn, done);
  return k.ranged ? dialView(k, get, turn, done, letters) : numberView(k, get, turn, done);
}

/** An input without a range has no ends to turn between: only a number. */
function numberView(k: Knob, get: () => number, turn: (value: number) => void, done: Done): KnobView {
  const field = h('input', { type: 'number', step: k.kind === 'integer' ? 1 : 'any', oninput: () => {
    if (Number.isFinite(field.valueAsNumber)) turn(field.valueAsNumber);
  }, onchange: () => done?.() });
  const refresh = () => { if (document.activeElement !== field) field.value = String(get()); };
  refresh();
  return { element: h('label', { class: 'knob number', 'data-id': k.id }, h('span', { class: 'name', title: k.id }, k.label), field), refresh };
}

function switchView(k: Knob, get: () => number, turn: (value: number) => void, done: Done): KnobView {
  const box = h('input', { type: 'checkbox', role: 'switch', onchange: () => { turn(box.checked ? 1 : 0); done?.(); } });
  const refresh = () => { box.checked = get() !== 0; };
  refresh();
  return { element: h('label', { class: 'knob switch', 'data-id': k.id }, h('span', { class: 'name', title: k.id }, k.label), box), refresh };
}

/** One of the names. A list that opens takes the same room for two of them and for twenty. */
function choiceView(k: Knob, get: () => number, turn: (value: number) => void, done: Done): KnobView {
  const list = h('select', { 'aria-label': k.label, onchange: () => { turn(Number(list.value)); done?.(); } },
    ...k.choices!.map(({ value, label }) => h('option', { value }, label)));
  const refresh = () => { list.value = String(get()); };
  refresh();
  return { element: h('label', { class: 'knob one-of', 'data-id': k.id }, h('span', { class: 'name', title: k.id }, k.label), list), refresh };
}

/** The number under a knob, which can be typed. */
function fieldOf(k: Knob, refresh: () => void, turn: (value: number) => void, done: Done): HTMLInputElement {
  const field: HTMLInputElement = h('input', {
    type: 'text', inputmode: 'decimal', class: 'value', 'aria-label': `${k.label} の値`, spellcheck: 'false',
    onfocus: () => field.select(),
    onblur: refresh,
    onkeydown(e: KeyboardEvent) {
      // The Enter that ends a Japanese conversion is not an answer.
      if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
      const value = field.value.trim() === '' ? NaN : Number(field.value);
      if (e.key === 'Enter' && Number.isFinite(value)) {
        turn(value);
        done?.();
      }
      field.blur();
      refresh();
    },
  });
  return field;
}

/** A knob that goes up and down, as on a mixer. `beside` stands next to it. */
export function faderView(k: Knob, get: () => number, turn: (value: number) => void, done: () => void, beside: HTMLElement): KnobView {
  const grip = h('i', { class: 'grip' });
  const slot = h('div', { class: 'fader', role: 'slider', tabindex: 0, 'aria-orientation': 'vertical', 'aria-label': k.label, 'aria-valuemin': k.min, 'aria-valuemax': k.max },
    k.min < 0 && k.max > 0 && h('i', { class: 'zero', title: `0 ${k.unit}`, style: `bottom: ${100 * toPlace(k, 0)}%` }), grip);
  const field = fieldOf(k, () => refresh(), turn, done);
  const refresh = () => {
    const value = get();
    grip.style.bottom = `${100 * Math.min(1, Math.max(0, toPlace(k, value) || 0))}%`;
    set(slot, { 'aria-valuenow': value, 'aria-valuetext': `${show(k, value)} ${k.unit}`.trim() });
    if (document.activeElement !== field) field.value = show(k, value);
  };
  const to = (value: number) => {
    turn(value);
    refresh();
  };
  let keyed = false;
  drag(slot, () => {
    // Taken anywhere, it moves as far as the hand does.
    const [place, tall] = [toPlace(k, get()), slot.clientHeight || TRAVEL];
    let moved = false;
    return {
      move: (_, y) => { moved = true; to(fromPlace(k, place - y / tall)); },
      end: () => { if (moved) done(); },
    };
  });
  set(slot, {
    ondblclick: () => { to(k.initial); done(); },
    onkeydown(e: KeyboardEvent) {
      const way = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 1, PageDown: -1 }[e.key];
      const end = { Home: k.min, End: k.max }[e.key];
      if (way === undefined && end === undefined) return;
      e.preventDefault();
      keyed = true;
      to(end ?? stepped(k, get(), way!, e.key.startsWith('Page'), e.shiftKey));
    },
    onkeyup() {
      if (keyed) done();
      keyed = false;
    },
  });
  refresh();
  return {
    element: h('div', { class: 'level', 'data-id': k.id }, h('div', { class: 'slot' }, slot, beside), h('span', { class: 'reading' }, field, h('span', { class: 'unit' }, k.unit))),
    refresh,
  };
}

function dialView(k: Knob, get: () => number, turn: (value: number) => void, done: Done, letters: boolean): KnobView {
  const ring = (name: string, degrees: number) => svg('circle', {
    cx: 24, cy: 24, r: 20, pathLength: 360, class: name, transform: 'rotate(135 24 24)', 'stroke-dasharray': `${degrees} 360`,
  });
  const travel = ring('travel', 0);
  const needle = svg('line', { x1: 24, y1: 24, x2: 24, y2: 9, class: 'needle' });
  const dial = svg('svg', {
    viewBox: '0 0 48 48', class: 'dial', role: 'slider', tabindex: 0,
    'aria-label': k.label, 'aria-valuemin': k.min, 'aria-valuemax': k.max,
  }, ring('track', SWEEP), travel, needle);
  const field = fieldOf(k, () => refresh(), turn, done);

  const refresh = () => {
    const value = get();
    // The code may have a number out of the range.
    const degrees = Math.min(1, Math.max(0, toPlace(k, value) || 0)) * SWEEP;
    set(needle, { transform: `rotate(${degrees - SWEEP / 2} 24 24)` });
    set(travel, { 'stroke-dasharray': `${degrees} 360` });
    set(dial, { 'aria-valuenow': value, 'aria-valuetext': `${show(k, value)} ${k.unit}`.trim() });
    if (document.activeElement !== field) field.value = show(k, value);
  };
  const to = (value: number) => {
    turn(value);
    refresh();
  };

  // The drag keeps its own place: on a stepped knob the value would otherwise swallow small moves.
  let place = 0;
  let last: number | undefined;
  let moved = false;
  /** A key turned it and is still down. */
  let keyed = false;
  const release = () => {
    last = undefined;
    if (moved) done?.();
    moved = false;
  };
  set(dial, {
    onpointerdown(e: PointerEvent) {
      if (e.button !== 0) return;
      dial.setPointerCapture(e.pointerId);
      last = e.clientY;
      place = toPlace(k, get());
    },
    onpointermove(e: PointerEvent) {
      if (last === undefined) return;
      moved = true;
      place = Math.min(1, Math.max(0, place + (last - e.clientY) / (TRAVEL * (e.shiftKey ? 10 : 1))));
      last = e.clientY;
      to(fromPlace(k, place));
    },
    onpointerup: release,
    onpointercancel: release,
    ondblclick: () => {
      to(k.initial);
      done?.();
    },
    onkeydown(e: KeyboardEvent) {
      // With a Japanese input method on, the key may have another letter.
      const letter = /^[ -~]$/.test(e.key) ? e.key : /^Key(.)$/.exec(e.code)?.[1] ?? '';
      const { way = undefined, far = false } = (letters && !e.metaKey && !e.ctrlKey && !e.altKey ? LETTERS[letter.toLowerCase()] : undefined)
        ?? { way: { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key] };
      const end = { Home: k.min, End: k.max }[e.key];
      if (way === undefined && end === undefined) return;
      e.preventDefault();
      keyed = true;
      to(end ?? stepped(k, get(), way!, far, e.shiftKey));
    },
    onkeyup() {
      if (keyed) done?.('keys');
      keyed = false;
    },
  });
  refresh();
  return {
    element: h('div', { class: 'knob', 'data-id': k.id },
      h('span', { class: 'name', title: k.id }, k.label),
      dial,
      h('span', { class: 'reading' }, field, h('span', { class: 'unit' }, k.unit))),
    refresh,
  };
}
