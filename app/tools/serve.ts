// Serves the page on this machine:  npm start [-- <port>]
// There is no build. The browser loads the files of src/ as modules, and the types are taken out on the
// way; the rest of each file keeps its lines and columns, so the debugger shows the real source.
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { extname, join, posix, relative, sep } from 'node:path';
import { SONG } from '../src/host/paths.ts';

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
  // The audio thread knows only relative addresses, and reads one file of the compiler (src/audio/state.ts).
  ['/compiler/out/', join(root, 'compiler/out')],
  ['/compiler/', join(root, 'compiler/out')],
];
const FILES: Record<string, string> = { '/style.css': join(app, 'style.css') };

/**
 * Where the browser finds the packages that the page uses, by their names in the sources: those under
 * `dependencies` and what they need themselves. The tools under `devDependencies` are not among them.
 */
function packages(): Map<string, string> {
  const found = new Map<string, string>();
  const add = (names: object | undefined) => {
    for (const name of Object.keys(names ?? {})) {
      if (found.has(name)) continue;
      const { exports, module, dependencies } = JSON.parse(readFileSync(join(app, 'node_modules', name, 'package.json'), 'utf8'));
      const entry = exports?.['.'] ?? exports;
      found.set(name, posix.join('/packages/', name, entry?.import ?? entry?.default ?? module));
      add(dependencies);
    }
  };
  add(JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).dependencies);
  return found;
}

function page(): string {
  const imports = JSON.stringify({ imports: Object.fromEntries(packages()) });
  return readFileSync(join(app, 'index.html'), 'utf8').replace('<!-- imports -->', () => `<script type="importmap">${imports}</script>`);
}

/** `{ 'onsa.toml': '…', 'voice.onsa': '…' }` */
function sources(at: string): Record<string, string> {
  return Object.fromEntries(readdirSync(at, { recursive: true, encoding: 'utf8' })
    .filter((p) => p.endsWith('.onsa') || p.endsWith('onsa.toml') || p === SONG)
    .map((p) => [p.split(sep).join('/'), readFileSync(join(at, p), 'utf8')]));
}

/** `{ first: <its sources> }` */
function examples(): Record<string, Record<string, string>> {
  const at = join(root, 'examples');
  const names = readdirSync(at, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  return Object.fromEntries(names.map((name) => [name, sources(join(at, name))]));
}

/** The sources of std that the compiler was built from, for the names in them. */
export function std(): Record<string, string> {
  return sources(join(root, 'compiler/onsalang/std'));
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
  if (path === '/') return { type: TYPES['.html']!, body: page() };
  // The trial of the devices is a page of its own (KT-47).
  if (path === '/devices') return { type: TYPES['.html']!, body: page().replace('/src/main.ts', '/src/trial/devices.ts') };
  if (path.startsWith('/packages/')) {
    return [...packages().values()].includes(path)
      ? { type: JS, body: readFileSync(join(app, 'node_modules', path.slice('/packages/'.length))) } : undefined;
  }
  if (path === '/examples.json') return { type: JSON_TYPE, body: JSON.stringify(examples()) };
  if (path === '/std.json') return { type: JSON_TYPE, body: JSON.stringify(std()) };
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
