// Puts the page together. Everything the browser gives comes in here and in host/browser.ts.
import { CompilerClient } from './compiler/client.ts';
import type { Port } from './compiler/client.ts';
import { browserHost } from './host/browser.ts';
import { App } from './ui/app.ts';
import { plainEditor } from './ui/plain-editor.ts';

const compiler = new CompilerClient(() =>
  new Worker(new URL('./compiler/worker.ts', import.meta.url), { type: 'module' }) as Port);
const app = new App(document.getElementById('app')!, browserHost(), compiler, plainEditor,
  async () => (await fetch('/examples.json')).json());

addEventListener('keydown', (e) => app.key(e));
addEventListener('keyup', (e) => app.key(e));
addEventListener('blur', () => app.releaseKeys());
addEventListener('focus', () => void app.refresh());
addEventListener('beforeunload', (e) => { if (app.unsaved) e.preventDefault(); });
