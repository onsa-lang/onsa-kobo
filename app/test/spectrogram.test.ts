// Which heights are in what goes out (KT-52).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nameNear } from '../src/audio/notes.ts';
import { Scope } from '../src/audio/scope.ts';
import { COLUMNS, FourierTransform, PER_SECOND, ROWS, Spectrogram, decibelsOf, heightOfHertz, hertzOf, keptFor } from '../src/audio/spectrogram.ts';

const RATES = [44_100, 48_000, 96_000];
const TOLD = 512;
type Make = (seconds: number) => number;

/** As a page does: told in pieces, and looked at after each. */
function hear(rate: number, seconds: number, ...sides: Make[]) {
  const scopes = sides.map(() => new Scope(rate, keptFor(rate)));
  const heights = new Spectrogram();
  let at = 0;
  let columns = 0;
  const go = (time: number, look = true) => {
    for (const end = at + time * rate; at < end; at += TOLD) {
      sides.forEach((make, s) => scopes[s]!.take(Float32Array.from({ length: TOLD }, (_, i) => make((at + i) / rate))));
      if (look) columns += heights.follow(scopes);
    }
  };
  go(seconds);
  return { heights, scopes, go, get columns() { return columns; } };
}
const sine = (hertz: number, size = 0.5): Make => (t) => size * Math.sin(2 * Math.PI * hertz * t);
/** The row of a frequency. */
const rowOf = (hertz: number) => Math.floor(heightOfHertz(hertz) * ROWS);
const top = (cells: Uint8Array) => cells.indexOf(Math.max(...cells));

test('the transform is that of the definition', () => {
  // 32 is twice a power of four, and 64 is one.
  for (const size of [8, 16, 32, 64]) {
    const [re, im] = [3, 7].map((k) => Float64Array.from({ length: size }, (_, i) => Math.sin(i * i + k)));
    const [a, b] = new FourierTransform(size).run(re!.slice(), im!.slice());
    for (let k = 0; k < size; k++) {
      let [r, m] = [0, 0];
      for (let i = 0; i < size; i++) {
        const turn = -2 * Math.PI * i * k / size;
        r += re![i]! * Math.cos(turn) - im![i]! * Math.sin(turn);
        m += re![i]! * Math.sin(turn) + im![i]! * Math.cos(turn);
      }
      assert.ok(Math.hypot(a[k]! - r, b[k]! - m) < 1e-9, `${size} ${k}`);
    }
  }
});

test('a sine is in the row of its frequency and as strong as it is, at every rate', () => {
  for (const rate of RATES) {
    for (const hertz of [30, 55, 110, 261.63, 440, 700, 1000, 3000, 9000, 18_000]) {
      const cells = hear(rate, 0.6, sine(hertz)).heights.column(0);
      const row = top(cells);
      // Down there, a bin is wider than a row.
      assert.ok(Math.abs(row - rowOf(hertz)) <= (hertz < 100 ? 2 : 1), `${hertz} Hz at ${rate}: ${hertzOf(row)}`);
      assert.ok(Math.abs(decibelsOf(cells[row]!) + 6.02) < 1.3, `${hertz} Hz at ${rate}: ${decibelsOf(cells[row]!)} dB`);
    }
  }
});

test('the harmonics of a note stand apart, and two low notes do from A2 on', () => {
  const saw: Make = (t) => Array.from({ length: 20 }, (_, k) => sine(110 * (k + 1), 0.4 / (k + 1))(t)).reduce((a, b) => a + b);
  const cells = hear(48_000, 0.6, saw).heights.column(0);
  for (let k = 1; k < 20; k++) {
    const between = Math.min(...cells.slice(rowOf(110 * k), rowOf(110 * (k + 1)) + 1));
    assert.ok(cells[rowOf(110 * (k + 1))]! - between > 20, `after harmonic ${k}`);
  }
  const [low, high] = [110, 138.59];
  const two = hear(48_000, 0.6, (t) => sine(low)(t) + sine(high)(t)).heights.column(0);
  assert.ok(two[rowOf(Math.sqrt(low * high))]! < Math.min(two[rowOf(low)]!, two[rowOf(high)]!) - 20);
});

test('there are as many columns in a second at every rate, and a sound begins where it does', () => {
  for (const rate of RATES) {
    // A hit after a second.
    const { heights, columns } = hear(rate, 2, (t) => (t >= 1 && t < 1.002 ? 0.9 * Math.sin(2 * Math.PI * 5000 * t) : 0));
    // Half of the long look is still to come.
    assert.ok(Math.abs(columns - COLUMNS - (2 - 0.09) * PER_SECOND) <= 3, `${columns} at ${rate}`);
    const row = rowOf(5000);
    const strengths = Array.from({ length: 150 }, (_, back) => heights.column(back)[row]!);
    const back = strengths.indexOf(Math.max(...strengths));
    assert.ok(Math.abs((columns - COLUMNS - 1 - back) / PER_SECOND - 1) <= 0.03, `${back} at ${rate}`);
  }
});

test('the louder one of two sides is seen, also when they would take each other away', () => {
  const [left, right] = [sine(500, 0.5), (t: number) => -sine(500, 0.5)(t)];
  const both = hear(48_000, 0.5, left, right).heights.column(0);
  assert.deepEqual(both, hear(48_000, 0.5, left).heights.column(0));
  const apart = hear(48_000, 0.5, sine(200, 0.1), sine(4000, 0.5)).heights.column(0);
  assert.ok(Math.abs(decibelsOf(apart[rowOf(200)]!) + 20) < 2);
  assert.ok(Math.abs(decibelsOf(apart[rowOf(4000)]!) + 6) < 2);
});

test('silence, what is no number, and what is over half of the rate are not seen', () => {
  assert.ok(hear(48_000, 0.5, () => 0).heights.column(0).every((v) => v === 0));
  assert.ok(hear(48_000, 0.5, () => NaN).heights.column(0).every((v) => v === 0));
  const slow = hear(22_050, 0.5, sine(8000)).heights.column(0);
  assert.equal(top(slow), rowOf(8000));
  assert.ok(slow.slice(rowOf(11_200)).every((v) => v === 0));
});

test('what nobody looked at stays empty, a short wait loses nothing, and another sound begins anew', () => {
  const heard = hear(48_000, 1, sine(1000));
  const { heights, go } = heard;
  const row = rowOf(1000);
  const gap = () => Array.from({ length: 300 }, (_, back) => heights.column(back)[row]!).filter((v) => v === 0).length;
  const before = gap();
  // The page was busy.
  go(0.3, false);
  go(0.3);
  assert.ok(Math.abs(gap() - before + 60) <= 3, `${gap()} ${before}`);
  // Another face was open.
  go(1.5, false);
  go(0.5);
  const empty = Array.from({ length: 200 }, (_, back) => heights.column(back)[row]!).filter((v) => v === 0).length;
  assert.ok(empty > 90 && empty < 110, `${empty}`);
  assert.ok(heights.column(0)[row]! > 200);
  // Longer than the whole picture.
  go(8, false);
  assert.equal(heights.follow(heard.scopes), COLUMNS);
  const next = [new Scope(48_000, keptFor(48_000))];
  next[0]!.take(new Float32Array(9600));
  assert.equal(heights.follow(next), COLUMNS);
  assert.ok(Array.from({ length: COLUMNS }, (_, back) => heights.column(back)).every((c) => c.every((v) => v === 0)));
  assert.equal(heights.follow([]), 0);
});

test('names of keys', () => {
  assert.deepEqual([440, 261.63, 27.5, 20, 466.2].map(nameNear), ['A4', 'C4', 'A0', 'D♯0', 'A♯4']);
});

/** A canvas in Node, which keeps the last picture. */
async function drawn() {
  await import('./page.ts');
  const { spectrogramView } = await import('../src/ui/spectrogram-view.ts');
  let pictures = 0;
  const image = { data: new Uint8ClampedArray(COLUMNS * ROWS * 4) };
  const proto = Object.getPrototypeOf(document.createElement('canvas')) as HTMLCanvasElement;
  const before = Object.getOwnPropertyDescriptor(proto, 'getContext');
  Object.defineProperty(proto, 'getContext', { value: () => ({ createImageData: () => image, putImageData: () => { pictures++; } }), configurable: true });
  const scopes = [new Scope(48_000, keptFor(48_000))];
  const view = spectrogramView(() => scopes);
  if (before) Object.defineProperty(proto, 'getContext', before);
  const canvas = view.element.querySelector('canvas')!;
  for (let i = 0; i < 6; i++) canvas.style.setProperty(`--heat-${i}`, `rgb(${i * 50}, 0, 0)`);
  let wide = 500;
  Object.defineProperty(canvas, 'clientWidth', { get: () => wide });
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 500, height: 360 }) as DOMRect;
  document.body.replaceChildren(view.element);
  return {
    view, scopes, canvas, image,
    get pictures() { return pictures; },
    hide(on: boolean) { wide = on ? 0 : 500; },
    async frames(count: number) { await new Promise((resolve) => setTimeout(resolve, 20 * count)); },
  };
}

test('the picture: high above low, the newest at the right, and what is under the pointer', async () => {
  const page = await drawn();
  let at = 0;
  const go = (seconds: number, make: Make) => { for (const end = at + seconds * 48_000; at < end; at += TOLD) page.scopes[0]!.take(Float32Array.from({ length: TOLD }, (_, i) => make((at + i) / 48_000))); };
  page.view.run(true);
  for (let i = 0; i < 8; i++) {
    go(0.05, sine(1000));
    await page.frames(3);
  }
  const red = (x: number, y: number) => page.image.data[4 * (y * COLUMNS + x)]!;
  const y = ROWS - 1 - rowOf(1000);
  assert.ok(red(COLUMNS - 1, y) > 200, `${red(COLUMNS - 1, y)}`);
  assert.ok(red(COLUMNS - 1, y + 60) < 60 && red(COLUMNS - 1, y - 60) < 60);
  assert.equal(red(COLUMNS - 100, y), 0, 'before it began');
  // Nothing is made of a face that is hidden, nor at rest.
  page.hide(true);
  await page.frames(2);
  const before = page.pictures;
  go(0.2, sine(1000));
  await page.frames(4);
  assert.equal(page.pictures, before);
  page.hide(false);
  await page.frames(4);
  assert.ok(page.pictures > before);
  page.view.run(false);
  const last = page.pictures;
  go(0.2, sine(1000));
  await page.frames(4);
  assert.equal(page.pictures, last);
  // The last picture can still be read.
  const plate = page.view.element.querySelector('.plate')!;
  const words = page.view.element.querySelector('output')!;
  assert.equal(words.hidden, true);
  plate.dispatchEvent(new PointerEvent('pointermove', { clientX: 499, clientY: y + 0.5 }));
  assert.match(words.textContent!, /^(?:100|101|99\d)\d* Hz　B5　−[67] dB$/);
  assert.equal(words.hidden, false);
  plate.dispatchEvent(new PointerEvent('pointermove', { clientX: 10, clientY: y + 0.5 }));
  assert.match(words.textContent!, /−90 dB より弱い$/);
  plate.dispatchEvent(new PointerEvent('pointerleave', {}));
  assert.equal(words.hidden, true);
  page.view.close();
});

test('in the words of the reading', async () => {
  await import('./page.ts');
  const { wordsOf, between } = await import('../src/ui/spectrogram-view.ts');
  assert.equal(wordsOf(rowOf(440), 255), '440 Hz　A4　0 dB');
  assert.equal(wordsOf(rowOf(440), 254), '440 Hz　A4　0 dB');
  assert.equal(wordsOf(rowOf(12_000), 128), '12100 Hz　F♯9　−45 dB');
  const colours = new Uint8Array(between([[0, 0, 0], [100, 200, 50], [255, 255, 255]]).buffer);
  assert.deepEqual([...colours.slice(0, 4)], [0, 0, 0, 255]);
  assert.deepEqual([...colours.slice(-4)], [255, 255, 255, 255]);
});
