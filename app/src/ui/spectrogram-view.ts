// The heights of what goes out of a flow (KT-52): the newest at the right, high above low. The numbers are from
// `src/audio/spectrogram.ts`; this gives them their colours, and says what is under the pointer.
import { nameNear } from '../audio/notes.ts';
import type { Scope } from '../audio/scope.ts';
import { COLUMNS, FLOOR, PER_SECOND, ROWS, Spectrogram, decibelsOf, heightOfHertz, hertzOf } from '../audio/spectrogram.ts';
import { h, put, set } from './dom.ts';
import type { ScopeView } from './scope-view.ts';
import { eachFrame } from './scope-view.ts';

/** Lines across the picture. */
const MARKS = [50, 100, 200, 500, 1000, 2000, 5000, 10_000];
/** `--heat-0` to `--heat-5` of the page. */
const HEATS = 6;

export interface SpectrogramView extends ScopeView {
  /** Milliseconds of all the frames so far that had new columns: to make them, and to draw them. */
  readonly spent: Readonly<{ frames: number; columns: number; making: number; drawing: number }>;
  close(): void;
}

/** The picture stays when the sound ends, to be looked at. It goes with the next sound. */
export function spectrogramView(scopes: () => readonly Scope[]): SpectrogramView {
  const heights = new Spectrogram();
  const canvas = h('canvas', { width: COLUMNS, height: ROWS, role: 'img', 'aria-label': 'スペクトログラム' });
  const pen = canvas.getContext('2d');
  const image = pen?.createImageData(COLUMNS, ROWS);
  const pixels = image && new Uint32Array(image.data.buffer);
  const pointed = h('i', { class: 'pointed', hidden: true });
  const plate = h('div', { class: 'plate' }, canvas, ...MARKS.map((hertz) => h('i', { style: `bottom: ${up(hertz)}` })), pointed);
  const strength = h('span', { class: 'strength-scale' }, `−${-FLOOR} dB`, h('b'), '0 dB');
  const reading = h('output', { hidden: true });
  const element = h('div', { class: 'heights' },
    h('div', { class: 'hertz', 'aria-hidden': 'true' }, ...MARKS.map((hertz) => h('span', { style: `bottom: ${up(hertz)}` }, hertz < 1000 ? String(hertz) : `${hertz / 1000}k`))),
    plate, h('div', { class: 'under' }, h('span', {}, `${COLUMNS / PER_SECOND} 秒前`), strength, reading, h('span', {}, '今')));

  let colours: Uint32Array | undefined;
  /** Draws the newest columns, and moves the others to the left. */
  const paint = (columns: number) => {
    if (!pen || !image || !pixels) return;
    colours ??= coloursOf(canvas);
    // What goes over the left edge comes into the row above it at the right, where the new ones are written.
    pixels.copyWithin(0, columns);
    for (let back = 0; back < columns; back++) {
      const cells = heights.column(back);
      for (let row = 0, at = ROWS * COLUMNS - 1 - back; row < ROWS; row++, at -= COLUMNS) pixels[at] = colours[cells[row]!]!;
    }
    pen.putImageData(image, 0, 0);
  };

  let pointer: { clientX: number; clientY: number } | undefined;
  const read = () => {
    set(pointed, { hidden: !pointer });
    set(reading, { hidden: !pointer });
    set(strength, { hidden: pointer !== undefined });
    if (!pointer) return;
    const { left, top, width, height } = canvas.getBoundingClientRect();
    const part = (at: number, count: number) => Math.min(count - 1, Math.max(0, Math.floor(at * count)));
    const row = ROWS - 1 - part((pointer.clientY - top) / height, ROWS);
    const back = COLUMNS - 1 - part((pointer.clientX - left) / width, COLUMNS);
    pointed.style.bottom = `${(row + 0.5) / ROWS * 100}%`;
    const words = wordsOf(row, heights.column(back)[row]!);
    if (reading.textContent !== words) put(reading, words);
  };
  const point = (e?: PointerEvent) => { pointer = e; read(); };
  set(plate, { onpointermove: point, onpointerdown: point, onpointerleave: () => point() });

  const spent = { frames: 0, columns: 0, making: 0, drawing: 0 };
  /** On the screen, as far as the browser says. A face that is hidden has no width; one that is scrolled away has. */
  let seen = true;
  const watcher = globalThis.IntersectionObserver && new IntersectionObserver((all) => { seen = all.at(-1)!.isIntersecting; });
  watcher?.observe(canvas);
  const turn = eachFrame(() => {
    if (!seen || canvas.clientWidth === 0) return;
    const begin = performance.now();
    const columns = heights.follow(scopes());
    if (columns === 0) return;
    const between = performance.now();
    paint(columns);
    if (pointer) read();
    spent.frames++;
    spent.columns += columns;
    spent.making += between - begin;
    spent.drawing += performance.now() - between;
  });

  const dark = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
  const recolour = () => {
    colours = undefined;
    paint(COLUMNS);
  };
  dark?.addEventListener('change', recolour);
  return {
    element,
    spent,
    run: turn,
    close() {
      turn(false);
      watcher?.disconnect();
      dark?.removeEventListener('change', recolour);
    },
  };
}

const up = (hertz: number) => `${(heightOfHertz(hertz) * 100).toFixed(2)}%`;

/** `440 Hz　A4　−12 dB`. */
export function wordsOf(row: number, cell: number): string {
  const hertz = hertzOf(row);
  const under = Math.round(-decibelsOf(cell));
  return `${Number(hertz.toPrecision(3))} Hz　${nameNear(hertz)}　${under === 0 ? '0' : `−${under}`} dB${cell === 0 ? ' より弱い' : ''}`;
}

/** The colour of each strength, as a pixel has it. */
function coloursOf(canvas: HTMLCanvasElement): Uint32Array {
  const heats = Array.from({ length: HEATS }, (_, i) => {
    // The page knows which of the two it is, in the light or in the dark.
    canvas.style.color = `var(--heat-${i})`;
    return (getComputedStyle(canvas).color.match(/[\d.]+/g) ?? []).map(Number);
  });
  canvas.style.color = '';
  return between(heats);
}

/** 256 colours along those that are given (red, green, blue). */
export function between(heats: readonly (readonly number[])[]): Uint32Array {
  const bytes = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const at = i / 255 * (heats.length - 1);
    const k = Math.min(heats.length - 2, Math.floor(at));
    for (let c = 0; c < 3; c++) bytes[4 * i + c] = (heats[k]![c] ?? 0) * (1 - at + k) + (heats[k + 1]![c] ?? 0) * (at - k);
    bytes[4 * i + 3] = 255;
  }
  return new Uint32Array(bytes.buffer);
}
