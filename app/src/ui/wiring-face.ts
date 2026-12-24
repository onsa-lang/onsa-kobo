// The face of a window that shows its flow as a diagram (KD-21): the boxes and the wires, the tools over them, and
// what a hand does there, written into the code of the same window.
import { Trouble, edit } from '../wiring/edit.ts';
import type { Delay, InputKind, KnobKey, Step } from '../wiring/edit.ts';
import type { CheckResult } from '../compiler/checker.ts';
import { toRange } from '../compiler/places.ts';
import type { FlowShape, Tree } from '../compiler/protocol.ts';
import { flowAt } from '../compiler/protocol.ts';
import type { First } from '../window/sight.ts';
import type { FlowWindow } from '../window/flow-window.ts';
import { arrange } from '../wiring/arrange.ts';
import type { Box, Face, Places } from '../wiring/diagram.ts';
import { BOX, diagramOf, follow, idsOf } from '../wiring/diagram.ts';
import { attributeOf, partId, withKnobs } from '../wiring/knobs.ts';
import type { Port } from './box-face.ts';
import { boxFace } from './box-face.ts';
import type { CodePane } from './code-pane.ts';
import type { Inside } from './diagram-view.ts';
import { DiagramView } from './diagram-view.ts';
import type { KnobHands } from './flow-knob.ts';
import { GAP, spotIn } from './free-place.ts';
import { isIn } from '../wiring/family.ts';
import { h, put, set } from './dom.ts';

/** What the face needs of the page. */
export interface Site {
  readonly check: CheckResult;
  text(file: string): string | undefined;
  recheck(): Promise<void>;
  /** Checks and plays at once: what a hand does in the diagram is whole when it is done. */
  hear(): Promise<void>;
  say(trouble?: string): void;
  /** One more editor of a file. */
  /** `whose`: the values of its lines are those in this box. */
  pane(file: string, whose: First): CodePane;
  /** Takes back the last change of the file, or makes it again. False: there is none. */
  undo(again: boolean): boolean;
  /** Where the boxes were at the last save, or since. */
  boxes(): Places;
  /** Another place of a box. */
  keep(): void;
  openFlow(flow: string): void;
  /** By flow: those that it calls. */
  readonly children: Map<string, string[]>;
  hue(flow: string): number | undefined;
  /** The other files go along with this one, also when its change is taken back or made again. */
  along(file: string, text: string, others: Tree): void;
  /** Another box is chosen, or none. */
  picked(): void;
  knobs: KnobHands;
}

/** Smaller than this nothing can be read. */
const SMALLEST = 0.35;
const ROOM = 240;

export class WiringFace {
  readonly element: HTMLElement;
  readonly view: DiagramView;
  #flow: string;
  #model: FlowWindow;
  /** Of the window: its undo takes back what is done here too. */
  #code: CodePane;
  #site: Site;
  /** Drawn since the face was first seen. */
  #begun = false;
  #note = h('span', { class: 'note' });
  /** What can be done with what is chosen. */
  #actions = h('span', { class: 'actions' });
  /** The flows that a new box can call. */
  #choice = h('select', { 'aria-label': '箱を足す', title: '箱を足す', onchange: () => {
    const what = this.#choice.value;
    this.#choice.value = '';
    const flow = this.#site.check.shapes.find((s) => `${s.path}~` === what);
    void this.#step({ do: 'add', what: flow ?? what as Delay | 'expr' });
  } });
  /** The inputs that the flow itself can get. */
  #input = h('select', { 'aria-label': '入力を足す', title: 'この flow の入力を足す', onchange: () => {
    const kind = this.#input.value as InputKind;
    this.#input.value = '';
    void this.#step({ do: 'input', kind });
  } }, ...[['', '＋ 入力'], ['knob', 'つまみ'], ['switch', 'オン・オフ'], ['sound', '音'], ['keys', '鍵盤（MIDI）'], ['trigger', '合図（値の無いイベント）']]
    .map(([value, label]) => h('option', { value }, label)));
  /** Of the knob that is chosen: what its `@param` says. */
  #fields: { input: string; all: Map<KnobKey, HTMLInputElement> } | undefined;
  #whole = h('button', { title: '図の全体が見える大きさにする（⌘ か Ctrl とホイール、またはピンチで変えられる）', onclick: () => {
    // Pressed again: as large as it is.
    this.#fits = !this.#fits;
    if (this.#fits) this.#fit();
    else this.#zoom(1);
  } });
  /** As large as shows all of it, also when the window has another size. */
  #fits = true;
  #room = h('div', { class: 'room' });
  #scroll = h('div', { class: 'wiring' }, this.#room);
  /** Free room at the right and below, only while a hand moves something. */
  #spare = 0;
  #watch = globalThis.ResizeObserver && new ResizeObserver(() => {
    // Scroll bars that come and go change the inside only, and are no reason to draw it smaller.
    const { offsetWidth, offsetHeight } = this.#scroll;
    if (!this.#fits || this.#fitted === `${offsetWidth} ${offsetHeight}`) return;
    this.#fitted = `${offsetWidth} ${offsetHeight}`;
    this.#fit();
  });
  #fitted = '';
  /** Places that wait for the boxes. */
  #kept: Places | undefined;
  /** Where each box was last: one that comes back by an undo stands there again. */
  #seen: Places = {};
  #panes = new Map<Inside, CodePane>();
  #deaf: () => void;

  constructor(flow: string, model: FlowWindow, code: CodePane, site: Site) {
    this.#flow = flow;
    this.#model = model;
    this.#code = code;
    this.#site = site;
    this.view = new DiagramView({
      hue: (box) => (box.flow === undefined ? undefined : site.hue(box.flow)),
      opens: (box) => site.check.shapes.some((s) => s.path === box.flow),
      inside: (box, face, show) => this.#inside(box, face, show),
      step: (step) => void this.#step(step),
      chosen: () => this.#drawActions(),
      moved: () => site.keep(),
      grown: (room) => { this.#spare = room ? ROOM : 0; this.#measure(); },
    });
    this.#room.append(this.view.element);
    this.element = h('div', { class: 'wiring-face' },
      h('div', { class: 'tools' }, this.#choice, this.#input, h('button', { title: '箱を、つながりの順に並べ直す', onclick: () => { this.draw({}); site.keep(); } }, '並べ直す'), this.#whole, this.#actions, this.#note),
      this.#scroll);
    this.#scroll.addEventListener('wheel', (e) => {
      // A pinch on a trackpad comes as a wheel with Ctrl.
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      this.#fits = false;
      this.#zoom(this.view.scale * Math.exp(-e.deltaY / 200), e);
    }, { passive: false });
    this.#watch?.observe(this.#scroll);
    this.#deaf = model.listen(() => { for (const inside of this.view.insides) inside.update(); });
    this.#zoom(1);
  }

  /** The places of the boxes, once there are some. */
  get places(): Places | undefined {
    return this.#begun && this.#kept === undefined ? this.view.places : undefined;
  }

  /** The flow that the chosen box calls. */
  get picked(): string | undefined {
    const { chosen } = this.view;
    return chosen && 'box' in chosen ? this.view.diagram.boxes.find((b) => b.id === chosen.box)?.flow : undefined;
  }

  get panes(): CodePane[] {
    return [...this.#panes.values()];
  }

  /** The face is seen. */
  begin(): void {
    if (this.#begun) return;
    this.#begun = true;
    this.draw(this.#site.boxes());
    if (this.#fits) this.#fit();
  }

  /** From the code that was checked last. While it cannot be read, what was drawn stays. */
  draw(given?: Places): void {
    if (!this.#begun) return;
    const { shapes, files, diagnostics } = this.#site.check;
    const shape = shapes.find((s) => s.path === this.#flow);
    this.view.element.classList.toggle('old', !shape?.read);
    put(this.#note, !shape ? 'この flow がありません' : !shape.read ? '構文の誤りがあるので、前の図を出しています' : '');
    if (!shape?.read) {
      // Opened with an error in it: the places wait for the boxes.
      this.#kept = given ?? this.#kept;
      return;
    }
    this.#drawChoice();
    this.#drawFields();
    // Before the knobs are drawn: they show the numbers of the code.
    this.#model.adopt(withKnobs(shape, shapes, files).parts);
    const next = diagramOf(shape, files[shape.file] ?? '');
    Object.assign(this.#seen, this.view.places);
    const count = this.view.diagram.boxes.length;
    const places = arrange(next, given ?? this.#kept ?? { ...this.#seen, ...follow(this.view.diagram, next, this.view.places) });
    const fresh = given !== undefined || this.#kept !== undefined;
    this.#kept = undefined;
    this.view.show(next, fresh ? cornered(places) : places);
    if (this.#fits && count !== next.boxes.length) this.#fit();
    // A name was changed in the code: the file goes along, once it is a whole program again.
    const known = Object.keys(this.#site.boxes());
    const now = Object.keys(this.view.places);
    if (known.length > 0 && diagnostics.length === 0 && (known.length !== now.length || now.some((id) => !known.includes(id)))) this.#site.keep();
  }

  /** What another editor wrote into the file of the places. */
  placed(places: Places): void {
    if (this.#begun && Object.keys(places).length > 0 && !same(places, this.view.places)) this.draw(places);
  }

  /** Closes the boxes that show a file which is gone. */
  shut(gone: (file: string) => boolean): void {
    this.view.shut((inside) => gone(this.#panes.get(inside)!.path));
  }

  /** Closes the box that has this editor in it. */
  shutPane(pane: CodePane): void {
    this.view.shut((inside) => this.#panes.get(inside) === pane);
    this.focus();
  }

  focus(): void {
    this.view.element.focus({ preventScroll: true });
  }

  key(e: KeyboardEvent, command: boolean): boolean {
    const { chosen } = this.view;
    if (command && e.code === 'KeyZ') void this.undo(e.shiftKey);
    else if (command || e.altKey || !chosen) return false;
    else if (e.key === 'Delete' || e.key === 'Backspace') this.#removeChosen();
    else if (e.key === 'Escape') this.view.choose(undefined);
    else if (e.key === 'Enter' && 'box' in chosen && !(e.target as Element).closest('button')) this.view.rename(chosen.box);
    else return false;
    return true;
  }

  close(): void {
    this.#deaf();
    this.#watch?.disconnect();
    this.view.close();
  }

  // ---- how large it is seen ----

  #fit(): void {
    const { clientWidth, clientHeight } = this.#scroll;
    const { width, height } = this.view.size;
    // Hidden, or a page without a layout (the tests).
    if (clientWidth === 0 || clientHeight === 0 || width === 0) return;
    this.#zoom(Math.min(1, clientWidth / (width + GAP), clientHeight / (height + GAP)));
  }

  /** `at` stays where it is on the screen. */
  #zoom(scale: number, at?: { clientX: number; clientY: number }): void {
    const before = this.view.scale;
    this.view.scale = Math.min(2, Math.max(SMALLEST, scale));
    put(this.#whole, `${Math.round(100 * this.view.scale)}%`);
    set(this.#whole, { 'aria-label': '図の大きさ', 'aria-pressed': this.#fits ? 'true' : 'false' });
    this.#measure();
    if (!at) return;
    const { left, top } = this.#scroll.getBoundingClientRect();
    const [x, y] = [at.clientX - left, at.clientY - top];
    const by = this.view.scale / before;
    this.#scroll.scrollLeft = (this.#scroll.scrollLeft + x) * by - x;
    this.#scroll.scrollTop = (this.#scroll.scrollTop + y) * by - y;
  }

  #measure(): void {
    const { scale, size } = this.view;
    const end = (n: number) => `${Math.floor((n + this.#spare) * scale)}px`;
    // The last box may touch the end: else a diagram that just fits would bring scroll bars, and they take room.
    Object.assign(this.#room.style, { width: end(size.width), height: end(size.height) });
    Object.assign(this.view.element.style, { transform: `scale(${scale})`, width: `${100 / scale}%`, height: `${100 / scale}%` });
  }

  // ---- the boxes ----

  /** The two faces of an open box: the knobs of this one part, and the code of the flow that it calls. */
  #inside(box: Box, face: () => Face | undefined, show: (face: Face) => void): Inside | undefined {
    const { shapes } = this.#site.check;
    const called = shapes.find((s) => s.path === box.flow);
    if (!called || this.#site.text(called.file) === undefined) return undefined;
    const pane = this.#site.pane(called.file, { model: this.#model, box: () => id() ?? box.id });
    const tab = (which: Face, label: string) => h('button', { role: 'tab', onclick: () => show(which) }, label);
    const tabs = { gui: tab('gui', 'GUI'), code: tab('code', 'コード') };
    const id = () => this.view.idOf(inside);
    const gui = boxFace(this.#model, () => this.portsOf(id() ?? box.id), {
      ...this.#site.knobs,
      write: (port, text) => void this.#step({ do: 'write', to: { box: id()!, port }, text }),
      expose: (port) => void this.#step({ do: 'expose', to: { box: id()!, port }, called: this.#site.check.shapes.find((s) => s.path === box.flow)! }),
    });
    const inside: Inside = {
      element: h('div', { class: 'faces' }, h('div', { role: 'tablist' }, tabs.gui, tabs.code), gui.element, pane.element),
      update: () => {
        gui.update();
        const now = face() ?? (called.inputs.some((i) => i.clock === 'param') ? 'gui' : 'code');
        for (const which of ['gui', 'code'] as const) set(tabs[which], { 'aria-selected': now === which ? 'true' : 'false' });
        set(gui.element, { hidden: now !== 'gui' });
        set(pane.element, { hidden: now !== 'code' });
      },
      close: () => {
        pane.close();
        this.#panes.delete(inside);
      },
    };
    this.#panes.set(inside, pane);
    pane.revealFlow(called.name);
    return inside;
  }

  /** The knobs that the flow of a box has, and what the code gives to each. */
  portsOf(id: string): Port[] {
    const { shapes, files } = this.#site.check;
    const shape = shapes.find((s) => s.path === this.#flow);
    const value = id === '_out' ? shape?.output : shape?.lets[idsOf(shape).indexOf(id)]?.value;
    if (!shape || value?.kind !== 'flow') return [];
    const source = files[shape.file] ?? '';
    return value.args.flatMap(({ port, span: [line, col, end_line, end_col], reads }, index) => {
      if (port?.clock !== 'param') return [];
      const { from, to } = toRange(source, { line, col, end_line, end_col });
      const [read] = reads;
      const part = partId(id, port.name);
      return [{
        index, name: port.name, text: source.slice(from, to), ...(this.#model.part(part) && { part }),
        ...(read?.whole && !read.fields && shape.inputs.some((i) => i.name === read.name) && { input: read.name }),
      }];
    });
  }

  // ---- what a hand does ----

  /** Another number for the input of a box. */
  write(box: string, port: number, text: string): void {
    void this.#step({ do: 'write', to: { box, port }, text });
  }

  /** Writes what a hand did into the code. */
  async #step(step: Step): Promise<void> {
    const { file } = flowAt(this.#flow);
    const whole = () => this.#site.text(file) === this.#site.check.files[file];
    // The places of the compiler are of the text that it checked.
    if (!whole()) await this.#site.recheck();
    const shape = this.#site.check.shapes.find((s) => s.path === this.#flow);
    if (!shape || !whole()) return;
    let done: ReturnType<typeof edit>;
    try {
      done = edit(shape, this.#site.check.files, step, this.#site.check.shapes);
    } catch (e) {
      if (!(e instanceof Trouble)) throw e;
      this.#site.say(e.message);
      this.#drawFields();
      return;
    }
    this.#site.say(done.open && `${done.open.join('、')} がこの flow を呼んでいます。新しいイベントの入力に何を渡すかを、そちらのコードで書いてください`);
    const { box } = done;
    if (done.others) this.#site.along(file, done.text, done.others);
    if ((step.do === 'add' || step.do === 'input') && box !== undefined) {
      const rows = step.do === 'input' ? 0 : typeof step.what === 'string' ? 3 : step.what.inputs.length;
      const { scrollLeft: x, scrollTop: y, clientWidth: width, clientHeight: height } = this.#scroll;
      const { scale, taken } = this.view;
      this.#seen[box] = spotIn({ x: x / scale, y: y / scale, width: width / scale, height: height / scale }, taken, { width: BOX.width, height: BOX.head + BOX.row * rows + BOX.foot });
    }
    if (step.do === 'rename' && box !== undefined) this.#seen[box] = this.view.places[step.box]!;
    this.#code.replace(done.text);
    await this.#site.hear();
    if (box !== undefined && this.view.places[box]) this.view.choose({ box });
    this.#site.keep();
    // Enter leaves the name as it is.
    if (step.do === 'input' && box !== undefined && this.view.places[box]) this.view.rename(box);
  }

  async undo(again: boolean): Promise<void> {
    if (!this.#site.undo(again)) return;
    await this.#site.hear();
    this.#site.keep();
  }

  /** The `@param` of an input, when it is one with a range that can be written here. */
  #rangeOf(input: string): Partial<Record<KnobKey, string>> | undefined {
    const { shapes, files } = this.#site.check;
    const shape = shapes.find((s) => s.path === this.#flow);
    const index = shape?.inputs.findIndex((i) => i.name === input) ?? -1;
    const { ty, clock } = shape?.inputs[index] ?? {};
    if (!shape || clock !== 'param' || ty === undefined || ty === 'Bool') return undefined;
    const { min = '', max = '', default: start = '', unit } = attributeOf(shape, index, files) ?? {};
    return { min, max, default: start, unit: unit === undefined ? '' : JSON.parse(unit) as string };
  }

  /** The words of the code into the fields, but not under the hand. */
  #drawFields(): void {
    const range = this.#fields && this.#rangeOf(this.#fields.input);
    if (range) for (const [key, field] of this.#fields!.all) if (document.activeElement !== field) field.value = range[key] ?? '';
  }

  #knobFields(input: string): HTMLElement | false {
    if (!this.#rangeOf(input)) return false;
    const labels: [KnobKey, string][] = [['min', '最小'], ['max', '最大'], ['default', '初め'], ['unit', '単位']];
    const all = new Map(labels.map(([key]) => {
      const field: HTMLInputElement = h('input', { class: key, 'aria-label': key, spellcheck: 'false', autocomplete: 'off', onchange: () => void this.#step({ do: 'knob', input, keys: { [key]: field.value } }) });
      return [key, field];
    }));
    this.#fields = { input, all };
    this.#drawFields();
    return h('span', { class: 'range' }, ...labels.map(([key, label]) => h('label', {}, label, all.get(key))));
  }

  #drawActions(): void {
    this.#fields = undefined;
    const { chosen } = this.view;
    this.#site.picked();
    const button = (label: string, title: string, onclick: () => void) => h('button', { title, onclick }, label);
    if (!chosen) return put(this.#actions);
    if ('wire' in chosen) return put(this.#actions, button('線を外す', 'Delete', () => this.#removeChosen()));
    const box = this.view.diagram.boxes.find((b) => b.id === chosen.box);
    const called = this.#site.check.shapes.find((s) => s.path === box?.flow);
    put(this.#actions,
      box?.kind === 'input' && this.#knobFields(box.id),
      box?.kind !== 'output' && button('名前', '名前を変える（Enter か、名前を二度押す）', () => this.view.rename(chosen.box)),
      button('行を見る', 'コードのその行を見る', () => this.reveal(chosen.box)),
      called && button('別に開く', `${called.name} のウィンドウを開く`, () => this.#site.openFlow(called.path)),
      box?.kind !== 'output' && button('消す', 'Delete', () => this.#removeChosen()));
  }

  #removeChosen(): void {
    const { chosen } = this.view;
    if (!chosen) return;
    if ('box' in chosen) void this.#step({ do: 'remove', box: chosen.box });
    else void this.#step({ do: 'cut', from: { box: chosen.wire.from, port: chosen.wire.outlet }, to: { box: chosen.wire.to, port: chosen.wire.inlet } });
  }

  /** The line of a box, in the code. */
  reveal(id: string): void {
    const shape = this.#site.check.shapes.find((s) => s.path === this.#flow);
    const at = shape?.lets.find((l) => l.names[0] === id)?.span ?? shape?.inputs.find((i) => i.name === id)?.span ?? (id === '_out' ? shape?.output?.span : undefined);
    if (!at) return;
    this.#model.setFace('code');
    const [line, col, end_line, end_col] = at;
    this.#code.reveal({ line, col, end_line, end_col });
  }

  /** What a new box can be. The flows of std are not among them yet. */
  #drawChoice(): void {
    const { shapes, files } = this.#site.check;
    const { file } = flowAt(this.#flow);
    const open = ({ file: of, name }: FlowShape) => of === file || new RegExp(`^pub flow ${name}\\b`, 'm').test(files[of] ?? '');
    // A flow cannot be in itself, so its parents cannot be in it either.
    const flows = shapes.filter((s) => open(s) && !isIn(this.#flow, s.path, this.#site.children));
    const some = (exported: boolean) => flows.filter((s) => s.export === exported).map((s) => [`${s.path}~`, `${s.name}~`]);
    const groups: [string, string[][]][] = [
      ['flow', some(true)], ['部品', some(false)],
      ['そのほか', [['expr', '式'], ['prev', 'prev~（1 サンプル前）'], ['delay', 'delay~（決まった長さ）'], ['vdelay', 'vdelay~（変わる長さ）']]],
    ];
    const now = JSON.stringify(groups);
    if (this.#choice.dataset.words === now) return;
    this.#choice.dataset.words = now;
    const option = ([value, label]: string[]) => h('option', { value }, label);
    put(this.#choice, option(['', '＋ 箱']), ...groups.map(([label, words]) => words.length > 0 && h('optgroup', { label }, ...words.map(option))));
    this.#choice.value = '';
  }
}

/** Places that begin far from the corner come to it: they are of the time when the diagram stood beside the windows. */
function cornered(places: Places): Places {
  const all = Object.values(places);
  const shift = (least: number) => (least > 100 ? least - GAP : 0);
  const [x, y] = [shift(Math.min(...all.map((p) => p.x))), shift(Math.min(...all.map((p) => p.y)))];
  return x || y ? Object.fromEntries(Object.entries(places).map(([id, p]) => [id, { ...p, x: p.x - x, y: p.y - y }])) : places;
}

const same = (a: Places, b: Places): boolean => {
  const ids = Object.keys(a);
  return ids.length === Object.keys(b).length && ids.every((id) => JSON.stringify(a[id]) === JSON.stringify(b[id]));
};
