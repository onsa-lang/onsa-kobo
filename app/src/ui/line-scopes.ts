// The values of the lines, after their last letters (KT-32). What belongs to which line is in `src/window/sight.ts`.
import type { CheckResult } from '../compiler/checker.ts';
import type { FlowWindow } from '../window/flow-window.ts';
import type { First, Head, Row, Shown } from '../window/sight.ts';
import { Sight, bounds, figures } from '../window/sight.ts';
import type { Want } from '../wiring/probes.ts';
import type { CodePane } from './code-pane.ts';
import type { Beside } from './editor.ts';
import { h, put, set } from './dom.ts';
import { eachFrame, penIn, strokeTrace } from './scope-view.ts';

/** Samples in the width of a line. */
const SPAN = 1024;
/** The same for what is read once a block: about a second. */
const SLOW_SPAN = 375;
/** Frames of the screen from one number to the next: an eye cannot read more. */
const READ = 8;
const LARGE = 'この値を毎回残すと、写すだけで音の計算が間に合わなくなるので、コンパイラが残していません。音は変わりません。要素を一つ見るには、その要素を取り出す let を書いてください';

interface RowView {
  element: HTMLElement;
  line: number;
  shown: readonly Shown[];
  show(row: Row): void;
  /** `read`: also the numbers. */
  draw(read: boolean): void;
}

interface Pane {
  pane: CodePane;
  sight: Sight;
  heads: Map<string, { element: HTMLElement; show(head: Head): void }>;
  rows: Map<string, RowView>;
}

/** Those of all the editors on the screen. */
export class LineScopes {
  #check: () => CheckResult;
  #models: () => readonly FlowWindow[];
  #on: () => boolean;
  #panes = new Map<CodePane, Pane>();
  #waits = false;
  #frames = 0;
  #run = eachFrame(() => this.#draw());

  /** `models`: the flows on the screen, the nearest first. */
  constructor(check: () => CheckResult, models: () => readonly FlowWindow[], on: () => boolean) {
    this.#check = check;
    this.#models = models;
    this.#on = on;
  }

  /** `first`: whose sound it is that belongs to this editor. It goes when the editor is closed. */
  add(pane: CodePane, first: First): void {
    this.#panes.set(pane, { pane, sight: new Sight(pane.path, first), heads: new Map(), rows: new Map() });
    this.update();
  }

  /** The code, or what sounds, is another one. It is looked at once for all that comes together. */
  update(): void {
    if (this.#waits) return;
    this.#waits = true;
    queueMicrotask(() => {
      this.#waits = false;
      this.#update();
    });
  }

  #update(): void {
    const { diagnostics, failure, shapes, files } = this.#check();
    const models = this.#models();
    const on = this.#on() && models.some((m) => m.inside);
    for (const [pane, one] of [...this.#panes]) {
      if (pane.closed) this.#panes.delete(pane);
      else if (!on) this.#place(one, { heads: [], rows: [] });
      // While it is typed in, or cannot be read, the lines keep what they have.
      else if (pane.shows(files) && diagnostics.length === 0 && failure === undefined) this.#place(one, one.sight.see({ shapes, files }, models));
    }
    this.#run(on);
    this.#look();
  }

  #place(one: Pane, { heads, rows }: ReturnType<Sight['see']>): void {
    const places: Beside[] = [];
    const again = (e?: Event) => {
      e?.stopPropagation();
      this.update();
    };
    const keep = <T extends { element: HTMLElement }>(had: Map<string, T>, ids: ReadonlySet<string>) => {
      for (const [id, { element }] of [...had]) {
        if (ids.has(id)) continue;
        had.delete(id);
        places.push([element, undefined]);
      }
    };
    keep(one.heads, new Set(heads.map((head) => head.flow)));
    keep(one.rows, new Set(rows.map((r) => r.id)));
    for (const head of heads) {
      let view = one.heads.get(head.flow);
      if (!view) one.heads.set(head.flow, view = headView((id) => { one.sight.choose(head.flow, id); again(); }));
      view.show(head);
      places.push([view.element, head.line]);
    }
    for (const row of rows) {
      let view = one.rows.get(row.id);
      if (!view) one.rows.set(row.id, view = rowView(() => { one.sight.more(row.id); again(); }));
      view.show(row);
      places.push([view.element, row.line]);
    }
    if (places.length > 0) one.pane.put(places);
  }

  /** Only the lines on the screen are read. */
  #look(): readonly RowView[] {
    const wants = new Map<FlowWindow, Want[]>(this.#models().map((m) => [m, []]));
    const seen: RowView[] = [];
    for (const { pane, rows } of this.#panes.values()) {
      if (pane.closed || rows.size === 0) continue;
      const lines = pane.seen;
      if (!lines) continue;
      for (const row of rows.values()) {
        if (row.line < lines[0] || row.line > lines[1]) continue;
        seen.push(row);
        for (const { model, want } of row.shown) wants.get(model)?.push(want);
      }
    }
    for (const [model, list] of wants) model.look(list);
    return seen;
  }

  #seen: readonly RowView[] = [];
  #draw(): void {
    const read = this.#frames++ % READ === 0;
    // Someone scrolls, or goes to another face.
    if (read) this.#seen = this.#look();
    for (const row of this.#seen) row.draw(read);
  }
}

/** Which of the places of a flow is seen, on the line of its name. */
function headView(choose: (id: string) => void): { element: HTMLElement; show(head: Head): void } {
  const choice = h('select', { 'aria-label': 'どこの値か', title: 'この flow は、鳴っている音の中のここにある。行の値は、選んだ所の物', onchange: () => choose(choice.value) });
  const only = h('span', {});
  let had = '';
  return {
    element: h('span', { class: 'whose' }, only, choice),
    show({ choices, chosen }) {
      const ids = choices.map((c) => c.id).join('\n');
      if (ids !== had) put(choice, ...choices.map((c) => h('option', { value: c.id }, c.label)));
      had = ids;
      choice.value = chosen;
      put(only, choices.length === 1 ? choices[0]!.label : '');
      set(choice, { hidden: choices.length === 1 });
    },
  };
}

function rowView(more: () => void): RowView {
  const rest = h('button', { class: 'plain', title: '同じ値の、次の数を見る', onclick: more });
  const untold = h('span', { class: 'untold', title: LARGE });
  const element = h('span', { class: 'values' });
  let views: ReturnType<typeof valueView>[] = [];
  let had = '';
  const row: RowView = {
    element, line: 0, shown: [],
    show({ line, shown, rest: others, large }) {
      Object.assign(row, { line, shown });
      const kind = JSON.stringify([shown.map((s) => [s.label, s.speed, s.bool]), others, large]);
      if (kind !== had) {
        views = shown.map(valueView);
        put(rest, `ほか ${others}`);
        put(untold, `${shown.length > 0 ? `${large.join('、')} は` : ''}大きいので、値は出しません`);
        put(element, ...views.map((v) => v.element), others > 0 && rest, large.length > 0 && untold);
      }
      had = kind;
    },
    draw(read) {
      views.forEach((view, i) => view.draw(row.shown[i]!, read));
    },
  };
  return row;
}

/** One number: as a line when it is another one with each sample, as itself when it is not, and as a lamp for a `Bool`. */
function valueView({ label, speed, bool }: Shown) {
  const canvas = h('canvas', { class: 'trace', 'aria-hidden': 'true' });
  const pen = canvas.getContext('2d');
  const lamp = h('i', { class: 'lamp' });
  const number = h('span', { class: 'figures' });
  const element = h('span', { class: `line-value speed-${speed}` }, label !== '' && h('span', { class: 'label' }, label), bool ? lamp : canvas, number);
  const say = (words: string, trouble = false) => {
    if (number.textContent !== words) put(number, words);
    number.classList.toggle('bad', trouble);
  };
  const line = (trace: { low: Float32Array; high: Float32Array } | undefined): [number, number] | undefined => {
    const paper = penIn(canvas, pen);
    if (!trace) return undefined;
    const [least, most] = [Math.min(...trace.low), Math.max(...trace.high)];
    if (!paper) return [least, most];
    const { tall, fine } = paper;
    const height = most - least;
    // What does not move is a line in the middle.
    strokeTrace(paper.pen, trace, fine, (v) => (height === 0 ? tall / 2 : fine + (most - v) / height * (tall - 2 * fine)));
    return [least, most];
  };
  return {
    element,
    draw({ glimpse }: Shown, read: boolean): void {
      if (!glimpse || glimpse.unknown) {
        line(undefined);
        lamp.classList.remove('on');
        return say('–');
      }
      const { scope, fine } = glimpse;
      if (bool) {
        // One that is only true for a sample is seen too: it goes out slowly.
        lamp.classList.toggle('on', scope.last !== 0 || scope.level > 0.8);
        return say('');
      }
      if (scope.broken) {
        line(undefined);
        return say('NaN', true);
      }
      const wave = fine && (speed === 'sample' || speed === 'slow');
      if (wave) {
        const [least, most] = line(scope.trace(Math.max(1, canvas.clientWidth), SPAN))!;
        if (read) say(bounds(least, most));
        return;
      }
      if (!read) return;
      say(figures(scope.last));
      const trace = scope.trace(Math.max(1, canvas.clientWidth), SLOW_SPAN, true);
      // Only when there is something to follow.
      line(trace.low.some((v) => v !== trace.low[0]) || trace.high.some((v) => v !== trace.low[0]) ? trace : undefined);
    },
  };
}
