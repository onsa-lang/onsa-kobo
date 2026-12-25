// The marks behind the lines that copy large values (KT-53). Which lines those are is in `src/wiring/copies.ts`.
import type { CheckResult } from '../compiler/checker.ts';
import { isStd } from '../compiler/look.ts';
import type { Span, Tree } from '../compiler/protocol.ts';
import type { FlowWindow } from '../window/flow-window.ts';
import type { CopyMark } from '../wiring/copies.ts';
import { copyMarks } from '../wiring/copies.ts';
import type { CodePane } from './code-pane.ts';
import { h } from './dom.ts';

export class CopyMarks {
  #check: () => CheckResult;
  #models: () => readonly FlowWindow[];
  #go: (span: Span) => void;
  #panes = new Map<CodePane, { had: string; elements: HTMLElement[] }>();
  #waits = false;

  /** `models`: the flows on the screen. The others are not built. */
  constructor(check: () => CheckResult, models: () => readonly FlowWindow[], go: (span: Span) => void) {
    [this.#check, this.#models, this.#go] = [check, models, go];
  }

  /** It goes when the editor is closed. */
  add(pane: CodePane): void {
    this.#panes.set(pane, { had: '[]', elements: [] });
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
    const models = this.#models();
    // The text of std is that of the compiler.
    const shows = (pane: CodePane, of: Tree) => isStd(pane.path) || pane.shows(of);
    for (const pane of [...this.#panes.keys()]) {
      if (pane.closed) this.#panes.delete(pane);
      // While it is typed in, or cannot be read, the lines keep what they have. So they do while a flow is built anew.
      else if (diagnostics.length > 0 || failure !== undefined || !shows(pane, files)) continue;
      else {
        const built = models.filter((m) => m.copied && shows(pane, m.copied.files));
        if (built.length < models.length && models.some((m) => !built.includes(m) && m.problem === undefined)) continue;
        this.#place(pane, copyMarks(pane.path, shapes, built.map((m) => ({ flow: m.flow, copies: m.copied!.copies }))));
      }
    }
  }

  #place(pane: CodePane, marks: readonly CopyMark[]): void {
    const one = this.#panes.get(pane)!;
    const now = JSON.stringify(marks);
    if (now === one.had) return;
    const gone = one.elements;
    one.had = now;
    one.elements = marks.map(({ label, title, heavy, there }) => {
      const element = h(there ? 'button' : 'span', { class: heavy ? 'copies heavy' : 'copies', title, ...(there && { tabindex: '-1', onclick: () => this.#go(there) }) }, label);
      // The cursor stays where it is.
      element.addEventListener('mousedown', (e) => e.preventDefault());
      return element;
    });
    pane.put([...gone.map((e) => [e, undefined] as const), ...one.elements.map((e, i) => [e, marks[i]!.line, true] as const)]);
  }
}
