// The mixer of a flow (KT-37): a column for each box that goes straight into what the flow puts out. A fader, a knob
// and the switch M are numbers of the code, as in an open box of the diagram, and are written there when they are let
// go. S is of this window only.
import type { Knob } from '../audio/table.ts';
import { decibels, heightOf } from '../audio/scope.ts';
import type { Scope } from '../audio/scope.ts';
import type { FlowWindow } from '../window/flow-window.ts';
import { numberOf } from '../wiring/knobs.ts';
import type { Column } from '../wiring/mixer.ts';
import { MASTER } from '../wiring/mixer.ts';
import type { Want } from '../wiring/probes.ts';
import { keyOf } from '../wiring/probes.ts';
import type { Workshop } from '../window/workshop.ts';
import type { Hint } from '../wiring/near.ts';
import type { Port } from './box-face.ts';
import type { KnobHands } from './flow-knob.ts';
import { alongLines, flowKnob, lineMark } from './flow-knob.ts';
import { faderView, knobView } from './knob.ts';
import { h, mark, put, seek, set } from './dom.ts';
import { eachFrame } from './scope-view.ts';

export interface MixerFace {
  element: HTMLElement;
  /** The code, the build or the face is another. */
  update(): void;
  /** Brings a column under the eyes. */
  show(box: string): void;
  close(): void;
}

export interface MixerHands {
  columns(): Column[];
  ports(box: string): Port[];
  write(box: string, port: number, text: string): void;
  reveal(box: string): void;
  alone(box: string, on: boolean): void;
  hue(flow: string): number | undefined;
  /** The colour of the group that a box is in. */
  group(box: string): number | undefined;
  knobs: KnobHands;
  workshop: Workshop;
}

interface ColumnView {
  element: HTMLElement;
  refresh(column: Column): void;
  draw(): void;
  /** The knobs go along their lines. */
  move(): void;
}

export function mixerFace(model: FlowWindow, hands: MixerHands): MixerFace {
  const board = h('div', { class: 'columns' });
  /** The last place: one more column, and what makes one. */
  const choice: HTMLSelectElement = h('select', { 'aria-label': 'ミキサーの列を足す', title: '音を出す箱を選ぶと、フェーダーの付いた部品を通して、出力につなぐ', onchange: () => {
    const box = choice.value;
    choice.value = '';
    if (box) void hands.workshop.make({ do: 'column', box }).then((made) => { if (made !== undefined) wanted = made; update(); });
  } });
  const none = h('p', { class: 'note' }, 'まだ、列がありません');
  const rules = h('details', { class: 'about' }, h('summary', {}, 'ここに出る物'),
    h('ul', {},
      h('li', {}, 'flow の出力へ、直接入る箱が列になります'),
      h('li', {}, '単位が "dB" の数が、フェーダーになります'),
      h('li', {}, h('code', {}, 'on: Bool'), ' の入力が、M と S になります')));
  const adds = h('section', { class: 'new-column', 'aria-label': '列を足す' }, none, choice, rules);
  const element = h('div', { class: 'mixer-face' }, board);
  /** A column that is to be seen once it is there. */
  let wanted: string | undefined;
  /** By box, with what it was made from: a fader that is held stays the same element. */
  const views = new Map<string, { form: string; view: ColumnView }>();
  const along = alongLines(model, () => { for (const { view } of views.values()) view.move(); });
  const run = eachFrame(() => { for (const { view } of views.values()) view.draw(); });

  const knobIn = (p: Port): Knob | undefined => (p.part === undefined ? undefined : model.part(p.part)) ?? model.knobs.find((k) => k.input === p.input);

  const make = (column: Column, ports: (Port & { knob?: Knob })[], hint: Hint | undefined): ColumnView => {
    const { id, level, mute } = column;
    const refreshes: (() => void)[] = [];
    const turnTo = ({ index }: Port, knob: Knob) => () => { if (!model.letGo(knob)) hands.write(id, index, numberOf(model.value(knob), knob.ty)); };
    const control = (p: Port & { knob?: Knob }) => {
      const { knob } = p;
      if (!knob) return h('div', { class: 'knob' }, h('span', { class: 'name', title: p.name }, p.name), h('code', { title: p.text }, p.text));
      const view = p.part === undefined ? flowKnob(model, knob, hands.knobs) : knobView(knob, () => model.value(knob), (v) => model.turn(knob, v), turnTo(p, knob));
      refreshes.push(view.refresh, () => lineMark(model, knob, view.element));
      return view.element;
    };
    const bars = h('span', { class: 'bars', role: 'meter', 'aria-label': `${column.title} の大きさ`, 'aria-valuemin': -60, 'aria-valuemax': 0 });
    const own = (name: string | undefined) => ports.find((p) => p.name === name && p.knob && p.part !== undefined) as (Port & { knob: Knob }) | undefined;
    const [loud, off] = [own(level), own(mute?.input)];
    const fader = loud && faderView(loud.knob, () => model.value(loud.knob), (v) => model.turn(loud.knob, v), turnTo(loud, loud.knob), bars);
    if (fader) refreshes.push(fader.refresh, () => lineMark(model, loud.knob, fader.element));
    const silent = () => off !== undefined && (model.value(off.knob) !== 0) === mute!.silent;
    const quiet = off && h('button', { class: 'mute', onclick: () => {
      if (model.lined(off.knob)) return;
      model.turn(off.knob, Number(silent() !== mute!.silent));
      hands.write(id, off.index, numberOf(model.value(off.knob), 'Bool'));
      refresh(column);
    } }, 'M');
    const alone = h('button', { class: 'solo', onclick: () => {
      hands.alone(id, !model.alone.has(id));
      update();
    } }, 'S');
    const move = () => {
      for (const one of refreshes) one();
      if (quiet) set(quiet, { 'aria-pressed': silent() ? 'true' : 'false', disabled: model.lined(off.knob), title: model.lined(off.knob) ? '「並び」の線が動かしています' : 'この列を切る。コードの数になる' });
    };
    const refresh = (now: Column) => {
      move();
      set(alone, { 'aria-pressed': model.alone.has(id) ? 'true' : 'false', disabled: now.joined !== undefined, title: now.joined ?? 'この列だけを聞く。保存しない' });
    };
    const wants = column.leaves.map((leaf) => keyOf({ path: '', signal: id, leaf }));
    const scopes = (): Scope[] => (id === MASTER ? [...model.scopes] : wants.flatMap((key) => model.glimpses.get(key)?.scope ?? []));
    return {
      element: h('section', { class: `column${id === MASTER ? ' master' : ''}`, 'data-id': id, 'aria-label': column.title },
        h('button', { class: 'plain title', title: 'コードのその行を見る', onclick: () => hands.reveal(id) }, column.flow !== undefined && mark(hands.hue(column.flow)), column.title),
        h('span', { class: 'note', title: column.from }, column.from ?? ''),
        h('div', { class: 'knobs' }, ...ports.filter((p) => p !== loud && p !== off).map(control)),
        id !== MASTER && h('div', { class: 'switches' }, quiet, alone),
        hint && h('div', { class: 'hint' }, h('p', {}, hint.text), hint.fix && h('button', { onclick: () => void hands.workshop.make(hint.fix!.craft).then((made) => { if (hint.fix!.craft.do === 'column') wanted = made; update(); }) }, hint.fix.label)),
        fader?.element ?? h('div', { class: 'level' }, h('div', { class: 'slot' }, bars), h('span', { class: 'reading' }))),
      refresh,
      move,
      draw: () => drawBars(bars, scopes()),
    };
  };

  const update = () => {
    const shown = model.face === 'mixer';
    const live = shown && model.sounding && model.watched;
    if (!shown) {
      model.look([], 'mixer');
      along(false);
      return run(false);
    }
    const found = hands.columns();
    set(none, { hidden: found.length > 0 });
    const sounds = hands.workshop.sounds();
    const offers = JSON.stringify(sounds);
    if (offers !== offered) {
      offered = offers;
      put(choice, h('option', { value: '' }, '＋ ミキサーの列'), ...sounds.map((box) => h('option', { value: box }, `${box} を列にする`)));
    }
    set(choice, { hidden: sounds.length === 0 });
    const master: Column = { id: MASTER, title: '出力', leaves: [] };
    const all = found.length > 0 ? [...found, master] : [];
    for (const id of [...views.keys()]) if (!all.some((c) => c.id === id)) views.delete(id);
    for (const column of all) {
      const ports = hands.ports(column.id).map((p) => {
        const knob = knobIn(p);
        return knob ? { ...p, knob } : p;
      });
      // The numbers are not in it, and neither is where a knob is in the memory of a build.
      const hint = column.id === MASTER ? undefined : hands.workshop.hint(column);
      const form = JSON.stringify([hint, { ...column, joined: undefined }, ports.map((p) => ('knob' in p ? { ...p, text: '', knob: { ...p.knob, offset: 0 } } : p)), column.flow !== undefined && hands.hue(column.flow)]);
      if (views.get(column.id)?.form !== form) views.set(column.id, { form, view: make(column, ports, hint) });
      const { view } = views.get(column.id)!;
      view.refresh(column);
      const group = hands.group(column.id);
      view.element.classList.toggle('grouped', group !== undefined);
      if (group !== undefined) view.element.style.setProperty('--group', String(group));
    }
    const elements = [...all.map((c) => views.get(c.id)!.view.element), adds];
    if (elements.length !== board.children.length || elements.some((e, i) => board.children[i] !== e)) put(board, ...elements);
    model.look(live ? found.flatMap(({ id, leaves }) => leaves.map((leaf): Want => ({ path: '', signal: id, leaf }))) : [], 'mixer');
    if (!live) for (const { view } of views.values()) view.draw();
    run(live);
    along(true);
    if (wanted !== undefined && all.some((c) => c.id === wanted)) show(wanted);
  };
  let offered = '';
  const show = (box: string) => {
    const column = views.get(box)?.view.element;
    wanted = column ? undefined : box;
    if (column) seek(column);
  };
  return {
    element,
    update,
    show,
    close: () => {
      run(false);
      along(false);
    },
  };
}

function drawBars(bars: HTMLElement, scopes: readonly Scope[]): void {
  if (bars.children.length !== scopes.length) put(bars, ...scopes.map(() => h('i', {}, h('b'))));
  scopes.forEach((scope, i) => {
    const bar = bars.children[i] as HTMLElement;
    (bar.firstChild as HTMLElement).style.transform = `scaleY(${heightOf(scope.level).toFixed(3)})`;
    bar.classList.toggle('loud', scope.over || scope.broken);
  });
  const most = Math.max(0, ...scopes.map((s) => s.level));
  const words = scopes.length > 0 ? decibels(most) : undefined;
  if (bars.title !== (words ?? '')) set(bars, { title: words, 'aria-valuetext': words, 'aria-valuenow': words && Math.max(-60, 20 * Math.log10(most || 1e-9)).toFixed(1) });
}
