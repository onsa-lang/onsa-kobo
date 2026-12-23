// When to check, and what stays on the screen meanwhile (docs/design/onsalang.md). One request at a time:
// what changes while it runs is checked once after it, with the text of that moment.
import type { CompilerClient } from './client.ts';
import type { Diagnostic, FlowName, Tree } from './protocol.ts';
import { flowsOf } from './protocol.ts';

export interface CheckResult {
  diagnostics: readonly Diagnostic[];
  /** The flows of the last sources without errors: the compiler lists none while there are errors. */
  flows: readonly FlowName[];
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
  #result: CheckResult = { diagnostics: [], flows: [], failure: undefined, files: {}, took: 0 };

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
    return this.#running ??= this.#run().finally(() => { this.#running = undefined; });
  }

  /** Another project: nothing of the old one stays. */
  reset(): void {
    this.#generation++;
    this.#result = { diagnostics: [], flows: [], failure: undefined, files: {}, took: 0 };
    this.#told(this.#result);
  }

  async #run(): Promise<void> {
    while (this.#again) {
      this.#again = false;
      const generation = this.#generation;
      const files = this.#tree();
      const from = performance.now();
      const result = { ...await this.#check(files), took: performance.now() - from };
      // Overtaken: the places of these diagnostics are of an older text. Its own check is on the way.
      if (generation !== this.#generation) continue;
      this.#told(this.#result = result);
    }
  }

  async #check(files: Tree): Promise<Omit<CheckResult, 'took'>> {
    const old = this.#result;
    const checked = await this.#compiler.request({ cmd: 'check', files });
    if (!checked.diagnostics) return { ...old, failure: checked.error ?? `終了コード ${checked.exit}` };
    const { diagnostics } = checked;
    if (checked.exit !== 0) return { diagnostics, flows: old.flows, failure: undefined, files };
    const listed = await this.#compiler.request({ cmd: 'interface', files });
    if (!listed.interface) return { diagnostics, flows: old.flows, failure: listed.error, files };
    return { diagnostics, flows: flowsOf(listed.interface), failure: undefined, files };
  }
}
