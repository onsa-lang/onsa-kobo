// The GUI face of a window: the knobs, the keyboard and the signals to try, made from the table of the flow.
import type { FlowWindow } from '../window/flow-window.ts';
import type { FlowTable } from '../audio/table.ts';
import { MIDI_MESSAGE } from '../audio/table.ts';
import { SIGNALS } from '../audio/signals.ts';
import type { SignalKind } from '../audio/signals.ts';
import type { KeyboardView } from './keyboard.ts';
import { keyboardView } from './keyboard.ts';
import type { KnobView } from './knob.ts';
import type { KnobHands } from './flow-knob.ts';
import { flowKnob } from './flow-knob.ts';
import { h, put } from './dom.ts';

const SIGNAL_NAMES: Record<SignalKind, string> = { silence: '無音', constant: '一定の値', impulse: 'インパルス', noise: 'ノイズ', saw: 'のこぎり波' };

export interface GuiFace {
  element: HTMLElement;
  /** The window changed: a new build, or the sound began or ended. */
  update(): void;
  key(e: KeyboardEvent): boolean;
  /** The face is left. */
  release(): void;
}

export function guiFace(window: FlowWindow, hands: KnobHands): GuiFace {
  const element = h('div', { class: 'gui-face' });
  let shown: FlowTable | undefined;
  let keyboards: KeyboardView[] = [];
  let knobs: KnobView[] = [];

  const release = () => { for (const k of keyboards) k.release(); };

  const eventInput = ({ name, ty }: { name: string; ty: string }) => {
    const title = h('span', { class: 'name' }, name);
    if (ty === MIDI_MESSAGE) {
      const keyboard = keyboardView((message) => window.send(name, message));
      keyboards.push(keyboard);
      return h('div', { class: 'input keys' }, title, keyboard.element);
    }
    if (ty === '()') return h('div', { class: 'input' }, title, h('button', { onclick: () => window.send(name, 0) }, '送る'));
    if (ty === 'std.transport.Event') return h('div', { class: 'input' }, title, h('span', { class: 'note' }, '再生の状態は、まだ送れません'));
    const field = h('input', { type: 'number', value: 0, step: 'any', 'aria-label': `${name} に送る値` });
    return h('div', { class: 'input' }, title, field, h('button', { onclick: () => window.send(name, field.valueAsNumber || 0) }, '送る'));
  };

  const signalInput = ({ name }: { name: string }) => {
    const now = window.signal(name);
    const choose = () => {
      const kind = choice.value as SignalKind;
      level.hidden = kind !== 'constant';
      window.choose(name, { kind, value: level.valueAsNumber || 0 });
    };
    const choice = h('select', { 'aria-label': `${name} に入れる音`, onchange: choose },
      ...SIGNALS.map((kind) => h('option', { value: kind, selected: kind === now.kind }, SIGNAL_NAMES[kind])));
    const level = h('input', { type: 'number', step: 'any', value: now.value, 'aria-label': `${name} の値`, hidden: now.kind !== 'constant', oninput: choose });
    return h('div', { class: 'input' }, h('span', { class: 'name' }, name), choice, level);
  };

  const build = (table: FlowTable | undefined) => {
    release();
    keyboards = [];
    if (!table) return put(element, h('p', { class: 'note' }, 'つまみを読み込んでいます'));
    knobs = window.knobs.map((k) => flowKnob(window, k, hands));
    const sounds = (table.input?.signals ?? []).map(signalInput);
    const events = (table.events?.inputs ?? []).map(eventInput);
    put(element,
      knobs.length > 0 && h('section', { class: 'knobs' }, ...knobs.map((k) => k.element)),
      sounds.length > 0 && h('section', {}, h('h3', {}, '入れる音'), ...sounds),
      events.length > 0 && h('section', {}, h('h3', {}, 'イベント'), ...events),
      knobs.length + sounds.length + events.length === 0 && h('p', { class: 'note' }, 'この flow には、つまみも入力もありません'));
  };

  build(undefined);
  return {
    element,
    update() {
      if (window.table !== shown) build(shown = window.table);
      else for (const k of knobs) k.refresh();
      element.classList.toggle('silent', !window.sounding);
    },
    key: (e) => keyboards[0]?.key(e) ?? false,
    release,
  };
}
