import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import { readdirSync } from 'node:fs';
import { serve } from '../tools/serve.ts';

let server: Server;
let base = '';
before(async () => {
  server = await serve(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.close(); });

test('every module of the page comes as JavaScript, and its imports are found', async () => {
  const src = new URL('../src/', import.meta.url);
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((p) => p.endsWith('.ts'));
  assert.ok(files.length > 10);
  const html = await (await fetch(`${base}/`)).text();
  const { imports } = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(html)![1]!) as { imports: Record<string, string> };
  for (const [name, entry] of Object.entries(imports)) {
    const response = await fetch(base + entry);
    assert.equal(response.status, 200, name);
    for (const [, to] of (await response.text()).matchAll(/^import .* from ['"](.*?)['"]/gm)) assert.ok(imports[to!], `${name} imports ${to}`);
  }
  // The worklet and the Worker have no import map.
  for (const file of ['audio/worklet.ts', 'audio/runner.ts', 'audio/signals.ts', 'compiler/worker.ts']) {
    for (const [, to] of (await (await fetch(`${base}/src/${file}`)).text()).matchAll(/^import .* from '(.*)';/gm)) assert.match(to!, /^\./);
  }
  for (const file of files) {
    const at = `${base}/src/${file}`;
    const response = await fetch(at);
    assert.match(response.headers.get('content-type')!, /^text\/javascript/, file);
    const body = await response.text();
    for (const [, to] of body.matchAll(/^import .* from '(.*)';/gm)) {
      const found = to!.startsWith('.') ? new URL(to!, at) : new URL(imports[to!] ?? 'none', base);
      assert.equal((await fetch(found)).status, 200, `${file} imports ${to}`);
    }
  }
});

test('the page, the examples and the compiler are served, and nothing else', async () => {
  assert.match(await (await fetch(`${base}/`)).text(), /src\/main\.ts/);
  const trial = await (await fetch(`${base}/devices`)).text();
  assert.match(trial, /src\/trial\/devices\.ts/);
  assert.doesNotMatch(trial, /src\/main\.ts/);
  const examples = await (await fetch(`${base}/examples.json`)).json() as Record<string, Record<string, string>>;
  assert.match(examples['first']!['onsa.toml']!, /\[package\]/);
  // As the Worker does. It refuses a type that is not `application/wasm` to the letter.
  assert.ok(await WebAssembly.compileStreaming(fetch(`${base}/compiler/onsa_web.wasm`)) instanceof WebAssembly.Module);
  for (const path of ['/package.json', '/src/..%2fpackage.json', '/src/%2e%2e/%2e%2e/README.md', '/src/', '/none', '/packages/typescript/package.json', '/packages/@codemirror/state/package.json']) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
});
