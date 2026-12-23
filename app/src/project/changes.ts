// From an old text to a new one as small changes, so that the cursor and the parts of the screen that sit
// in untouched text stay where they are.

export interface Change {
  from: number;
  to: number;
  insert: string;
}

const isSpace = (c: string | undefined): boolean => c === ' ' || c === '\n' || c === '\t' || c === '\r';

export function changes(old: string, now: string): Change[] {
  if (old === now) return [];
  return spaces(old, now) ?? [middle(old, now)];
}

/** What `fmt` does: only the space between the words differs. One change per run of space. */
function spaces(old: string, now: string): Change[] | undefined {
  const found: Change[] = [];
  let i = 0;
  let j = 0;
  while (i < old.length || j < now.length) {
    const [a, b] = [i, j];
    while (isSpace(old[i])) i++;
    while (isSpace(now[j])) j++;
    if (old.slice(a, i) !== now.slice(b, j)) found.push({ from: a, to: i, insert: now.slice(b, j) });
    if (old[i] !== now[j]) return undefined;
    if (i < old.length) i++, j++;
  }
  return found;
}

/** Everything between the first and the last difference. */
function middle(old: string, now: string): Change {
  const shorter = Math.min(old.length, now.length);
  let from = 0;
  while (from < shorter && old[from] === now[from]) from++;
  let end = 0;
  while (end < shorter - from && old[old.length - 1 - end] === now[now.length - 1 - end]) end++;
  // Not between the halves of a character outside the BMP.
  const half = (text: string, at: number) => at > 0 && at < text.length && text.codePointAt(at - 1)! > 0xffff;
  if (half(old, from) || half(now, from)) from--;
  if (half(old, old.length - end) || half(now, now.length - end)) end--;
  return { from, to: old.length - end, insert: now.slice(from, now.length - end) };
}
