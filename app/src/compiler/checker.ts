// When to check, and what stays on the screen meanwhile (docs/design/onsalang.md). One request at a time:
// what changes while it runs is checked once after it, with the text of that moment.
import type { CompilerClient } from './client.ts';
import type { Diagnostic, FlowName, FlowShape, Tree } from './protocol.ts';
import { shapesOf } from './shapes.ts';

export interface CheckResult {
  diagnostics: readonly Diagnostic[];
  /** The flows whose heading can be read. The same list while the names are the same. */
  flows: readonly FlowName[];
  shapes: readonly FlowShape[];
  /** Why there is no result for the text of now. The rest is then of the check before. */
  failure: string | undefined;
  /** The sources that were checked: the places of the diagnostics are in these texts. */
  files: Tree;
  /** Milliseconds from asking the compiler to its answers, without the wait before. */
  took: number;
}

// On trial, shorter than the 2 seconds of `onsa lsp` (KD-17).
export const DEFAULT_WAIT = 500;

export class Checker {
  /** Milliseconds from the last change to the check. */
  wait = DEFAULT_WAIT;
  #compiler: Pick<CompilerClient, 'request'>;
  #tree: () => Tree;
  #told: (result: CheckResult) => void;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #running: Promise<void> | undefined;
  #again = false;
  #generation = 0;
  #result: CheckResult = { diagnostics: [], flows: [], shapes: [], failure: undefined, files: {}, took: 0 };

  constructor(compiler: Pick<CompilerClient, 'request'>, tree: () => Tree, told: (result: CheckResult) => void) {
    this.#compiler = compiler;
    this.#tree = tree;
    this.#told = told;
  }

  /** The text changed: check when the typing rests. */
  changed(): void {
    this.#generation++;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.now(), this.wait);
  }

  /** Check now: a project was opened or a file saved. Resolves when the text of now has been checked. */
  now(): Promise<void> {
    clearTimeout(this.#timer);
    this.#again = true;
    return this.#running ??= this.#run();
  }

  /** Another project: nothing of the old one stays. */
  reset(): void {
    this.#generation++;
    this.#result = { diagnostics: [], flows: [], shapes: [], failure: undefined, files: {}, took: 0 };
    this.#told(this.#result);
  }

  async #run(): Promise<void> {
    try {
      while (this.#again) await this.#one();
    } finally {
      // At once: who asks between the last look at `#again` and here would never be answered.
      this.#running = undefined;
    }
  }

  async #one(): Promise<void> {
    this.#again = false;
    const generation = this.#generation;
    const files = this.#tree();
    const from = performance.now();
    const result = { ...await this.#check(files), took: performance.now() - from };
    // Overtaken: the places of these diagnostics are of an older text. Its own check is on the way.
    if (generation === this.#generation) this.#told(this.#result = result);
  }

  async #check(files: Tree): Promise<Omit<CheckResult, 'took'>> {
    const old = this.#result;
    const checked = await this.#compiler.request({ cmd: 'check', files, flows: true });
    if (!checked.diagnostics) {
      return { ...old, failure: checked.error ?? `終了コード ${checked.exit}` };
    }
    const { diagnostics, flows: answer } = checked;
    // An error in onsa.toml stops the compiler before the sources.
    if (!answer) return { ...old, diagnostics, failure: undefined, files };
    // The patch that stood in for it until onsalang had `flows` gave one value where the list of boxes is now.
    if (answer.some((f) => f.lets.some((l) => !Array.isArray(l.value)) || f.output && !Array.isArray(f.output))) {
      return { ...old, failure: 'コンパイラが前の版です。`npm run compiler` で作り直し、読み直してください' };
    }
    const shapes = shapesOf(answer, files);
    const flows = shapes.map((f) => ({ path: f.path, name: f.name, file: f.file, exported: f.export }));
    return { diagnostics, flows: JSON.stringify(flows) === JSON.stringify(old.flows) ? old.flows : flows, shapes, failure: undefined, files };
  }
}
