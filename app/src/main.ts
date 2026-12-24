// Puts the page together. Everything the browser gives comes in here and in host/browser.ts.
import { CompilerClient } from './compiler/client.ts';
import type { Port } from './compiler/client.ts';
import { browserHost } from './host/browser.ts';
import { App } from './ui/app.ts';
import { codeEditor } from './ui/code-editor.ts';

const compiler = new CompilerClient(() =>
  new Worker(new URL('./compiler/worker.ts', import.meta.url), { type: 'module' }) as Port);
const root = document.getElementById('app')!;
const read = async (path: string) => (await fetch(path)).json();
const shelf = { examples: () => read('/examples.json'), std: () => read('/std.json') };

// `?check` runs the page by itself, once, and writes down what it saw (KT-7).
const checking = new URLSearchParams(location.search).has('check') ? await import('./check.ts') : undefined;
const app = new App(root, checking?.host ?? browserHost(), compiler, codeEditor, shelf);
checking?.offer(app, root);

addEventListener('keydown', (e) => app.keyFirst(e), { capture: true });
addEventListener('keydown', (e) => app.key(e));
addEventListener('keyup', (e) => app.key(e));
addEventListener('blur', () => app.releaseKeys());
addEventListener('focus', () => void app.refresh());
addEventListener('beforeunload', (e) => { if (app.unsaved) e.preventDefault(); });
