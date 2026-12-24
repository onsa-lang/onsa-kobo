// The other side of node-audio.ts: a thread with the globals of an AudioWorklet and no more.
import { parentPort, workerData } from 'node:worker_threads';

let make;
let port;
globalThis.sampleRate = workerData.sampleRate;
globalThis.AudioWorkletProcessor = class {
  constructor() { this.port = port; }
};
globalThis.registerProcessor = (name, processor) => {
  if (name === 'onsa-voice') make = processor;
};
// Chrome has none of these on the audio thread.
for (const name of ['TextDecoder', 'TextEncoder', 'fetch', 'performance', 'setTimeout', 'URL', 'Buffer', 'process']) {
  delete globalThis[name];
}
await import('../src/audio/worklet.ts');

const voices = new Map();
const ports = new Map();
parentPort.on('message', ({ voice, options, back, data, pass, render }) => {
  if (options) {
    port = { postMessage: (m) => back.postMessage(m), onmessage: null };
    ports.set(voice, port);
    voices.set(voice, new make({ processorOptions: options }));
  } else if (data) {
    ports.get(voice).onmessage?.({ data });
  } else if (pass) {
    for (let b = 0; b < pass; b++) voices.get(voice)?.process([], [[new Float32Array(128), new Float32Array(128)]]);
  } else {
    const out = new Map();
    for (const [id, one] of voices) {
      const sides = [new Float32Array(128 * render), new Float32Array(128 * render)];
      out.set(id, sides);
      for (let b = 0; b < render; b++) {
        const block = sides.map((s) => s.subarray(128 * b, 128 * (b + 1)));
        if (one.process([], [block])) continue;
        voices.delete(id);
        break;
      }
    }
    parentPort.postMessage(out);
  }
});
