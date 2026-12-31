// The GUI face of a window: the knobs, the keyboard and the signals to try, made from the table of the flow.
import type { Screen } from '../window/screen.ts';
import type { FlowWindow } from '../window/flow-window.ts';
import type { SoundDesk } from '../window/sound-desk.ts';
import { MIDI_MESSAGE, TRANSPORT_EVENT } from '../audio/table.ts';
import { SIDES, SIGNALS, ofDevice } from '../audio/signals.ts';
import type { SignalKind } from '../audio/signals.ts';
import type { KeyboardView } from './keyboard.ts';
import { keyboardView } from './keyboard.ts';
import type { KnobView } from './knob.ts';
import type { KnobHands } from './flow-knob.ts';
import { alongLines, flowKnob, rowDefault } from './flow-knob.ts';
import { knobBoard } from './knob-board.ts';
import { nameOf } from '../window/board.ts';
import { h, put, set } from './dom.ts';
import type { ScreenView } from './screen-view.ts';
import { screenView } from './screen-view.ts';
import { traceView } from './scope-view.ts';
import type { SpectrogramView } from './spectrogram-view.ts';
import { spectrogramView } from './spectrogram-view.ts';

const SIGNAL_NAMES: Record<SignalKind, string> = { silence: '無音', constant: '一定の値', impulse: 'インパルス', noise: 'ノイズ', saw: 'のこぎり波', left: '左', right: '右', sum: '左と右の和', sides: '左と右を別々に' };

/** Names that a line of words has room for. */
const MOST = 12;

export interface GuiFace {
  element: HTMLElement;
  /** The window changed: a new build, or the sound began or ended. */
  update(): void;
  key(e: KeyboardEvent): boolean;
  /** The face is left. */
  release(): void;
  /** Of the screen that the code has. */
  readonly spent: ScreenView['spent'];
  /** Of the spectrogram. */
  readonly heights: SpectrogramView['spent'];
  /** The window goes away. */
  close(): void;
}

export function guiFace(window: FlowWindow, hands: KnobHands, sound: SoundDesk, own: Screen, open: (file: string, line: number) => void): GuiFace {
  const element = h('div', { class: 'gui-face' });
  /** By section: what it was made from. One that stays the same keeps its elements, and what a hand holds in it. */
  const shown = new Map<string, string>();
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
    if (ty === TRANSPORT_EVENT) return h('div', { class: 'input' }, title, h('span', { class: 'note' }, '上の「再生」と「停止」が届く'));
    const field = h('input', { type: 'number', value: 0, step: 'any', 'aria-label': `${name} に送る値` });
    return h('div', { class: 'input' }, title, field, h('button', { onclick: () => window.send(name, field.valueAsNumber || 0) }, '送る'));
  };

  /** Beside each input that hears the device: that nothing comes in, and what lets it. */
  let shut: HTMLElement[] = [];
  const signalInput = ({ name, channels = 1 }: { name: string; channels?: number }) => {
    const now = window.signal(name);
    const choose = () => {
      const kind = choice.value as SignalKind;
      level.hidden = kind !== 'constant';
      window.choose(name, { kind, value: level.valueAsNumber || 0 });
      drawShut();
    };
    const group = (label: string, kinds: readonly SignalKind[]) => h('optgroup', { label }, ...kinds.map((kind) => h('option', { value: kind, selected: kind === now.kind }, SIGNAL_NAMES[kind])));
    const choice = h('select', { 'aria-label': `${name} に入れる音`, onchange: choose },
      group('試験用の信号', SIGNALS), group('音の機器の入力', SIDES.filter((s) => s !== 'sides' || channels === 2)));
    const level = h('input', { type: 'number', step: 'any', value: now.value, 'aria-label': `${name} の値`, hidden: now.kind !== 'constant', oninput: choose });
    const open = h('span', { class: 'note', 'data-input': name }, '入力は切れています ', h('button', { onclick: () => void sound.open() }, '入れる'));
    shut.push(open);
    return h('div', { class: 'input' }, h('span', { class: 'name' }, name), choice, level, open);
  };
  const drawShut = () => {
    for (const note of shut) set(note, { hidden: sound.inlet !== undefined || !ofDevice(window.signal(note.dataset['input']!).kind) });
  };
  const deaf = sound.listen(drawShut);

  const along = alongLines(window, () => { for (const k of knobs) k.refresh(); });
  const sections = { knobs: h('section', { class: 'knobs' }), sounds: h('section'), events: h('section') };
  /** Only while it sounds: at rest there is nothing to see of it. */
  const trace = traceView(() => window.scopes, 2048);
  const heights = spectrogramView(() => window.scopes);
  const eyes = {
    wave: h('button', { onclick: () => window.setEye('wave') }, '波形'),
    heights: h('button', { title: 'どの高さの音が、どれだけ強いか', onclick: () => window.setEye('heights') }, 'スペクトログラム'),
  };
  const out = h('section', { class: 'outgoing', hidden: true },
    h('div', { class: 'eyes', role: 'group', 'aria-label': '出る音の見せ方' }, h('h3', {}, '出る音'), eyes.wave, eyes.heights), trace.element, heights.element);
  const none = h('p', { class: 'note' }, 'つまみを読み込んでいます');
  const automatic = h('div', { class: 'automatic' }, sections.knobs, sections.sounds, sections.events, none, out);
  // Under a screen that the code has, what is made from the table is folded: two of one knob only confuse (the user, KT-50).
  let unfolded = false;
  const missing = h('span', { class: 'note' });
  const fold = h('button', { class: 'plain', onclick: () => { unfolded = !unfolded; drawFold(); } }, '自動の GUI');
  const folding = h('div', { class: 'folding' }, fold, missing);
  /** Where the code nearly has a screen, or a knob in it (KT-46). */
  const near = h('ul', { class: 'near' });
  const drawFold = () => {
    put(near, ...own.near.map(({ text, file, line }) => h('li', {}, h('button', { class: 'plain', title: '押すと、コードのその行を見ます', onclick: () => open(file, line) }, text))));
    set(near, { hidden: own.near.length === 0 });
    const under = own.there || own.coming;
    set(folding, { hidden: !under });
    set(automatic, { hidden: under && !unfolded });
    set(fold, { 'aria-expanded': unfolded ? 'true' : 'false' });
    const names = own.coming ? [] : [
      ...window.knobs.filter((k) => !own.turns(k)).map(nameOf),
      ...(window.table?.input?.signals ?? []).map((s) => `${s.name}（音）`),
      ...(window.table?.events?.inputs ?? []).map((e) => `${e.name}（イベント）`),
    ];
    put(missing, names.length > 0 && `上の画面に無い物: ${names.slice(0, MOST).join('、')}${names.length > MOST ? `、ほか ${names.length - MOST} 個` : ''}`);
  };
  const screen = screenView(own, window, () => { for (const k of knobs) k.refresh(); }, () => hands.kept(window), drawFold);
  put(element, screen.element, near, folding, automatic);
  /** Makes a section again when it is of other things than before. */
  const fill = <T>(name: keyof typeof sections, items: readonly T[], make: (items: readonly T[]) => (Node | string)[]) => {
    const form = JSON.stringify(items);
    if (shown.get(name) === form) return false;
    shown.set(name, form);
    set(sections[name], { hidden: items.length === 0 });
    put(sections[name], ...make(items));
    return true;
  };
  const update = () => {
    const { table } = window;
    if (table) {
      // Where a knob is in the memory of a build is nothing to see.
      const again = fill('knobs', window.knobs.map((k) => ({ ...k, offset: 0 })), (all) => {
        const board = knobBoard(all, (k, turned) => flowKnob(window, k, hands, turned), (some) => rowDefault(window, some, hands));
        knobs = board.views;
        return board.elements;
      });
      if (!again) for (const k of knobs) k.refresh();
      fill('sounds', table.input?.signals ?? [], (all) => {
        shut = [];
        return [h('h3', {}, '入れる音'), ...all.map(signalInput)];
      });
      drawShut();
      fill('events', table.events?.inputs ?? [], (all) => {
        release();
        keyboards = [];
        return [h('h3', {}, 'イベント'), ...all.map(eventInput)];
      });
      put(none, 'この flow には、つまみも入力もありません');
      set(none, { hidden: Object.values(sections).some((s) => !s.hidden) });
    }
    element.classList.toggle('silent', !window.sounding);
    const seen = window.watched && table?.output !== undefined;
    set(out, { hidden: !seen });
    const { eye } = window;
    set(eyes.wave, { 'aria-pressed': eye === 'wave' ? 'true' : 'false' });
    set(eyes.heights, { 'aria-pressed': eye === 'heights' ? 'true' : 'false' });
    set(trace.element, { hidden: eye !== 'wave' });
    set(heights.element, { hidden: eye !== 'heights' });
    trace.run(seen && window.sounding && eye === 'wave');
    heights.run(seen && window.sounding && eye === 'heights');
    along(window.face === 'gui');
    screen.run(window.face === 'gui');
    drawFold();
  };

  for (const s of Object.values(sections)) set(s, { hidden: true });
  return {
    element,
    spent: screen.spent,
    heights: heights.spent,
    update,
    key: (e) => keyboards[0]?.key(e) ?? false,
    release,
    close: () => {
      deaf();
      trace.run(false);
      heights.close();
      along(false);
      screen.run(false);
    },
  };
}
