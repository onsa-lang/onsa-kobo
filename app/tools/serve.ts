// Serves the page on this machine:  npm start [-- <port>]
// There is no build. The browser loads the files of src/ as modules, and the types are taken out on the
// way; the rest of each file keeps its lines and columns, so the debugger shows the real source.
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { extname, join, relative, sep } from 'node:path';

const app = join(import.meta.dirname, '..');
const root = join(app, '..');
const JS = 'text/javascript; charset=utf-8';
const JSON_TYPE = 'application/json';
// A browser compiles a `.wasm` from the network only when its type has no more words than this.
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': JS, '.ts': JS, '.wasm': 'application/wasm',
};

/** The directories that the page may read, by the head of the address. */
const PLACES: [string, string][] = [
  ['/src/', join(app, 'src')],
  ['/compiler/', join(root, 'compiler/out')],
];
const FILES: Record<string, string> = { '/': join(app, 'index.html'), '/style.css': join(app, 'style.css') };

/** `{ first: { 'onsa.toml': '…', 'voice.onsa': '…' } }` */
function examples(): Record<string, Record<string, string>> {
  const at = join(root, 'examples');
  const names = readdirSync(at, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  return Object.fromEntries(names.map((name) => [name, Object.fromEntries(
    readdirSync(join(at, name), { recursive: true, encoding: 'utf8' })
      .filter((p) => p.endsWith('.onsa') || p.endsWith('onsa.toml'))
      .map((p) => [p.split(sep).join('/'), readFileSync(join(at, name, p), 'utf8')]),
  )]));
}

function find(path: string): string | undefined {
  if (FILES[path]) return FILES[path];
  for (const [head, directory] of PLACES) {
    if (!path.startsWith(head)) continue;
    const file = realpathSync(join(directory, path.slice(head.length)));
    const inside = relative(realpathSync(directory), file);
    return inside.startsWith('..') ? undefined : file;
  }
  return undefined;
}

function answer(path: string): { type: string; body: string | Buffer } | undefined {
  if (path === '/examples.json') return { type: JSON_TYPE, body: JSON.stringify(examples()) };
  const file = find(path);
  if (!file) return undefined;
  const type = TYPES[extname(file)] ?? 'application/octet-stream';
  if (extname(file) === '.ts') return { type, body: stripTypeScriptTypes(readFileSync(file, 'utf8')) };
  return { type, body: readFileSync(file) };
}

export function serve(port: number): Promise<Server> {
  const server = createServer((request, response) => {
    let found;
    try {
      found = answer(decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname));
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code !== 'ENOENT' && code !== 'EISDIR') console.error(request.url, e);
    }
    if (!found) {
      response.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
      return;
    }
    // Always asked for again: after an edit or a new compiler, a reload shows it.
    response.writeHead(200, { 'Content-Type': found.type, 'Cache-Control': 'no-store' }).end(found.body);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    // Only this machine can reach it.
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

if (import.meta.main) {
  const port = Number(process.argv[2] ?? 5170);
  try {
    await serve(port);
    console.log(`Onsa Kobo: http://localhost:${port}/`);
  } catch (e) {
    if ((e as { code?: string }).code !== 'EADDRINUSE') throw e;
    console.error(`ポート ${port} は使われています。別の番号で: npm start -- ${port + 1}`);
    process.exitCode = 1;
  }
}
