// From window to window by the keys of vim (KT-34): what the key after Ctrl+W means, and which window is on that side.
import type { Place } from '../project/layout.ts';

export type Side = 'left' | 'down' | 'up' | 'right';
export type Step = Side | 'next' | 'before' | 'close';

/** By the name of the key, as the browser gives it. The first five also with Ctrl held on. */
export const STEPS: Readonly<Record<string, Step>> = {
  h: 'left', j: 'down', k: 'up', l: 'right', w: 'next', W: 'before', q: 'close', c: 'close',
  ArrowLeft: 'left', ArrowDown: 'down', ArrowUp: 'up', ArrowRight: 'right',
};
export const WITH_CTRL = ['h', 'j', 'k', 'l', 'w'];

export interface Spot extends Place {
  id: string;
}

/** Pixels: the sums of shares are not exact. */
const NEAR = 0.5;

/** The window that a step leads to. `spots` are from the front to the back: of two as near, the one that was used last. */
export function windowAt(spots: readonly Spot[], id: string, step: Exclude<Step, 'close'>): string | undefined {
  const from = spots.find((s) => s.id === id);
  if (!from) return undefined;
  if (step === 'next' || step === 'before') {
    const all = [...spots].sort((a, b) => (Math.abs(a.x - b.x) > NEAR ? a.x - b.x : a.y - b.y));
    const to = all[(all.indexOf(from) + (step === 'next' ? 1 : all.length - 1)) % all.length]!;
    return to === from ? undefined : to.id;
  }
  let best: { id: string; far: number } | undefined;
  for (const to of spots) {
    const far = to === from ? undefined : farness(from, to, step);
    if (far !== undefined && (!best || far < best.far - NEAR)) best = { id: to.id, far };
  }
  return best?.id;
}

/** The one that takes the keys when a window closes: in a grid the one above or below, which also takes its room. */
export function heirOf(spots: readonly Spot[], id: string): string | undefined {
  for (const side of ['up', 'down', 'left', 'right'] as const) {
    const to = windowAt(spots, id, side);
    if (to !== undefined) return to;
  }
  return spots.find((s) => s.id !== id)?.id;
}

/** How far `to` is on this side of `from`; nothing when it is not on this side. */
function farness(from: Place, to: Place, side: Side): number | undefined {
  const level = side === 'left' || side === 'right';
  const [a, b] = level ? [from, to] : [turned(from), turned(to)];
  const back = side === 'left' || side === 'up';
  const ahead = (b.x + b.width / 2 - a.x - a.width / 2) * (back ? -1 : 1);
  const aside = Math.abs(b.y + b.height / 2 - a.y - a.height / 2);
  const gap = back ? a.x - b.x - b.width : b.x - a.x - a.width;
  const beside = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > NEAR;
  // Two that cover each other in part (they stand free) have no line between them: their middles tell.
  const covers = beside && gap < -NEAR && Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > NEAR;
  if (ahead <= 0 || (gap < -NEAR && !covers) || ((covers || !beside) && ahead < aside)) return undefined;
  return Math.max(0, gap) + (beside ? 0 : aside);
}

const turned = (p: Place): Place => ({ x: p.y, y: p.x, width: p.height, height: p.width });
