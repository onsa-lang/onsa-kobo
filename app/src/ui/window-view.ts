// A window on the screen: of a flow, with its two faces, or of a file. The model of a flow outlives it.
import type { FlowName } from '../compiler/protocol.ts';
import type { Target } from '../project/layout.ts';
import type { FlowWindow } from '../window/flow-window.ts';
import type { KnobHands } from './flow-knob.ts';
import type { CodePane } from './code-pane.ts';
import type { GuiFace } from './gui-face.ts';
import { guiFace } from './gui-face.ts';
import { h, put, set } from './dom.ts';

export interface WindowView {
  target: Target;
  element: HTMLElement;
  code: CodePane;
  /** Only the window of a flow has it. */
  flow?: { name: Omit<FlowName, 'exported'>; model: FlowWindow; gui: GuiFace };
  /** `on`: the sound goes on. */
  close(on?: boolean): void;
}

export interface Around {
  format(path: string): void;
  open(file: string, line: number): void;
  /** Over the whole surface, or small again. */
  fill(): void;
  /** The diagram of the flow, on the surface. */
  diagram?(): void;
  /** The choice of what the flow is written out as. */
  export?: HTMLElement;
  close(): void;
  knobs: KnobHands;
  /** The sound began or ended, or the face changed. */
  changed(): void;
}

export const codeShown = (view: WindowView): boolean => view.flow?.model.face !== 'gui';

const buttons = (around: Around) => [
  h('button', { class: 'plain', 'aria-label': '広げる、戻す', title: '広げる、戻す', onclick: around.fill }, '⤢'),
  h('button', { class: 'plain close', 'aria-label': '閉じる', title: '閉じる', onclick: around.close }, '×'),
];
const tidyButton = (path: string, around: Around) => h('button', { onclick: () => around.format(path), title: '⇧⌥F' }, '整形');

export function fileView(path: string, code: CodePane, around: Around): WindowView {
  return {
    target: { file: path },
    code,
    element: h('section', { class: 'window part', 'aria-label': path },
      h('div', { class: 'bar' }, h('h2', { title: path }, path), path.endsWith('.onsa') && tidyButton(path, around), ...buttons(around)),
      h('div', { class: 'face' }, code.element)),
    close: () => code.close(),
  };
}

export function flowView(name: Omit<FlowName, 'exported'>, model: FlowWindow, code: CodePane, around: Around): WindowView {
  const gui = guiFace(model, around.knobs);
  const face = (which: 'code' | 'gui', label: string) => h('button', { role: 'tab', onclick: () => model.setFace(which) }, label);
  const tabs = { code: face('code', 'コード'), gui: face('gui', 'GUI') };
  const play = h('button', { class: 'play', title: '⌘Enter / Ctrl+Enter', onclick: () => { void (model.wanted ? model.stop() : model.play()); } });
  const tidy = tidyButton(name.file, around);
  const wiring = h('button', { title: 'この flow のつながりを、面の上の図にする', onclick: () => around.diagram?.() }, '図');
  const state = h('div', { class: 'state', role: 'status' });
  const faces = { code: h('div', { class: 'face', role: 'tabpanel' }, code.element), gui: h('div', { class: 'face', role: 'tabpanel' }, gui.element) };
  let left = model.face;
  const update = () => {
    put(play, model.wanted ? '■ 止める' : '▶ 鳴らす');
    play.classList.toggle('on', model.sounding);
    const { panic, problem } = model;
    put(state,
      panic && h('button', { class: 'bad', onclick: () => around.open(panic.file, panic.line) }, `panic で止まりました: ${panic.message}（${panic.file}:${panic.line}）`),
      problem !== undefined && h('span', { class: 'bad' }, problem));
    for (const which of ['code', 'gui'] as const) {
      set(tabs[which], { 'aria-selected': model.face === which ? 'true' : 'false' });
      // Hidden and not removed, so that each face keeps where it was.
      set(faces[which], { hidden: model.face !== which });
    }
    set(tidy, { hidden: model.face !== 'code' });
    if (left === 'gui' && model.face !== 'gui') gui.release();
    left = model.face;
    gui.update();
  };
  const stop = model.listen(() => { update(); around.changed(); });
  update();
  return {
    target: { flow: name.path },
    code,
    flow: { name, model, gui },
    element: h('section', { class: 'window', 'aria-label': name.path },
      h('div', { class: 'bar' }, h('h2', { title: name.path }, name.name), play, h('div', { role: 'tablist' }, tabs.code, tabs.gui), tidy, wiring, around.export, ...buttons(around)),
      state, faces.code, faces.gui),
    close(on = false) {
      stop();
      gui.release();
      if (!on) model.stop();
      code.close();
    },
  };
}
