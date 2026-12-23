// A hand that takes hold of something and moves it.

export interface Hold {
  /** Pixels from where the hand began. */
  move(x: number, y: number): void;
  end(): void;
}

const ENDS = ['pointerup', 'pointercancel'] as const;

/** `begin` says what moves, or `undefined` when nothing is to move now. The buttons and the fields in the handle stay what they are. */
export function drag(handle: HTMLElement, begin: (e: PointerEvent) => Hold | undefined): void {
  let held: { pointer: number; x: number; y: number; hold: Hold } | undefined;
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || held || (e.target as Element).closest('button, input, select')) return;
    const hold = begin(e);
    if (!hold) return;
    // What it stands in may be a handle too.
    e.stopPropagation();
    held = { pointer: e.pointerId, x: e.clientX, y: e.clientY, hold };
    handle.setPointerCapture(e.pointerId);
    e.preventDefault();
    // On the document: the handle may be drawn anew under the hand, and an element that is gone gets no events.
    document.addEventListener('pointermove', move, true);
    for (const type of ENDS) document.addEventListener(type, end, true);
  });
  const move = (e: PointerEvent) => {
    if (held?.pointer === e.pointerId) held.hold.move(e.clientX - held.x, e.clientY - held.y);
  };
  const end = (e: PointerEvent) => {
    if (held?.pointer !== e.pointerId) return;
    const { hold } = held;
    held = undefined;
    document.removeEventListener('pointermove', move, true);
    for (const type of ENDS) document.removeEventListener(type, end, true);
    hold.end();
  };
}
