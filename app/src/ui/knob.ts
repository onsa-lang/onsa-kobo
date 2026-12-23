// One knob of the GUI face. The value lives in the window; this shows it and tells the turns.
import type { Knob } from '../audio/table.ts';
import { h, set, svg } from './dom.ts';

/** Pixels of a drag from one end to the other. */
const TRAVEL = 180;
/** Degrees from one end to the other. */
const SWEEP = 270;

/** Told when the hand is off the knob again, and after each step by a key. */
type Done = (() => void) | undefined;

/** 0 to 1 on the way around, by the scale of the knob. */
export function toPlace(k: Knob, value: number): number {
  return k.scale === 'log' ? Math.log(value / k.min) / Math.log(k.max / k.min) : (value - k.min) / (k.max - k.min);
}

export function fromPlace(k: Knob, place: number): number {
  const p = Math.min(1, Math.max(0, place));
  return k.scale === 'log' ? k.min * (k.max / k.min) ** p : k.min + p * (k.max - k.min);
}

/** Three figures are enough to read; a stepped value is shown as it is. */
export function show(k: Knob, value: number): string {
  if (k.kind === 'integer' || k.step !== undefined) return String(value);
  const digits = value === 0 ? 2 : Math.min(4, Math.max(0, 2 - Math.floor(Math.log10(Math.abs(value)))));
  return value.toFixed(digits);
}

export interface KnobView {
  element: HTMLElement;
  /** Shows the value again. */
  refresh(): void;
}

export function knobView(k: Knob, get: () => number, turn: (value: number) => void, done?: () => void): KnobView {
  if (k.kind === 'bool') return switchView(k, get, turn, done);
  return k.ranged ? dialView(k, get, turn, done) : numberView(k, get, turn, done);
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

function dialView(k: Knob, get: () => number, turn: (value: number) => void, done: Done): KnobView {
  const ring = (name: string, degrees: number) => svg('circle', {
    cx: 24, cy: 24, r: 20, pathLength: 360, class: name, transform: 'rotate(135 24 24)', 'stroke-dasharray': `${degrees} 360`,
  });
  const travel = ring('travel', 0);
  const needle = svg('line', { x1: 24, y1: 24, x2: 24, y2: 9, class: 'needle' });
  const dial = svg('svg', {
    viewBox: '0 0 48 48', class: 'dial', role: 'slider', tabindex: 0,
    'aria-label': k.label, 'aria-valuemin': k.min, 'aria-valuemax': k.max,
  }, ring('track', SWEEP), travel, needle);
  const field = h('input', { type: 'text', inputmode: 'decimal', class: 'value', 'aria-label': `${k.label} の値`, spellcheck: 'false' });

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
      const way = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
      const end = { Home: k.min, End: k.max }[e.key];
      if (way === undefined && end === undefined) return;
      e.preventDefault();
      if (end !== undefined) to(end);
      else if (k.step !== undefined) to(get() + way! * k.step);
      else to(fromPlace(k, toPlace(k, get()) + way! * (e.shiftKey ? 0.001 : 0.01)));
    },
    onkeyup(e: KeyboardEvent) {
      if (/^Arrow|^Home$|^End$/.test(e.key)) done?.();
    },
  });
  set(field, {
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
  refresh();
  return {
    element: h('div', { class: 'knob', 'data-id': k.id },
      h('span', { class: 'name', title: k.id }, k.label),
      dial,
      h('span', { class: 'reading' }, field, h('span', { class: 'unit' }, k.unit))),
    refresh,
  };
}
