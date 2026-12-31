// The face of a window that shows its flow as a diagram (KD-21): the boxes and the wires, the tools over them, and
// what a hand does there, written into the code of the same window.
import type { Knob } from '../audio/table.ts';
import { Trouble, edit } from '../wiring/edit.ts';
import type { Delay, InputKind, KnobKey, Step } from '../wiring/edit.ts';
import type { CheckResult } from '../compiler/checker.ts';
import { toRange } from '../compiler/places.ts';
import type { FlowShape, Tree } from '../compiler/protocol.ts';
import { flowAt } from '../compiler/protocol.ts';
import type { First } from '../window/sight.ts';
import type { FlowWindow } from '../window/flow-window.ts';
import { arrange } from '../wiring/arrange.ts';
import type { Box, Diagram, Face, Places } from '../wiring/diagram.ts';
import { BOX, follow, idsOf, sizeOf } from '../wiring/diagram.ts';
import { kindsOf, leavesOf, moduleOf } from '../wiring/kinds.ts';
import { attributeOf, partId, withKnobs } from '../wiring/knobs.ts';
import type { Port } from './box-face.ts';
import { boxFace } from './box-face.ts';
import type { CodePane } from './code-pane.ts';
import type { Inside } from './diagram-view.ts';
import { DiagramView } from './diagram-view.ts';
import type { KnobHands } from './flow-knob.ts';
import type { Grouping } from '../window/grouping.ts';
import { fold, foldedId } from '../wiring/groups.ts';
import type { Folded, Group } from '../wiring/groups.ts';
import { flowNameFor, gather, scatter } from '../wiring/gather.ts';
import { GAP, spotIn } from './free-place.ts';
import { isIn } from '../wiring/family.ts';
import { h, put, set } from './dom.ts';

/** What the face needs of the page. */
export interface Site {
  readonly check: CheckResult;
  readonly grouping: Grouping;
  text(file: string): string | undefined;
  recheck(): Promise<void>;
  /** Why the project would be no program with this text of a file. */
  trial(file: string, text: string): Promise<string | undefined>;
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
  /** With no group folded: what the places are of. */
  #full: Diagram = { boxes: [], wires: [] };
  #ends: Folded['ends'] = new Map();
  /** A button for each group. */
  #groups = h('div', { class: 'groups', role: 'group', 'aria-label': '組', hidden: true });
  /** What can be done with what is chosen. */
  #actions = h('span', { class: 'actions' });
  /** The flows that a new box can call. */
  #choice = h('select', { 'aria-label': '箱を足す', title: '箱を足す', onchange: () => {
    const what = this.#choice.value;
    this.#choice.value = '';
    const flow = this.#site.check.shapes.find((s) => `${s.path}~` === what);
    void this.#step({ do: 'add', what: flow ?? what as Delay | 'expr' | 'playhead' });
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
      group: (box) => (box.kind === 'group' ? this.#groupOf(box.id) : site.grouping.of(box.id))?.hue,
      unfold: (box) => this.#fold(this.#groupOf(box.id)!, false),
      inside: (box, face, show) => this.#inside(box, face, show),
      step: (step) => void this.#step(step),
      chosen: () => this.#drawActions(),
      moved: () => site.keep(),
      grown: (room) => { this.#spare = room ? ROOM : 0; this.#measure(); },
    });
    this.#room.append(this.view.element);
    this.element = h('div', { class: 'wiring-face' },
      h('div', { class: 'tools' }, this.#choice, this.#input, h('button', { title: '箱を、つながりの順に並べ直す', onclick: () => { this.draw({}); site.keep(); } }, '並べ直す'), this.#whole, this.#actions, this.#note),
      this.#groups, this.#scroll);
    this.#scroll.addEventListener('wheel', (e) => {
      // A pinch on a trackpad comes as a wheel with Ctrl.
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      this.#fits = false;
      this.#zoom(this.view.scale * Math.exp(-e.deltaY / 200), e);
    }, { passive: false });
    this.#watch?.observe(this.#scroll);
    const stops = [model.listen(() => { for (const inside of this.view.insides) inside.update(); }), site.grouping.listen(() => { this.draw(); site.keep(); })];
    this.#deaf = () => { for (const stop of stops) stop(); };
    this.#zoom(1);
  }

  /** The places of the boxes, once there are some: also of those in a folded group, and of the groups. */
  get places(): Places | undefined {
    if (!this.#begun || this.#kept !== undefined) return undefined;
    const ids = [...this.#full.boxes.map((b) => b.id), ...this.#site.grouping.groups.map((g) => foldedId(g.name))];
    return { ...Object.fromEntries(ids.flatMap((id) => (this.#seen[id] ? [[id, this.#seen[id]!]] : []))), ...this.view.places };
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
    const { diagram, groups } = this.#site.grouping;
    const { diagram: next, ends } = fold(diagram, groups);
    Object.assign(this.#seen, this.view.places);
    const fresh = given ?? this.#kept;
    if (fresh) Object.assign(this.#seen, fresh);
    else Object.assign(this.#seen, follow(this.#full, diagram, Object.fromEntries(this.#full.boxes.flatMap(({ id }) => (this.#seen[id] ? [[id, this.#seen[id]!]] : [])))));
    const before = new Set(this.view.diagram.boxes.map((b) => b.id));
    const were = new Set(this.#full.boxes.map((b) => b.id));
    [this.#full, this.#ends, this.#kept] = [diagram, ends, undefined];
    const places = arrange(next, fresh ?? this.#roomFor(next, before, were));
    this.view.show(next, fresh ? cornered(places) : places);
    this.#drawGroups();
    if (this.#fits && (before.size !== next.boxes.length || next.boxes.some((b) => !before.has(b.id)))) this.#fit();
    // A name was changed in the code: the file goes along, once it is a whole program again.
    const known = Object.keys(this.#site.boxes());
    const now = Object.keys(this.places!);
    if (known.length > 0 && diagnostics.length === 0 && (known.length !== now.length || now.some((id) => !known.includes(id)))) this.#site.keep();
  }

  /**
   * The places that are known, for the boxes that are shown now. A box that comes out of a folded group, or a group
   * that is folded, stands where it was before, unless something else stands there now. `were`: the boxes of the code
   * of before, shown or not.
   */
  #roomFor(next: Diagram, before: ReadonlySet<string>, were: ReadonlySet<string>): Places {
    const known: Places = {};
    const taken: { x: number; y: number; width: number; height: number }[] = [];
    for (const box of [...next.boxes].sort((a, b) => Number(before.has(b.id)) - Number(before.has(a.id)))) {
      const boxes = box.kind === 'group' ? this.#groupOf(box.id)!.boxes.flatMap((b) => this.#seen[b] ?? []) : [];
      const middle = (side: 'x' | 'y') => Math.round(boxes.reduce((sum, p) => sum + p[side], 0) / boxes.length);
      const place = this.#seen[box.id] ?? (boxes.length > 0 ? { x: middle('x'), y: middle('y') } : undefined);
      if (!place) continue;
      const own = { ...place, ...sizeOf(box, place) };
      const comes = !before.has(box.id) && (box.kind === 'group' || were.has(box.id)) && before.size > 0;
      if (comes && taken.some((t) => own.x < t.x + t.width && t.x < own.x + own.width && own.y < t.y + t.height && t.y < own.y + own.height)) continue;
      known[box.id] = place;
      taken.push(own);
    }
    return known;
  }

  #groupOf(id: string): Group | undefined {
    return this.#site.grouping.groups.find((g) => foldedId(g.name) === id);
  }

  #fold(group: Group, folded: boolean): void {
    this.#site.grouping.change(group.name, { folded });
    const ids = folded ? [foldedId(group.name)] : group.boxes;
    this.view.choose(ids.length === 1 ? { box: ids[0]! } : { boxes: ids });
  }

  /** Each group with its colour: a press folds it, and its name chooses its boxes. */
  #drawGroups(): void {
    const { groups } = this.#site.grouping;
    set(this.#groups, { hidden: groups.length === 0 });
    const some = groups.some((g) => !g.folded);
    put(this.#groups, h('span', { class: 'note' }, '組'), ...groups.map((g) => h('span', { class: 'chip', style: `--group: ${g.hue}` },
      h('button', { class: 'plain', 'aria-expanded': g.folded ? 'false' : 'true', 'aria-label': `${g.name} を${g.folded ? '開く' : '畳む'}`, title: g.folded ? '開く' : '一つの箱に畳む', onclick: () => this.#fold(g, !g.folded) }, g.folded ? '▸' : '▾'),
      h('button', { class: 'plain name', title: '組の箱を選ぶ', onclick: () => this.view.choose(g.folded || g.boxes.length === 1 ? { box: g.folded ? foldedId(g.name) : g.boxes[0]! } : { boxes: g.boxes }) }, g.name))),
    groups.length > 1 && h('button', { onclick: () => {
      for (const g of groups) this.#site.grouping.change(g.name, { folded: some });
    } }, some ? '全て畳む' : '全て開く'),
    this.#site.grouping.made && h('button', { title: '手で変えた組を捨て、つながりから作った初めの組にする', onclick: () => this.#site.grouping.reset() }, '初めの組に戻す'));
  }

  /** What another editor wrote into the file of the places. */
  placed(places: Places): void {
    if (this.#begun && Object.keys(places).length > 0 && !same(places, this.places ?? {})) this.draw(places);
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
    else if (command === false && e.code === 'KeyG' && !('wire' in chosen)) this.#makeGroup();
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
      turned: (port, knob, value) => this.turned(id()!, port, knob, value),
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
        gui.close();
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
    return value.args.flatMap(({ port, span: [line, col, end_line, end_col] }, index) => {
      if (port?.clock !== 'param') return [];
      const { from, to } = toRange(source, { line, col, end_line, end_col });
      const text = source.slice(from, to);
      // `eq[0]` is the way `eq.0`.
      const input = /^([a-z]\w*)(?:\.\w+|\[\d+\])*$/.exec(text)?.[1];
      const part = partId(id, port.name);
      const parts = this.#model.inner.map((k) => k.id).filter((own) => own === part || own.startsWith(`${part}.`));
      const kind = kindsOf(files).of(port.ty ?? '', moduleOf(shape));
      return [{
        index, name: port.name, text, parts, ...(parts.length > 0 && kind && leavesOf(kind, port.name).length > parts.length && { more: true }),
        ...(shape.inputs.some((i) => i.name === input) && { input: text.replace(/\[(\d+)\]/g, '.$1') }),
      }];
    });
  }

  // ---- what a hand does ----

  /** The hand is off a knob that the code has a value for. */
  turned(box: string, port: number, knob: Knob, value: number): void {
    void this.#step({ do: 'turn', to: { box, port }, knob, value });
  }

  /** What a hand did at a folded group is meant for the boxes in it. The name of the group is no word of the code. */
  #within(step: Step): Step | undefined {
    const end = <E extends { box: string; port: number }>(e: E, side: 'ins' | 'outs') => {
      const list = this.#ends.get(e.box);
      return list ? list[side][e.port] : e;
    };
    if (step.do === 'connect' || step.do === 'cut') {
      const [from, to] = [end(step.from, 'outs'), end(step.to, 'ins')];
      return from && to && { ...step, from, to };
    }
    if (step.do === 'write' || step.do === 'turn' || step.do === 'expose') {
      const to = end(step.to, 'ins');
      return to && { ...step, to };
    }
    const group = 'box' in step ? this.#groupOf(step.box) : undefined;
    if (!group || !('box' in step) || !this.#ends.has(step.box)) return step;
    if (step.do === 'rename') this.#renameGroup(group, step.name);
    return undefined;
  }

  #renameGroup(group: Group, to: string): void {
    const { grouping } = this.#site;
    const [from, name] = [foldedId(group.name), grouping.nameFor(group.name, to)];
    const place = this.view.places[from] ?? this.#seen[from];
    if (place) this.#seen[foldedId(name)] = place;
    const { chosen } = this.view;
    grouping.rename(group.name, name);
    this.view.choose(group.folded ? { box: foldedId(name) } : chosen);
  }

  /** The chosen boxes, also those in a folded group. */
  #meant(): string[] {
    const { chosen } = this.view;
    const ids = !chosen || 'wire' in chosen ? [] : 'box' in chosen ? [chosen.box] : [...chosen.boxes];
    return ids.flatMap((id) => (this.#ends.has(id) ? this.#groupOf(id)!.boxes : id === '_out' ? [] : [id]));
  }

  #makeGroup(): void {
    const boxes = this.#meant();
    if (boxes.length === 0) return;
    this.#site.grouping.make(boxes);
    this.view.choose({ boxes });
  }

  /** Writes what a hand did into the code. */
  async #step(given: Step): Promise<void> {
    const step = this.#within(given);
    if (!step) return;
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
    if (!shape || clock !== 'param' || !/^[FIU]\d+$/.test(ty ?? '')) return undefined;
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
    const boxes = this.#meant();
    const { groups } = this.#site.grouping;
    const own = groups.find((g) => g.boxes.length === boxes.length && g.boxes.every((b) => boxes.includes(b)));
    if ('boxes' in chosen || this.#ends.has(chosen.box)) {
      return put(this.#actions, ...(own ? this.#groupActions(own) : [h('span', { class: 'note' }, `${boxes.length} 個の箱`), this.#groupChoice(boxes), this.#gatherButton(boxes)]));
    }
    const box = this.view.diagram.boxes.find((b) => b.id === chosen.box);
    const called = this.#site.check.shapes.find((s) => s.path === box?.flow);
    put(this.#actions,
      box?.kind === 'input' && this.#knobFields(box.id),
      box?.kind !== 'output' && button('名前', '名前を変える（Enter か、名前を二度押す）', () => this.view.rename(chosen.box)),
      button('行を見る', 'コードのその行を見る', () => this.reveal(chosen.box)),
      called && button('別に開く', `${called.name} のウィンドウを開く`, () => this.#site.openFlow(called.path)),
      box?.kind !== 'output' && button('消す', 'Delete', () => this.#removeChosen()),
      box?.kind !== 'output' && this.#groupChoice(boxes),
      called && box?.kind === 'flow' && button('元にばらす', `${called.name} の中の箱を、ここに並べる。音は変わらない`, () => void this.#scatter(chosen.box)));
  }

  /** Into which group the boxes go. */
  #groupChoice(boxes: readonly string[]): HTMLElement {
    const { grouping } = this.#site;
    const now = grouping.of(boxes[0]!);
    const same = boxes.every((b) => grouping.of(b) === now) ? now?.name ?? '-' : '';
    const [none, made] = ['-', '+'];
    const choice: HTMLSelectElement = h('select', { 'aria-label': '組', title: '箱を束ねる。コードも音も変わらない（G で新しい組）', onchange: () => {
      const to = choice.value;
      if (to === made) return this.#makeGroup();
      grouping.move(boxes, to === none ? undefined : to.slice(1));
      this.#drawActions();
    } }, h('option', { value: '', disabled: true }, '組を選ぶ'), h('option', { value: none }, '組に入れない'), ...grouping.groups.map((g) => h('option', { value: `:${g.name}` }, g.name)), h('option', { value: made }, '＋ 新しい組'));
    choice.value = same === '' || same === none ? same : `:${same}`;
    return h('label', { class: 'of-group' }, '組', choice);
  }

  // ---- one flow of some boxes, and back (KT-43) ----

  /** Asks for the name first. The column of the mixer stays outside unless it is told otherwise: its fader stays where it is. */
  #gatherButton(boxes: readonly string[], group = ''): HTMLElement {
    return h('button', { title: '箱を新しい flow に移し、ここにはその呼び出しを一つ残す。音は変わらない', onclick: () => {
      const { shapes, files } = this.#site.check;
      const shape = shapes.find((s) => s.path === this.#flow);
      if (!shape) return;
      const columns = this.#site.grouping.columns.filter((c) => boxes.includes(c));
      const some = this.#full.boxes.some((b) => boxes.includes(b.id) && !columns.includes(b.id) && b.kind !== 'input');
      const outside = h('input', { type: 'checkbox', checked: true });
      const name: HTMLInputElement = h('input', { class: 'group-name', 'aria-label': '新しい flow の名前', value: flowNameFor(group, shape, files), spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', onkeydown: (e: KeyboardEvent) => {
        if (e.isComposing) return;
        if (e.key === 'Enter') make();
        else if (e.key === 'Escape') this.#drawActions();
        else return;
        e.stopPropagation();
        e.preventDefault();
      } });
      const make = () => void this.#gather(columns.length > 0 && some && outside.checked ? boxes.filter((b) => !columns.includes(b)) : boxes, name.value.trim());
      put(this.#actions, h('label', {}, '新しい flow の名前', name),
        columns.length > 0 && some && h('label', { title: 'フェーダーと M が、今の所に残る' }, outside, `${columns.join('、')} は外に残す`),
        h('button', { onclick: make }, 'まとめる'), h('button', { onclick: () => this.#drawActions() }, 'やめる'));
      name.focus();
      name.select();
    } }, '一つの flow にする');
  }

  async #gather(boxes: readonly string[], name: string): Promise<void> {
    const all = boxes.flatMap((b) => this.#placeOf(b) ?? []);
    const done = await this.#rewrite('まとめられません', (shape, files) => gather(shape, files, boxes, name));
    if (!done) return;
    const middle = (side: 'x' | 'y') => Math.round(all.reduce((sum, p) => sum + p[side], 0) / Math.max(1, all.length));
    this.#seen[done.box] = { x: middle('x'), y: middle('y') };
    await done.put();
    if (this.view.places[done.box]) this.view.choose({ box: done.box });
    this.#site.keep();
  }

  async #scatter(box: string): Promise<void> {
    const at = this.#placeOf(box);
    const done = await this.#rewrite('ばらせません', (shape, files) => scatter(shape, files, box, this.#site.check.shapes));
    if (!done) return;
    if (at && !done.boxes.some((b) => this.#seen[b])) done.boxes.forEach((b, i) => { this.#seen[b] = { x: at.x + 24 * i, y: at.y + 60 * i }; });
    await done.put();
    const there = done.boxes.filter((b) => this.view.places[b]);
    if (there.length > 0) this.view.choose({ boxes: there });
    this.#site.keep();
  }

  #placeOf = (box: string) => this.view.places[box] ?? this.#seen[box];

  /** Another text of the file, once the compiler has said that it is a program: what it refuses is not written. */
  async #rewrite<T extends { text: string }>(what: string, make: (shape: FlowShape, files: Tree) => T): Promise<T & { put(): Promise<void> } | undefined> {
    const { file } = flowAt(this.#flow);
    const whole = () => this.#site.text(file) === this.#site.check.files[file];
    if (!whole()) await this.#site.recheck();
    const shape = this.#site.check.shapes.find((s) => s.path === this.#flow);
    if (!shape || !whole()) return undefined;
    try {
      const done = make(shape, this.#site.check.files);
      const why = await this.#site.trial(file, done.text);
      if (why !== undefined) throw new Trouble(why);
      if (!whole()) return undefined;
      this.#site.say();
      return { ...done, put: async () => {
        this.#code.replace(done.text);
        await this.#site.hear();
      } };
    } catch (e) {
      if (!(e instanceof Trouble)) throw e;
      this.#site.say(`${what}。${e.message}`);
      return undefined;
    }
  }

  #groupActions(group: Group): (HTMLElement | string)[] {
    const { grouping } = this.#site;
    const name: HTMLInputElement = h('input', { class: 'group-name', 'aria-label': '組の名前', value: group.name, spellcheck: 'false', autocomplete: 'off', onchange: () => this.#renameGroup(group, name.value) });
    const hue: HTMLInputElement = h('input', { type: 'range', min: 0, max: 359, value: group.hue, 'aria-label': '組の色', onchange: () => grouping.change(group.name, { hue: hue.valueAsNumber }) });
    return [
      h('label', {}, '名前', name), h('label', {}, '色', hue),
      h('button', { onclick: () => this.#fold(group, !group.folded) }, group.folded ? '開く' : '畳む'),
      this.#gatherButton(group.boxes, group.name),
      h('button', { title: '箱は残り、どの組にも入らなくなる', onclick: () => { grouping.dissolve(group.name); this.#drawActions(); } }, '組を解く'),
    ];
  }

  #removeChosen(): void {
    const { chosen } = this.view;
    if (!chosen) return;
    if ('box' in chosen) void this.#step({ do: 'remove', box: chosen.box });
    else if ('wire' in chosen) void this.#step({ do: 'cut', from: { box: chosen.wire.from, port: chosen.wire.outlet }, to: { box: chosen.wire.to, port: chosen.wire.inlet } });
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

  /** What a new box can be. Of the flows of std there is only the one that nothing else can stand for. */
  #drawChoice(): void {
    const { shapes, files } = this.#site.check;
    const { file } = flowAt(this.#flow);
    const open = ({ file: of, name }: FlowShape) => of === file || new RegExp(`^pub flow ${name}\\b`, 'm').test(files[of] ?? '');
    // A flow cannot be in itself, so its parents cannot be in it either.
    const flows = shapes.filter((s) => open(s) && !isIn(this.#flow, s.path, this.#site.children));
    const some = (exported: boolean) => flows.filter((s) => s.export === exported).map((s) => [`${s.path}~`, `${s.name}~`]);
    const groups: [string, string[][]][] = [
      ['flow', some(true)], ['部品', some(false)],
      ['そのほか', [['expr', '式'], ['playhead', 'playhead~（曲の位置）'], ['prev', 'prev~（1 サンプル前）'], ['delay', 'delay~（決まった長さ）'], ['vdelay', 'vdelay~（変わる長さ）']]],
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
