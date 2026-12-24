// The marks behind the lines that are seen in another face too (KT-45): a press goes there. Which lines those are is
// in `src/wiring/links.ts`.
import type { CheckResult } from '../compiler/checker.ts';
import type { Link, Seen } from '../wiring/links.ts';
import { linksIn } from '../wiring/links.ts';
import type { CodePane } from './code-pane.ts';
import type { Beside } from './editor.ts';
import { h } from './dom.ts';

const LABELS = { timeline: '並び', mixer: 'ミキサー' };

export class CodeLinks {
  #check: () => CheckResult;
  #seen: () => Seen;
  #on: () => boolean;
  #go: (link: Link) => void;
  /** By what a mark says, for each editor: one that stays the same keeps its element. */
  #panes = new Map<CodePane, Map<string, { element: HTMLElement; link: Link }>>();
  #waits = false;

  constructor(check: () => CheckResult, seen: () => Seen, on: () => boolean, go: (link: Link) => void) {
    [this.#check, this.#seen, this.#on, this.#go] = [check, seen, on, go];
  }

  /** It goes when the editor is closed. */
  add(pane: CodePane): void {
    this.#panes.set(pane, new Map());
    this.update();
  }

  update(): void {
    if (this.#waits) return;
    this.#waits = true;
    queueMicrotask(() => {
      this.#waits = false;
      this.#update();
    });
  }

  #update(): void {
    const { shapes, files, failure, diagnostics } = this.#check();
    const seen = this.#seen();
    for (const [pane, marks] of [...this.#panes]) {
      if (pane.closed) this.#panes.delete(pane);
      else if (!this.#on()) this.#place(pane, marks, []);
      // While it is typed in, or cannot be read, the lines keep what they have.
      else if (pane.shows(files) && failure === undefined && !diagnostics.some((d) => d.span.file === pane.path)) this.#place(pane, marks, linksIn(pane.path, shapes, files, seen));
    }
  }

  #place(pane: CodePane, marks: Map<string, { element: HTMLElement; link: Link }>, links: readonly Link[]): void {
    const places: Beside[] = [];
    const now = new Map(links.map((link) => [link.key, link]));
    for (const [key, { element }] of [...marks]) {
      if (now.has(key)) continue;
      marks.delete(key);
      places.push([element, undefined]);
    }
    for (const [key, link] of now) {
      let mark = marks.get(key);
      if (!mark) {
        const element = h('button', { class: 'seen-in', tabindex: '-1', title: link.title, 'data-face': link.spot.face, onclick: () => this.#go(marks.get(key)!.link) }, LABELS[link.spot.face]);
        // The cursor stays where it is.
        element.addEventListener('mousedown', (e) => e.preventDefault());
        marks.set(key, mark = { element, link });
      }
      mark.link = link;
      places.push([mark.element, link.line, true]);
    }
    if (places.length > 0) pane.put(places);
  }
}
