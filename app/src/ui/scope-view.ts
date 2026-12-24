// The sound of a flow for the eye (KT-31): a line for each channel, and how loud. It asks for the samples at each
// frame of the screen, and only while there is something to see.
import type { Scope } from '../audio/scope.ts';
import { decibels, heightOf } from '../audio/scope.ts';
import { h, put, set } from './dom.ts';

export interface ScopeView {
  element: HTMLElement;
  /** Begins to draw, or rests. At rest nothing is seen of the old sound. */
  run(on: boolean): void;
}

const drawn = new Set<() => void>();
let asked = false;
function frame(): void {
  asked = false;
  for (const draw of [...drawn]) draw();
  ask();
}
function ask(): void {
  if (asked || drawn.size === 0) return;
  asked = true;
  requestAnimationFrame(frame);
}

/** Runs with each frame of the screen while it is on. */
export function eachFrame(draw: () => void): (on: boolean) => void {
  return (on) => {
    if (on) drawn.add(draw);
    else drawn.delete(draw);
    ask();
  };
}

function view(element: HTMLElement, draw: () => void, rest: () => void): ScopeView {
  rest();
  return {
    element,
    run(on) {
      if (on === drawn.has(draw)) return;
      if (on) drawn.add(draw);
      else {
        drawn.delete(draw);
        rest();
      }
      ask();
    },
  };
}

/** A canvas of the size that it has on the screen, and the pen in it. `undefined`: it is not seen. */
export function penIn(canvas: HTMLCanvasElement, pen: CanvasRenderingContext2D | null): { pen: CanvasRenderingContext2D; wide: number; tall: number; fine: number; columns: number } | undefined {
  const [width, height] = [canvas.clientWidth, canvas.clientHeight];
  if (!pen || width === 0) return undefined;
  const fine = globalThis.devicePixelRatio || 1;
  const [wide, tall] = [Math.round(width * fine), Math.round(height * fine)];
  if (canvas.width !== wide || canvas.height !== tall) Object.assign(canvas, { width: wide, height: tall });
  pen.clearRect(0, 0, wide, tall);
  pen.strokeStyle = getComputedStyle(canvas).color;
  pen.lineWidth = 1.5 * fine;
  pen.lineJoin = 'round';
  return { pen, wide, tall, fine, columns: Math.max(1, Math.floor(width)) };
}

/** `y`: where a value stands, from above. */
export function strokeTrace(pen: CanvasRenderingContext2D, { low, high }: { low: Float32Array; high: Float32Array }, fine: number, y: (value: number) => number): void {
  pen.beginPath();
  for (let c = 0; c < low.length; c++) {
    pen.lineTo((c + 0.5) * fine, y(high[c]!));
    pen.lineTo((c + 0.5) * fine, y(low[c]!));
  }
  pen.stroke();
}

/** The line of the last moments, one under the other for each channel. The edges are 1 and -1. */
export function traceView(scopes: () => readonly Scope[], span: number): ScopeView {
  const canvas = h('canvas', { class: 'trace', role: 'img', 'aria-label': '波形' });
  const pen = canvas.getContext('2d');
  return view(canvas, () => {
    // Nothing of a face that is hidden.
    const paper = penIn(canvas, pen);
    if (!paper) return;
    const { fine, tall, columns } = paper;
    const all = scopes();
    const each = tall / all.length;
    all.forEach((scope, i) => strokeTrace(paper.pen, scope.trace(columns, span), fine, (v) => each * (i + 0.5) - Math.min(1, Math.max(-1, v)) * (each / 2 - fine)));
  }, () => {
    pen?.clearRect(0, 0, canvas.width, canvas.height);
  });
}

/** A bar for each channel, from -60 dB to 0 dB, and in words when a speaker cannot take it. */
export function meterView(scopes: () => readonly Scope[]): ScopeView {
  const bars = h('span', { class: 'bars', role: 'meter', 'aria-label': '音の大きさ', 'aria-valuemin': -60, 'aria-valuemax': 0 });
  const trouble = h('span', { class: 'bad' });
  return view(h('span', { class: 'meter' }, bars, trouble), () => {
    const all = scopes();
    if (bars.children.length !== all.length) put(bars, ...all.map(() => h('i', {}, h('b'))));
    all.forEach((scope, i) => { (bars.children[i]!.firstChild as HTMLElement).style.transform = `scaleX(${heightOf(scope.level).toFixed(3)})`; });
    const most = Math.max(0, ...all.map((s) => s.level));
    const words = decibels(most);
    if (bars.title !== words) set(bars, { title: words, 'aria-valuetext': words, 'aria-valuenow': Math.max(-60, 20 * Math.log10(most || 1e-9)).toFixed(1) });
    const say = all.some((s) => s.broken) ? '数でない値' : all.some((s) => s.over) ? '1 を超過' : '';
    if (trouble.textContent !== say) put(trouble, say);
  }, () => {
    put(bars);
    put(trouble);
    set(bars, { title: undefined, 'aria-valuetext': undefined, 'aria-valuenow': undefined });
  });
}
