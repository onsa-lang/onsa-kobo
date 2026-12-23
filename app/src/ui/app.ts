// The page: the list of flows and files, the windows on the surface, and the errors.
import type { CompilerClient } from '../compiler/client.ts';
import type { CheckResult } from '../compiler/checker.ts';
import { Checker, DEFAULT_WAIT } from '../compiler/checker.ts';
import { Completer } from '../compiler/complete.ts';
import type { Diagnostic, Fix, FlowName, Tree } from '../compiler/protocol.ts';
import { toRange } from '../compiler/places.ts';
import type { Form } from '../compiler/export.ts';
import { exportQuery, formsOf } from '../compiler/export.ts';
import { flowAt } from '../compiler/protocol.ts';
import type { Folder, Host } from '../host/host.ts';
import { KNOBS, LAYOUT, MANIFEST, isOwnFile } from '../host/paths.ts';
import { applyFix } from '../project/fixes.ts';
import type { Mended } from '../project/fixes.ts';
import type { Placed, Target } from '../project/layout.ts';
import { LayoutFile, keyOf } from '../project/layout.ts';
import { KnobFile } from '../project/knob-file.ts';
import type { KnobHands } from './flow-knob.ts';
import { MemoryFolder } from '../project/memory.ts';
import { Project } from '../project/project.ts';
import type { Knob } from '../audio/table.ts';
import type { Source } from '../window/flow-window.ts';
import { FlowWindow } from '../window/flow-window.ts';
import { arrange } from '../wiring/arrange.ts';
import { BOX, diagramOf, follow, idsOf, sizeOf } from '../wiring/diagram.ts';
import type { Box, Face, Places } from '../wiring/diagram.ts';
import { partId, withDefault, withKnobs } from '../wiring/knobs.ts';
import type { Delay, Step } from '../wiring/edit.ts';
import { Trouble, edit } from '../wiring/edit.ts';
import { CodePane, format } from './code-pane.ts';
import type { Inside } from './diagram-view.ts';
import { DiagramView } from './diagram-view.ts';
import type { Port } from './box-face.ts';
import { boxFace } from './box-face.ts';
import type { MakeEditor } from './editor.ts';
import { h, put, set } from './dom.ts';
import { Surface } from './surface.ts';
import type { WindowView } from './window-view.ts';
import { codeShown, fileView, flowView } from './window-view.ts';

const WAIT_KEY = 'onsa-kobo.wait';
const VOLUME_KEY = 'onsa-kobo.volume';
const VIM_KEY = 'onsa-kobo.vim';
/** Milliseconds from the last change to the change of the sound. Longer than the wait for the errors, so that a half-written flow is not heard (KD-17). */
const SOUND_WAIT = 2000;

/** What the page reads from the server beside the compiler. */
export interface Shelf {
  examples(): Promise<Record<string, Tree>>;
  /** The sources of std, for the names in them. */
  std(): Promise<Tree>;
}

interface Drawing {
  flow: string;
  view: DiagramView;
  note: HTMLElement;
  /** What can be done with what is chosen. */
  actions: HTMLElement;
  /** The flows that a new box can call. */
  choice: HTMLSelectElement;
  /** Places that wait for the boxes. */
  kept?: Places | undefined;
  /** Where each box was last: one that comes back by an undo stands there again. */
  seen: Places;
  /** Holds the history of the file while no window shows it. */
  pane?: CodePane;
  /** Stops listening to the sound. */
  deaf(): void;
}

export class App {
  #host: Host;
  #compiler: Pick<CompilerClient, 'request'>;
  #makeEditor: MakeEditor;
  #shelf: Shelf;
  #completer = new Completer(() => this.#project?.tree() ?? {});
  #vim = kept(VIM_KEY) === 1;

  #project: Project | undefined;
  #checker: Checker;
  #check: CheckResult = { diagnostics: [], flows: [], shapes: [], failure: undefined, files: {}, took: 0 };
  /** By flow: the values of the knobs stay when a window is closed and opened again. */
  #models = new Map<string, FlowWindow>();
  /** By `keyOf`. */
  #views = new Map<string, WindowView>();
  #layout: LayoutFile | undefined;
  #knobs: KnobFile | undefined;
  /** The diagram on the surface, and the boxes that are open in it. */
  #diagram: Drawing | undefined;
  #boxPanes = new Map<object, CodePane>();
  /** Where the closed windows were, for as long as the project is open. */
  #left = new Map<string, Placed>();
  #changed = 0;
  #swap: ReturnType<typeof setTimeout> | undefined;
  /** Counts the texts and their checks: what was begun for an older one is not gone on with. */
  #round = 0;
  /** The last fix that changed several files, while they are as it left them. */
  #mended: Mended | undefined;

  #title = h('span', { class: 'project' });
  #save = h('button', { onclick: () => void this.save(), title: '⌘S / Ctrl+S' }, '保存');
  #reopen = h('span', {});
  #notice = h('div', { class: 'notice', role: 'status' });
  #sidebar = h('nav', { class: 'sidebar' });
  #surface = new Surface({ moved: () => this.#keepPlaces(), raised: () => this.#frontChanged() });
  #front: string | undefined;
  #silence = h('button', { onclick: () => { for (const model of this.#shownModels()) model.stop(); } }, '■ 全て止める');
  #errors = h('section', { class: 'errors', 'aria-label': '誤り' });

  constructor(root: HTMLElement, host: Host, compiler: Pick<CompilerClient, 'request'>, makeEditor: MakeEditor, shelf: Shelf) {
    this.#host = host;
    this.#compiler = compiler;
    this.#makeEditor = makeEditor;
    this.#shelf = shelf;
    // Without it the words of std are missing, and nothing else.
    void shelf.std().then((std) => { this.#completer.std = std; }, console.error);
    this.#checker = new Checker(compiler, () => this.#project?.tree() ?? {}, (result) => this.#checked(result));
    this.#checker.wait = storedWait();

    const version = h('span', { class: 'version' }, 'コンパイラを読み込んでいます');
    void compiler.request({ cmd: 'version' }).then((answer) => {
      put(version, answer.text?.split('\n')[0] ?? answer.error ?? 'コンパイラがありません');
      version.classList.toggle('bad', answer.exit !== 0);
    });
    put(root,
      h('header', {}, h('h1', {}, 'Onsa Kobo'),
        h('button', { onclick: () => void this.#pick() }, 'フォルダを開く'), this.#reopen,
        h('button', { onclick: () => void this.#openExample() }, '見本を開く'),
        this.#title, this.#save, this.#silence, volumeView(host), this.#vimView(), version),
      this.#notice, h('div', { class: 'middle' }, this.#sidebar, this.#surface.element), this.#errors);
    this.#drawAll();
    void this.#offerLast();
  }

  // ---- the project ----

  async #pick(): Promise<void> {
    await this.#attempt('フォルダを開けません', async () => {
      const folder = await this.#host.files.pick();
      if (folder) await this.open(folder);
    });
  }

  async #offerLast(): Promise<void> {
    const last = await this.#host.files.last();
    if (!last || this.#project) return;
    put(this.#reopen, h('button', {
      onclick: () => void this.#attempt('フォルダを開けません', async () => {
        const folder = await last.open();
        if (folder) await this.open(folder);
      }),
    }, `「${last.name}」を開く`));
  }

  async #openExample(): Promise<void> {
    await this.#attempt('見本を開けません', async () => {
      const [first] = Object.entries(await this.#shelf.examples());
      if (first) await this.open(new MemoryFolder(`見本（${first[0]}）`, first[1], true));
    });
  }

  async open(folder: Folder): Promise<void> {
    if (this.unsaved && !confirm('保存していない変更があります。捨てて、別のフォルダを開きますか？')) return;
    const project = await Project.open(folder);
    this.#round++;
    for (const key of [...this.#views.keys()]) this.#close(key);
    this.#hideDiagram();
    this.#models.clear();
    this.#left.clear();
    this.#project = project;
    this.#layout = new LayoutFile(project, () => { if (this.#project === project) this.#arrange(); });
    this.#knobs = new KnobFile(project, () => {
      if (this.#project !== project) return;
      for (const [flow, model] of this.#models) model.recall(this.#knobs!.of(flow));
      this.#say();
    });
    const sources = () => Object.keys(project.tree()).join('\n');
    let had = sources();
    project.listen((e) => {
      if (this.#project !== project) return;
      if (e.type === 'files') this.#filesChanged();
      else if (this.#mended) this.#say();
      // Nothing to the compiler: the places of the windows, the knobs, and which files are unsaved.
      if (e.type === 'text' ? isOwnFile(e.path) : had === (had = sources())) return;
      this.#round++;
      this.#changed = performance.now();
      clearTimeout(this.#swap);
      this.#checker.changed();
    });
    put(this.#reopen);
    this.#say();
    this.#checker.reset();
    await this.#checker.now();
    if (this.#project !== project) return;
    this.#arrange();
    if (this.#views.size > 0 || this.#diagram) return;
    // Straight to something that sounds.
    const flow = this.#check.flows.find((f) => f.exported) ?? this.#check.flows[0];
    const file = this.#check.diagnostics[0]?.span.file ?? project.paths.find((p) => !isOwnFile(p));
    if (flow) this.#open({ flow: flow.path });
    else if (file !== undefined) this.#open({ file });
    void this.#rebuild(false);
  }

  get unsaved(): boolean {
    const project = this.#project;
    // Where the windows are is not worth a question.
    return !!project && project.paths.some((p) => p !== LAYOUT && project.unsaved(p));
  }

  /** The text of a file as it is on the screen. */
  source(path: string): string | undefined {
    return this.#project?.file(path)?.text;
  }

  /** Milliseconds of the last check, and of the wait before a check. */
  get checkTimes(): { took: number; wait: number } {
    return { took: this.#check.took, wait: this.#checker.wait };
  }

  async save(): Promise<void> {
    const project = this.#project;
    if (!project) return;
    await this.#attempt('保存できません', async () => { await project.save(); });
    // A save says that this is the text to hear.
    this.#changed = -Infinity;
    await this.#checker.now();
  }

  /** The page has the eyes again: another editor may have written. */
  async refresh(): Promise<void> {
    const project = this.#project;
    if (project) await this.#attempt('フォルダを読めません', () => project.refresh());
  }

  async #newFile(): Promise<void> {
    const path = askPath('新しいファイルの名前', '');
    if (path) await this.#attempt('ファイルを作れません', async () => {
      await this.#project!.create(path);
      this.openFile(path);
    });
  }

  async #renameFile(path: string): Promise<void> {
    const to = askPath(`${path} の新しい名前`, path);
    if (to && to !== path) await this.#attempt('名前を変えられません', async () => {
      const windows = this.#windows().filter((w) => fileOf(w) === path);
      await this.#project!.rename(path, to);
      // The same windows in the same places. The path of a flow has the name of its file in it.
      for (const w of windows) {
        const flow = w.flow === undefined ? undefined : this.#models.get(w.flow);
        const { flow: _, file: __, ...rest } = w;
        const target: Target = w.flow === undefined ? { file: to } : { flow: moved(w.flow, to) };
        if (flow && target.flow !== undefined) {
          this.#models.delete(flow.flow);
          flow.flow = target.flow;
          this.#models.set(flow.flow, flow);
        }
        // Closed, and not only lost.
        this.#left.set(keyOf(w), w);
        this.#open(target, { ...target, ...rest });
      }
      this.#knobs!.move((flow) => (flowAt(flow).file === path ? moved(flow, to) : flow));
      for (const flow of this.#layout!.drawn) if (flowAt(flow).file === path) this.#layout!.moveBoxes(flow, moved(flow, to));
      // The path of its diagram too.
      const drawn = this.#diagram?.flow;
      if (drawn !== undefined && flowAt(drawn).file === path) {
        const boxes = this.#diagram!.view.places;
        this.#hideDiagram();
        this.#showDiagram(moved(drawn, to), boxes);
      }
      if (windows.length === 0 && drawn === this.#diagram?.flow) return this.openFile(to);
      void this.#rebuild(false);
      this.#keepPlaces();
    });
  }

  async #removeFile(path: string): Promise<void> {
    if (!confirm(`${path} を消しますか？ ゴミ箱には入らず、元に戻せません。`)) return;
    await this.#attempt('ファイルを消せません', () => this.#project!.remove(path));
  }

  /** The files on the screen may be gone. */
  #filesChanged(): void {
    this.#diagram?.view.shut((inside) => !this.#project?.file(this.#boxPanes.get(inside)!.path));
    for (const [key, view] of [...this.#views]) if (!this.#project?.file(view.code.path)) this.#close(key);
    this.#drawFrame();
  }

  // ---- the windows ----

  /** The windows as they are to be kept, from the back to the front, after those that cannot be shown now. */
  #windows(): Placed[] {
    const clean = this.#check.flows.length > 0 && this.#check.diagnostics.length === 0;
    const lost = (this.#layout?.windows ?? []).filter((w) => !this.#views.has(keyOf(w)) && !this.#left.has(keyOf(w)));
    const known = new Map(this.#layout?.windows.map((w) => [keyOf(w), w]));
    return [
      // A window without its flow or file is kept until it is sure that there is none.
      ...lost.filter((w) => !clean || (w.flow === undefined ? this.#project?.file(w.file) : this.#check.flows.some((f) => f.path === w.flow))),
      ...this.#surface.order.reverse().map((key) => {
        const { target, flow } = this.#views.get(key)!;
        return { ...known.get(key), ...target, ...this.#surface.place(key)!, ...(flow && { face: flow.model.face }) } as Placed;
      }),
    ];
  }

  /** Into the file of the layout, which is written with the others at a save. */
  #keepPlaces(): void {
    const drawn = this.#diagram;
    // While the code has errors, a box that is gone may come back.
    const clean = this.#check.diagnostics.length === 0;
    this.#layout?.write({
      windows: this.#windows(),
      ...(drawn && { diagram: drawn.flow }),
      boxes: drawn ? { [drawn.flow]: { ...(clean ? {} : this.#layout.boxes(drawn.flow)), ...drawn.view.places } } : {},
    }, (flow) => this.#hasFlow(flow));
    this.#drawFrame();
  }

  /** What the file of the layout says. Windows that it does not have stay as they are. */
  #arrange(): void {
    for (const w of this.#layout!.windows) {
      const view = this.#views.get(keyOf(w));
      if (view) {
        this.#surface.move(keyOf(w), w);
        if (w.face) view.flow?.model.setFace(w.face);
      } else {
        this.#open(w, w);
      }
    }
    const { diagram } = this.#layout!;
    if (diagram !== undefined && (this.#diagram?.flow !== diagram || !same(this.#layout!.boxes(diagram), this.#diagram.view.places))) {
      this.#hideDiagram();
      this.#showDiagram(diagram, this.#layout!.boxes(diagram));
    }
    void this.#rebuild(false);
    this.#say();
  }

  openFlow(flow: FlowName): void {
    this.#show({ flow: flow.path });
  }

  /** Opens a file by its path: in the window of a flow of that file when there is one. */
  openFile(path: string): void {
    this.#showFile(path);
  }

  #showFile(path: string): WindowView | undefined {
    const key = this.#surface.order.find((k) => this.#views.get(k)!.code.path === path);
    const view = key === undefined ? undefined : this.#views.get(key);
    if (!view) return this.#show({ file: path });
    view.flow?.model.setFace('code');
    this.#surface.show(key!);
    return view;
  }

  #show(target: Target): WindowView | undefined {
    const key = keyOf(target);
    if (!this.#views.has(key)) {
      if (!this.#open(target, this.#left.get(key) ?? this.#layout?.windows.find((w) => keyOf(w) === key))) return undefined;
      void this.#views.get(key)!.flow?.model.rebuild();
      this.#keepPlaces();
    }
    this.#surface.show(key);
    return this.#views.get(key);
  }

  /** An error of the syntax can hide a flow from the compiler, so this looks for the words too. */
  #hasFlow(path: string): boolean {
    const { file, name } = flowAt(path);
    const text = this.#project?.file(file)?.text;
    if (text === undefined) return false;
    return this.#check.flows.some((f) => f.path === path) || [...text.matchAll(/\bflow\s+(\w+)/g)].some((m) => m[1] === name);
  }

  /** Nothing opens when there is no such flow or file. The caller has the flow built. */
  #open(target: Target, placed?: Placed): boolean {
    const flow = target.flow === undefined ? undefined : flowAt(target.flow);
    if (flow ? !this.#hasFlow(flow.path) : !this.#project?.file(target.file!)) return false;
    const key = keyOf(target);
    const around = {
      format: (path: string) => void this.#format(path),
      open: (file: string, line: number) => this.reveal({ file, line, col: 1, end_line: line, end_col: 1 }),
      fill: () => this.#surface.fill(key, !this.#surface.filled(key)),
      close: () => {
        this.#left.set(key, { ...target, ...this.#surface.place(key)! });
        this.#close(key);
        this.#keepPlaces();
      },
      knobs: this.#knobHands,
      changed: () => this.#drawSound(),
      ...(target.flow !== undefined && { diagram: () => this.#toggleDiagram(target.flow), export: this.#exportChoice(() => target.flow) }),
    };
    if (flow) {
      const model = this.#model(flow.path);
      if (placed?.face) model.setFace(placed.face);
      this.#views.set(key, flowView(flow, model, this.#pane(flow.file), around));
    } else {
      this.#views.set(key, fileView(target.file!, this.#pane(target.file!), around));
    }
    this.#left.delete(key);
    const view = this.#views.get(key)!;
    this.#surface.add(key, view.element, placed);
    if (flow && codeShown(view)) view.code.revealFlow(flow.name);
    return true;
  }

  #model(flow: string): FlowWindow {
    let model = this.#models.get(flow);
    if (!model) {
      const made: FlowWindow = new FlowWindow(flow, this.#compiler, this.#host.audio, () => this.#sourceOf(made.flow));
      this.#models.set(flow, model = made);
      made.recall(this.#knobs?.of(flow) ?? {});
    }
    return model;
  }

  /** What a flow is built from: the text that was checked last, for the knobs of its parts are found by the places in it. */
  async #sourceOf(flow: string): Promise<Source> {
    const now = this.#project?.tree() ?? {};
    const old = this.#check.files;
    if (Object.keys(now).length !== Object.keys(old).length || Object.keys(now).some((p) => now[p] !== old[p])) await this.#checker.now();
    return this.#heardOf(flow) ?? { files: this.#project?.tree() ?? {}, parts: [] };
  }

  #heardOf(flow: string): Source | undefined {
    const { shapes, files, diagnostics, failure } = this.#check;
    const shape = shapes.find((s) => s.path === flow);
    return shape && diagnostics.length === 0 && failure === undefined ? withKnobs(shape, shapes, files) : undefined;
  }

  /** The flows that are on the screen, from the front to the back: a window for each, and the diagram, which may be alone. */
  #shownModels(): FlowWindow[] {
    const drawn = this.#diagram && this.#models.get(this.#diagram.flow);
    return [...new Set([...this.#inOrder().flatMap((v) => v.flow?.model ?? []), ...(drawn ? [drawn] : [])])];
  }

  #close(key: string): void {
    const view = this.#views.get(key);
    if (!view) return;
    this.#views.delete(key);
    // What the diagram plays goes on without the window.
    view.close(view.target.flow !== undefined && view.target.flow === this.#diagram?.flow);
    this.#surface.remove(key);
    this.#drawSound();
  }

  // ---- the diagram ----

  #toggleDiagram(flow: string): void {
    const on = this.#diagram?.flow !== flow;
    this.#hideDiagram();
    if (on) {
      this.#showDiagram(flow, this.#layout?.boxes(flow) ?? {});
      this.#diagram?.view.element.querySelector('.box')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
    this.#keepPlaces();
  }

  #hideDiagram(): void {
    const drawing = this.#diagram;
    if (!drawing) return;
    drawing.view.close();
    drawing.pane?.close();
    drawing.deaf();
    if (!this.#views.has(keyOf({ flow: drawing.flow }))) this.#models.get(drawing.flow)?.stop();
    this.#diagram = undefined;
    this.#surface.under = undefined;
  }

  #showDiagram(flow: string, kept: Places): void {
    const view = new DiagramView({
      opens: (box) => this.#check.shapes.some((s) => s.path === box.flow),
      inside: (box, face, show) => this.#inside(box, face, show),
      step: (step) => void this.#step(step),
      chosen: () => this.#drawActions(),
      moved: () => this.#keepPlaces(),
      grown: (room) => this.#surface.grown(room),
    });
    const model = this.#model(flow);
    const play = h('button', { class: 'play', title: 'つながりの全体を鳴らす', onclick: () => { void (model.wanted ? model.stop() : model.play()); } });
    const shown = () => {
      put(play, model.wanted ? '■ 止める' : '▶ 鳴らす');
      play.classList.toggle('on', model.sounding);
      set(play, { title: model.problem ?? 'つながりの全体を鳴らす' });
      this.#drawSound();
      for (const inside of this.#diagram?.view.insides ?? []) inside.update();
    };
    const [note, actions] = [h('span', { class: 'note' }), h('span', { class: 'actions' })];
    const choice = h('select', { 'aria-label': '箱を足す', title: '箱を足す', onchange: () => {
      const what = choice.value;
      choice.value = '';
      const flowOf = this.#check.shapes.find((s) => `${s.path}~` === what);
      void this.#step({ do: 'add', what: flowOf ?? what as Delay | 'expr' });
    } });
    const bar = h('div', { class: 'bar' }, h('strong', { title: flow }, `図: ${flowAt(flow).name}`), play, choice, actions,
      h('button', { title: '箱を、つながりの順に並べ直す', onclick: () => { this.#drawDiagram({}); this.#keepPlaces(); } }, '並べ直す'), this.#exportChoice(() => flow), note,
      h('button', { class: 'plain close', 'aria-label': '図を閉じる', title: '図を閉じる', onclick: () => this.#toggleDiagram(flow) }, '×'));
    this.#diagram = { flow, view, note, actions, choice, seen: {}, deaf: model.listen(shown) };
    shown();
    this.#surface.under = { element: view.element, bar, get taken() { return view.taken; } };
    this.#drawDiagram(kept);
    void model.rebuild();
  }

  /** From the code that was checked last. While it cannot be read, what was drawn stays. */
  #drawDiagram(kept?: Places): void {
    if (!this.#diagram) return;
    const { flow, view, note } = this.#diagram;
    const shape = this.#check.shapes.find((s) => s.path === flow);
    view.element.classList.toggle('old', !shape?.read);
    put(note, !shape ? 'この flow がありません' : !shape.read ? '構文の誤りがあるので、前の図を出しています' : '');
    if (!shape?.read) {
      // Opened with an error in it: the places wait for the boxes.
      this.#diagram.kept = kept ?? this.#diagram.kept;
      return;
    }
    this.#drawChoice();
    // Before the knobs are drawn: they show the numbers of the code.
    this.#model(flow).adopt(withKnobs(shape, this.#check.shapes, this.#check.files).parts);
    const next = diagramOf(shape, this.#check.files[shape.file] ?? '');
    Object.assign(this.#diagram.seen, view.places);
    const places = kept ?? this.#diagram.kept ?? { ...this.#diagram.seen, ...follow(view.diagram, next, view.places) };
    delete this.#diagram.kept;
    if (Object.keys(places).length > 0) {
      const known = Object.keys(this.#layout?.boxes(flow) ?? {});
      view.show(next, arrange(next, places));
      // A name was changed in the code: the file goes along, once it is a whole program again.
      const now = Object.keys(view.places);
      if (known.length > 0 && this.#check.diagnostics.length === 0 && (known.length !== now.length || now.some((id) => !known.includes(id)))) this.#keepPlaces();
      return;
    }
    // The first time: beside the windows.
    const places0 = arrange(next, {});
    const size = { width: 0, height: 0 };
    for (const box of next.boxes) {
      const [p, s] = [places0[box.id]!, sizeOf(box)];
      Object.assign(size, { width: Math.max(size.width, p.x + s.width), height: Math.max(size.height, p.y + s.height) });
    }
    const { x, y } = this.#surface.beside(size);
    view.show(next, Object.fromEntries(Object.entries(places0).map(([id, p]) => [id, { ...p, x: p.x + x, y: p.y + y }])));
  }

  /** The two faces of an open box: the knobs of this one part, and the code of the flow that it calls. */
  #inside(box: Box, face: () => Face | undefined, show: (face: Face) => void): Inside | undefined {
    const called = this.#check.shapes.find((s) => s.path === box.flow);
    if (!called || !this.#project?.file(called.file)) return undefined;
    const pane = this.#pane(called.file);
    const drawing = this.#diagram!;
    const tab = (which: Face, label: string) => h('button', { role: 'tab', onclick: () => show(which) }, label);
    const tabs = { gui: tab('gui', 'GUI'), code: tab('code', 'コード') };
    const id = () => drawing.view.idOf(inside);
    const gui = boxFace(this.#model(drawing.flow), () => this.#portsOf(drawing.flow, id() ?? box.id), {
      ...this.#knobHands,
      write: (port, text) => void this.#step({ do: 'write', to: { box: id()!, port }, text }),
      expose: (port) => void this.#step({ do: 'expose', to: { box: id()!, port }, called: this.#check.shapes.find((s) => s.path === box.flow)! }),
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
        this.#boxPanes.delete(inside);
      },
    };
    this.#boxPanes.set(inside, pane);
    pane.revealFlow(called.name);
    return inside;
  }

  /** Writes what a hand did in the diagram into the code. */
  async #step(step: Step): Promise<void> {
    const drawing = this.#diagram;
    if (!drawing || !this.#project) return;
    const { file } = flowAt(drawing.flow);
    // The places of the compiler are of the text that it checked.
    if (this.#project.file(file)?.text !== this.#check.files[file]) await this.#checker.now();
    const shape = this.#check.shapes.find((s) => s.path === drawing.flow);
    if (this.#diagram !== drawing || !shape || this.#project.file(file)?.text !== this.#check.files[file]) return;
    let done: ReturnType<typeof edit>;
    try {
      done = edit(shape, this.#check.files, step);
    } catch (e) {
      if (!(e instanceof Trouble)) throw e;
      this.#say(e.message);
      return;
    }
    this.#say();
    if (step.do === 'add' && done.box !== undefined) {
      const rows = typeof step.what === 'string' ? 3 : step.what.inputs.length;
      drawing.seen[done.box] = this.#surface.spot({ width: BOX.width, height: BOX.head + BOX.row * rows + BOX.foot });
    }
    if (step.do === 'rename' && done.box !== undefined) drawing.seen[done.box] = drawing.view.places[step.box]!;
    this.#historyOf(file).replace(done.text);
    await this.#hear();
    if (this.#diagram === drawing && done.box !== undefined && drawing.view.places[done.box]) drawing.view.choose({ box: done.box });
    this.#keepPlaces();
  }

  /** Checks and plays at once: what a hand does in the diagram is whole when it is done. */
  async #hear(): Promise<void> {
    this.#changed = -Infinity;
    await this.#checker.now();
  }

  /** The editor whose undo takes back what is done in the diagram: that of the window, so that there is one history. */
  #historyOf(file: string): CodePane {
    const shown = this.#inOrder().find((v) => v.code.path === file)?.code;
    return shown ?? (this.#diagram!.pane ??= this.#pane(file));
  }

  async #undo(again: boolean): Promise<void> {
    const drawing = this.#diagram!;
    const { file } = flowAt(drawing.flow);
    const panes = [...this.#inOrder().map((v) => v.code).filter((p) => p.path === file), ...(drawing.pane ? [drawing.pane] : [])];
    if (!panes.some((p) => (again ? p.redo() : p.undo()))) return;
    await this.#hear();
    this.#keepPlaces();
  }

  #drawActions(): void {
    const { view, actions, flow } = this.#diagram!;
    const { chosen } = view;
    const button = (label: string, title: string, onclick: () => void) => h('button', { title, onclick }, label);
    if (!chosen) return put(actions);
    if ('wire' in chosen) return put(actions, button('線を外す', 'Delete', () => this.#removeChosen()));
    const box = view.diagram.boxes.find((b) => b.id === chosen.box);
    const own = box?.kind !== 'input' && box?.kind !== 'output';
    put(actions,
      own && button('名前', '名前を変える（Enter か、名前を二度押す）', () => view.rename(chosen.box)),
      button('コード', 'コードのその行を見る', () => this.#revealBox(flow, chosen.box)),
      own && button('消す', 'Delete', () => this.#removeChosen()));
  }

  #removeChosen(): void {
    const { chosen } = this.#diagram!.view;
    if (!chosen) return;
    if ('box' in chosen) void this.#step({ do: 'remove', box: chosen.box });
    else void this.#step({ do: 'cut', from: { box: chosen.wire.from, port: chosen.wire.outlet }, to: { box: chosen.wire.to, port: chosen.wire.inlet } });
  }

  /** What a new box can be. The flows of std are not among them yet. */
  #drawChoice(): void {
    const { choice, flow } = this.#diagram!;
    const { file } = flowAt(flow);
    const flows = this.#check.shapes.filter((s) => s.path !== flow && (s.file === file || this.#isPublic(s)));
    const words = [['', '＋ 箱'], ...flows.map((s) => [`${s.path}~`, `${s.name}~`]), ['expr', '式'], ['prev', 'prev~（1 サンプル前）'], ['delay', 'delay~（決まった長さ）'], ['vdelay', 'vdelay~（変わる長さ）']];
    const now = words.map((w) => w.join()).join();
    if (choice.dataset.words === now) return;
    choice.dataset.words = now;
    put(choice, ...words.map(([value, label]) => h('option', { value }, label)));
    choice.value = '';
  }

  #isPublic({ file, name }: { file: string; name: string }): boolean {
    return new RegExp(`^pub flow ${name}\\b`, 'm').test(this.#check.files[file] ?? '');
  }

  /** The knobs that the flow of a box has, and what the code gives to each. */
  #portsOf(flow: string, id: string): Port[] {
    const shape = this.#check.shapes.find((s) => s.path === flow);
    const value = id === '_out' ? shape?.output : shape?.lets[idsOf(shape).indexOf(id)]?.value;
    if (!shape || value?.kind !== 'flow') return [];
    const source = this.#check.files[shape.file] ?? '';
    return value.args.flatMap(({ port, span: [line, col, end_line, end_col], reads }, index) => {
      if (port?.clock !== 'param') return [];
      const { from, to } = toRange(source, { line, col, end_line, end_col });
      const [read] = reads;
      const part = partId(id, port.name);
      return [{
        index, name: port.name, text: source.slice(from, to), ...(this.#model(flow).part(part) && { part }),
        ...(read?.whole && !read.fields && shape.inputs.some((i) => i.name === read.name) && { input: read.name }),
      }];
    });
  }

  #knobHands: KnobHands = {
    kept: (model) => this.#keepKnobs(model),
    asDefault: (model, knob) => void this.#asDefault(model, knob),
  };

  /** Into the file of the knobs, which is written with the others at a save. */
  #keepKnobs(model: FlowWindow): void {
    this.#knobs?.write(model.flow, model.turned, (flow) => this.#hasFlow(flow));
    this.#drawFrame();
  }

  async #asDefault(model: FlowWindow, knob: Knob): Promise<void> {
    const { file } = flowAt(model.flow);
    if (this.#project?.file(file)?.text !== this.#check.files[file]) await this.#checker.now();
    const shape = this.#check.shapes.find((s) => s.path === model.flow);
    if (!shape || this.#project?.file(file)?.text !== this.#check.files[file]) return;
    const made = withDefault(shape, knob, this.#check.files, model.value(knob));
    if (!made) return this.#say(`${knob.input} の default は数で書かれていないので、コードで直してください`);
    model.turn(knob, made.value);
    const pane = this.#inOrder().find((v) => v.code.path === file)?.code ?? this.#historyOf(file);
    pane.replace(made.text);
    await this.#hear();
    await model.rebuild();
    this.#keepKnobs(model);
  }

  #exportChoice(flow: () => string): HTMLSelectElement {
    const choice = h('select', { 'aria-label': '書き出す', title: 'この flow を、つながりの全体ごと一つにして、ファイルに書き出す', onchange: () => {
      const form = forms[Number(choice.value)];
      choice.value = '';
      if (form) void this.#attempt('書き出せません', () => this.export(flow(), form));
    } });
    let forms: Form[] = [];
    // The manifest may have got another target.
    const fill = () => {
      const now = formsOf(this.#project?.file(MANIFEST)?.text ?? '');
      if (JSON.stringify(now) === JSON.stringify(forms)) return;
      forms = now;
      put(choice, h('option', { value: '' }, '書き出す'), ...forms.map((f, i) => h('option', { value: i }, f.label)));
      choice.value = '';
    };
    choice.addEventListener('pointerdown', fill);
    choice.addEventListener('focus', fill);
    fill();
    return choice;
  }

  /** The files of one flow, beside the project: `target/kobo/voice-c/`. The knobs start where their `default` is. */
  async export(flow: string, form: Form): Promise<void> {
    const project = this.#project!;
    if (project.passing) throw new Error('見本はフォルダに保存されていません。手元のフォルダを開くと書き出せます');
    await this.#checker.now();
    const { files, shapes, diagnostics, failure } = this.#check;
    const shape = shapes.find((s) => s.path === flow);
    if (!shape || diagnostics.length > 0 || failure !== undefined) throw new Error('先に、コードの誤りを直してください');
    this.#say(undefined, `${shape.name} を書き出しています`);
    const answer = await this.#compiler.request(exportQuery(shape, files, form));
    if (!answer.files) throw new Error(answer.diagnostics?.map((d) => d.message).join('。') ?? answer.error ?? `終了コード ${answer.exit}`);
    const directory = `target/kobo/${flow.replaceAll('.', '-')}-${form.name}`;
    await project.writeMade(directory, answer.files);
    if (this.#project === project) this.#say(undefined, `${shape.name} を ${directory}/ に書き出しました: ${Object.keys(answer.files).join('、')}`);
  }

  #revealBox(flow: string, id: string): void {
    const shape = this.#check.shapes.find((s) => s.path === flow);
    const at = shape?.lets.find((l) => l.names[0] === id)?.span ?? shape?.inputs.find((i) => i.name === id)?.span ?? (id === '_out' ? shape?.output?.span : undefined);
    if (!shape || !at) return;
    const view = this.#show({ flow });
    view?.flow?.model.setFace('code');
    const [line, col, end_line, end_col] = at;
    view?.code.reveal({ line, col, end_line, end_col });
  }

  /** Every editor on the screen. */
  #panes(): CodePane[] {
    return [...[...this.#views.values()].map((v) => v.code), ...this.#boxPanes.values()];
  }

  /** The views from the front to the back. */
  #inOrder(): WindowView[] {
    return this.#surface.order.map((k) => this.#views.get(k)!);
  }

  /** Another window is in front, and the keys of the computer are for it. */
  #frontChanged(): void {
    const front = this.#surface.order[0];
    if (front === this.#front) return;
    this.#views.get(this.#front ?? '')?.flow?.gui.release();
    this.#front = front;
    this.#drawSidebar();
  }

  #pane(path: string): CodePane {
    const pane = new CodePane(this.#project!, this.#makeEditor, {
      complete: (...asked) => this.#completer.at(...asked),
      save: () => void this.save(),
    }, path);
    pane.mark(this.#check.diagnostics);
    if (this.#vim) this.#setVim(pane);
    return pane;
  }

  #setVim(pane: CodePane): void {
    void this.#attempt('vim のキーを読み込めません', () => pane.setVim(this.#vim));
  }

  #vimView(): HTMLElement {
    const box = h('input', { type: 'checkbox', checked: this.#vim, onchange: () => {
      this.#vim = box.checked;
      globalThis.localStorage?.setItem(VIM_KEY, box.checked ? '1' : '0');
      for (const pane of this.#panes()) this.#setVim(pane);
    } });
    return h('label', { class: 'vim', title: 'コードの面を vim のキーで使う' }, box, 'vim');
  }

  reveal(span: Diagnostic['span']): void {
    if (this.#project?.file(span.file)) this.#showFile(span.file)?.code.reveal(span);
  }

  async #format(path: string): Promise<void> {
    const why = await format(this.#project!, this.#compiler, path);
    this.#say(why && `${path} を整形できません: ${why}`);
  }

  /** Mends the error in one step, which one undo takes back. */
  fix(fix: Fix): void {
    const project = this.#project!;
    const mended = applyFix(project, this.#check.files, fix);
    if (!mended) {
      void this.#checker.now().then(() => this.#say('検査の後で字が変わっていたので、当てませんでした。検査し直したので、もう一度選んでください'));
      return;
    }
    // An undo in an editor takes back only its own file.
    this.#mended = mended.size > 1 ? mended : undefined;
    this.#say();
  }

  /** The ways to mend what is at the cursor: the only one at once, else a list. */
  #fixHere(pane: CodePane): void {
    const fixes = pane.atCursor(this.#check.diagnostics).flatMap((d) => d.fixes);
    if (fixes.length === 1) this.fix(fixes[0]!);
    else if (fixes.length > 1) pane.offer(fixes.map((f) => f.title), (i) => this.fix(fixes[i]!));
    else this.#say('ここには、当てられる修正候補がありません');
  }

  // ---- the keys of the page ----

  key(e: KeyboardEvent): void {
    const command = e.metaKey || e.ctrlKey;
    const views = this.#inOrder();
    // The keys go to the window they are pressed in, and else to the one in front.
    const here = views.find((v) => v.element.contains(e.target as Node)) ?? views[0];
    const box = [...this.#boxPanes.values()].find((p) => p.element.contains(e.target as Node));
    const pane = box ?? (here && codeShown(here) ? here.code : undefined);
    const inDiagram = !box && this.#diagram?.view.element.contains(e.target as Node) && !(e.target as Element).closest('input');
    if (e.type === 'keydown' && inDiagram && this.#diagramKey(e, command)) {
      e.preventDefault();
      return;
    }
    if (e.type === 'keydown' && command && e.code === 'KeyS') {
      e.preventDefault();
      void this.save();
    } else if (e.type === 'keydown' && command && e.key === 'Enter') {
      e.preventDefault();
      const model = (here?.flow ?? views.find((v) => v.flow)?.flow)?.model;
      if (model) void (model.wanted ? model.stop() : model.play());
    } else if (e.type === 'keydown' && command && e.code === 'Period') {
      if (!pane) return;
      e.preventDefault();
      this.#fixHere(pane);
    } else if (e.type === 'keydown' && e.shiftKey && e.altKey && e.code === 'KeyF') {
      const path = box?.path ?? here?.code.path;
      if (path === undefined) return;
      e.preventDefault();
      void this.#format(path);
    } else if (here?.flow?.model.face === 'gui' && !(e.target as Element).closest?.('input, select, textarea, [contenteditable]')) {
      if (here.flow.gui.key(e)) e.preventDefault();
    }
  }

  #diagramKey(e: KeyboardEvent, command: boolean): boolean {
    const { view } = this.#diagram!;
    const { chosen } = view;
    if (command && e.code === 'KeyZ') void this.#undo(e.shiftKey);
    else if (command || e.altKey || !chosen) return false;
    else if (e.key === 'Delete' || e.key === 'Backspace') this.#removeChosen();
    else if (e.key === 'Escape') view.choose(undefined);
    else if (e.key === 'Enter' && 'box' in chosen && !(e.target as Element).closest('button')) view.rename(chosen.box);
    else return false;
    return true;
  }

  /** The page lost the keys: no key-up will come. */
  releaseKeys(): void {
    for (const { flow } of this.#views.values()) flow?.gui.release();
  }

  // ---- drawing ----

  #checked(result: CheckResult): void {
    const flows = this.#check.flows;
    this.#check = result;
    for (const pane of this.#panes()) pane.mark(result.diagnostics);
    if (!result.failure) this.#drawDiagram();
    this.#drawErrors();
    if (result.flows !== flows) this.#drawFrame();
    // Any change of the package may change any window: its flow may use the part that was edited.
    if (result.diagnostics.length > 0 || result.failure) return;
    // A number that changed is heard at once: it needs no new build.
    for (const model of this.#shownModels()) model.adopt(this.#heardOf(model.flow)?.parts ?? []);
    clearTimeout(this.#swap);
    this.#round++;
    const rest = this.#changed + SOUND_WAIT - performance.now();
    if (rest > 0) this.#swap = setTimeout(() => void this.#rebuild(true), rest);
    else void this.#rebuild(true);
    void this.#rebuild(false);
  }

  /**
   * Builds the flows that sound, or the others. One after another, so that a change of the text waits in the
   * compiler for one of them and not for all: the check after it begins this anew.
   */
  async #rebuild(sounding: boolean): Promise<void> {
    const round = this.#round;
    const models = this.#shownModels().filter((m) => m.wanted === sounding);
    for (const model of models) {
      if (round !== this.#round) return;
      await model.rebuild();
    }
  }

  #drawAll(): void {
    this.#drawFrame();
    this.#drawErrors();
    this.#drawSound();
  }

  #drawSound(): void {
    set(this.#silence, { disabled: !this.#shownModels().some((m) => m.wanted) });
  }

  /** The names, the unsaved marks and the questions. */
  #drawFrame(): void {
    const project = this.#project;
    put(this.#title, project?.name ?? '');
    set(this.#save, { disabled: !project?.paths.some((p) => project.unsaved(p)) });
    this.#surface.hint = project
      ? '左の一覧から、flow かファイルを選んでください'
      : 'onsa.toml のあるフォルダを開くか、見本を開いてください';
    this.#drawSidebar();
    this.#say();
  }

  #drawSidebar(): void {
    const project = this.#project;
    if (!project) return put(this.#sidebar);
    const item = (label: string, target: Target, title: string, onclick: () => void, ...more: (Node | false)[]) => {
      const key = keyOf(target);
      return h('li', { class: this.#views.has(key) && 'open' },
        h('button', { class: 'item', title, 'aria-current': this.#front === key && 'true', onclick }, label), ...more);
    };
    const file = (p: string) => item(p, { file: p }, p, () => this.openFile(p),
      project.unsaved(p) && h('span', { class: 'unsaved', title: '保存していません' }, '●'),
      p !== MANIFEST && h('button', { class: 'act', title: '名前を変える', 'aria-label': `${p} の名前を変える`, onclick: () => void this.#renameFile(p) }, '✎'),
      p !== MANIFEST && h('button', { class: 'act', title: '消す', 'aria-label': `${p} を消す`, onclick: () => void this.#removeFile(p) }, '×'));
    const flows = (exported: boolean) => h('ul', {}, ...this.#check.flows.filter((f) => f.exported === exported)
      .map((f) => item(f.name, { flow: f.path }, f.path, () => this.openFlow(f))));
    const files = project.paths.filter((p) => !isOwnFile(p)).sort((a, b) => Number(a === MANIFEST) - Number(b === MANIFEST));
    put(this.#sidebar,
      h('h2', {}, 'flow'),
      flows(true),
      this.#check.flows.some((f) => !f.exported) && h('h2', { title: '@export の無い flow' }, '部品'),
      flows(false),
      h('h2', {}, 'ファイル', h('button', { 'aria-label': '新しいファイル', title: '新しいファイル', onclick: () => void this.#newFile() }, '＋')),
      h('ul', {}, ...files.map(file)));
  }

  /** One line under the header: a trouble, or the files that wait for a choice. */
  #say(trouble?: string, news?: string): void {
    const project = this.#project;
    if (this.#mended && ![...this.#mended].every(([path, { after }]) => project?.file(path)?.text === after)) this.#mended = undefined;
    const mended = this.#mended;
    put(this.#notice,
      mended && h('p', {}, `${mended.size} 個のファイルを直しました: ${[...mended.keys()].join('、')}`,
        h('button', { onclick: () => { for (const [path, { before }] of mended) project!.edit(path, before); this.#say(); } }, '全て元に戻す')),
      trouble && h('p', { class: 'bad' }, trouble),
      news && h('p', {}, news, h('button', { onclick: () => this.#say() }, '閉じる')),
      this.#knobs?.trouble !== undefined && h('p', { class: 'bad' }, `${KNOBS} を読めないので、つまみの位置は保存しません（${this.#knobs.trouble}）。このファイルを直すか消すと、また保存します。`),
      this.#layout?.trouble !== undefined && h('p', { class: 'bad' }, `${LAYOUT} を読めないので、ウィンドウの場所は保存しません（${this.#layout.trouble}）。このファイルを直すか消すと、また保存します。`),
      ...(project?.conflicts ?? []).map((path) => {
        const gone = project!.file(path)!.theirs === null;
        const settle = (choice: 'mine' | 'theirs') => () => project!.settle(path, choice);
        return h('p', {}, gone ? `${path} は、保存していない変更がある間に、フォルダから消えました。` : `${path} は、ほかのエディタでも変わりました。`,
          h('button', { onclick: settle('mine') }, '画面の内容を残す'),
          h('button', { onclick: settle('theirs') }, gone ? '画面からも消す' : 'フォルダの内容にする'));
      }));
  }

  #drawErrors(): void {
    const { diagnostics, failure } = this.#check;
    const wait = h('input', {
      type: 'number', min: 0, max: 60, step: 0.5, value: this.#checker.wait / 1000,
      onchange: () => { this.#checker.wait = storeWait(wait.valueAsNumber); },
    });
    put(this.#errors,
      h('div', { class: 'bar' },
        h('h2', {}, diagnostics.length ? `誤り ${diagnostics.length}` : this.#project ? '誤りはありません' : ''),
        failure && h('span', { class: 'bad' }, `検査できませんでした（前の結果を出しています）: ${failure}`),
        h('label', {}, '手を止めてから検査まで', wait, '秒')),
      h('ul', {}, ...diagnostics.map((d) => h('li', {},
        h('button', { onclick: () => this.reveal(d.span) },
          h('span', { class: 'place' }, `${d.span.file}:${d.span.line}:${d.span.col}`), h('span', { class: 'code' }, d.code), d.message),
        ...d.fixes.map((fix) => h('button', { class: 'fix', title: '⌘. / Ctrl+.（カーソルのある所の誤り）', onclick: () => { this.reveal(d.span); this.fix(fix); } }, `直す: ${fix.title}`)),
        ...d.notes.map((n) => h('p', { class: 'note' }, n.message))))));
  }

  async #attempt(what: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (e) {
      console.error(e);
      this.#say(`${what}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

const fileOf = (t: Target): string => t.flow === undefined ? t.file : flowAt(t.flow).file;

/** The path of a flow when its file has another name. */
const moved = (flow: string, file: string): string => `${file.replace(/\.onsa$/, '').replaceAll('/', '.')}.${flow.split('.').at(-1)}`;

const same = (a: Places, b: Places): boolean => JSON.stringify(a) === JSON.stringify(b);

/** `.onsa` may be left out. */
function askPath(question: string, now: string): string | undefined {
  const path = prompt(`${question}（フォルダは / で区切る）`, now)?.trim();
  return path && (path.endsWith('.onsa') ? path : `${path}.onsa`);
}

function volumeView(host: Host): HTMLElement {
  const set = (place: number) => host.audio.setVolume((place / 100) ** 2);
  const slider = h('input', { type: 'range', min: 0, max: 100, value: kept(VOLUME_KEY) ?? 100, oninput: () => {
    set(slider.valueAsNumber);
    globalThis.localStorage?.setItem(VOLUME_KEY, slider.value);
  } });
  set(slider.valueAsNumber);
  return h('label', { class: 'volume' }, '音量', slider);
}

/** A number that this browser keeps. */
function kept(key: string): number | undefined {
  const text = globalThis.localStorage?.getItem(key);
  const value = text ? Number(text) : NaN;
  return value >= 0 ? value : undefined;
}

// The wait is of this person at this machine, so it is kept in the browser and not in the project.
function storedWait(): number {
  return kept(WAIT_KEY) ?? DEFAULT_WAIT;
}

function storeWait(seconds: number): number {
  const wait = seconds >= 0 ? seconds * 1000 : DEFAULT_WAIT;
  globalThis.localStorage?.setItem(WAIT_KEY, String(wait));
  return wait;
}
