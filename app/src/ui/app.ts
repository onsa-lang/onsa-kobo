// The page: the list of flows and files, the windows on the surface, and the errors.
import type { CompilerClient } from '../compiler/client.ts';
import type { CheckResult } from '../compiler/checker.ts';
import { Checker, DEFAULT_WAIT } from '../compiler/checker.ts';
import { Completer } from '../compiler/complete.ts';
import type { Diagnostic, Fix, FlowName, Tree } from '../compiler/protocol.ts';
import type { Form } from '../compiler/export.ts';
import { exportQuery, formsOf } from '../compiler/export.ts';
import { flowAt } from '../compiler/protocol.ts';
import type { Folder, Host } from '../host/host.ts';
import { KNOBS, LAYOUT, MANIFEST, isOwnFile } from '../host/paths.ts';
import { applyFix } from '../project/fixes.ts';
import type { Mended } from '../project/fixes.ts';
import type { GridColumn, Placed, Target } from '../project/layout.ts';
import { LayoutFile, keyOf } from '../project/layout.ts';
import { KnobFile } from '../project/knob-file.ts';
import type { KnobHands } from './flow-knob.ts';
import { MemoryFolder } from '../project/memory.ts';
import { Joint } from '../project/joint.ts';
import { Project } from '../project/project.ts';
import type { Knob } from '../audio/table.ts';
import type { Source } from '../window/flow-window.ts';
import { FlowWindow } from '../window/flow-window.ts';
import type { Places } from '../wiring/diagram.ts';
import { NAME } from '../wiring/edit.ts';
import { childrenIn, emptyFlow } from '../wiring/family.ts';
import { withDefault, withKnobs } from '../wiring/knobs.ts';
import { CodePane, format } from './code-pane.ts';
import type { Grid } from './grid.ts';
import type { Site } from './wiring-face.ts';
import { WiringFace } from './wiring-face.ts';
import type { MakeEditor } from './editor.ts';
import { h, mark, put, set } from './dom.ts';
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
  /** Where the closed windows were, for as long as the project is open. */
  #left = new Map<string, Placed>();
  /** By flow: those that it calls. */
  #children = new Map<string, string[]>();
  #hues = new Map<string, number>();
  #changed = 0;
  #swap: ReturnType<typeof setTimeout> | undefined;
  /** Counts the texts and their checks: what was begun for an older one is not gone on with. */
  #round = 0;
  /** Changes of several files that go together. */
  #joint = new Joint();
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
  #gridView = h('button', { class: 'tiled', title: '格子に並べて一画面に収めるか、好きな場所に置く', onclick: () => {
    this.#setFree(!this.#surface.free);
    this.#keepPlaces();
  } }, '格子に並べる');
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
        this.#title, this.#save, this.#silence, this.#gridView, volumeView(host), this.#vimView(), version),
      this.#notice, h('div', { class: 'middle' }, this.#sidebar, this.#surface.element), this.#errors);
    this.#setFree(false);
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
    this.#models.clear();
    this.#left.clear();
    this.#hues.clear();
    this.#joint = new Joint();
    this.#setFree(false);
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
      if (e.type === 'text') this.#joint.follow(project, e.path);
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
    if (this.#views.size > 0) return;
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

  /** A flow with nothing in it, in a file of its own, as a diagram: it becomes the parent of what is put into it (KD-22). */
  async #newFlow(): Promise<void> {
    const name = prompt('新しい flow の名前', 'patch')?.trim();
    if (!name) return;
    if (!NAME.test(name)) return this.#say('flow の名前は、英小文字で始め、英小文字と数字と _ で書いてください');
    await this.#attempt('flow を作れません', async () => {
      const path = `${name}.onsa`;
      await this.#project!.create(path, emptyFlow(name));
      await this.#checker.now();
      this.#show({ flow: `${name}.${name}` })?.flow?.model.setFace('diagram');
      this.#keepPlaces();
    });
  }

  async #renameFile(path: string): Promise<void> {
    const to = askPath(`${path} の新しい名前`, path);
    if (to && to !== path) await this.#attempt('名前を変えられません', async () => {
      const windows = this.#windows().filter((w) => fileOf(w) === path);
      const grid = this.#grid();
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
      if (windows.length === 0) return this.openFile(to);
      const renamed = (t: Target): Target => (fileOf(t) !== path ? t : t.flow === undefined ? { file: to } : { flow: moved(t.flow, to) });
      this.#surface.grid = gridOf(grid.map((c) => ({ ...c, cells: c.cells.map(({ height, ...t }) => ({ ...renamed(t as Target), height })) })));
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
    for (const { flow } of this.#views.values()) flow?.wiring.shut((file) => !this.#project?.file(file));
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

  /** The grid as it is kept: thousandths of the whole are fine enough. */
  #grid(): GridColumn[] {
    const { grid } = this.#surface;
    const share = (n: number, all: number[]) => Number((n / all.reduce((a, b) => a + b, 0)).toFixed(3));
    return grid.map((c) => ({
      width: share(c.width, grid.map((e) => e.width)),
      cells: c.cells.map(({ id, height }) => ({ ...this.#views.get(id)!.target, height: share(height, c.cells.map((e) => e.height)) })),
    }));
  }

  /** Into the file of the layout, which is written with the others at a save. */
  #keepPlaces(): void {
    // While the code has errors, a box that is gone may come back.
    const clean = this.#check.diagnostics.length === 0;
    const boxes: Record<string, Places> = {};
    for (const { target: { flow: path }, flow } of this.#views.values()) {
      const places = flow?.wiring.places;
      if (path !== undefined && places) boxes[path] = { ...(clean ? {} : this.#layout?.boxes(path)), ...places };
    }
    this.#layout?.write({ windows: this.#windows(), free: this.#surface.free, grid: this.#grid(), boxes }, (flow) => this.#hasFlow(flow));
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
    for (const { target: { flow: path }, flow } of this.#views.values()) if (path !== undefined) flow?.wiring.placed(this.#layout!.boxes(path));
    // While there is no file, or none that can be read, they stand as they do.
    if (this.#layout!.trouble === undefined && this.#project!.file(LAYOUT)) this.#setFree(this.#layout!.free);
    if (this.#layout!.grid.length > 0) this.#surface.grid = gridOf(this.#layout!.grid);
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
      openFlow: (path: string) => void this.#show({ flow: path }),
      open: (file: string, line: number) => this.reveal({ file, line, col: 1, end_line: line, end_col: 1 }),
      fill: () => this.#surface.fill(key, !this.#surface.filled(key)),
      close: () => {
        this.#left.set(key, { ...target, ...this.#surface.place(key)! });
        this.#close(key);
        this.#keepPlaces();
      },
      knobs: this.#knobHands,
      changed: () => { this.#drawSound(); this.#drawFamily(); },
      ...(target.flow !== undefined && { export: this.#exportChoice(() => target.flow) }),
    };
    if (flow) {
      const model = this.#model(flow.path);
      if (placed?.face) model.setFace(placed.face);
      const code = this.#pane(flow.file);
      this.#views.set(key, flowView(flow, model, code, new WiringFace(flow.path, model, code, this.#site(flow, code)), around));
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

  /** The flows that are on the screen, from the front to the back. */
  #shownModels(): FlowWindow[] {
    return this.#inOrder().flatMap((v) => v.flow?.model ?? []);
  }

  #close(key: string): void {
    const view = this.#views.get(key);
    if (!view) return;
    this.#views.delete(key);
    view.close();
    this.#surface.remove(key);
    this.#drawSound();
  }

  /** What the diagram of a flow needs of the page. */
  #site({ path, file }: { path: string; file: string }, code: CodePane): Site {
    const app = this;
    return {
      get check() { return app.#check; },
      text: (of) => this.#project?.file(of)?.text,
      recheck: () => this.#checker.now(),
      hear: () => this.#hear(),
      say: (trouble) => this.#say(trouble),
      pane: (of) => this.#pane(of),
      undo: (again) => {
        // What was typed in another window of the file is taken back there.
        const panes = [code, ...this.#inOrder().map((v) => v.code).filter((p) => p !== code && p.path === file)];
        return panes.some((p) => (again ? p.redo() : p.undo()));
      },
      boxes: () => this.#layout?.boxes(path) ?? {},
      keep: () => this.#keepPlaces(),
      openFlow: (flow) => void this.#show({ flow }),
      get children() { return app.#children; },
      hue: (flow) => this.#hues.get(flow),
      along: (own, after, others) => this.#project && this.#joint.add(this.#project, own, after, others),
      picked: () => this.#drawFamily(),
      knobs: this.#knobHands,
    };
  }

  /** On each window of a flow: its parents, and what it is to the window in front. */
  #drawFamily(): void {
    const names = new Map(this.#check.flows.map((f) => [f.path, f.name]));
    const { target, flow: before } = this.#views.get(this.#front ?? '') ?? {};
    const front = target?.flow;
    const picked = before && before.model.face === 'diagram' ? before.wiring.picked : undefined;
    const has = (parent: string | undefined, child: string) => parent !== undefined && this.#children.get(parent)?.includes(child) === true;
    for (const { target: { flow: path }, flow, element } of this.#views.values()) {
      if (path === undefined || !flow) continue;
      const parents = [...this.#children].filter(([parent, all]) => names.has(parent) && all.includes(path)).map(([parent]) => ({ path: parent, name: names.get(parent)!, hue: this.#hues.get(parent) }));
      const role = has(front, path) ? 'child' : front !== undefined && has(path, front) ? 'parent' : undefined;
      flow.relate({ hue: this.#hues.get(path), parents, ...(role && { role }) });
      element.classList.toggle('picked', path === picked);
    }
  }

  /** Checks and plays at once. */
  async #hear(): Promise<void> {
    this.#changed = -Infinity;
    await this.#checker.now();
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
    this.#inOrder().find((v) => v.flow?.model === model)?.code.replace(made.text);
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

  /** Every editor on the screen. */
  #panes(): CodePane[] {
    return [...this.#views.values()].flatMap((v) => [v.code, ...v.flow?.wiring.panes ?? []]);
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
    this.#drawFamily();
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

  #setFree(free: boolean): void {
    this.#surface.free = free;
    set(this.#gridView, { 'aria-pressed': free ? 'false' : 'true' });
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
    const wiring = here?.flow?.wiring;
    const box = wiring?.panes.find((p) => p.element.contains(e.target as Node));
    const pane = box ?? (here && codeShown(here) ? here.code : undefined);
    const inDiagram = !box && wiring?.element.contains(e.target as Node) && !(e.target as Element).closest('input');
    if (e.type === 'keydown' && inDiagram && wiring!.key(e, command)) {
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

  /** The page lost the keys: no key-up will come. */
  releaseKeys(): void {
    for (const { flow } of this.#views.values()) flow?.gui.release();
  }

  // ---- drawing ----

  #checked(result: CheckResult): void {
    const flows = this.#check.flows;
    this.#check = result;
    this.#children = childrenIn(result.shapes);
    // Each flow keeps its colour while the project is open. The angle sets each one far from those before it.
    for (const { path } of result.flows) if (!this.#hues.has(path)) this.#hues.set(path, Math.round(30 + 137.5 * this.#hues.size) % 360);
    for (const pane of this.#panes()) pane.mark(result.diagnostics);
    if (!result.failure) for (const { flow } of this.#views.values()) flow?.wiring.draw();
    this.#drawErrors();
    if (result.flows !== flows) this.#drawFrame();
    this.#drawFamily();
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
        h('button', { class: 'item', title, 'aria-current': this.#front === key && 'true', onclick }, target.flow !== undefined && mark(this.#hues.get(target.flow)), label), ...more);
    };
    const file = (p: string) => item(p, { file: p }, p, () => this.openFile(p),
      project.unsaved(p) && h('span', { class: 'unsaved', title: '保存していません' }, '●'),
      p !== MANIFEST && h('button', { class: 'act', title: '名前を変える', 'aria-label': `${p} の名前を変える`, onclick: () => void this.#renameFile(p) }, '✎'),
      p !== MANIFEST && h('button', { class: 'act', title: '消す', 'aria-label': `${p} を消す`, onclick: () => void this.#removeFile(p) }, '×'));
    const flows = (exported: boolean) => h('ul', {}, ...this.#check.flows.filter((f) => f.exported === exported)
      .map((f) => item(f.name, { flow: f.path }, f.path, () => this.openFlow(f))));
    const files = project.paths.filter((p) => !isOwnFile(p)).sort((a, b) => Number(a === MANIFEST) - Number(b === MANIFEST));
    put(this.#sidebar,
      h('h2', {}, 'flow', h('button', { 'aria-label': '新しい flow', title: '新しい flow。ほかの flow を箱で入れて、つなぐ', onclick: () => void this.#newFlow() }, '＋')),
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

const gridOf = (grid: readonly GridColumn[]): Grid => grid.map((c) => ({ width: c.width, cells: c.cells.map((e) => ({ id: keyOf(e), height: e.height })) }));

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
