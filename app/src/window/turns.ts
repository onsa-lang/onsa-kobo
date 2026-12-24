// The steps that can be taken back are kept where they are made: the notes in one place, the code in another. Each has
// a number, so that the one that was made last goes first (KT-44).
let turns = 0;
export const nextTurn = (): number => ++turns;

interface Past {
  next(again: boolean): number | undefined;
  undo(again: boolean): unknown;
}

/** Takes back the last step of all of them, or makes the first one again. False: there is none. */
export function undoIn(all: readonly Past[], again: boolean): boolean {
  const steps = all.flatMap((past) => {
    const at = past.next(again);
    return at === undefined ? [] : [{ past, at }];
  }).sort((a, b) => (again ? a.at - b.at : b.at - a.at));
  steps[0]?.past.undo(again);
  return steps.length > 0;
}
