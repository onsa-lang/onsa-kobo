// The compiler, in a Worker: Chrome makes a `.wasm` this large synchronously only off the main thread.
import type { FromWorker, Query, Answer, ToWorker } from './protocol.ts';

// `/compiler/` is compiler/out (compiler/build.mjs).
const PLACE = '/compiler/';

interface Compiler { request(query: Query): Promise<Answer> }

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
  postMessage(message: FromWorker, transfer: Transferable[]): void;
};

async function load(): Promise<Compiler> {
  const wasm = await fetch(`${PLACE}onsa_web.wasm`);
  if (wasm.status === 404) throw new Error('まだ作られていません。`npm run compiler` で作り、読み直してください');
  const [module, part] = await Promise.all([
    WebAssembly.compileStreaming(wasm),
    import(`${PLACE}onsa_web.js`) as Promise<{ Compiler: new (module: WebAssembly.Module) => Compiler }>,
  ]);
  return new part.Compiler(module);
}

const compiler = load();
// A failure is told in each answer.
compiler.catch(() => {});

scope.onmessage = async ({ data: { id, query } }) => {
  let answer: Answer;
  try {
    answer = await (await compiler).request(query);
  } catch (e) {
    answer = { exit: 101, error: `コンパイラを読み込めません: ${e instanceof Error ? e.message : String(e)}` };
  }
  scope.postMessage({ id, answer }, Object.values(answer.files ?? {}).map((bytes) => bytes.buffer));
};
