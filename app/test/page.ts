// The whole page without a browser: a DOM in Node, the real compiler, and voices in a thread (node-audio.ts).
// What it cannot show is how the page looks, and what only Chrome has: the folder, the worklet, the speaker.
import { setImmediate } from 'node:timers/promises';
import { GlobalWindow } from 'happy-dom';
import type { Folder, Host } from '../src/host/host.ts';
import type { App } from '../src/ui/app.ts';
import type { MakeEditor } from '../src/ui/editor.ts';
import { example, request } from './compiler.ts';
import { NodeAudio } from './node-audio.ts';

const window = new GlobalWindow({ url: 'http://localhost/' });
for (const name of ['document', 'getComputedStyle', 'localStorage', 'Node', 'Event', 'KeyboardEvent', 'PointerEvent', 'MouseEvent'] as const) {
  Object.defineProperty(globalThis, name, { value: window[name as keyof typeof window], configurable: true, writable: true });
}
Object.assign(window.Element.prototype, { setPointerCapture() {} });

export interface Page {
  app: App;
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

export async function openPage(makeEditor?: MakeEditor): Promise<Page> {
  const { App } = await import('../src/ui/app.ts');
  const make = makeEditor ?? (await import('../src/ui/plain-editor.ts')).plainEditor;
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
  const app = new App(root, host, { request: async (q) => request(q) }, make, async () => ({ first: example('first') }));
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
