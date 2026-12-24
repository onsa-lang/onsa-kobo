// What a name in the code is and where it is declared, asked of the compiler (KT-27). It answers also while the code
// has errors, as far as it can tell. The questions are messages of the LSP, whose places count from 0 and in the
// UTF-16 units of JavaScript.
import type { CompilerClient } from './client.ts';
import type { Tree } from './protocol.ts';

type Compiler = Pick<CompilerClient, 'request'>;

/** What the compiler says of the name at a place. */
export interface Look {
  /** Of the name in the text. */
  from: number;
  to: number;
  /** As a declaration: `src: F32 at sample`. */
  head: string;
  /** The words of its author. */
  doc: string;
}

/** A place in a file. A file of std is no file of the project: `STD` stands before its path. */
export interface There {
  path: string;
  from: number;
  to: number;
}

export const STD = 'onsa:///';
export const isStd = (path: string): boolean => path.startsWith(STD);

interface At { line: number; character: number }
interface Range { start: At; end: At }

export async function lookAt(compiler: Compiler, files: Tree, path: string, at: number): Promise<Look | undefined> {
  const found = await ask(compiler, files, 'textDocument/hover', path, at) as { contents: { value: string }; range: Range } | null;
  if (!found) return undefined;
  const lines = found.contents.value.split('\n');
  const doc = lines.filter((l) => l.startsWith('///')).map((l) => l.slice(3).replace(/^ /, ''));
  // Where a field is in the memory is nothing to know here.
  const head = lines.filter((l) => !l.startsWith('///')).join('\n').replace(/ +\/\/ offset \d+$/gm, '').trim();
  return { ...rangeIn(files[path]!, found.range), head, doc: doc.join('\n').trim() };
}

export async function declared(compiler: Compiler, files: Tree, path: string, at: number): Promise<{ path: string; range: Range } | undefined> {
  const found = await ask(compiler, files, 'textDocument/definition', path, at) as { uri: string; range: Range } | null;
  if (!found) return undefined;
  return { path: found.uri.startsWith('file:///') ? decodeURIComponent(found.uri.slice('file:///'.length)) : found.uri, range: found.range };
}

/** The text of a file of std. */
export async function stdText(compiler: Compiler, path: string): Promise<string | undefined> {
  return (await send(compiler, {}, 'workspace/textDocumentContent', { uri: path }) as { text: string } | null)?.text;
}

function ask(compiler: Compiler, files: Tree, method: string, path: string, at: number): Promise<unknown> {
  const before = files[path]!.slice(0, at).split('\n');
  const position: At = { line: before.length - 1, character: before.at(-1)!.length };
  return send(compiler, files, method, { textDocument: { uri: `file:///${path.split('/').map(encodeURIComponent).join('/')}` }, position });
}

async function send(compiler: Compiler, files: Tree, method: string, params: object): Promise<unknown> {
  const { messages } = await compiler.request({ cmd: 'lsp', files, message: { jsonrpc: '2.0', id: 1, method, params } });
  return messages?.[0]?.result ?? null;
}

export function rangeIn(text: string, { start, end }: Range): { from: number; to: number } {
  const offset = ({ line, character }: At) => {
    let at = 0;
    for (let i = 0; i < line; i++) {
      const next = text.indexOf('\n', at);
      if (next < 0) return text.length;
      at = next + 1;
    }
    return Math.min(text.length, at + character);
  };
  return { from: offset(start), to: offset(end) };
}
