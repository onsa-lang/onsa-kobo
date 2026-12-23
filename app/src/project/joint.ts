// Changes of several files that are one step: a flow gets an input, and the flows that call it an argument. The undo
// of an editor is of its file alone, so the others follow that one file, back and forth.
import type { Tree } from '../compiler/protocol.ts';
import type { Project } from './project.ts';

interface Step {
  own: string;
  before: string;
  after: string;
  others: Map<string, { before: string; after: string }>;
}

export class Joint {
  #steps: Step[] = [];

  /** To be called before the file itself gets its new text: the others follow then. */
  add(project: Project, own: string, after: string, others: Tree): void {
    const text = (path: string) => project.file(path)?.text ?? '';
    this.#steps.push({ own, before: text(own), after, others: new Map(Object.entries(others).map(([path, to]) => [path, { before: text(path), after: to }])) });
  }

  /** The file has another text now. The others go along only while they are as the step knew them. */
  follow(project: Project, path: string): void {
    const text = project.file(path)?.text;
    for (const { own, before, after, others } of this.#steps) {
      if (own !== path || text !== before && text !== after) continue;
      const [from, to] = text === after ? ['before', 'after'] as const : ['after', 'before'] as const;
      if (![...others].every(([other, texts]) => project.file(other)?.text === texts[from])) continue;
      for (const [other, texts] of others) project.edit(other, texts[to]);
      return;
    }
  }
}
