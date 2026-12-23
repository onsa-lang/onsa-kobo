// The whole page without a browser: a DOM in Node, the real compiler, and voices in a thread (node-audio.ts).
// What it cannot show is how the page looks, and what only Chrome has: the folder, the worklet, the speaker.
import { setImmediate } from 'node:timers/promises';
import { GlobalWindow } from 'happy-dom';
import type { Folder, Host } from '../src/host/host.ts';
import type { App as TheApp } from '../src/ui/app.ts';
import { example, request } from './compiler.ts';
import { NodeAudio } from './node-audio.ts';

const window = new GlobalWindow({ url: 'http://localhost/' });
Object.defineProperty(globalThis, 'window', { value: window });
for (const name of [
  'document', 'getComputedStyle', 'localStorage', 'Node', 'Event', 'KeyboardEvent', 'PointerEvent', 'MouseEvent',
  'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame',
]) {
  Object.defineProperty(globalThis, name, { value: window[name as never], configurable: true, writable: true });
}
Object.assign(window.Element.prototype, { setPointerCapture() {} });

// After the globals above: CodeMirror looks for them as it loads.
const { EditorView } = await import('@codemirror/view');
const { codeEditor } = await import('../src/ui/code-editor.ts');
const { App } = await import('../src/ui/app.ts');

export interface Page {
  app: TheApp;
  root: HTMLElement;
  audio: NodeAudio;
  /** What the folder question answers. */
  picks: (Folder | undefined)[];
  /** The element with this selector whose text holds these words. */
  find(selector: string, words?: string): HTMLElement;
  click(selector: string, words?: string): Promise<void>;
  /** Until this holds: the page works in many small steps. */
  until(holds: () => boolean, what?: string): Promise<void>;
}

/** The editor in this part of the page: its text, and typing in it. */
export function editorIn(element: Element) {
  const view = EditorView.findFromDOM(element.querySelector<HTMLElement>('.cm-editor')!)!;
  return {
    get text() { return view.state.sliceDoc(); },
    get selected() { return view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to); },
    replace(words: string, by: string) {
      const from = view.state.sliceDoc().indexOf(words);
      if (from < 0) throw new Error(`no "${words}"`);
      view.dispatch({ changes: { from, to: from + words.length, insert: by }, userEvent: 'input.type' });
    },
  };
}

export async function openPage(): Promise<Page> {
  const audio = new NodeAudio();
  const picks: (Folder | undefined)[] = [];
  const host: Host = {
    files: { pick: async () => picks.shift(), last: async () => undefined },
    audio,
    midi: { listen: async () => () => {} },
  };
  const root = document.createElement('div');
  document.body.replaceChildren(root);
  localStorage.clear();
  const app = new App(root, host, { request: async (q) => request(q) }, codeEditor, async () => ({ first: example('first') }));
  const page: Page = {
    app, root, audio, picks,
    find(selector, words = '') {
      const found = [...root.querySelectorAll<HTMLElement>(selector)].find((e) => (e.textContent ?? '').includes(words));
      if (!found) throw new Error(`no ${selector} with "${words}"`);
      return found;
    },
    async click(selector, words) {
      page.find(selector, words).click();
      await setImmediate();
    },
    async until(holds, what = holds.toString()) {
      for (let i = 0; i < 400; i++) {
        if (holds()) return;
        await setImmediate();
        if (i > 100) await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw new Error(`never: ${what}`);
    },
  };
  return page;
}
