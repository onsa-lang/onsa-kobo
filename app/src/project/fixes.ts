// Applies a way to mend an error that the compiler offers (onsalang spec §18.1).
import { toRange } from '../compiler/places.ts';
import type { Fix, Tree } from '../compiler/protocol.ts';
import type { Project } from './project.ts';

/** The texts before and after, by file. */
export type Mended = Map<string, { before: string; after: string }>;

/**
 * All the edits of the fix, or nothing: `undefined` when the text is no longer the one that was checked,
 * for its places are then those of other words.
 */
export function applyFix(project: Project, checked: Tree, fix: Fix): Mended | undefined {
  const now = project.tree();
  const paths = Object.keys(checked);
  // A name can be changed in all files at once, so all of them have to be as they were.
  if (paths.length !== Object.keys(now).length || paths.some((p) => checked[p] !== now[p])) return undefined;
  const mended: Mended = new Map();
  for (const path of new Set(fix.edits.map((e) => e.span.file))) {
    const before = now[path];
    // A file of std.
    if (before === undefined) return undefined;
    // From the end, so that the places before stay. Two at one place go in the order they are written.
    const edits = fix.edits.filter((e) => e.span.file === path).map((e) => ({ ...toRange(before, e.span), insert: e.replace }));
    const after = edits.reverse().sort((a, b) => b.from - a.from || b.to - a.to)
      .reduce((text, { from, to, insert }) => text.slice(0, from) + insert + text.slice(to), before);
    mended.set(path, { before, after });
  }
  for (const [path, { after }] of mended) project.edit(path, after);
  return mended;
}
