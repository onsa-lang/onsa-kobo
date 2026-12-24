// The places of the compiler to the places of a text in JavaScript. The compiler counts lines and columns
// from 1 and a column in Unicode scalar values (onsalang spec §18.1); JavaScript counts UTF-16 units.
import type { Span } from './protocol.ts';

/** Offsets into `text`. A place beyond the text (it was edited since) goes to the nearest end. */
export function toRange(text: string, span: Pick<Span, 'line' | 'col' | 'end_line' | 'end_col'>): { from: number; to: number } {
  const from = toOffset(text, span.line, span.col);
  return { from, to: Math.max(from, toOffset(text, span.end_line, span.end_col)) };
}

/**
 * Where the name of a read is, and the `^` before it, when its place begins at `from`: the brackets around the name
 * belong to that place (onsalang S-1532).
 */
export function nameAt(text: string, from: number): { from: number; caret?: number } {
  const skip = (at: number) => at + /^(?:[\s(]|\/\/[^\n]*)*/.exec(text.slice(at))![0].length;
  const at = skip(from);
  return text[at] === '^' ? { from: skip(at + 1), caret: at } : { from: at };
}

function toOffset(text: string, line: number, col: number): number {
  let at = 0;
  for (let i = 1; i < line; i++) {
    const next = text.indexOf('\n', at);
    if (next < 0) return text.length;
    at = next + 1;
  }
  for (let i = 1; i < col && at < text.length && text[at] !== '\n'; i++) {
    at += text.codePointAt(at)! > 0xffff ? 2 : 1;
  }
  return at;
}
