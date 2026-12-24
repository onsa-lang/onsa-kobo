// The other side of compiler.ts: the real compiler, as in the Worker of the page.
import { readFileSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';

const { out, done, port } = workerData;
const { Compiler } = await import(`${out}onsa_web.js`);
const compiler = new Compiler(new WebAssembly.Module(readFileSync(new URL('onsa_web.wasm', out))));
port.on('message', async (query) => {
  port.postMessage(await compiler.request(query));
  Atomics.store(done, 0, 1);
  Atomics.notify(done, 0);
});
parentPort.postMessage('ready');
