// The page: the list of flows and files, one window with a flow, a part beside it, and the errors.
import type { CompilerClient } from '../compiler/client.ts';
import type { CheckResult } from '../compiler/checker.ts';
import { Checker, DEFAULT_WAIT } from '../compiler/checker.ts';
import { Completer } from '../compiler/complete.ts';
import type { Diagnostic, Fix, FlowName, Tree } from '../compiler/protocol.ts';
import type { Folder, Host } from '../host/host.ts';
import { MANIFEST } from '../host/paths.ts';
import { applyFix } from '../project/fixes.ts';
import type { Mended } from '../project/fixes.ts';
import { MemoryFolder } from '../project/memory.ts';
import { Project } from '../project/project.ts';
import { FlowWindow } from '../window/flow-window.ts';
import { CodePane, format } from './code-pane.ts';
import type { MakeEditor } from './editor.ts';
import { guiFace } from './gui-face.ts';
import type { GuiFace } from './gui-face.ts';
import { h, put, set } from './dom.ts';

/** The window of a flow on the screen. The model outlives it. */
interface OpenWindow {
  flow: FlowName;
  model: FlowWindow;
  code: CodePane;
  gui: GuiFace;
  element: HTMLElement;
  update(): void;
  close(): void;
}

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
  #check: CheckResult = { diagnostics: [], flows: [], failure: undefined, files: {}, took: 0 };
  /** By flow: the values of the knobs stay when another flow is opened and this one again. */
  #models = new Map<string, FlowWindow>();
  #window: OpenWindow | undefined;
  #changed = 0;
  #swap: ReturnType<typeof setTimeout> | undefined;
  /** The last fix that changed several files, while they are as it left them. */
  #mended: Mended | undefined;
  #part: { pane: CodePane; element: HTMLElement } | undefined;

  #title = h('span', { class: 'project' });
  #save = h('button', { onclick: () => void this.save(), title: '⌘S / Ctrl+S' }, '保存');
  #reopen = h('span', {});
  #notice = h('div', { class: 'notice', role: 'status' });
  #sidebar = h('nav', { class: 'sidebar' });
  #stage = h('main', { class: 'stage' });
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
        this.#title, this.#save, volumeView(host), this.#vimView(), version),
      this.#notice, h('div', { class: 'middle' }, this.#sidebar, this.#stage), this.#errors);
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
      if (first) await this.open(new MemoryFolder(`見本（${first[0]}）`, first[1]));
    });
  }

  async open(folder: Folder): Promise<void> {
    if (this.unsaved && !confirm('保存していない変更があります。捨てて、別のフォルダを開きますか？')) return;
    const project = await Project.open(folder);
    this.#closeWindow();
    this.#closePart();
    this.#models.clear();
    this.#project = project;
    project.listen((e) => {
      if (this.#project !== project) return;
      if (e.type === 'files') this.#filesChanged();
      else if (this.#mended) this.#say();
      this.#changed = performance.now();
      clearTimeout(this.#swap);
      this.#checker.changed();
    });
    put(this.#reopen);
    this.#say();
    this.#checker.reset();
    await this.#checker.now();
    // Straight to something that sounds.
    const flow = this.#check.flows.find((f) => f.exported) ?? this.#check.flows[0];
    if (flow) this.openFlow(flow);
    else if (project.paths[0]) this.openFile(this.#check.diagnostics[0]?.span.file ?? project.paths[0]);
  }

  get unsaved(): boolean {
    const project = this.#project;
    return !!project && project.paths.some((p) => project.unsaved(p));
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
      await this.#project!.rename(path, to);
      this.openFile(to);
    });
  }

  async #removeFile(path: string): Promise<void> {
    if (!confirm(`${path} を消しますか？ ゴミ箱には入らず、元に戻せません。`)) return;
    await this.#attempt('ファイルを消せません', () => this.#project!.remove(path));
  }

  /** The files on the screen may be gone. */
  #filesChanged(): void {
    const gone = (path: string | undefined) => path !== undefined && !this.#project?.file(path);
    const [window, part] = [gone(this.#window?.flow.file), gone(this.#part?.pane.path)];
    if (window) this.#closeWindow();
    if (part) this.#closePart();
    if (window || part) this.#drawAll();
    else this.#drawFrame();
  }

  // ---- the window, and the part beside it ----

  openFlow(flow: FlowName): void {
    if (this.#window?.flow.path === flow.path) return;
    this.#closeWindow();
    let model = this.#models.get(flow.path);
    if (!model) {
      model = new FlowWindow(flow.path, this.#compiler, this.#host.audio, () => this.#project?.tree() ?? {});
      this.#models.set(flow.path, model);
    }
    this.#window = openWindow(flow, model, this.#pane(flow.file), {
      format: (path) => void this.#format(path),
      open: (file, line) => this.reveal({ file, line, col: 1, end_line: line, end_col: 1 }),
    });
    this.#drawAll();
    if (model.face === 'code') this.#window.code.revealFlow(flow.name);
    void model.rebuild();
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
      for (const pane of [this.#window?.code, this.#part?.pane]) if (pane) this.#setVim(pane);
    } });
    return h('label', { class: 'vim', title: 'コードの面を vim のキーで使う' }, box, 'vim');
  }

  /** Opens a file by its path: in the window when it is the file of the flow there, else beside it. */
  openFile(path: string): void {
    if (this.#window?.flow.file === path) {
      this.#window.model.setFace('code');
      return;
    }
    if (this.#part?.pane.path === path) return;
    this.#closePart();
    const pane = this.#pane(path);
    this.#part = {
      pane,
      element: h('section', { class: 'window part', 'aria-label': path },
        h('div', { class: 'bar' }, h('h2', {}, path),
          path.endsWith('.onsa') && h('button', { onclick: () => void this.#format(path), title: '⇧⌥F' }, '整形'),
          h('button', { class: 'close', 'aria-label': '閉じる', onclick: () => { this.#closePart(); this.#drawAll(); } }, '×')),
        h('div', { class: 'face' }, pane.element)),
    };
    this.#drawAll();
  }

  reveal(span: Diagnostic['span']): void {
    if (!this.#project?.file(span.file)) return;
    this.openFile(span.file);
    const pane = this.#window?.flow.file === span.file ? this.#window.code : this.#part?.pane;
    pane?.reveal(span);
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

  #closeWindow(): void {
    this.#window?.close();
    this.#window = undefined;
  }

  #closePart(): void {
    this.#part?.pane.close();
    this.#part = undefined;
  }

  // ---- the keys of the page ----

  key(e: KeyboardEvent): void {
    const command = e.metaKey || e.ctrlKey;
    const part = this.#part?.pane.element.contains(e.target as Node) ? this.#part.pane : undefined;
    if (e.type === 'keydown' && command && e.code === 'KeyS') {
      e.preventDefault();
      void this.save();
    } else if (e.type === 'keydown' && command && e.key === 'Enter') {
      e.preventDefault();
      const model = this.#window?.model;
      if (model) void (model.wanted ? model.stop() : model.play());
    } else if (e.type === 'keydown' && command && e.code === 'Period') {
      const pane = part ?? (this.#window?.model.face === 'code' ? this.#window.code : this.#part?.pane);
      if (!pane) return;
      e.preventDefault();
      this.#fixHere(pane);
    } else if (e.type === 'keydown' && e.shiftKey && e.altKey && e.code === 'KeyF') {
      const path = part?.path ?? this.#window?.flow.file;
      if (!path) return;
      e.preventDefault();
      void this.#format(path);
    } else if (this.#window?.model.face === 'gui' && !(e.target as Element).closest?.('input, select, textarea, [contenteditable]')) {
      if (this.#window.gui.key(e)) e.preventDefault();
    }
  }

  /** The page lost the keys: no key-up will come. */
  releaseKeys(): void {
    this.#window?.gui.release();
  }

  // ---- drawing ----

  #checked(result: CheckResult): void {
    const flows = this.#check.flows;
    this.#check = result;
    this.#window?.code.mark(result.diagnostics);
    this.#part?.pane.mark(result.diagnostics);
    this.#drawErrors();
    if (result.flows !== flows) this.#drawFrame();
    // Any change of the package may change the flow of the window: it may use the part that was edited.
    if (result.diagnostics.length > 0 || result.failure) return;
    clearTimeout(this.#swap);
    const rest = this.#window?.model.wanted ? this.#changed + SOUND_WAIT - performance.now() : 0;
    if (rest > 0) this.#swap = setTimeout(() => void this.#window?.model.rebuild(), rest);
    else void this.#window?.model.rebuild();
  }

  #drawAll(): void {
    this.#drawFrame();
    this.#drawErrors();
    put(this.#stage, this.#window?.element, this.#part?.element,
      !this.#window && !this.#part && h('p', { class: 'note' }, this.#project
        ? '左の一覧から、flow かファイルを選んでください'
        : 'onsa.toml のあるフォルダを開くか、見本を開いてください'));
  }

  /** The names, the unsaved marks and the questions. */
  #drawFrame(): void {
    const project = this.#project;
    put(this.#title, project?.name ?? '');
    set(this.#save, { disabled: !this.unsaved });
    if (!project) return put(this.#sidebar);
    const item = (label: string, current: boolean, title: string, onclick: () => void, ...more: (Node | false)[]) =>
      h('li', {}, h('button', { class: 'item', title, 'aria-current': current && 'true', onclick }, label), ...more);
    const file = (p: string) => item(p, this.#part?.pane.path === p, p, () => this.openFile(p),
      project.unsaved(p) && h('span', { class: 'unsaved', title: '保存していません' }, '●'),
      p !== MANIFEST && h('button', { class: 'act', title: '名前を変える', 'aria-label': `${p} の名前を変える`, onclick: () => void this.#renameFile(p) }, '✎'),
      p !== MANIFEST && h('button', { class: 'act', title: '消す', 'aria-label': `${p} を消す`, onclick: () => void this.#removeFile(p) }, '×'));
    const flows = (exported: boolean) => h('ul', {}, ...this.#check.flows.filter((f) => f.exported === exported)
      .map((f) => item(f.name, this.#window?.flow.path === f.path, f.path, () => this.openFlow(f))));
    const files = [...project.paths].sort((a, b) => Number(a === MANIFEST) - Number(b === MANIFEST));
    put(this.#sidebar,
      h('h2', {}, 'flow'),
      flows(true),
      this.#check.flows.some((f) => !f.exported) && h('h2', { title: '@export の無い flow' }, '部品'),
      flows(false),
      h('h2', {}, 'ファイル', h('button', { 'aria-label': '新しいファイル', title: '新しいファイル', onclick: () => void this.#newFile() }, '＋')),
      h('ul', {}, ...files.map(file)));
    this.#say();
  }

  /** One line under the header: a trouble, or the files that wait for a choice. */
  #say(trouble?: string): void {
    const project = this.#project;
    if (this.#mended && ![...this.#mended].every(([path, { after }]) => project?.file(path)?.text === after)) this.#mended = undefined;
    const mended = this.#mended;
    put(this.#notice,
      mended && h('p', {}, `${mended.size} 個のファイルを直しました: ${[...mended.keys()].join('、')}`,
        h('button', { onclick: () => { for (const [path, { before }] of mended) project!.edit(path, before); this.#say(); } }, '全て元に戻す')),
      trouble && h('p', { class: 'bad' }, trouble),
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

function openWindow(flow: FlowName, model: FlowWindow, code: CodePane, page: { format(path: string): void; open(file: string, line: number): void }): OpenWindow {
  const gui = guiFace(model);
  const face = (name: 'code' | 'gui', label: string) => h('button', { role: 'tab', onclick: () => model.setFace(name) }, label);
  const tabs = { code: face('code', 'コード'), gui: face('gui', 'GUI') };
  const play = h('button', { class: 'play', title: '⌘Enter / Ctrl+Enter', onclick: () => { void (model.wanted ? model.stop() : model.play()); } });
  const tidy = h('button', { onclick: () => page.format(flow.file), title: '⇧⌥F' }, '整形');
  const state = h('div', { class: 'state', role: 'status' });
  const faces = { code: h('div', { class: 'face', role: 'tabpanel' }, code.element), gui: h('div', { class: 'face', role: 'tabpanel' }, gui.element) };
  let left = model.face;
  const update = () => {
    put(play, model.wanted ? '■ 止める' : '▶ 鳴らす');
    play.classList.toggle('on', model.sounding);
    const { panic, problem } = model;
    put(state,
      panic && h('button', { class: 'bad', onclick: () => page.open(panic.file, panic.line) }, `panic で止まりました: ${panic.message}（${panic.file}:${panic.line}）`),
      problem !== undefined && h('span', { class: 'bad' }, problem));
    for (const name of ['code', 'gui'] as const) {
      set(tabs[name], { 'aria-selected': model.face === name ? 'true' : 'false' });
      // Hidden and not removed, so that each face keeps where it was.
      set(faces[name], { hidden: model.face !== name });
    }
    set(tidy, { hidden: model.face !== 'code' });
    if (left === 'gui' && model.face !== 'gui') gui.release();
    left = model.face;
    gui.update();
  };
  const stop = model.listen(update);
  update();
  return {
    flow, model, code, gui, update,
    element: h('section', { class: 'window', 'aria-label': flow.path },
      h('div', { class: 'bar' }, h('h2', { title: flow.path }, flow.name), play, h('div', { role: 'tablist' }, tabs.code, tabs.gui), tidy),
      state, faces.code, faces.gui),
    close() {
      stop();
      gui.release();
      model.stop();
      code.close();
    },
  };
}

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
