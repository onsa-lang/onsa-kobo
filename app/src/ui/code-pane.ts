// An editor with its file: the code face of a window, or a part opened by its file.
import type { CompilerClient } from '../compiler/client.ts';
import { toRange } from '../compiler/places.ts';
import type { Diagnostic, Span } from '../compiler/protocol.ts';
import type { Project } from '../project/project.ts';
import type { MakeEditor } from './editor.ts';

export class CodePane {
  readonly element: HTMLElement;
  path: string;
  #project: Project;
  #editor: ReturnType<MakeEditor>;

  constructor(project: Project, make: MakeEditor, path: string) {
    this.#project = project;
    this.#editor = make(project);
    this.element = this.#editor.element;
    this.path = path;
    this.#editor.open(path);
  }

  mark(diagnostics: readonly Diagnostic[]): void {
    const text = this.#project.file(this.path)?.text ?? '';
    this.#editor.mark(diagnostics.filter((d) => d.span.file === this.path)
      .map((d) => ({ ...toRange(text, d.span), message: `${d.code} ${d.message}` })));
  }

  reveal(span: Pick<Span, 'line' | 'col' | 'end_line' | 'end_col'>): void {
    const { from, to } = toRange(this.#project.file(this.path)?.text ?? '', span);
    this.#editor.reveal(from, to);
  }

  /** Shows where the flow is written. The compiler does not tell the place, so this looks for the words. */
  revealFlow(name: string): void {
    const at = this.#project.file(this.path)?.text.search(new RegExp(`\\bflow\\s+${name}\\b`)) ?? -1;
    if (at >= 0) this.#editor.reveal(at, at);
  }

  close(): void {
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
