// An editor with its file: the code face of a window, or a part opened by its file.
import type { CompilerClient } from '../compiler/client.ts';
import type { CheckResult } from '../compiler/checker.ts';
import { toRange } from '../compiler/places.ts';
import type { At, Diagnostic, Span, Tree } from '../compiler/protocol.ts';
import type { Project } from '../project/project.ts';
import type { Speed } from '../wiring/speeds.ts';
import { speedsOf } from '../wiring/speeds.ts';
import type { Around, Beside, MakeEditor } from './editor.ts';

export class CodePane {
  readonly element: HTMLElement;
  path: string;
  closed = false;
  #coloured = 0;
  #project: Project;
  #editor: ReturnType<MakeEditor>;

  constructor(project: Project, make: MakeEditor, around: Around, path: string) {
    this.#project = project;
    this.#editor = make(project, around);
    this.element = this.#editor.element;
    this.path = path;
    this.#editor.open(path);
  }

  mark(diagnostics: readonly Diagnostic[]): void {
    const text = this.#project.file(this.path)?.text ?? '';
    this.#editor.mark(diagnostics.filter((d) => d.span.file === this.path)
      .map((d) => ({ ...toRange(text, d.span), message: `${d.code} ${d.message}` })));
  }

  /** Colours the lines by their speed. While an error hides some of them, those of before stay. */
  colour({ shapes, files, diagnostics }: Pick<CheckResult, 'shapes' | 'files' | 'diagnostics'>, on: boolean): void {
    const sure = !diagnostics.some((d) => d.span.file === this.path);
    // Typed since: the lines are of another text, and the next check is on the way.
    if (on && this.#project.file(this.path)?.text !== files[this.path]) return;
    const lines = on ? speedsOf(shapes, this.path, sure) : new Map<number, Speed>();
    if (on && !sure && lines.size < this.#coloured) return;
    this.#coloured = lines.size;
    this.#editor.colour(lines);
  }

  /** After the last letter of the line where this ends, in the text that was checked. */
  beside(element: HTMLElement, span: At | undefined): void {
    this.#editor.beside([[element, span?.[2]]]);
  }

  put(places: readonly Beside[]): void {
    this.#editor.beside(places);
  }

  get seen(): readonly [number, number] | undefined { return this.#editor.seen; }

  /** Whether these sources have the text that is in the editor. */
  shows(files: Tree): boolean {
    return this.#project.file(this.path)?.text === files[this.path];
  }

  reveal(span: Pick<Span, 'line' | 'col' | 'end_line' | 'end_col'>): void {
    const { from, to } = toRange(this.#project.file(this.path)?.text ?? '', span);
    this.#editor.reveal(from, to);
  }

  /** Like `reveal`, for a place that is counted as JavaScript does. */
  go(from: number, to: number): void {
    this.#editor.reveal(from, to);
  }

  focus(): void {
    this.#editor.focus();
  }

  /** Those at the cursor, or else those of its line. */
  atCursor(diagnostics: readonly Diagnostic[]): Diagnostic[] {
    const text = this.#project.file(this.path)?.text ?? '';
    const at = this.#editor.cursor;
    const line = text.slice(0, at).split('\n').length;
    const here = diagnostics.filter((d) => d.span.file === this.path);
    const exact = here.filter((d) => {
      const { from, to } = toRange(text, d.span);
      return from <= at && at <= to;
    });
    return exact.length > 0 ? exact : here.filter((d) => d.span.line <= line && line <= d.span.end_line);
  }

  replace(text: string): void {
    this.#editor.replace(text);
  }

  undo(): boolean {
    return this.#editor.undo();
  }

  redo(): boolean {
    return this.#editor.redo();
  }

  offer(labels: readonly string[], take: (index: number) => void): void {
    this.#editor.offer(labels, take);
  }

  setVim(on: boolean): Promise<void> {
    return this.#editor.setVim(on);
  }

  /** Shows where the flow is written. The compiler does not tell the place, so this looks for the words. */
  revealFlow(name: string): void {
    const at = this.#project.file(this.path)?.text.search(new RegExp(`\\bflow\\s+${name}\\b`)) ?? -1;
    if (at >= 0) this.#editor.reveal(at, at);
  }

  close(): void {
    this.closed = true;
    this.#editor.close();
  }
}

/** Formats a file of the project. Returns why it could not, if so. */
export async function format(project: Project, compiler: Pick<CompilerClient, 'request'>, path: string): Promise<string | undefined> {
  const files = project.tree();
  const answer = await compiler.request({ cmd: 'fmt', files, path });
  if (answer.text === undefined) return answer.error ?? answer.diagnostics?.[0]?.message ?? `終了コード ${answer.exit}`;
  // Typed meanwhile: the result is of an older text.
  if (project.file(path)?.text === files[path]) project.edit(path, answer.text);
  return undefined;
}
