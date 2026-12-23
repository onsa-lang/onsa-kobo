import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Checker, DEFAULT_WAIT } from '../src/compiler/checker.ts';
import type { CheckResult } from '../src/compiler/checker.ts';
import { CompilerClient } from '../src/compiler/client.ts';
import type { Port } from '../src/compiler/client.ts';
import type { Answer, Query, Tree } from '../src/compiler/protocol.ts';
import { example, request, single } from './compiler.ts';

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** A compiler whose answers the test lets go one by one. */
function held() {
  const queries: { query: Query; answer: (a?: Answer) => void }[] = [];
  return {
    queries,
    request: (query: Query) => new Promise<Answer>((resolve) => {
      queries.push({ query, answer: (a) => resolve(a ?? request(query)) });
    }),
  };
}

test('only the text of the last change is told', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let tree: Tree = single('fn a() { x1 }\n');
  const told: CheckResult[] = [];
  const compiler = held();
  const checker = new Checker(compiler, () => tree, (r) => told.push(r));
  checker.changed();
  t.mock.timers.tick(DEFAULT_WAIT - 1);
  checker.changed();
  t.mock.timers.tick(DEFAULT_WAIT - 1);
  assert.equal(compiler.queries.length, 0, 'not while the typing goes on');
  t.mock.timers.tick(1);
  assert.equal(compiler.queries.length, 1);

  // Two more changes while the first check runs.
  for (const name of ['x2', 'x3']) {
    tree = single(`fn a() { ${name} }\n`);
    checker.changed();
    t.mock.timers.tick(DEFAULT_WAIT);
  }
  assert.equal(compiler.queries.length, 1, 'one request at a time');
  compiler.queries[0]!.answer();
  await tick();
  assert.equal(told.length, 0, 'the overtaken answer is not told');
  assert.equal(compiler.queries.length, 2);
  compiler.queries[1]!.answer();
  await tick();
  assert.equal(told.length, 1);
  assert.match(told[0]!.diagnostics[0]!.message, /x3/);
});

test('errors keep the list of flows, and a fallen compiler keeps the errors', async () => {
  let tree: Tree = example('first');
  let falls = false;
  let last = undefined as CheckResult | undefined;
  const checker = new Checker(
    { request: async (q) => falls ? request({ cmd: 'bug' }) : request(q) },
    () => tree,
    (r) => { last = r; },
  );
  await checker.now();
  assert.equal(last!.diagnostics.length, 0);
  assert.ok(last!.took > 0);
  const flows = last!.flows;
  assert.deepEqual(flows.filter((f) => f.exported).map((f) => [f.path, f.file]), [
    ['echo.echo', 'echo.onsa'], ['keys.keys', 'keys.onsa'], ['voice.voice', 'voice.onsa'],
  ]);
  assert.deepEqual(flows.filter((f) => !f.exported).map((f) => f.path), ['parts.saw', 'parts.resonator']);

  tree = { ...tree, 'parts.onsa': tree['parts.onsa']!.replace('pub flow saw(f0: F32 at sample)', 'pub flow saw(f0: F64 at sample)') };
  await checker.now();
  const files = new Set(last!.diagnostics.map((d) => d.span.file));
  assert.ok(files.has('parts.onsa') && files.has('voice.onsa'), 'the flow that uses the part shows it too');
  assert.equal(last!.flows, flows);
  const { diagnostics } = last!;

  falls = true;
  await checker.now();
  assert.equal(last!.diagnostics, diagnostics);
  assert.match(last!.failure!, /requested compiler failure/);

  falls = false;
  tree = example('first');
  await checker.now();
  assert.deepEqual([last!.diagnostics.length, last!.failure], [0, undefined]);
});

test('a folder without onsa.toml says so', async () => {
  let last = undefined as CheckResult | undefined;
  await new Checker({ request: async (q) => request(q) }, () => ({ 'a.onsa': '' }), (r) => { last = r; }).now();
  assert.match(last!.failure!, /onsa\.toml/);
});

test('when the Worker is lost, its requests end and the next one gets a new Worker', async () => {
  const ports: (Port & { sent: number[]; gone: boolean })[] = [];
  const client = new CompilerClient(() => {
    const port: (typeof ports)[number] = {
      sent: [], gone: false, onmessage: null, onerror: null,
      postMessage({ id }) { port.sent.push(id); },
      terminate() { port.gone = true; },
    };
    ports.push(port);
    return port;
  });
  const [a, b] = [client.request({ cmd: 'version' }), client.request({ cmd: 'version' })];
  ports[0]!.onmessage!({ data: { id: ports[0]!.sent[1]!, answer: { exit: 0, text: 'b' } } });
  assert.equal((await b).text, 'b');
  ports[0]!.onerror!({ message: 'out of memory' });
  assert.deepEqual([(await a).exit, ports[0]!.gone], [101, true]);
  assert.match((await a).error!, /out of memory/);
  const c = client.request({ cmd: 'version' });
  assert.equal(ports.length, 2);
  ports[1]!.onmessage!({ data: { id: ports[1]!.sent[0]!, answer: { exit: 0, text: 'c' } } });
  assert.equal((await c).text, 'c');
});
