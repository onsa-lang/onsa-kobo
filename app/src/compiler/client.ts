// "Give a tree, get an answer." The page asks here and never sees the Worker.
import type { Answer, FromWorker, Query, ToWorker } from './protocol.ts';

/** The part of `Worker` that is used, so that the tests can stand in for it. */
export interface Port {
  postMessage(message: ToWorker): void;
  terminate(): void;
  onmessage: ((e: { data: FromWorker }) => void) | null;
  onerror: ((e: { message?: string }) => void) | null;
}

export class CompilerClient {
  #spawn: () => Port;
  #port: Port | undefined;
  #next = 1;
  #waiting = new Map<number, (answer: Answer) => void>();

  constructor(spawn: () => Port) {
    this.#spawn = spawn;
  }

  /** Always resolves: a fallen compiler is an answer of exit 101, and the next request gets a new one. */
  request(query: Query): Promise<Answer> {
    const port = this.#port ??= this.#open();
    const id = this.#next++;
    return new Promise((resolve) => {
      this.#waiting.set(id, resolve);
      port.postMessage({ id, query });
    });
  }

  #open(): Port {
    const port = this.#spawn();
    port.onmessage = ({ data: { id, answer } }) => {
      this.#waiting.get(id)?.(answer);
      this.#waiting.delete(id);
    };
    // The Worker itself is gone (out of memory, or its script did not load).
    port.onerror = (e) => {
      port.terminate();
      this.#port = undefined;
      const lost = [...this.#waiting.values()];
      this.#waiting.clear();
      for (const resolve of lost) resolve({ exit: 101, error: `コンパイラが止まりました: ${e.message || '理由は不明'}` });
    };
    return port;
  }
}
