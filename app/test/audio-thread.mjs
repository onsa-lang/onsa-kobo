// The other side of node-audio.ts: a thread with the globals of an AudioWorklet and no more.
import { parentPort, workerData } from 'node:worker_threads';

const makes = {};
let port;
globalThis.sampleRate = workerData.sampleRate;
globalThis.currentFrame = 0;
globalThis.AudioWorkletProcessor = class {
  constructor() { this.port = port; }
};
globalThis.registerProcessor = (name, processor) => { makes[name] = processor; };
// Chrome has none of these on the audio thread.
for (const name of ['TextDecoder', 'TextEncoder', 'fetch', 'performance', 'setTimeout', 'URL', 'Buffer', 'process']) {
  delete globalThis[name];
}
await import('../src/audio/worklet.ts');

const voices = new Map();
const ports = new Map();
let conductor;
/** As a page does it: all that sounds computes a block, and then the time goes on. */
function block(outputs, incoming = []) {
  conductor?.process([], [[new Float32Array(128)]]);
  for (const [id, voice] of voices) if (!voice.process([incoming], [outputs?.(id) ?? [new Float32Array(128), new Float32Array(128)]])) voices.delete(id);
  globalThis.currentFrame += 128;
}
parentPort.on('message', ({ voice, options, back, data, pass, render, course, incoming }) => {
  if (options) {
    port = { postMessage: (m) => back.postMessage(m), onmessage: null };
    ports.set(voice, port);
    voices.set(voice, new makes['onsa-voice']({ processorOptions: options }));
  } else if (course) {
    ports.get('conductor').onmessage({ data: course });
  } else if (back) {
    port = { postMessage: (m) => back.postMessage(m), onmessage: null };
    ports.set('conductor', port);
    conductor = new makes['onsa-conductor']({});
  } else if (data) {
    ports.get(voice).onmessage?.({ data });
  } else if (pass) {
    for (let b = 0; b < pass; b++) block();
  } else {
    const out = new Map([...voices.keys()].map((id) => [id, [new Float32Array(128 * render), new Float32Array(128 * render)]]));
    for (let b = 0; b < render; b++) block((id) => out.get(id).map((s) => s.subarray(128 * b, 128 * (b + 1))), incoming.map((s) => s.slice(128 * b, 128 * (b + 1))));
    parentPort.postMessage(out);
  }
});
