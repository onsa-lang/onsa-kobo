// The whole page without a browser: a DOM in Node, the real compiler, and voices in a thread (node-audio.ts).
// What it cannot show is how the page looks, and what only Chrome has: the folder, the worklet, the speaker.
import { setImmediate } from 'node:timers/promises';
import { GlobalWindow } from 'happy-dom';
import type { Folder, Host } from '../src/host/host.ts';
import type { App as TheApp } from '../src/ui/app.ts';
import { example, request } from './compiler.ts';
import { std } from '../tools/serve.ts';
import { NodeAudio } from './node-audio.ts';
import { NodeMidi } from './node-midi.ts';

const window = new GlobalWindow({ url: 'http://localhost/' });
Object.defineProperty(globalThis, 'window', { value: window });
for (const name of [
  'document', 'getComputedStyle', 'localStorage', 'Node', 'Event', 'KeyboardEvent', 'PointerEvent', 'MouseEvent',
  'MutationObserver',
]) {
  Object.defineProperty(globalThis, name, { value: window[name as never], configurable: true, writable: true });
}
Object.assign(window.Element.prototype, { setPointerCapture() {} });
// As often as a screen, and no reason for the tests to go on.
Object.assign(globalThis, { requestAnimationFrame: (run: () => void) => setTimeout(run, 16).unref(), cancelAnimationFrame: clearTimeout });

// After the globals above: CodeMirror looks for them as it loads.
const { EditorView } = await import('@codemirror/view');
const { codeEditor } = await import('../src/ui/code-editor.ts');
const { App } = await import('../src/ui/app.ts');

export interface Page {
  app: TheApp;
  root: HTMLElement;
  audio: NodeAudio;
  midi: NodeMidi;
  /** What the folder question answers. */
  picks: (Folder | undefined)[];
  /** The element with this selector whose text holds these words: in the window in front when it has one. */
  find(selector: string, words?: string): HTMLElement;
  click(selector: string, words?: string): Promise<void>;
  /** Until this holds: the page works in many small steps. */
  until(holds: () => boolean, what?: string): Promise<void>;
}

/** The editor in this part of the page: its text, and typing in it. */
export function editorIn(element: Element) {
  const view = EditorView.findFromDOM(element.querySelector<HTMLElement>('.cm-editor')!)!;
  const press = (key: string, more: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more });
    view.contentDOM.dispatchEvent(e);
    return e;
  };
  return {
    view,
    press,
    get text() { return view.state.sliceDoc(); },
    get selected() { return view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to); },
    /** The labels of the open list. */
    get choices() { return [...view.dom.querySelectorAll('.cm-choices .label')].map((l) => l.textContent); },
    /** Puts the cursor after these words. */
    go(words: string) {
      const at = view.state.sliceDoc().indexOf(words);
      if (at < 0) throw new Error(`no "${words}"`);
      view.dispatch({ selection: { anchor: at + words.length } });
    },
    /** Letter by letter, as the keyboard does. */
    type(words: string) {
      for (const c of words) {
        if (press(c).defaultPrevented) continue;
        const { from, to } = view.state.selection.main;
        view.dispatch({ changes: { from, to, insert: c }, selection: { anchor: from + 1 }, userEvent: 'input.type' });
      }
    },
    replace(words: string, by: string) {
      const from = view.state.sliceDoc().indexOf(words);
      if (from < 0) throw new Error(`no "${words}"`);
      view.dispatch({ changes: { from, to: from + words.length, insert: by }, userEvent: 'input.type' });
    },
  };
}

export async function openPage(): Promise<Page> {
  const audio = new NodeAudio();
  const midi = new NodeMidi();
  const picks: (Folder | undefined)[] = [];
  const host: Host = {
    files: { pick: async () => picks.shift(), last: async () => undefined },
    audio,
    midi,
  };
  const root = document.createElement('div');
  document.body.replaceChildren(root);
  localStorage.clear();
  const app = new App(root, host, { request: async (q) => request(q) }, codeEditor, { examples: async () => ({ first: example('first'), song: example('song'), face: example('face'), knobs: example('knobs') }), std: async () => std() });
  const page: Page = {
    app, root, audio, midi, picks,
    find(selector, words = '') {
      const found = [...(root.querySelector('.window.front')?.querySelectorAll<HTMLElement>(selector) ?? []), ...root.querySelectorAll<HTMLElement>(selector)].find((e) => (e.textContent ?? '').includes(words));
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
