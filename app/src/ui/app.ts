// The page: the list of flows and files, the windows on the surface, and the errors.
import type { CompilerClient } from '../compiler/client.ts';
import type { CheckResult } from '../compiler/checker.ts';
import { DEFAULT_WAIT } from '../compiler/checker.ts';
import { Completer } from '../compiler/complete.ts';
import type { Diagnostic, Fix, FlowName, Span, Tree } from '../compiler/protocol.ts';
import { namesOf } from '../compiler/names.ts';
import { STD, declared, isStd, lookAt, rangeIn, stdText } from '../compiler/look.ts';
import type { Form } from '../compiler/export.ts';
import { exportQuery, formsOf } from '../compiler/export.ts';
import { flowAt } from '../compiler/protocol.ts';
import type { Folder, Host } from '../host/host.ts';
import { KNOBS, LAYOUT, MANIFEST, SONG, isOwnFile } from '../host/paths.ts';
import { applyFix } from '../project/fixes.ts';
import type { Mended } from '../project/fixes.ts';
import type { GridColumn, Placed, Target } from '../project/layout.ts';
import { LayoutFile, keyOf } from '../project/layout.ts';
import type { KnobHands } from './flow-knob.ts';
import type { GuiFace } from './gui-face.ts';
import { MemoryFolder } from '../project/memory.ts';
import { Joint } from '../project/joint.ts';
import { Project } from '../project/project.ts';
import { SongFile } from '../project/song-file.ts';
import { hearsTime } from '../audio/table.ts';
import type { Eye, FlowWindow } from '../window/flow-window.ts';
import { MidiDesk } from '../window/midi-desk.ts';
import { SoundDesk } from '../window/sound-desk.ts';
import { Foresight } from '../window/foresight.ts';
import { Live } from '../window/live.ts';
import { STEPS, heirOf, windowAt } from '../window/steps.ts';
import type { Step } from '../window/steps.ts';
import type { First } from '../window/sight.ts';
import { TableDesk } from '../window/table-desk.ts';
import { Trail } from '../window/trail.ts';
import { Transport } from '../window/transport.ts';
import type { Places } from '../wiring/diagram.ts';
import { NAME } from '../wiring/edit.ts';
import { childrenIn, emptyFlow } from '../wiring/family.ts';
import type { Speed } from '../wiring/speeds.ts';
import type { Link, Seen } from '../wiring/links.ts';
import type { TableSet } from '../wiring/tables.ts';
import { nameOfTable, tablesOf } from '../wiring/tables.ts';
import { Workshop } from '../window/workshop.ts';
import { CodeLinks } from './code-links.ts';
import { CopyMarks } from './copy-marks.ts';
import { CodePane, format } from './code-pane.ts';
import type { Grid } from './grid.ts';
import { LineScopes } from './line-scopes.ts';
import { Grouping } from '../window/grouping.ts';
import type { Site } from './wiring-face.ts';
import { WiringFace } from './wiring-face.ts';
import type { MakeEditor } from './editor.ts';
import { h, mark, put, set } from './dom.ts';
import type { DevicesView } from './devices-view.ts';
import { devicesView } from './devices-view.ts';
import { Surface } from './surface.ts';
import type { Around, WindowView } from './window-view.ts';
import { transportView } from './transport-view.ts';
import { codeShown, fileView, flowView, focusOn } from './window-view.ts';

const WAIT_KEY = 'onsa-kobo.wait';
const VOLUME_KEY = 'onsa-kobo.volume';
const VIM_KEY = 'onsa-kobo.vim';
const KNOBS_KEY = 'onsa-kobo.number-knobs';
const SCOPES_KEY = 'onsa-kobo.scopes';
/** 1: a window begins with the spectrogram, because that was chosen last. */
const EYE_KEY = 'onsa-kobo.spectrogram';
const SPEEDS_KEY = 'onsa-kobo.speed-colours';
const LINKS_KEY = 'onsa-kobo.code-links';
const SOUND_KEY = 'onsa-kobo.sound-devices';
const MIDI_KEY = 'onsa-kobo.midi-devices';

const LEGEND: [Speed, string, string][] = [
  ['sample', '音', 'サンプルごとに計算する行'], ['slow', '間引き', '決まった数のサンプルごとに一回計算する行（sample / N）'],
  ['event', 'イベント', 'イベントが来た時に計算する行'], ['param', 'つまみ', 'つまみが動いた時に計算し直す行'], ['fixed', '一定', '始めに一度だけ決まる行'],
];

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
  /** Files that a project can take over from the examples. */
  #ready: Tree = {};
  #completer = new Completer(() => this.#project?.tree() ?? {});
  #vim = kept(VIM_KEY) === 1;
  /** What is laid over the code can be turned off (KT-29). */
  #numberKnobs = kept(KNOBS_KEY) !== 0;
  #speedColours = kept(SPEEDS_KEY) !== 0;
  #scopes = kept(SCOPES_KEY) !== 0;
  #links = kept(LINKS_KEY) !== 0;

  #project: Project | undefined;
  /** The checks and the sound. */
  #live: Live;
  /** The one time of all that sounds. */
  readonly #time: Transport;
  /** The devices, of which there is one set for the page (KT-47, KT-48). */
  readonly #sound: SoundDesk;
  readonly #midi: MidiDesk;
  readonly #devices: DevicesView;
  #lineScopes = new LineScopes(() => this.#check, () => this.#shownModels(), () => this.#scopes);
  #codeLinks = new CodeLinks(() => this.#check, () => this.#seenInFaces(), () => this.#links, (link) => this.#goLink(link));
  #copyMarks = new CopyMarks(() => this.#check, () => this.#shownModels(), (span) => void this.#goCopy(span));
  /** By `keyOf`. */
  #views = new Map<string, WindowView>();
  #layout: LayoutFile | undefined;
  /** Where the closed windows were, for as long as the project is open. */
  #left = new Map<string, Placed>();
  /** By flow: those that it calls. */
  #children = new Map<string, string[]>();
  #hues = new Map<string, number>();
  /** The files of std that are shown, each as a project of its own: they are only read. */
  #std = new Map<string, Project>();
  #trail = new Trail();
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
  /** Ctrl+W was pressed, and the next key says where to. */
  #waiting: { end(): void; back(): void } | undefined;
  #silence = h('button', { title: '再生も、鳴っている flow も止める', onclick: () => {
    this.#time.stop();
    for (const model of this.#shownModels()) model.stop();
  } }, '■ 全て止める');
  #gridView = h('button', { class: 'tiled', title: '格子に並べて一画面に収めるか、好きな場所に置く', onclick: () => {
    this.#setFree(!this.#surface.free);
    this.#keepPlaces();
  } }, '格子に並べる');
  /** The words for the colours of the lines and of the wires. */
  #legend = h('span', { class: 'legend' }, ...LEGEND.map(([speed, label, title]) => h('span', { title }, h('i', { class: `speed-${speed}` }), label)));
  #errors = h('section', { class: 'errors', 'aria-label': '誤り' });

  constructor(root: HTMLElement, host: Host, compiler: Pick<CompilerClient, 'request'>, makeEditor: MakeEditor, shelf: Shelf) {
    this.#host = host;
    this.#compiler = compiler;
    this.#makeEditor = makeEditor;
    this.#shelf = shelf;
    void shelf.examples().then(({ song = {}, face = {} }) => {
      const own = [MANIFEST, SONG, 'song.onsa', 'tone.onsa', 'tone_face.onsa'];
      this.#ready = Object.fromEntries([...Object.entries(song), ...Object.entries(face)].filter(([path]) => !own.includes(path)));
      this.#drawSidebar();
    }, console.error);
    // Without it the words of std are missing, and nothing else.
    void shelf.std().then((std) => { this.#completer.std = std; }, console.error);
    this.#time = new Transport(host.audio);
    this.#time.listen(() => { this.#drawSound(); this.#drawSaved(); });
    this.#live = new Live(compiler, host.audio, {
      shown: () => this.#shownModels().map((m) => m.flow),
      checked: (before) => this.#checked(before),
      recalled: () => this.#say(),
    }, () => this.#time.beat);
    this.#live.wait = storedWait();
    this.#sound = new SoundDesk(host.audio, drawer(SOUND_KEY));
    this.#midi = new MidiDesk(host.midi, host.audio, drawer(MIDI_KEY), () => this.#shownModels());
    this.#devices = devicesView(this.#sound, this.#midi, () => this.#shownModels()
      .flatMap((m) => m.keyInputs.map((input) => ({ flow: m.flow, name: flowAt(m.flow).name, input }))).sort((a, b) => (a.flow < b.flow ? -1 : 1)));
    let news: string | undefined;
    this.#sound.listen(() => { if (news !== (news = this.#sound.news)) this.#say(); });
    void this.#sound.look();
    void this.#midi.again();

    const version = h('span', { class: 'version' }, 'コンパイラを読み込んでいます');
    void compiler.request({ cmd: 'version' }).then((answer) => {
      put(version, answer.text?.split('\n')[0] ?? answer.error ?? 'コンパイラがありません');
      version.classList.toggle('bad', answer.exit !== 0);
    });
    put(root,
      h('header', {}, h('h1', {}, 'Onsa Kobo'),
        h('button', { onclick: () => void this.#pick() }, 'フォルダを開く'), this.#reopen,
        h('button', { onclick: () => void this.#openExample('first') }, '見本を開く'),
        h('button', { title: 'シーケンサー、音源、ミキサーを Onsa で書いた曲', onclick: () => void this.#openExample('song') }, '曲の見本'),
        h('button', { title: 'まとまったつまみ（組、配列、enum）を回す見本', onclick: () => void this.#openExample('knobs') }, 'つまみの見本'),
        h('button', { title: '画面も Onsa で書いた、つまみ一つの見本（試し）', onclick: () => void this.#openExample('face') }, '画面の見本'),
        this.#title, this.#save, this.#gridView, this.#overCode(), this.#vimView(), version,
        h('div', { class: 'sounding' }, transportView(this.#time, () => void this.#toggle()), this.#silence, volumeView(host), this.#devices.element)),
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

  async #openExample(name: string): Promise<void> {
    await this.#attempt('見本を開けません', async () => {
      const files = (await this.#shelf.examples())[name];
      if (files) await this.open(new MemoryFolder(`見本（${name}）`, files, true));
    });
  }

  async open(folder: Folder): Promise<void> {
    if (this.unsaved && !confirm('保存していない変更があります。捨てて、別のフォルダを開きますか？')) return;
    const project = await Project.open(folder);
    for (const key of [...this.#views.keys()]) this.#close(key);
    this.#left.clear();
    this.#hues.clear();
    this.#joint = new Joint();
    this.#std.clear();
    this.#trail = new Trail();
    this.#setFree(false);
    this.#project = project;
    this.#layout = new LayoutFile(project, () => { if (this.#project === project) this.#arrange(); });
    project.listen((e) => {
      if (this.#project !== project) return;
      if (e.type === 'files') this.#filesChanged();
      else if (this.#mended) this.#say();
      if (e.type === 'text') this.#joint.follow(project, e.path);
    });
    put(this.#reopen);
    const song = new SongFile(project);
    this.#time.open(song);
    this.#say();
    await this.#live.open(project, song);
    if (this.#project !== project) return;
    this.#arrange();
    if (this.#views.size > 0) return;
    // Straight to something that sounds.
    const flow = this.#check.flows.find((f) => f.exported) ?? this.#check.flows[0];
    const file = this.#check.diagnostics[0]?.span.file ?? project.paths.find((p) => !isOwnFile(p));
    if (flow) this.#open({ flow: flow.path });
    else if (file !== undefined) this.#open({ file });
    void this.#live.rebuild();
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
    return { took: this.#check.took, wait: this.#live.wait };
  }

  /** What the screen of the flow in front has cost so far. */
  get screenTimes(): GuiFace['spent'] | undefined {
    return this.#views.get(this.#front ?? '')?.flow?.gui.spent;
  }

  /** How the next window shows what goes out: as it was chosen last. */
  get eye(): Eye {
    return kept(EYE_KEY) === 1 ? 'heights' : 'wave';
  }

  /** The same of its spectrogram. */
  get heightsTimes(): GuiFace['heights'] | undefined {
    return this.#views.get(this.#front ?? '')?.flow?.gui.heights;
  }

  async save(): Promise<void> {
    const project = this.#project;
    if (!project) return;
    await this.#attempt('保存できません', async () => { await project.save(); });
    // A save says that this is the text to hear.
    await this.#live.hear();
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

  /** One of the files of the examples that goes well in another project too: a sequencer, a mixer, the pen of a screen. What it uses comes along. */
  async #takePart(path: string): Promise<void> {
    await this.#attempt('部品を足せません', async () => {
      const project = this.#project!;
      const wanted = [path];
      for (const file of wanted) {
        for (const { module } of namesOf(this.#ready[file]!).uses) {
          const other = `${module.replaceAll('.', '/')}.onsa`;
          if (this.#ready[other] !== undefined && !project.file(other) && !wanted.includes(other)) wanted.push(other);
        }
      }
      for (const file of wanted.reverse()) await project.create(file, this.#ready[file]);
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
      await this.#live.recheck();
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
      this.#live.move((flow) => (flowAt(flow).file === path ? moved(flow, to) : flow));
      // The same windows in the same places. The path of a flow has the name of its file in it.
      for (const w of windows) {
        const { flow: _, file: __, ...rest } = w;
        const target: Target = w.flow === undefined ? { file: to } : { flow: moved(w.flow, to) };
        // Closed, and not only lost.
        this.#left.set(keyOf(w), w);
        this.#open(target, { ...target, ...rest });
      }
      for (const flow of this.#layout!.drawn) if (flowAt(flow).file === path) this.#layout!.moveBoxes(flow, moved(flow, to));
      if (windows.length === 0) return this.openFile(to);
      const renamed = (t: Target): Target => (fileOf(t) !== path ? t : t.flow === undefined ? { file: to } : { flow: moved(t.flow, to) });
      this.#surface.grid = gridOf(grid.map((c) => ({ ...c, cells: c.cells.map(({ height, ...t }) => ({ ...renamed(t as Target), height })) })));
      void this.#live.rebuild();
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
    for (const [key, view] of [...this.#views]) if (!isStd(view.code.path) && !this.#project?.file(view.code.path)) this.#close(key);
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
      ...this.#surface.order.reverse().filter((key) => !isStd(this.#views.get(key)!.code.path)).map((key) => {
        const { target, flow } = this.#views.get(key)!;
        return { ...known.get(key), ...target, ...this.#surface.place(key)!, ...(flow && { face: flow.model.face }) } as Placed;
      }),
    ];
  }

  /** The grid as it is kept: thousandths of the whole are fine enough. */
  #grid(): GridColumn[] {
    const own = ({ id }: { id: string }) => !isStd(this.#views.get(id)!.code.path);
    const grid = this.#surface.grid.map((c) => ({ ...c, cells: c.cells.filter(own) })).filter((c) => c.cells.length > 0);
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
    this.#layout?.write({ windows: this.#windows(), free: this.#surface.free, grid: this.#grid(), boxes }, (flow) => this.#live.has(flow));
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
    for (const { target: { flow: path }, flow } of this.#views.values()) {
      if (path === undefined || !flow) continue;
      flow.grouping.update();
      flow.wiring.placed(this.#layout!.boxes(path));
      flow.wiring.draw();
    }
    // While there is no file, or none that can be read, they stand as they do.
    if (this.#layout!.trouble === undefined && this.#project!.file(LAYOUT)) this.#setFree(this.#layout!.free);
    if (this.#layout!.grid.length > 0) this.#surface.grid = gridOf(this.#layout!.grid);
    void this.#live.rebuild();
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

  /** Nothing opens when there is no such flow or file. The caller has the flow built. */
  #open(target: Target, placed?: Placed): boolean {
    const flow = target.flow === undefined ? undefined : flowAt(target.flow);
    if (flow ? !this.#live.has(flow.path) : !this.#std.has(target.file!) && !this.#project?.file(target.file!)) return false;
    const key = keyOf(target);
    const around = {
      format: (path: string) => void this.#format(path),
      openFlow: (path: string) => void this.#show({ flow: path }),
      open: (file: string, line: number) => this.reveal({ file, line, col: 1, end_line: line, end_col: 1 }),
      fill: () => this.#surface.fill(key, !this.#surface.filled(key)),
      close: () => this.#leave(key),
      knobs: this.#knobHands,
      columns: () => this.#live.columns(flow!.path),
      alone: (box: string, on: boolean) => this.#live.hearAlone(this.#live.model(flow!.path), box, on),
      hue: (of: string) => this.#hues.get(of),
      composer: () => this.#live.composer(this.#live.model(flow!.path)),
      screen: () => this.#live.screen(this.#live.model(flow!.path)),
      time: this.#time,
      sound: this.#sound,
      tables: (code: CodePane) => this.#codeHands(this.#live.model(flow!.path), code),
      changed: () => { this.#drawSound(); this.#drawFamily(); this.#drawLegend(); this.#lineScopes.update(); this.#codeLinks.update(); this.#copyMarks.update(); },
      ...(target.flow !== undefined && { export: this.#exportChoice(() => target.flow) }),
    };
    if (flow) {
      const model = this.#live.model(flow.path);
      if (placed?.face) model.setFace(placed.face);
      model.eye = this.eye;
      model.eyed = (eye) => globalThis.localStorage?.setItem(EYE_KEY, eye === 'heights' ? '1' : '0');
      model.watch(this.#scopes);
      const code = this.#pane(flow.file, { model });
      const grouping = new Grouping(flow.path, {
        check: () => this.#check,
        kept: () => this.#layout?.groups(flow.path),
        keep: (groups) => this.#layout?.setGroups(flow.path, groups),
      });
      this.#views.set(key, flowView(flow, model, code, new WiringFace(flow.path, model, code, this.#site(flow, code, grouping)), grouping, around));
    } else {
      this.#views.set(key, fileView(target.file!, this.#pane(target.file!, {}), around));
    }
    this.#left.delete(key);
    const view = this.#views.get(key)!;
    this.#drawOutput(view);
    this.#surface.add(key, view.element, placed);
    if (flow && codeShown(view)) view.code.revealFlow(flow.name);
    return true;
  }

  /** The line of its sound stands where the code says what goes out. */
  #drawOutput({ target, flow }: WindowView): void {
    const shape = this.#check.shapes.find((s) => s.path === target.flow);
    // While the body cannot be read, it stays where it was.
    if (shape?.read) flow?.shape(shape);
  }

  /** The flows that are on the screen, from the front to the back. */
  #shownModels(): FlowWindow[] {
    return this.#inOrder().flatMap((v) => v.flow?.model ?? []);
  }

  /** By hand: it opens again where it was. What was typed in it stays in the project. */
  #leave(key: string): void {
    this.#left.set(key, { ...this.#views.get(key)!.target, ...this.#surface.place(key)! });
    this.#close(key);
    this.#keepPlaces();
  }

  /** To another window by the keys, or away with this one. */
  #step(key: string, step: Step): boolean {
    const { spots } = this.#surface;
    const to = step === 'close' ? heirOf(spots, key) : windowAt(spots, key, step);
    if (step === 'close') this.#leave(key);
    if (to === undefined) return step === 'close';
    this.#surface.show(to);
    focusOn(this.#views.get(to)!);
    return true;
  }

  /** The window that has this editor, also in a box of its diagram. */
  #holder(pane: CodePane): [string, WindowView] | undefined {
    return [...this.#views].find(([, v]) => v.code === pane || v.flow?.wiring.panes.includes(pane));
  }

  async #quit(pane: CodePane, save: boolean): Promise<void> {
    if (save) {
      await this.save();
      if (this.#project?.unsaved(pane.path)) return;
    }
    const [key, view] = this.#holder(pane) ?? [];
    if (view && view.code !== pane) view.flow!.wiring.shutPane(pane);
    else if (key !== undefined) this.#step(key, 'close');
  }

  #close(key: string): void {
    const view = this.#views.get(key);
    if (!view) return;
    this.#views.delete(key);
    view.close();
    this.#surface.remove(key);
    this.#drawSound();
    // Nobody builds the flow of the window any more.
    this.#copyMarks.update();
  }

  /** What the diagram of a flow needs of the page. */
  #site({ path, file }: { path: string; file: string }, code: CodePane, grouping: Grouping): Site {
    const app = this;
    return {
      grouping,
      get check() { return app.#check; },
      text: (of) => this.#project?.file(of)?.text,
      recheck: () => this.#live.recheck(),
      trial: (of, text) => this.#trial({ [of]: text }),
      hear: () => this.#live.hear(),
      say: (trouble) => this.#say(trouble),
      pane: (of, whose) => this.#pane(of, whose),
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

  /** Why the project would be no program with these texts. */
  async #trial(files: Tree): Promise<string | undefined> {
    const { diagnostics, error, exit } = await this.#compiler.request({ cmd: 'check', files: { ...this.#project!.tree(), ...files } });
    return diagnostics?.[0]?.message ?? (diagnostics ? undefined : error ?? `終了コード ${exit}`);
  }

  // ---- the lines of the code that are in other faces too (KT-45) ----

  #seenInFaces(): Seen {
    const { shapes, files, flows } = this.#check;
    // The windows that are there, and then those of what is exported.
    const order = [...new Set([...this.#shownModels().map((m) => m.flow), ...flows.filter((f) => f.exported).map((f) => f.path)])];
    const known = new Map<string, TableSet[]>();
    const setsOf = (flow: string) => {
      if (!known.has(flow)) known.set(flow, tablesOf(flow, shapes, files));
      return known.get(flow)!;
    };
    return {
      lines: (flow) => this.#live.linesOf(flow),
      reader: (table) => {
        for (const flow of order) {
          const set = setsOf(flow).find((one) => one.tables.some((t) => nameOfTable(t) === table));
          if (set) return { flow, set };
        }
        return undefined;
      },
      unseen: this.#layout?.unseen ?? [],
    };
  }

  #goLink({ flow, spot }: Link): void {
    const view = this.#show({ flow })?.flow;
    if (!view) return;
    view.model.setFace(spot.face);
    if (spot.face === 'mixer') view.mixer.show(spot.id);
    else view.timeline.show(spot);
  }

  #codeHands(flow: FlowWindow, code: CodePane): ReturnType<Around['tables']> {
    const desk = new TableDesk(() => flow.flow, code, {
      files: () => this.#project?.tree() ?? {},
      shapes: () => this.#check.shapes,
      // It is not seen: only its steps back are wanted.
      writer: (file) => this.#pane(file, {}),
      hear: () => void this.#live.hear(),
    });
    const project = this.#project!;
    const paper = {
      compiler: this.#compiler,
      check: () => this.#check,
      text: (file: string) => this.#project?.file(file)?.text,
      recheck: () => this.#live.recheck(),
      trial: (files: Tree) => this.#trial(files),
      write: (file: string, text: string, others: Tree) => {
        for (const path of Object.keys(others)) if (!project.file(path)) project.put(path, '');
        this.#joint.add(project, file, text, others);
        desk.rewrite(file, text);
      },
      put: (file: string, text: string) => project.put(file, text),
      say: (trouble: string | undefined) => this.#say(trouble),
      tempo: () => ({ tempo: this.#time.tempo, meter: this.#time.meter }),
    };
    const revealAt = (file: string, at: number) => {
      const pane = file === code.path ? code : this.#showFile(file)?.code;
      if (pane === code) flow.setFace('code');
      pane?.go(at, at);
    };
    return {
      foresight: new Foresight(flow, this.#live.composer(flow), paper),
      workshop: new Workshop(() => flow.flow, {
        ...paper,
        hear: () => this.#live.hear(),
        unseen: { all: () => this.#layout?.unseen ?? [], set: (all) => { this.#layout?.setUnseen(all); this.#codeLinks.update(); this.#drawSaved(); } },
      }),
      revealAt,
      next: (again) => desk.next(again),
      undoIfLast: (again) => desk.undoIfLast(again),
      tables: () => desk.tables(),
      write: (table, row, changes) => desk.write(table, row, changes),
      undo: (again) => desk.undo(again),
      reveal: (table) => revealAt(table.file, table.from),
      close: () => desk.close(),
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

  #knobHands: KnobHands = {
    kept: (model) => {
      this.#live.keepKnobs(model);
      this.#drawFrame();
    },
    asDefault: async (model, knob) => {
      const trouble = await this.#live.asDefault(model, knob, (text) => this.#inOrder().find((v) => v.flow?.model === model)?.code.replace(text));
      this.#drawFrame();
      if (trouble !== undefined) this.#say(trouble);
    },
  };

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
    await this.#live.recheck();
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

  #pane(path: string, whose: First): CodePane {
    const pane: CodePane = new CodePane(this.#std.get(path) ?? this.#project!, this.#makeEditor, {
      complete: (...asked) => this.#completer.at(...asked),
      look: async (of, at) => (isStd(of) ? undefined : lookAt(this.#compiler, this.#project!.tree(), of, at)),
      number: (of, at) => this.#live.number(of, at),
      knobs: () => this.#numberKnobs,
      define: (of, at) => void this.#define(pane, of, at),
      back: () => void this.#back(),
      save: () => void this.save(),
      quit: (save) => void this.#quit(pane, save),
      step: (step) => {
        const [key] = this.#holder(pane) ?? [];
        if (key !== undefined) this.#step(key, step);
      },
      readonly: isStd(path),
    }, path);
    pane.mark(this.#check.diagnostics);
    pane.colour(this.#check, this.#speedColours);
    this.#lineScopes.add(pane, whose);
    this.#codeLinks.add(pane);
    this.#copyMarks.add(pane);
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

  /** Only where the colours are, and in a bar that is there anyway: nothing on the screen moves for it. */
  #drawLegend(): void {
    const seen = this.#speedColours || [...this.#views.values()].some((v) => v.flow?.model.face === 'diagram');
    set(this.#legend, { hidden: !seen });
  }

  /** What is laid over the code, each with its switch. */
  #overCode(): HTMLElement {
    const speeds = switchOf(SPEEDS_KEY, '速さの色', 'コードの行の左端に、その行が計算される速さの色を付ける', this.#speedColours, (on) => {
      this.#speedColours = on;
      this.#drawLegend();
      for (const pane of this.#panes()) pane.colour(this.#check, on);
    });
    return h('span', { class: 'over', role: 'group', 'aria-label': 'コードに重ねる物' },
      switchOf(KNOBS_KEY, '数のつまみ', 'コードの中の数にマウスを止めると、つまみが出る。カーソルのある数は ⌘I / Ctrl+I で出して、j・k で細かく、h・l で大きく回し、もう一度で閉じる', this.#numberKnobs, (on) => { this.#numberKnobs = on; }),
      switchOf(SCOPES_KEY, '波形', '鳴っている flow の音の大きさと、コードの行ごとの値と波形を見せる', this.#scopes, (on) => {
        this.#scopes = on;
        for (const { flow } of this.#views.values()) flow?.model.watch(on);
        this.#lineScopes.update();
      }),
      switchOf(LINKS_KEY, 'つながり', '「並び」や「ミキサー」にも出ている行の後ろに、印を付ける。押すと、そこへ飛ぶ', this.#links, (on) => {
        this.#links = on;
        this.#codeLinks.update();
      }),
      speeds);
  }

  #vimView(): HTMLElement {
    return switchOf(VIM_KEY, 'vim', 'コードの面を vim のキーで使う', this.#vim, (on) => {
      this.#vim = on;
      for (const pane of this.#panes()) this.#setVim(pane);
    });
  }

  reveal(span: Diagnostic['span']): void {
    if (this.#project?.file(span.file)) this.#showFile(span.file)?.code.reveal(span);
  }

  // ---- to where a name is declared ----

  async #define(pane: CodePane, path: string, at: number): Promise<void> {
    if (isStd(path)) return;
    const project = this.#project!;
    const files = project.tree();
    const found = await declared(this.#compiler, files, path, at);
    if (this.#project !== project) return;
    if (!found) return this.#say(undefined, 'ここには、定義の分かる名前がありません');
    if (!await this.#stands(found.path) || this.#project !== project) return;
    const { from, to } = rangeIn((this.#std.get(found.path) ?? project).file(found.path)?.text ?? '', found.range);
    // It is the declaration itself.
    if (found.path === path && from <= at && at <= to) return;
    this.#say();
    this.#trail.leave({ path, at });
    (found.path === path ? pane : this.#showFile(found.path)?.code)?.go(from, to);
  }

  /** Whether the file can be shown. One of std is asked for the first time. */
  async #stands(path: string): Promise<boolean> {
    if (!isStd(path) || this.#std.has(path)) return true;
    const project = this.#project;
    const text = await stdText(this.#compiler, path);
    if (text === undefined || this.#project !== project) return false;
    this.#std.set(path, await Project.open(new MemoryFolder(STD, { [path]: text })));
    return true;
  }

  /** To a line that copies. The columns are those of what was built for the ear. */
  async #goCopy({ file, line }: Span): Promise<void> {
    if (await this.#stands(file)) this.#showFile(file)?.code.reveal({ line, col: 1, end_line: line, end_col: 1 });
  }

  #back(): void {
    const step = this.#trail.back(({ path }) => this.#project?.file(path) !== undefined);
    if (step) this.#showFile(step.path)?.code.go(step.at, step.at);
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
      void this.#live.recheck().then(() => this.#say('検査の後で字が変わっていたので、当てませんでした。検査し直したので、もう一度選んでください'));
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

  // ---- the time ----

  /** Plays or stops the song. When nothing sounds that could hear it, a flow begins: the nearest one that asks for the time. */
  async #toggle(): Promise<void> {
    const time = this.#time;
    if (time.playing) return time.stop();
    await this.#attempt('再生できません', async () => {
      const models = this.#shownModels();
      if (!models.some((m) => m.wanted)) {
        const model = models.find((m) => m.table && hearsTime(m.table)) ?? models[0];
        await model?.play();
        // Its own window says why.
        if (model && !model.sounding) return;
        // A voice fades in, and the first note belongs behind that.
        if (model) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await time.play();
    });
  }

  // ---- the keys of the page ----

  /**
   * Before anything on the page hears it: Ctrl+W and the key after it go from window to window (KT-34). An editor
   * with the keys of vim does it by itself, and in a field Ctrl+W is of the field.
   */
  keyFirst(e: KeyboardEvent): void {
    if (e.isComposing || ['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
    // With a Japanese input method on, the key may have another letter.
    const name = /^[ -~]/.test(e.key) ? e.key : /^Key(.)$/.exec(e.code)?.[1]?.toLowerCase() ?? e.key;
    const isIt = e.ctrlKey && !e.metaKey && !e.altKey && name.toLowerCase() === 'w';
    const waiting = this.#waiting;
    const take = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (waiting) {
      if (isIt && e.repeat) return take();
      waiting.end();
      if (e.metaKey) return waiting.back();
      take();
      const step = STEPS[e.ctrlKey ? name.toLowerCase() : name];
      if (step === undefined || !this.#step(this.#front!, step)) waiting.back();
      return;
    }
    const at = e.target as Element;
    const pane = this.#panes().find((p) => p.element.contains(at));
    if (!isIt || this.#front === undefined || (this.#vim && at.closest?.('.cm-content')) || at.closest?.('textarea, select, input:not([type=range], [type=checkbox])')) return;
    take();
    const { element } = this.#views.get(this.#front)!;
    const end = () => {
      this.#waiting = undefined;
      element.classList.remove('waiting');
      element.removeEventListener('blur', end);
    };
    this.#waiting = { end, back: () => (pane ? pane.focus() : (at as HTMLElement).focus?.()) };
    element.classList.add('waiting');
    // Out of the text, where an input method would catch the next key.
    element.focus({ preventScroll: true });
    element.addEventListener('blur', end);
  }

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
    if (e.type === 'keydown' && here?.flow?.model.face === 'timeline' && here.flow.timeline.key(e, command)) {
      e.preventDefault();
      return;
    }
    if (e.type === 'keydown' && command && e.code === 'KeyS') {
      e.preventDefault();
      void this.save();
    } else if (e.type === 'keydown' && (command && e.shiftKey && e.key === 'Enter' || e.code === 'Space' && !command && !e.altKey && !(e.target as Element).closest?.('input, select, textarea, button, [contenteditable], [role=slider]'))) {
      e.preventDefault();
      if (!e.repeat) void this.#toggle();
    } else if (e.type === 'keydown' && command && e.key === 'Enter') {
      e.preventDefault();
      const model = (here?.flow ?? views.find((v) => v.flow)?.flow)?.model;
      if (model) void (model.wanted ? model.stop() : model.play());
    } else if (e.type === 'keydown' && command && e.code === 'KeyZ' && here?.flow?.model.face === 'mixer' && !(e.target as Element).closest?.('input:not([type=range])')) {
      e.preventDefault();
      if (!here.flow.undoIfLast(e.shiftKey)) void here.flow.wiring.undo(e.shiftKey);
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

  get #check(): CheckResult { return this.#live.check; }

  #checked(before: CheckResult): void {
    const result = this.#check;
    this.#children = childrenIn(result.shapes);
    // Each flow keeps its colour while the project is open. The angle sets each one far from those before it.
    for (const { path } of result.flows) if (!this.#hues.has(path)) this.#hues.set(path, Math.round(30 + 137.5 * this.#hues.size) % 360);
    for (const pane of this.#panes()) {
      pane.mark(result.diagnostics);
      if (!result.failure) pane.colour(result, this.#speedColours);
    }
    if (!result.failure) for (const view of this.#views.values()) {
      view.flow?.grouping.update();
      view.flow?.wiring.draw();
      view.flow?.mixer.update();
      this.#drawOutput(view);
    }
    this.#drawErrors();
    if (result.flows !== before.flows) this.#drawFrame();
    this.#drawFamily();
    this.#lineScopes.update();
    this.#codeLinks.update();
    this.#copyMarks.update();
  }

  #drawAll(): void {
    this.#drawFrame();
    this.#drawErrors();
    this.#drawSound();
  }

  #drawSound(): void {
    this.#devices.update();
    set(this.#silence, { disabled: !this.#time.playing && !this.#shownModels().some((m) => m.wanted) });
  }

  #drawSaved(): void {
    const project = this.#project;
    set(this.#save, { disabled: !project?.paths.some((p) => project.unsaved(p)) });
  }

  /** The names, the unsaved marks and the questions. */
  #drawFrame(): void {
    const project = this.#project;
    put(this.#title, project?.name ?? '');
    this.#drawSaved();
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
      h('ul', {}, ...files.map(file)), this.#readyParts(project));
  }

  #readyParts(project: Project): HTMLElement | false {
    const free = Object.entries(this.#ready).filter(([path]) => !project.file(path));
    if (free.length === 0) return false;
    const choice = h('select', { 'aria-label': '見本の部品を足す', title: '見本のファイルを、それが使う物と一緒に、このプロジェクトに写す', onchange: () => {
      const path = choice.value;
      choice.value = '';
      if (path) void this.#takePart(path);
    } }, h('option', { value: '' }, '＋ 見本の部品'), ...free.map(([path, text]) => h('option', { value: path }, `${path}: ${/^\/\/! (.*?)。/.exec(text)?.[1] ?? ''}`)));
    return choice;
  }

  /** One line under the header: a trouble, or the files that wait for a choice. */
  #say(trouble?: string, news?: string): void {
    const project = this.#project;
    if (this.#mended && ![...this.#mended].every(([path, { after }]) => project?.file(path)?.text === after)) this.#mended = undefined;
    const mended = this.#mended;
    put(this.#notice,
      mended && h('p', {}, `${mended.size} 個のファイルを直しました: ${[...mended.keys()].join('、')}`,
        h('button', { onclick: () => { for (const [path, { before }] of mended) project!.edit(path, before); this.#say(); } }, '全て元に戻す')),
      this.#sound.news !== undefined && h('p', { class: 'bad' }, this.#sound.news, h('button', { onclick: () => this.#sound.dismiss() }, '閉じる')),
      trouble && h('p', { class: 'bad' }, trouble),
      news && h('p', {}, news, h('button', { onclick: () => this.#say() }, '閉じる')),
      this.#live.knobTrouble !== undefined && h('p', { class: 'bad' }, `${KNOBS} を読めないので、つまみの位置は保存しません（${this.#live.knobTrouble}）。このファイルを直すか消すと、また保存します。`),
      this.#time.trouble !== undefined && h('p', { class: 'bad' }, `${SONG} を読めないので、テンポ、くり返し、ノートは保存しません（${this.#time.trouble}）。このファイルを直すか消すと、また保存します。`),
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
      type: 'number', min: 0, max: 60, step: 0.5, value: this.#live.wait / 1000,
      onchange: () => { this.#live.wait = storeWait(wait.valueAsNumber); },
    });
    put(this.#errors,
      h('div', { class: 'bar' },
        h('h2', {}, diagnostics.length ? `誤り ${diagnostics.length}` : this.#project ? '誤りはありません' : ''),
        this.#legend,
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

/** A switch that this browser keeps. */
function switchOf(key: string, label: string, title: string, on: boolean, turn: (on: boolean) => void): HTMLElement {
  const box = h('input', { type: 'checkbox', checked: on, onchange: () => {
    globalThis.localStorage?.setItem(key, box.checked ? '1' : '0');
    turn(box.checked);
  } });
  return h('label', { class: `switch-of ${key.split('.')[1]}`, title }, box, label);
}

/** A text that this browser keeps, for what is no part of the screen. */
const drawer = (key: string) => ({
  read: () => globalThis.localStorage?.getItem(key),
  write: (text: string) => globalThis.localStorage?.setItem(key, text),
});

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
