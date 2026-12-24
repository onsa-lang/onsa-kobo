// The real compiler for the tests. Build it first: `npm run compiler`. It answers later, and most tests are easier
// to read when it does not, so it is in a thread and `request` waits for it.
import { once } from 'node:events';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { MessageChannel, Worker, receiveMessageOnPort } from 'node:worker_threads';
import type { Answer, Diagnostic, FlowShape, Query, Tree } from '../src/compiler/protocol.ts';
import { shapesOf } from '../src/compiler/shapes.ts';

const out = new URL('../../compiler/out/', import.meta.url);
if (!existsSync(new URL('onsa_web.wasm', out))) throw new Error('compiler/out がありません。先に `npm run compiler` を実行してください');
const done = new Int32Array(new SharedArrayBuffer(4));
const { port1, port2 } = new MessageChannel();
const worker = new Worker(new URL('compiler-thread.mjs', import.meta.url), { workerData: { out: out.href, done, port: port2 }, transferList: [port2] });
await once(worker, 'message');
worker.unref();

export function request(query: Query): Answer {
  Atomics.store(done, 0, 0);
  port1.postMessage(query);
  // The call that woke the wait of the query before may come only now, so being woken is not yet an answer.
  while (Atomics.load(done, 0) === 0) {
    if (Atomics.wait(done, 0, 0, 120_000) === 'timed-out') throw new Error('the compiler does not answer');
  }
  return (receiveMessageOnPort(port1) as { message: Answer }).message;
}

/** What `Checker` makes of these sources. */
export function check(files: Tree): { shapes: FlowShape[]; diagnostics: Diagnostic[] } {
  const { flows, diagnostics } = request({ cmd: 'check', files, flows: true });
  return { shapes: shapesOf(flows!, files), diagnostics: diagnostics! };
}

/** A package of one file `main.onsa`. */
export const single = (text: string): Tree => ({ 'onsa.toml': '[package]\nname = "t"\nedition = "2026"\n', 'main.onsa': text });

export function example(name: string): Tree {
  const at = new URL(`../../examples/${name}/`, import.meta.url);
  return Object.fromEntries(readdirSync(at).filter((path) => path === 'onsa.toml' || path.endsWith('.onsa')).map((path) => [path, readFileSync(new URL(path, at), 'utf8')]));
}

/** The `.wasm` of a flow, as the app gets it. */
export function audition(files: Tree, flow: string): Uint8Array<ArrayBuffer> {
  const answer = request({ cmd: 'audition', files, flow });
  if (!answer.files) throw new Error(JSON.stringify(answer));
  return Object.values(answer.files)[0]!;
}
