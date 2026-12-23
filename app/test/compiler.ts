// The real compiler for the tests, in this thread. Build it first: `npm run compiler`.
import { existsSync, readFileSync } from 'node:fs';
import type { Answer, Query, Tree } from '../src/compiler/protocol.ts';

const out = new URL('../../compiler/out/', import.meta.url);
if (!existsSync(new URL('onsa_web.wasm', out))) throw new Error('compiler/out がありません。先に `npm run compiler` を実行してください');
const { Compiler } = await import(new URL('onsa_web.js', out).href);
const compiler = new Compiler(new WebAssembly.Module(readFileSync(new URL('onsa_web.wasm', out)))) as { request(q: Query): Answer };

export const request = (query: Query): Answer => compiler.request(query);

/** A package of one file `main.onsa`. */
export const single = (text: string): Tree => ({ 'onsa.toml': '[package]\nname = "t"\nedition = "2026"\n', 'main.onsa': text });

export function example(name: string): Tree {
  const at = new URL(`../../examples/${name}/`, import.meta.url);
  return Object.fromEntries(['onsa.toml', 'parts.onsa', 'voice.onsa', 'echo.onsa', 'keys.onsa']
    .map((path) => [path, readFileSync(new URL(path, at), 'utf8')]));
}

/** The `.wasm` of a flow, as the app gets it. */
export function audition(files: Tree, flow: string): Uint8Array<ArrayBuffer> {
  const answer = request({ cmd: 'audition', files, flow });
  if (!answer.files) throw new Error(JSON.stringify(answer));
  return Object.values(answer.files)[0]!;
}
