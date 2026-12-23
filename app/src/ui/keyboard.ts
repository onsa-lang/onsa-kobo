// A keyboard on the screen, and the keys of the computer in the same places. It makes the words of
// `midi.Message` (onsalang std/midi.onsa): status, key and velocity from the high byte down.
import { h } from './dom.ts';

const FIRST = 48;
const KEYS = 25;
const BLACK = new Set([1, 3, 6, 8, 10]);
const VELOCITY = 100;
/** By the place of the key and not by its letter, so that it is the same on every layout. */
const COMPUTER = ['KeyA', 'KeyW', 'KeyS', 'KeyE', 'KeyD', 'KeyF', 'KeyT', 'KeyG', 'KeyY', 'KeyH', 'KeyU', 'KeyJ', 'KeyK'];

export const noteOn = (key: number): number => (0x90 << 16) | (key << 8) | VELOCITY;
export const noteOff = (key: number): number => (0x80 << 16) | (key << 8);

export interface KeyboardView {
  element: HTMLElement;
  /** True when the key of the computer was one of the keyboard. */
  key(e: KeyboardEvent): boolean;
  /** Lets every key go: the face is left, or the page loses the keys. */
  release(): void;
}

export function keyboardView(send: (message: number) => void): KeyboardView {
  /** What holds a note down (a pointer or a key of the computer), and which note. */
  const held = new Map<string, number>();
  const keys = new Map<number, HTMLElement>();

  const up = (by: string) => {
    const key = held.get(by);
    if (key === undefined) return;
    held.delete(by);
    if ([...held.values()].includes(key)) return;
    keys.get(key)?.classList.remove('down');
    send(noteOff(key));
  };
  const down = (by: string, key: number) => {
    if (held.get(by) === key) return;
    up(by);
    held.set(by, key);
    keys.get(key)?.classList.add('down');
    send(noteOn(key));
  };

  const pointer = (e: PointerEvent) => `pointer ${e.pointerId}`;
  const keyOf = (at: Element | null) => {
    const key = at?.getAttribute('data-key');
    return key === null || key === undefined ? undefined : Number(key);
  };
  const lift = (e: PointerEvent) => up(pointer(e));
  const element = h('div', {
    class: 'keyboard', role: 'group', 'aria-label': '鍵盤',
    onpointerdown(e: PointerEvent) {
      const key = keyOf(e.target as Element);
      if (key === undefined || e.button !== 0) return;
      element.setPointerCapture(e.pointerId);
      down(pointer(e), key);
    },
    // Sliding over the keys plays them.
    onpointermove(e: PointerEvent) {
      if (!held.has(pointer(e))) return;
      const key = keyOf(document.elementFromPoint(e.clientX, e.clientY));
      if (key !== undefined) down(pointer(e), key);
    },
    onpointerup: lift,
    onpointercancel: lift,
  });
  for (let key = FIRST; key < FIRST + KEYS; key++) {
    const view = h('div', { class: BLACK.has(key % 12) ? 'key black' : 'key', 'data-key': key });
    keys.set(key, view);
    element.append(view);
  }
  return {
    element,
    key(e) {
      const place = COMPUTER.indexOf(e.code);
      if (place < 0 || e.metaKey || e.ctrlKey || e.altKey) return false;
      if (e.type === 'keyup') up(e.code);
      else if (!e.repeat) down(e.code, FIRST + 12 + place);
      return true;
    },
    release() {
      for (const by of [...held.keys()]) up(by);
    },
  };
}
