// The way that something larger than a letter goes into the code: from the text that was checked, tried by the compiler,
// and written as one step (KT-40, KT-44). It knows no screen (KD-23).
import type { CheckResult } from '../compiler/checker.ts';
import { flowAt } from '../compiler/protocol.ts';
import type { FlowShape, Tree } from '../compiler/protocol.ts';
import { Trouble } from '../wiring/edit.ts';

export interface Desk {
  check(): CheckResult;
  text(file: string): string | undefined;
  /** Resolves when the text of now has been checked. */
  recheck(): Promise<void>;
  /** Why the project would be no program with these texts. */
  trial(files: Tree): Promise<string | undefined>;
  /** One step: the file gets another text, and the others go along with it, back and forth. */
  write(file: string, text: string, others: Tree): void;
  /** A file that may not be there yet. */
  put(file: string, text: string): void;
  say(trouble: string | undefined): void;
}

export interface Written {
  /** Of the code. A new file stays when the step is taken back: no one calls it then. */
  files: Tree;
  /** What is no code, and goes back and forth with it. */
  along?: Tree;
  told?: string;
}

/** True when it was written. Else it was said why not, and nothing is another. */
export async function rewrite(desk: Desk, flow: string, what: string, make: (shape: FlowShape, files: Tree, shapes: readonly FlowShape[]) => Promise<Written>): Promise<boolean> {
  const { file } = flowAt(flow);
  const { text, check, recheck, trial, write, put, say } = desk;
  const whole = () => Object.entries(check().files).every(([path, own]) => text(path) === own);
  if (!whole()) await recheck();
  const shape = check().shapes.find((s) => s.path === flow);
  if (!shape?.read || !whole()) {
    say(`${what}。先に、コードの誤りを直してください`);
    return false;
  }
  try {
    const { files, shapes } = check();
    const done = await make(shape, files, shapes);
    const why = await trial(done.files);
    if (why !== undefined) throw new Trouble(why);
    if (!whole()) return false;
    say(done.told);
    const old = Object.entries(done.files).filter(([path]) => text(path) !== undefined);
    for (const [path, own] of Object.entries(done.files)) if (text(path) === undefined) put(path, own);
    // The file of the window goes first: its steps back are those of its editor.
    const [first, ...others] = old.sort(([a], [b]) => Number(b === file) - Number(a === file));
    if (first) write(...first, { ...Object.fromEntries(others), ...done.along });
    return true;
  } catch (e) {
    if (!(e instanceof Trouble)) throw e;
    say(`${what}。${e.message}`);
    return false;
  }
}
