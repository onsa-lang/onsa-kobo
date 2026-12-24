// The timeline of a flow (KT-36): a row for each input that takes notes and for each knob that has a line, and one of
// them on the bars. A hand puts the notes on the keys; what it does to them is in `note-edit.ts`, and what comes of it
// in `Composer`. The line of a knob is in `line-view.ts`. The tables of the code that the flow reads have a row too, and
// are in `table-view.ts`.
import type { Point } from '../audio/lines.ts';
import type { Note } from '../audio/notes.ts';
import { noteOff, noteOn } from '../audio/notes.ts';
import type { Knob } from '../audio/table.ts';
import { MIDI_MESSAGE } from '../audio/table.ts';
import { LEAST, endOf, louder, onLine, shifted, stretched, together } from '../project/note-edit.ts';
import type { Composer } from '../window/composer.ts';
import type { FlowWindow } from '../window/flow-window.ts';
import type { Foresight } from '../window/foresight.ts';
import type { Transport } from '../window/transport.ts';
import { placeOf } from '../window/transport.ts';
import type { Hold } from './drag.ts';
import { drag } from './drag.ts';
import { h, put, seek, set, svg } from './dom.ts';
import { cornersOf, lineView } from './line-view.ts';
import { eachFrame } from './scope-view.ts';
import type { TableHands } from './table-view.ts';
import { smallOf, tableView } from './table-view.ts';
import type { TableSet } from '../wiring/tables.ts';
import { nameOfTable } from '../wiring/tables.ts';
import type { Spot } from '../wiring/links.ts';
import type { Workshop } from '../window/workshop.ts';
import { undoIn } from '../window/turns.ts';

export interface TimelineFace {
  element: HTMLElement;
  /** The build, the notes, the time or the face is another. */
  update(): void;
  /** Another row is the one that is seen. */
  show(spot: Extract<Spot, { face: 'timeline' }>): void;
  /** True when the key was one of this face. */
  key(e: KeyboardEvent, command: boolean): boolean;
  focus(): void;
  close(): void;
}

/** The tables are in the code, and so is what a hand does to them. */
export interface CodeHands extends Omit<TableHands, 'hide'> {
  tables(): TableSet[];
  foresight: Foresight;
  workshop: Workshop;
  /** To the line of a box or of an input. */
  revealBox(id: string): void;
  /** The place in a file, which may be another one. */
  revealAt(file: string, at: number): void;
  next(again: boolean): number | undefined;
  undo(again: boolean): void;
  close(): void;
}

/** Of the parts that play: one that is not there yet. */
const NEW = '+';
/** Pixels. */
const ROW = 14;
const STRENGTHS = 56;
/** From the right end of a note: there the hand makes it longer. */
const EDGE = 8;
/** Of a quarter note. */
const WIDTHS = [12, 18, 24, 36, 48, 72, 96, 144, 216, 320];
const GRIDS: [number, string][] = [[1, '4 分'], [1 / 2, '8 分'], [1 / 3, '8 分 3 連'], [1 / 4, '16 分'], [1 / 6, '16 分 3 連'], [1 / 8, '32 分'], [0, 'なし']];
const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const BLACK = new Set([1, 3, 6, 8, 10]);
const nameOf = (key: number): string => `${NAMES[key % 12]}${Math.floor(key / 12) - 1}`;

/** What was copied last, from its first beat on. It goes from one window to another. */
let copied: readonly Note[] = [];

export function timelineFace(model: FlowWindow, composer: Composer, time: Transport, groupOf: (box: string) => { name: string; hue: number } | undefined, code: CodeHands): TimelineFace {
  let input: string | undefined;
  /** The id of the knob whose line is shown in the place of the notes. */
  let curve: string | undefined;
  /** The box whose notes are shown: they come from the code, and no hand moves them. */
  let rule: string | undefined;
  /** The name of what is turned from code into notes or back: it is shown again as what it has become. */
  let follows: { name: string; as: 'notes' | 'rule' } | undefined;
  /** The flow whose tables are shown in the place of both. */
  let reads: string | undefined;
  let chosen = new Set<Note>();
  /** Under a hand: the notes as they will be when it lets go. */
  let draft: { still: readonly Note[]; moved: readonly Note[] } | undefined;
  let grid = 1 / 4;
  let width = 48;
  /** Of the note that was made or changed last. */
  let [usual, strength] = [grid, 100];
  /** The key that sounds because a hand is on it. */
  let trying: number | undefined;

  // ---- its parts ----

  const lanes = h('div', { class: 'lanes' });
  const grids: HTMLSelectElement = h('select', { 'aria-label': '升目', onchange: () => { grid = Number(grids.value); draw(); } },
    ...GRIDS.map(([value, label]) => h('option', { value, selected: value === grid }, label)));
  const wider = (step: number) => h('button', { 'aria-label': step > 0 ? '広げる' : '縮める', onclick: () => zoom(step) }, step > 0 ? '＋' : '−');
  const rolls: HTMLElement[] = [];
  const hint = h('span', { class: 'note' });
  const fresh: HTMLSelectElement = h('select', { 'aria-label': 'つまみの線を足す', title: '曲に沿って、つまみを動かす', onchange: () => {
    const knob = knobOf(fresh.value);
    fresh.value = '';
    if (!knob) return;
    if (!composer.points[knob.id]) composer.setLine(knob.id, [[0, Number(model.value(knob).toPrecision(7))]]);
    chooseLine(knob.id);
  } });
  const count: HTMLInputElement = h('input', { type: 'number', min: 1, step: 1, 'aria-label': '写す小節の数' });
  const turned = h('span', { class: 'turn', hidden: true }, '頭から', count, '小節を', h('button', { title: 'この箱をコードから外し、出すはずのノートを、手で直せる並びにする。音は変わらない', onclick: () => {
    if (rule !== undefined) follows = { name: rule, as: 'notes' };
    if (rule !== undefined) void code.foresight.toNotes(rule, Math.max(1, Math.round(count.valueAsNumber || 1)) * time.bar);
  } }, 'ノートに写す'));
  const bake = h('button', { hidden: true, title: '並びを、別のファイルの部品にする。書き出す C や WASM にも入る。音は変わらない', onclick: () => {
    if (input !== undefined) follows = { name: input, as: 'rule' };
    if (input !== undefined) void code.foresight.toCode(input);
  } }, 'コードにする');
  const line = lineView(model, composer, time, { width: () => width, grid: () => grid, beats: () => long() });
  rolls.push(h('label', {}, '升目', grids), h('span', { class: 'zoom', role: 'group', 'aria-label': '横の幅' }, '幅', wider(-1), wider(1)));
  const table = tableView({ reveal: (one) => code.reveal(one), hide(one) { code.workshop.hide(one); update(); }, write(...what) { code.write(...what); update(); } });
  /** The name that the row on the screen has in the code. */
  const named = (): string | undefined => (reads !== undefined ? code.workshop.boxOf(reads) : curve !== undefined ? /^\.(\w+)\./.exec(curve)?.[1] ?? knobOf(curve)?.input : rule ?? input);
  const toCode = h('button', { title: 'この行の元になった、コードの行を見る', onclick: () => {
    const name = named();
    if (name !== undefined) code.revealBox(name);
  } }, 'コードの行');

  // ---- what Kobo writes into the code (KT-44) ----

  const make = async (...what: Parameters<Workshop['make']>) => {
    const made = await code.workshop.make(...what);
    if (made === undefined) return;
    // The sound of it comes later, and with it the row.
    if (what[0].do === 'notes') follows = { name: made, as: 'notes' };
    const flow = what[0].do === 'grid' ? code.tables().find((s) => code.workshop.boxOf(s.flow) === made)?.flow : undefined;
    if (flow !== undefined) chooseTables(flow);
    update();
  };
  const grid2: HTMLSelectElement = h('select', { 'aria-label': '升目を足す', title: '数の表と、それを拍に合わせて読む部品を、新しいファイルに書く', onchange: () => {
    const kind = grid2.value as 'steps' | 'melody';
    grid2.value = '';
    void make({ do: 'grid', kind });
  } }, h('option', { value: '' }, '＋ 升目'), h('option', { value: 'steps' }, '入り切りの列（ドラムなど）'), h('option', { value: 'melody' }, '音の高さの列（メロディなど）'));
  const nearly = h('div', {});
  const about = h('details', { class: 'about' }, h('summary', {}, 'ここに出る物'), h('ul', {},
    h('li', {}, h('code', {}, 'midi.Message at event'), ' の入力は、手でノートを置く行になります'),
    h('li', {}, h('code', {}, 'midi.Message'), ' を出す箱は、鳴らす前からノートが見えます'),
    h('li', {}, 'flow が読む、数か Bool の並び（', h('code', {}, 'const'), '）は、升目になります')), nearly);
  const adds = h('div', { class: 'adds' }, h('button', { title: 'この flow に、midi.Message の入力を書き足す', onclick: () => void make({ do: 'notes' }) }, '＋ ノートの入力'), grid2, about);
  /** What the row on the screen plays is heard by nobody yet. */
  const source: HTMLSelectElement = h('select', { 'aria-label': '音源をつなぐ', onchange: () => {
    const name = named();
    const into = source.value;
    source.value = '';
    if (name !== undefined && into) void make({ do: 'source', from: name, into: into === NEW ? null : into });
  } });
  const silent = h('span', { class: 'silent-row', hidden: true }, 'まだ、どこにもつながっていません', source);
  let offeredSources = '';
  const drawSource = () => {
    const flows = code.workshop.sounders(named());
    set(silent, { hidden: !flows });
    const form = JSON.stringify(flows?.map((f) => f.path));
    if (!flows || form === offeredSources) return;
    offeredSources = form;
    put(source, h('option', { value: '' }, '音源をつなぐ'), ...flows.map((f) => h('option', { value: f.path }, f.name)), h('option', { value: NEW }, '簡単な音源を書いて、つなぐ'));
  };
  let nearForm = '';
  const drawNear = () => {
    const { events, tables } = code.workshop.others();
    const { unseen } = code.workshop;
    const form = JSON.stringify([events, tables, unseen]);
    if (form === nearForm) return;
    nearForm = form;
    put(nearly,
      events.length + tables.length > 0 && h('h3', {}, '出ていない物'),
      events.length + tables.length > 0 && h('ul', {}, ...events.map(({ name, text }) => h('li', {}, h('button', { class: 'plain', title: 'コードのその行を見る', onclick: () => code.revealBox(name) }, name), ` ${text}`)),
        ...tables.map((t) => h('li', {}, h('button', { class: 'plain', title: 'コードのその行を見る', onclick: () => code.revealAt(t.file, t.from) }, t.name), ` ${t.why}`))),
      unseen.length > 0 && h('h3', {}, '出さないと決めた表'),
      unseen.length > 0 && h('ul', {}, ...unseen.map((name) => h('li', {}, name, ' ', h('button', { onclick: () => { code.workshop.show(name); update(); } }, '戻す')))));
  };

  const tools = h('div', { class: 'roll-tools' }, ...rolls, fresh, line.typed, turned, bake, toCode, silent, hint);
  const none = h('p', { class: 'note none' });

  const bars = h('div', { class: 'bars-of' });
  const loop = h('div', { class: 'loop' });
  const [rulerHead, fieldHead] = [h('i', { class: 'playline' }), h('i', { class: 'playline' })];
  const ruler = h('div', { class: 'ruler', title: '押すと、そこへ飛びます。横に引くと、その間をくり返します' }, loop, bars, rulerHead);
  const keys = h('div', { class: 'piano', 'aria-hidden': 'true' });
  const band = h('div', { class: 'choice', hidden: true });
  const notes = h('div', {});
  const field = h('div', { class: 'field', tabindex: '0', role: 'application' }, notes, band, fieldHead);
  const strengths = h('div', { class: 'strengths', title: '強さ。上下に引いて変えます' });
  const low = h('div', { class: 'nook low' }, '強さ');
  const sheet = h('div', { class: 'sheet' },
    h('div', { class: 'nook' }), ruler, keys, field, low, strengths, line.scale, line.field);
  const element = h('div', { class: 'timeline-face' }, lanes, adds, tools, none, table.element, sheet);
  for (let key = 127; key >= 0; key--) keys.append(h('div', { class: BLACK.has(key % 12) ? 'black' : '', 'data-key': key }, key % 12 === 0 && nameOf(key)));

  /** By note: one that stays the same keeps its elements, and the hand that is on it. */
  const drawn = new Map<Note, { note: HTMLElement; strength: HTMLElement }>();
  const under = new WeakMap<Element, Note>();

  // ---- drawing ----

  const inputs = (): string[] => (model.table?.events?.inputs ?? []).filter((e) => e.ty === MIDI_MESSAGE).map((e) => e.name);
  /** Those that a line can move. A number of a part is one too. */
  const knobs = (): Knob[] => [...model.knobs.filter((k) => k.ranged), ...model.inner.filter((k) => k.ranged)];
  const knobOf = (id: string): Knob | undefined => knobs().find((k) => k.id === id);
  /** `drums_ch.level` for a number of a part. */
  const nameOfKnob = (id: string) => id.replace(/^\./, '');
  const now = (): readonly Note[] => (rule !== undefined ? code.foresight.notes(rule) : input === undefined ? [] : composer.of(input));
  /** The beats that there is room for: some empty bars after the last note. A rule has no last one. */
  const long = (): number => {
    const { bar } = time;
    const last = Math.max(0, time.loop.to, ...[...Object.values(composer.notes).flat(), ...draft?.moved ?? []].map(endOf), ...Object.values(composer.points).map((points) => points.at(-1)?.[0] ?? 0));
    return Math.max(16, Math.ceil(last / bar - 1e-6) + 4) * bar;
  };

  const place = (note: Note, picked: boolean) => {
    const [at, length, key, velocity] = note;
    let own = drawn.get(note);
    if (!own) {
      own = { note: h('div', { class: 'placed' }), strength: h('div', { class: 'strength' }) };
      drawn.set(note, own);
      under.set(own.note, note);
      under.set(own.strength, note);
    }
    const words = `${nameOf(key)}、${placeOf(at, time.meter)} から ${Number(length.toFixed(3))} 拍、強さ ${velocity}`;
    set(own.note, { style: `left: ${at * width}px; top: ${(127 - key) * ROW}px; width: ${Math.max(3, length * width)}px; --strength: ${velocity / 127}`, title: words, 'data-key': key });
    set(own.strength, { style: `left: ${at * width}px; height: ${100 * velocity / 127}%`, title: `強さ ${velocity}` });
    for (const e of [own.note, own.strength]) e.classList.toggle('chosen', picked);
    return own;
  };

  const drawNotes = () => {
    const [still, moved] = draft ? [draft.still, draft.moved] : [now(), []];
    const all = [...still, ...moved];
    const there = new Set(all);
    for (const note of [...drawn.keys()]) if (!there.has(note)) drawn.delete(note);
    const held = new Set(moved);
    const views = all.map((n) => place(n, held.has(n) || chosen.has(n)));
    put(notes, ...views.map((v) => v.note));
    put(strengths, ...views.map((v) => v.strength));
  };

  const draw = () => {
    const { bar } = time;
    const beats = long();
    const px = beats * width;
    // The finest lines are left out when they would be a grey.
    const lines = grid * width >= 6 ? grid * width : width;
    set(sheet, { style: `--bar: ${bar * width}px; --beat: ${4 / time.meter[1] * width}px; --grid: ${lines}px; --long: ${px}px; --row: ${ROW}px; --low: ${STRENGTHS}px` });
    const every = Math.max(1, 2 ** Math.ceil(Math.log2(36 / (bar * width))));
    put(bars, ...Array.from({ length: Math.ceil(beats / bar / every) }, (_, i) => h('span', { style: `left: ${i * every * bar * width}px` }, String(i * every + 1))));
    showLoop(time.loop.from, time.loop.to, time.loop.on);
    line.draw(curve === undefined ? undefined : knobOf(curve));
    set(field, { 'aria-label': `${rule ?? input ?? ''} のノート。${now().length} 個` });
    drawNotes();
    drawHead();
  };
  const showLoop = (from: number, to: number, on: boolean) => {
    set(loop, { style: `left: ${from * width}px; width: ${(to - from) * width}px` });
    loop.classList.toggle('on', on);
  };

  let seen = true;
  const drawHead = () => {
    const x = time.beat * width;
    for (const head of [rulerHead, fieldHead, line.head]) head.style.transform = `translateX(${x}px)`;
    // It is followed for as long as nobody has scrolled away from it.
    const room = sheet.clientWidth - 44;
    const is = x >= sheet.scrollLeft && x <= sheet.scrollLeft + room;
    if (!is && seen && time.playing && !draft && !line.held() && room > 0) sheet.scrollLeft = Math.max(0, x - 24);
    seen = is || seen && time.playing && room > 0 && x >= sheet.scrollLeft && x <= sheet.scrollLeft + room;
    for (const head of lanes.querySelectorAll<HTMLElement>('.playline')) head.style.left = `${100 * time.beat / long()}%`;
  };
  const run = eachFrame(drawHead);

  /** A row for each input, also for one that the code has no more. */
  const drawLanes = (has: readonly string[], rules: readonly string[], sets: readonly TableSet[]) => {
    const all = Object.entries(composer.notes);
    const lost = all.filter(([name, list]) => list.length > 0 && !has.includes(name));
    const lines = Object.entries(composer.points).filter(([, points]) => points.length > 0);
    // Before the first build it is not known which knobs there are.
    const gone = model.table ? lines.filter(([id]) => !knobOf(id)) : [];
    const beats = long();
    const way = (id: string, points: readonly Point[]) => svg('svg', { viewBox: `0 0 ${beats} 24`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
      svg('polyline', { 'vector-effect': 'non-scaling-stroke', points: cornersOf(points, knobOf(id)!, beats).map(([x, y]) => `${x},${2 + 20 * y}`).join(' ') }));
    const picture = (list: readonly Note[]) => {
      const [low, high] = [Math.min(...list.map((n) => n[2])), Math.max(...list.map((n) => n[2]))];
      return svg('svg', { viewBox: `0 0 ${beats} 24`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
        ...list.map(([at, length, key]) => svg('rect', { x: at, width: length, y: high === low ? 11 : 2 + 18 * (high - key) / (high - low), height: 2 })));
    };
    put(lanes,
      ...has.map((name) => h('button', { class: `lane${groupOf(name) ? ' grouped' : ''}`, style: `--group: ${groupOf(name)?.hue ?? 0}`, 'aria-pressed': reads === undefined && curve === undefined && rule === undefined && name === input ? 'true' : 'false', onclick: () => choose(name) },
        h('span', { class: 'name', title: name }, name), h('span', { class: 'picture' }, picture(composer.of(name)), h('i', { class: 'playline' })))),
      ...rules.map((box) => h('button', { class: `lane of-rule${groupOf(box) ? ' grouped' : ''}`, style: `--group: ${groupOf(box)?.hue ?? 0}`, 'aria-pressed': box === rule ? 'true' : 'false', title: 'コードが出すノート。鳴る前に計算した物', onclick: () => chooseRule(box) },
        h('span', { class: 'name' }, box), h('span', { class: 'picture' }, picture(code.foresight.notes(box)), h('i', { class: 'playline' })))),
      ...lines.filter(([id]) => knobOf(id)).map(([id, points]) => {
        const group = groupOf(knobOf(id)!.input ?? '') ?? groupOf(nameOfKnob(id).split('.')[0]!);
        return h('button', { class: `lane of-knob${group ? ' grouped' : ''}`, style: `--group: ${group?.hue ?? 0}`, 'aria-pressed': reads === undefined && id === curve ? 'true' : 'false', onclick: () => chooseLine(id) },
          h('span', { class: 'name', title: nameOfKnob(id) }, nameOfKnob(id)), h('span', { class: 'picture' }, way(id, points), h('i', { class: 'playline' })));
      }),
      ...sets.map((one) => h('button', { class: 'lane of-table', 'aria-pressed': one.flow === reads ? 'true' : 'false', title: 'コードの表。押すと、升目で直せます', onclick: () => chooseTables(one.flow) },
        h('span', { class: 'name', title: one.flow }, one.name), h('span', { class: 'note' }, smallOf(one)))),
      ...gone.map(([id, points]) => {
        const to: HTMLSelectElement = h('select', { 'aria-label': `${nameOfKnob(id)} の線を移すつまみ`, onchange: () => { if (to.value) composer.giveLine(id, to.value); } },
          h('option', { value: '' }, '別のつまみへ移す'), ...knobs().filter((k) => !composer.points[k.id]).map((k) => h('option', { value: k.id }, nameOfKnob(k.id))));
        return h('div', { class: 'lane lost' }, h('span', { class: 'name', title: nameOfKnob(id) }, nameOfKnob(id)), h('span', { class: 'note' }, `このつまみは、コードにありません（点 ${points.length} 個）`), to, h('button', { onclick: () => composer.setLine(id, []) }, '消す'));
      }),
      ...lost.map(([name, list]) => {
        const to: HTMLSelectElement = h('select', { 'aria-label': `${name} のノートを移す入力`, onchange: () => { if (to.value) composer.give(name, to.value); } },
          h('option', { value: '' }, '別の入力へ移す'), ...has.map((other) => h('option', { value: other }, other)));
        return h('div', { class: 'lane lost' }, h('span', { class: 'name', title: name }, name), h('span', { class: 'note' }, `この入力は、コードにありません（ノート ${list.length} 個）`), has.length > 0 && to, h('button', { onclick: () => composer.drop(name) }, '消す'));
      }));
    set(lanes, { hidden: has.length + rules.length + lines.length + sets.length < 2 && lost.length + gone.length === 0 });
    const form = JSON.stringify([model.knobs, model.inner].map((all) => all.map((k) => [k.id, k.ranged, composer.points[k.id] !== undefined])));
    if (form === offered) return;
    offered = form;
    const free = (all: readonly Knob[]) => all.filter((k) => k.ranged && !composer.points[k.id]).map((k) => h('option', { value: k.id }, nameOfKnob(k.id)));
    const [own, inner] = [free(model.knobs), free(model.inner)];
    put(fresh, h('option', { value: '' }, '＋ つまみの線'), own.length > 0 && h('optgroup', { label: 'この flow のつまみ' }, ...own), inner.length > 0 && h('optgroup', { label: '箱のつまみ' }, ...inner));
    set(fresh, { hidden: own.length + inner.length === 0 });
  };
  let offered = '';

  let asked = false;
  const update = () => {
    const shown = model.face === 'timeline';
    if (!shown) {
      seen = true;
      tryOut(undefined);
      return run(false);
    }
    const has = inputs();
    const { unseen } = code.workshop;
    const sets = code.tables().map((s) => ({ ...s, tables: s.tables.filter((t) => !unseen.includes(nameOfTable(t))) })).filter((s) => s.tables.length > 0);
    const rules = code.foresight.rules();
    code.foresight.look(long());
    if (rule !== undefined && !rules.includes(rule)) [rule, asked] = [undefined, false];
    if (follows?.as === 'notes' && has.includes(follows.name)) [input, rule, curve, reads, follows, asked, chosen] = [follows.name, undefined, undefined, undefined, undefined, false, new Set()];
    if (follows?.as === 'rule' && rules.includes(follows.name)) [rule, follows, asked] = [follows.name, undefined, false];
    if (!sets.some((s) => s.flow === reads)) reads = undefined;
    if (input === undefined || !has.includes(input)) [input, asked] = [has[0], false];
    model.played = input;
    if (curve !== undefined && (!composer.points[curve] || !knobOf(curve))) curve = undefined;
    if (curve === undefined && input === undefined) curve = Object.keys(composer.points).find(knobOf);
    if (model.table && curve === undefined && input === undefined && reads === undefined) rule ??= rules[0];
    if (model.table && curve === undefined && input === undefined && rule === undefined) reads ??= sets[0]?.flow;
    const list = new Set(now());
    chosen = new Set([...chosen].filter((n) => list.has(n)));
    drawLanes(has, rules, sets);
    const some = reads === undefined && (input !== undefined || curve !== undefined || rule !== undefined);
    table.draw(sets.find((s) => s.flow === reads));
    set(sheet, { hidden: !some });
    set(tools, { hidden: !some && reads === undefined && knobs().length === 0 });
    for (const part of rolls) set(part, { hidden: !some });
    if (!some) line.draw(undefined);
    for (const part of [keys, field, strengths, low]) set(part, { hidden: curve !== undefined });
    for (const part of [line.scale, line.field]) set(part, { hidden: curve === undefined });
    sheet.classList.toggle('lined', curve !== undefined);
    sheet.classList.toggle('known', rule !== undefined);
    set(turned, { hidden: !some || rule === undefined });
    if (document.activeElement !== count && rule !== undefined && !asked) count.value = String(Math.max(1, Math.round(time.loop.to / time.bar)));
    set(bake, { hidden: !some || rule !== undefined || curve !== undefined || now().length === 0 });
    put(hint, reads !== undefined ? 'コードの表です。押すと入り切り、数は上下に引くか、二度押して書きます' : curve !== undefined ? '空いた所を押すと点を足し、引くと動きます。⌫ で消します' : rule !== undefined ? 'コードが出すノートで、手では動かせません' : some && '空いた所を押すと足し、右へ引くと長くなります。⌫ で消します');
    set(none, { hidden: some || reads !== undefined });
    put(none, model.table ? 'この flow には、並べる物がまだありません。上の「＋」で足すか、コードに書くと、ここに出ます' : 'flow を読み込んでいます');
    set(toCode, { hidden: named() === undefined });
    drawSource();
    drawNear();
    if (some) draw();
    if (some && (input !== undefined || rule !== undefined) && curve === undefined && !asked && !(rule !== undefined && now().length === 0)) {
      asked = true;
      // To where the notes are.
      const middle = list.size > 0 ? [...list].reduce((sum, n) => sum + n[2], 0) / list.size : 64;
      requestAnimationFrame(() => { sheet.scrollTop = Math.max(0, (127 - middle) * ROW - (sheet.clientHeight - STRENGTHS) / 2); });
    }
    run(time.playing);
  };
  const choose = (name: string) => {
    follows = undefined;
    [input, curve, reads, rule, asked, chosen] = [name, undefined, undefined, undefined, false, new Set()];
    update();
  };
  const chooseRule = (box: string) => {
    [rule, curve, reads, asked, chosen] = [box, undefined, undefined, false, new Set()];
    update();
  };
  const chooseTables = (flow: string) => {
    [reads, curve, rule] = [flow, undefined, undefined];
    update();
    table.focus();
  };
  const chooseLine = (id: string) => {
    [curve, reads, rule] = [id, undefined, undefined];
    update();
    line.field.focus({ preventScroll: true });
  };

  const zoom = (step: number) => {
    const at = WIDTHS[Math.min(WIDTHS.length - 1, Math.max(0, WIDTHS.indexOf(width) + step))]!;
    const left = sheet.scrollLeft / width;
    width = at;
    draw();
    sheet.scrollLeft = left * width;
  };

  // ---- the sound under the hand ----

  /** While the song stands, a key under the hand is heard. While it plays, the notes themselves are. */
  const tryOut = (key: number | undefined) => {
    if (trying === key) return;
    if (trying !== undefined && input !== undefined) model.send(input, noteOff(trying));
    trying = undefined;
    if (rule !== undefined || key === undefined || input === undefined || !model.sounding || time.playing) return;
    model.send(input, noteOn(key, strength));
    trying = key;
  };

  // ---- the hands ----

  const beatAt = (clientX: number) => (clientX - field.getBoundingClientRect().left) / width;
  const keyAt = (clientY: number) => Math.min(127, Math.max(0, 127 - Math.floor((clientY - field.getBoundingClientRect().top) / ROW)));
  /** The hand is off: the notes that it held are part of the others, and stay chosen. */
  const keep = (still: readonly Note[], moved: readonly Note[]) => {
    draft = undefined;
    const all = together(still, moved);
    const first = moved[0];
    if (first) [usual, strength] = [first[1], first[3]];
    chosen = new Set(moved);
    composer.set(input!, all);
  };
  const others = () => now().filter((n) => !chosen.has(n));
  /** Holds what is chosen, and makes other notes of it for as long as the hand moves. */
  const holding = (make: (x: number, y: number) => readonly Note[], tries = false): Hold => {
    const still = others();
    const from = [...chosen];
    let moved: readonly Note[] = from;
    return {
      move(x, y) {
        moved = make(x, y);
        draft = { still, moved };
        if (tries) tryOut(moved[0]?.[2]);
        drawNotes();
      },
      end() {
        tryOut(undefined);
        if (moved.some((n, i) => n.some((v, k) => v !== from[i]?.[k]))) return keep(still, moved);
        draft = undefined;
        drawNotes();
      },
    };
  };

  /** When a note was made: the second press of a double click on it does not take it away again. */
  let made = -Infinity;
  drag(field, (e) => {
    if (input === undefined || rule !== undefined) return undefined;
    field.focus({ preventScroll: true });
    const at = (e.target as Element).closest('.placed');
    const note = at ? under.get(at) : undefined;
    if (note && at) {
      if (e.shiftKey) {
        if (!chosen.delete(note)) chosen.add(note);
        drawNotes();
        return undefined;
      }
      if (!chosen.has(note)) chosen = new Set([note]);
      const from = [...chosen];
      drawNotes();
      const { right, width: wide } = at.getBoundingClientRect();
      const rest = right - e.clientX;
      if (rest >= 0 && rest < Math.min(EDGE, wide / 3)) {
        return holding((x) => stretched(from, onLine(endOf(note) + x / width, grid) - endOf(note) || 0, grid || LEAST));
      }
      const hold = holding((x, y) => {
        // A small shake of the hand is none.
        const beats = Math.abs(x) < 4 ? 0 : onLine(note[0] + x / width, grid) - note[0];
        return shifted(from, beats, -Math.round(y / ROW));
      }, true);
      tryOut(note[2]);
      return hold;
    }
    const [x0, y0] = [e.clientX, e.clientY];
    if (e.shiftKey) {
      const before = new Set(chosen);
      const { left, top } = field.getBoundingClientRect();
      const all = now();
      return {
        move(x, y) {
          const [a, b] = [Math.min(x0, x0 + x), Math.max(x0, x0 + x)];
          const [c, d] = [Math.min(y0, y0 + y), Math.max(y0, y0 + y)];
          set(band, { hidden: false, style: `left: ${a - left}px; top: ${c - top}px; width: ${b - a}px; height: ${d - c}px` });
          const [low, high] = [keyAt(d), keyAt(c)];
          chosen = new Set([...before, ...all.filter((n) => endOf(n) > beatAt(a) && n[0] < beatAt(b) && n[2] >= low && n[2] <= high)]);
          drawNotes();
        },
        end() {
          set(band, { hidden: true });
          drawNotes();
        },
      };
    }
    // A new one.
    const begin = Math.max(0, onLine(beatAt(x0), grid || 1 / 4, Math.floor));
    const key = keyAt(y0);
    const still = now();
    let fresh: Note = [begin, usual, key, strength];
    chosen = new Set();
    const show = () => {
      draft = { still, moved: [fresh] };
      drawNotes();
    };
    show();
    tryOut(key);
    return {
      move(x) {
        if (Math.abs(x) >= 4) fresh = [begin, Math.max(grid || LEAST, onLine(beatAt(x0 + x), grid, Math.ceil) - begin), key, strength];
        show();
      },
      end() {
        tryOut(undefined);
        made = performance.now();
        keep(still, [fresh]);
      },
    };
  });
  field.addEventListener('dblclick', (e) => {
    const note = under.get((e.target as Element).closest('.placed') ?? field);
    if (!note || rule !== undefined || performance.now() - made < 600) return;
    chosen = new Set([note]);
    remove();
  });

  drag(strengths, (e) => {
    const at = (e.target as Element).closest('.strength');
    const note = at ? under.get(at) : undefined;
    if (!note || rule !== undefined) return undefined;
    field.focus({ preventScroll: true });
    if (!chosen.has(note)) chosen = new Set([note]);
    const from = [...chosen];
    drawNotes();
    return holding((_, y) => louder(from, -y * 127 / STRENGTHS));
  });

  drag(keys, (e) => {
    tryOut(keyAt(e.clientY));
    return { move: (_, y) => tryOut(keyAt(e.clientY + y)), end: () => tryOut(undefined) };
  });

  drag(ruler, (e) => {
    const beat = beatAt(e.clientX);
    const line = grid || 1 / 4;
    let span: [number, number] | undefined;
    return {
      move(x) {
        if (!span && Math.abs(x) < 6) return;
        const [a, b] = [beat, beatAt(e.clientX + x)].sort((p, q) => p - q) as [number, number];
        // Whole beats: a loop of less is seldom meant.
        const one = Math.max(1, line);
        const from = Math.max(0, onLine(a, one, Math.floor));
        span = [from, Math.max(from + one, onLine(b, one, Math.ceil))];
        showLoop(...span, true);
      },
      end() {
        if (span) time.setLoop({ from: span[0], to: span[1], on: true });
        else time.seek(Math.max(0, onLine(beat, line)));
        drawHead();
      },
    };
  });

  // ---- the keys of the computer ----

  const remove = () => {
    if (chosen.size === 0) return;
    const rest = others();
    chosen = new Set();
    composer.set(input!, rest);
  };
  const copy = () => {
    if (chosen.size === 0) return;
    const from = [...chosen];
    const first = Math.floor(Math.min(...from.map((n) => n[0])) + 1e-6);
    copied = shifted(from, -first, 0);
  };
  const add = (notes: readonly Note[], beat: number) => { if (notes.length > 0) keep(now(), notes.map(([at, ...n]) => [at + beat, ...n])); };
  /** What is chosen again, right after itself, in whole beats. */
  const again = () => {
    const from = [...chosen];
    if (from.length === 0) return;
    const first = Math.floor(Math.min(...from.map((n) => n[0])) + 1e-6);
    const last = Math.ceil(Math.max(...from.map(endOf)) - 1e-6);
    add(from, last - first);
  };
  const move = (make: (from: readonly Note[]) => Note[]) => {
    if (chosen.size === 0) return false;
    const still = others();
    keep(still, make([...chosen]));
    const [note] = chosen;
    const view = note && drawn.get(note)?.note;
    view?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    return true;
  };

  const show: TimelineFace['show'] = ({ what, id }) => {
    ({ input: choose, rule: chooseRule, curve: chooseLine, tables: chooseTables })[what](id);
    const row = lanes.querySelector<HTMLElement>('[aria-pressed=true]');
    if (row) seek(row);
  };

  const stops = [composer.listen(update), time.listen(update), code.foresight.listen(() => { if (model.face === 'timeline') update(); })];
  return {
    element,
    update,
    show,
    focus: () => (reads !== undefined ? table.focus() : (curve === undefined ? field : line.field).focus({ preventScroll: true })),
    key(e, command) {
      if ((e.target as Element).closest?.('input, select')) return false;
      if (command && e.code === 'KeyZ') {
        undoIn([composer, code], e.shiftKey);
        update();
        return true;
      }
      if (reads !== undefined) return table.key(e, command);
      if (curve !== undefined) return !line.held() && line.key(e, command);
      if (input === undefined || rule !== undefined || draft) return false;
      if (command) {
        if (e.code === 'KeyA') chosen = new Set(now());
        else if (e.code === 'KeyC') copy();
        else if (e.code === 'KeyX') copy(), remove();
        else if (e.code === 'KeyV') add(copied, Math.floor(time.beat + 1e-6));
        else if (e.code === 'KeyD') again();
        else return false;
        drawNotes();
        return true;
      }
      if (e.altKey) return false;
      const step = grid || 1 / 16;
      if (e.key === 'Delete' || e.key === 'Backspace') remove();
      else if (e.key === 'Escape') chosen = new Set();
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') return move((from) => shifted(from, 0, (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 12 : 1)));
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const by = e.key === 'ArrowRight' ? step : -step;
        return move((from) => (e.shiftKey ? stretched(from, by, step) : shifted(from, by, 0)));
      } else return false;
      drawNotes();
      return true;
    },
    close() {
      tryOut(undefined);
      code.close();
      for (const stop of stops) stop();
      run(false);
    },
  };
}
