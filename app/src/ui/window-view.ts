// A window on the screen: of a flow, with its two faces, or of a file. The model of a flow outlives it.
import { STD, isStd } from '../compiler/look.ts';
import type { FlowName } from '../compiler/protocol.ts';
import type { Target } from '../project/layout.ts';
import type { Anew, FlowWindow, WindowFace } from '../window/flow-window.ts';
import { FACES } from '../window/flow-window.ts';
import type { Column } from '../wiring/mixer.ts';
import type { KnobHands } from './flow-knob.ts';
import type { CodePane } from './code-pane.ts';
import type { GuiFace } from './gui-face.ts';
import { guiFace } from './gui-face.ts';
import type { MixerFace } from './mixer-face.ts';
import { mixerFace } from './mixer-face.ts';
import type { CodeHands, TimelineFace } from './timeline-face.ts';
import { timelineFace } from './timeline-face.ts';
import type { Grouping } from '../window/grouping.ts';
import type { Composer } from '../window/composer.ts';
import type { Screen } from '../window/screen.ts';
import type { SoundDesk } from '../window/sound-desk.ts';
import type { Transport } from '../window/transport.ts';
import type { WiringFace } from './wiring-face.ts';
import type { FlowShape } from '../compiler/protocol.ts';
import { h, mark, put, set } from './dom.ts';
import { meterView, traceView } from './scope-view.ts';

export interface WindowView {
  target: Target;
  element: HTMLElement;
  code: CodePane;
  /** Only the window of a flow has it. */
  flow?: { name: Omit<FlowName, 'exported'>; model: FlowWindow; gui: GuiFace; wiring: WiringFace; grouping: Grouping; mixer: MixerFace; timeline: TimelineFace; undoIfLast(again: boolean): boolean; relate(family: Family): void; shape(shape: FlowShape | undefined): void };
  close(): void;
}

/** Where a flow stands among the others (KD-22). */
export interface Family {
  hue: number | undefined;
  parents: { path: string; name: string; hue: number | undefined }[];
  /** What it is to the window in front. */
  role?: 'parent' | 'child';
}

export interface Around {
  openFlow(flow: string): void;
  format(path: string): void;
  open(file: string, line: number): void;
  /** Over the whole surface, or small again. */
  fill(): void;
  /** The choice of what the flow is written out as. */
  export?: HTMLElement;
  close(): void;
  knobs: KnobHands;
  /** Of the mixer of the flow. */
  columns(): Column[];
  alone(box: string, on: boolean): void;
  hue(flow: string): number | undefined;
  /** The notes of the flow, and the time that they stand in. */
  composer(): Composer;
  /** The screen that the code has for the flow. */
  screen(): Screen;
  time: Transport;
  /** What comes in, for the inputs of the flow. */
  sound: SoundDesk;
  tables(code: CodePane): Omit<CodeHands, 'revealBox'> & { undoIfLast(again: boolean): boolean };
  /** The sound began or ended, or the face changed. */
  changed(): void;
}

/** Puts the keys of the computer into the face that is shown. */
export function focusOn(view: WindowView): void {
  if (codeShown(view)) view.code.focus();
  else if (view.flow!.model.face === 'diagram') view.flow!.wiring.focus();
  else if (view.flow!.model.face === 'timeline') view.flow!.timeline.focus();
  else view.element.focus({ preventScroll: true });
}

export const codeShown = (view: WindowView): boolean => !view.flow || view.flow.model.face === 'code';

const buttons = (around: Around) => [
  h('button', { class: 'plain', 'aria-label': '広げる、戻す', title: '広げる、戻す', onclick: around.fill }, '⤢'),
  h('button', { class: 'plain close', 'aria-label': '閉じる', title: '閉じる', onclick: around.close }, '×'),
];
const tidyButton = (path: string, around: Around) => h('button', { onclick: () => around.format(path), title: '⇧⌥F' }, '整形');

export function fileView(path: string, code: CodePane, around: Around): WindowView {
  const read = isStd(path);
  const name = read ? path.slice(STD.length) : path;
  return {
    target: { file: path },
    code,
    element: h('section', { class: 'window part', tabindex: '-1', 'aria-label': name },
      h('div', { class: 'bar' }, h('h2', { title: name }, name), read && h('span', { class: 'role' }, '読むだけ'), !read && path.endsWith('.onsa') && tidyButton(path, around), ...buttons(around)),
      h('div', { class: 'face' }, code.element)),
    close: () => code.close(),
  };
}

export function flowView(name: Omit<FlowName, 'exported'>, model: FlowWindow, code: CodePane, wiring: WiringFace, grouping: Grouping, around: Around): WindowView {
  const gui = guiFace(model, around.knobs, around.sound, around.screen(), around.open);
  const face = (which: WindowFace, label: string) => h('button', { role: 'tab', onclick: () => model.setFace(which) }, label);
  const hands = around.tables(code);
  const mixer = mixerFace(model, { ...around, workshop: hands.workshop, group: (box) => grouping.of(box)?.hue, ports: (box) => wiring.portsOf(box), turned: (box, port, knob, value) => wiring.turned(box, port, knob, value), reveal: (box) => wiring.reveal(box) });
  const timeline = timelineFace(model, around.composer(), around.time, (input) => grouping.of(input), { ...hands, revealBox: (id) => wiring.reveal(id) });
  const tabs = { code: face('code', 'コード'), diagram: face('diagram', '図'), mixer: face('mixer', 'ミキサー'), timeline: face('timeline', '並び'), gui: face('gui', 'GUI') };
  const play = h('button', { class: 'play', title: '⌘Enter / Ctrl+Enter', onclick: () => { void (model.wanted ? model.stop() : model.play()); } });
  const tidy = tidyButton(name.file, around);
  const state = h('div', { class: 'state', role: 'status' });
  const anew = h('span', { class: 'anew', role: 'status' });
  let told: Anew | undefined;
  // How loud it is on every face, and its line where the code says what goes out.
  const scopes = () => model.scopes;
  const [meter, trace] = [meterView(scopes), traceView(scopes, 1024)];
  const panel = (element: HTMLElement) => h('div', { class: 'face', role: 'tabpanel' }, element);
  const faces = { code: panel(code.element), diagram: panel(wiring.element), mixer: panel(mixer.element), timeline: panel(timeline.element), gui: panel(gui.element) };
  let left = model.face;
  const parents = h('span', { class: 'parents' });
  const own = h('span', { class: 'own' });
  const role = h('span', { class: 'role' });
  const update = () => {
    put(play, model.wanted ? '■ 止める' : '▶ 鳴らす');
    play.classList.toggle('on', model.sounding);
    const { panic, problem } = model;
    put(state,
      panic && h('button', { class: 'bad', onclick: () => around.open(panic.file, panic.line) }, `panic で止まりました: ${panic.message}（${panic.file}:${panic.line}）`),
      problem !== undefined && h('span', { class: 'bad' }, problem));
    // It goes away by itself (style.css), so it is put there once for each change.
    if (model.anew !== told) put(anew, wordsOf(told = model.anew));
    for (const which of FACES) {
      set(tabs[which], { 'aria-selected': model.face === which ? 'true' : 'false' });
      // Hidden and not removed, so that each face keeps where it was.
      set(faces[which], { hidden: model.face !== which });
    }
    set(tidy, { hidden: model.face !== 'code' });
    if (left === 'gui' && model.face !== 'gui') gui.release();
    left = model.face;
    if (model.face === 'diagram') wiring.begin();
    gui.update();
    mixer.update();
    timeline.update();
    for (const view of [meter, trace]) view.run(model.sounding && model.watched);
  };
  const stops = [model.listen(() => { update(); around.changed(); }), grouping.listen(() => { mixer.update(); timeline.update(); }), around.composer().listen(() => around.changed())];
  update();
  const element = h('section', { class: 'window', tabindex: '-1', 'aria-label': name.path },
    h('div', { class: 'bar' }, parents, own, h('h2', { title: name.path }, name.name), role, play, meter.element, anew,
      h('div', { role: 'tablist' }, tabs.code, tabs.diagram, tabs.timeline, tabs.mixer, tabs.gui), tidy, around.export, ...buttons(around)),
    state, faces.code, faces.diagram, faces.timeline, faces.mixer, faces.gui);
  const relate = (family: Family) => {
    put(parents, ...family.parents.flatMap((p, i) => [i > 0 && '、', h('button', { class: 'plain', title: `親の ${p.name} を開く`, onclick: () => around.openFlow(p.path) }, mark(p.hue), p.name)]), family.parents.length > 0 && ' ▸');
    put(own, mark(family.hue));
    put(role, family.role && { parent: '親', child: '子' }[family.role]);
    set(element, { 'data-role': family.role });
    element.style.setProperty('--hue', String(family.hue ?? 0));
  };
  return {
    target: { flow: name.path },
    code,
    flow: { name, model, gui, wiring, grouping, mixer, timeline, undoIfLast: hands.undoIfLast, relate, shape: (shape) => code.beside(trace.element, shape?.output?.span) },
    element,
    close() {
      for (const stop of stops) stop();
      for (const view of [meter, trace]) view.run(false);
      gui.close();
      mixer.close();
      timeline.close();
      gui.release();
      model.stop();
      wiring.close();
      code.close();
    },
  };
}

/** Which parts of the sound did not go on when the code changed. */
function wordsOf(anew: Anew | undefined): Node | false {
  if (!anew) return false;
  const names = anew.boxes?.map((id) => (id === '_out' ? '出力' : id)).join('、') ?? '全体';
  return h('span', { title: 'この部分の音の状態は、新しいコードに引き継げませんでした' }, `${names} は初めから`);
}
