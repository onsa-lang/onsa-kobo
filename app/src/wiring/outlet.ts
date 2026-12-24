// Where the code of a flow says what goes out, as sums that one more sound can go into (KT-44): the output itself, or
// the `let` that it names, or what goes into the last box; one sum, or one for each field of a struct.
import type { FlowShape, ReadShape, Tree, ValueShape } from '../compiler/protocol.ts';
import { idsOf } from './diagram.ts';
import { Trouble, sum } from './edit.ts';
import { Page, apply } from './gather.ts';
import { wordsOf } from './knobs.ts';

interface Place { from: number; to: number; field?: string }

/** Its fields when it is a sound: `[]` for one number, `undefined` for what is none. */
export function soundOf({ ty, clock, fields }: { ty?: string; clock?: string; fields?: [string, string][] }): string[] | undefined {
  if (clock !== undefined && clock !== 'sample') return undefined;
  if (ty === 'F32') return [];
  return fields && fields.length > 0 && fields.every(([, t]) => t === 'F32') ? fields.map(([name]) => name) : undefined;
}

export interface Outlets {
  places: Place[];
  reads: readonly ReadShape[];
  /** The number of the `let` that they are in. */
  index?: number;
}

/** The parts between the commas of `Name { … }`, when the text is that. */
function fieldsIn(text: string): { from: number; to: number; name: string; short: boolean }[] | undefined {
  const words = wordsOf(text);
  const head = /^\s*[A-Za-z_][\w.]*\s*\{/.exec(words);
  if (!head || !words.trimEnd().endsWith('}')) return undefined;
  const end = words.lastIndexOf('}');
  const found: { from: number; to: number; name: string; short: boolean }[] = [];
  let [depth, begin] = [0, head[0].length];
  for (let at = begin; at <= end; at++) {
    const c = words[at]!;
    if (at === end || c === ',' && depth === 0) {
      const part = words.slice(begin, at);
      const named = /^\s*(\w+)\s*(:\s*)?/.exec(part);
      if (named) {
        const from = begin + (named[2] === undefined ? part.length - part.trimStart().length : named[0].length);
        found.push({ from, to: begin + part.trimEnd().length, name: named[1]!, short: named[2] === undefined });
      } else if (part.trim() !== '') return undefined;
      begin = at + 1;
    } else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
  }
  return found;
}

const letOf = (shape: FlowShape, value: ValueShape, text: string): number => {
  const [read] = value.kind === 'expr' ? value.reads : [];
  const at = read?.whole && !read.fields && read.name === text.trim() ? shape.lets.findIndex((l) => l.names.length === 1 && l.names[0] === read.name) : -1;
  // One of a flow is a sound by itself: what comes beside it does not go through it.
  return shape.lets[at]?.value.kind === 'expr' ? at : -1;
};

/** `deep`: also where a name or the last box leads to. */
export function outletsOf(page: Page, deep = true): Outlets {
  const { shape, source } = page;
  const wanted = soundOf(shape.out);
  const trouble = new Trouble('出力の式が、ここから書き足せる形ではありません。コードで直してください');
  if (!wanted) throw new Trouble('この flow の出力は、音（F32 か、F32 だけの欄を持つ struct）ではありません');
  let value = shape.output!;
  let index: number | undefined;
  for (;;) {
    const { from, to } = page.range(value.span);
    const text = source.slice(from, to);
    const inside = index === undefined ? {} : { index };
    const next: number = deep ? letOf(shape, value, text) : -1;
    if (next >= 0 && (index === undefined || next < index)) {
      [value, index] = [shape.lets[next]!.value, next];
      continue;
    }
    if (value.kind === 'expr') {
      if (wanted.length === 0) return { places: [{ from, to }], reads: value.reads, ...inside };
      const parts = fieldsIn(text);
      if (!parts || parts.some((p) => p.short) || wanted.some((name) => !parts.some((p) => p.name === name))) throw trouble;
      return { places: parts.map((p) => ({ from: from + p.from, to: from + p.to, field: p.name })), reads: value.reads, ...inside };
    }
    const first = deep && wanted.length === 0 && value.kind === 'flow' ? value.args.find((a) => a.port?.ty === 'F32' && a.port.clock === 'sample') : undefined;
    if (!first) {
      if (!deep && wanted.length === 0) return { places: [{ from, to }], reads: [], ...inside };
      throw trouble;
    }
    value = { kind: 'expr', span: first.span, reads: first.reads };
  }
}

/** The words for a box, or an input, in one sum. */
function termOf(name: string, fields: readonly string[], place: Place): string {
  if (fields.length === 0) return name;
  if (place.field !== undefined && fields.includes(place.field)) return `${name}.${place.field}`;
  if (place.field === undefined) return fields.length === 1 ? `${name}.${fields[0]}` : `${(1 / fields.length).toFixed(3).replace(/0+$/, '')} * (${fields.map((f) => `${name}.${f}`).join(' + ')})`;
  throw new Trouble(`${name} の出力（${fields.join('、')}）は、この flow の出力と欄の名前が違います。コードでつないでください`);
}

/** The code with the sound of a box in what goes out. It takes the place of `instead`, when that is there. */
export function intoOutput(shape: FlowShape, files: Tree, box: string, instead?: string): string {
  const page = new Page(shape, files);
  const line = shape.lets[idsOf(shape).indexOf(box)];
  const fields = line && soundOf(line);
  if (!fields) throw new Trouble(`${box} の出力は、音ではありません`);
  const { places, reads } = outletsOf(page);
  const edits: { from: number; to: number; insert: string }[] = [];
  const within = (at: { from: number; to: number }) => places.find((p) => p.from <= at.from && at.to <= p.to);
  if (instead !== undefined) {
    for (const read of reads) {
      const at = page.range(read.span);
      const place = within(at);
      if (read.name === instead && !read.fields && place) edits.push({ ...at, insert: termOf(box, fields, place) });
    }
  }
  if (edits.length === 0) {
    for (const place of places) {
      const text = page.source.slice(place.from, place.to);
      const term = termOf(box, fields, place);
      edits.push({ from: place.from, to: place.to, insert: /^0(?:\.0*)?(?:\s+at\s+sample)?$/.test(text.trim()) ? term : `${sum(text)} + ${term}` });
    }
  }
  return apply(page.source, [...edits, ...keptBy(page, box)], 0, page.source.length);
}

/** The `let _ = box`, which nothing needs any more. */
function keptBy(page: Page, box: string): { from: number; to: number; insert: string }[] {
  return page.shape.lets.flatMap(({ names, value }, i) => (names.length === 0 && value.kind === 'expr' && value.reads.some((r) => r.whole && r.name === box && !r.fields) ? [{ ...page.block(i), insert: '' }] : []));
}

/** The code with an input `on` that silences what goes out. */
export function hushedCode(shape: FlowShape, files: Tree, on: string, name: string): string {
  const page = new Page(shape, files);
  const { places } = outletsOf(page, false);
  const { from } = page.range(shape.output!.span);
  const line = page.source.lastIndexOf('\n', from - 1) + 1;
  const indent = page.source.slice(line, from);
  const gain = `smooth~(if ${on} { 1.0 } else { 0.0 }, 0.01)`;
  const alone = indent.trim() === '';
  const factor = (text: string) => (/^[\w.]+$|^[\w.]+~?\([^()]*\)$/.test(text) ? text : `(${text})`);
  const edits = places.map((p) => ({ from: p.from, to: p.to, insert: `${factor(page.source.slice(p.from, p.to))} * ${alone ? name : gain}` }));
  return apply(page.source, [...(alone ? [{ from: line, to: line, insert: `${indent}let ${name} = ${gain}\n` }] : []), ...edits], 0, page.source.length);
}
