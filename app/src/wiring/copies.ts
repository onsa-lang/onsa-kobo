// The large values that a flow copies while it sounds, by the lines of an editor (KT-53). It is what the compiler says
// is left over, and not all of it: that a line has no mark does not mean that nothing is copied there.
import { isStd, STD } from '../compiler/look.ts';
import type { Copied, FlowShape, Span } from '../compiler/protocol.ts';

/** What stands behind a line. */
export interface CopyMark {
  /** From 1 on. */
  line: number;
  label: string;
  title: string;
  /** So much that the sound can come too late. */
  heavy: boolean;
  /** Where the largest copy is, when it is not in this file. */
  there?: Span;
}

/** A flow that was built, and what it copies. */
export interface Copying { flow: string; copies: readonly Copied[] }

/** Bytes in a second that are heavy: about a twentieth of the time that there is for the sound (docs/tasks/KT-53.md). */
const HEAVY = 2 ** 31;
const RATE = 48000;
/** Samples that are computed together. */
const BLOCK = 128;

/** How many times in a second, and the words for it. The compiler tells how often the place is come by, not whether it copies each time. */
function oftenOf(stage: string | undefined): { times: number; words: string } {
  const [, op, n] = /^sample(?: ([*/]) (\d+))?$/.exec(stage ?? '') ?? [];
  if (op === '/') return { times: RATE / Number(n), words: `${n} サンプルごとに` };
  if (op === '*') return { times: RATE * Number(n), words: `1 サンプルに ${n} 回` };
  if (stage === 'sample') return { times: RATE, words: '1 サンプルごとに' };
  // An event is seldom, but how seldom nobody knows.
  if (stage === 'event') return { times: 0, words: 'イベントごとに' };
  // Without a stage it is done at each call, as what is at `param`.
  if (stage === undefined || stage === 'param') return { times: RATE / BLOCK, words: 'まとまりごとに' };
  return { times: 0, words: `${stage} で` };
}

/** `shapes`: of the text that was built. Each flow is one that the editor or another window shows. */
export function copyMarks(file: string, shapes: readonly FlowShape[], all: readonly Copying[]): CopyMark[] {
  const lines = new Map<number, Map<string, Item>>();
  for (const { flow, copies } of all) {
    const top = shapes.find((s) => s.path === flow);
    for (const copy of copies) {
      const { span, bytes, stage } = copy;
      const whole = shapes.find((s) => s.file === span.file && wraps(span, s));
      const own = span.file === file;
      if (!own && top?.file !== file) continue;
      const places = own ? [whole?.name_span[2] ?? span.line] : callsOf(top!, span, shapes);
      const { times, words } = oftenOf(stage);
      const item = { copy, words, much: bytes * times, own, where: own ? whole && `${whole.name} の中のどこか` : `${isStd(span.file) ? span.file.slice(STD.length) : span.file} の ${span.line} 行目` };
      // Two windows may have the same part in them. Their columns differ by the knobs that are put in for the ear.
      const key = [span.file, span.line, bytes, stage].join();
      for (const line of places) {
        const list = lines.get(line) ?? new Map<string, Item>();
        lines.set(line, list.set(key, item));
      }
    }
  }
  return [...lines].map(([line, items]) => markOf(line, [...items.values()].sort((a, b) => b.much - a.much || b.copy.bytes - a.copy.bytes)));
}

/** The lines of a flow that call the part with this place in it, also by way of others. Of a function nobody says who calls it: then it is the line with the name of the flow. */
function callsOf(top: FlowShape, { file, line }: Span, shapes: readonly FlowShape[]): number[] {
  const inner = shapes.find((s) => s.file === file && s.span[0] <= line && line <= s.span[2]);
  const values = ({ lets, output }: FlowShape) => [...lets.map((l) => l.value), ...(output ? [output] : [])];
  const seen = new Set<string>();
  const comes = (path: string | undefined): boolean => {
    if (path === undefined || seen.has(path)) return false;
    seen.add(path);
    const shape = shapes.find((s) => s.path === path);
    return shape !== undefined && (shape === inner || values(shape).some((v) => v.kind === 'flow' && comes(v.flow)));
  };
  const found = !inner ? [] : values(top).filter((v) => {
    seen.clear();
    return v.kind === 'flow' && comes(v.flow);
  });
  return found.length > 0 ? found.map((v) => v.span[2]) : [top.name_span[2]];
}

interface Item { copy: Copied; words: string; much: number; own: boolean; where: string | undefined }

/** What the compiler puts in by itself has the place of the whole flow. */
function wraps(span: Span, { name_span, body_span }: FlowShape): boolean {
  if (!body_span) return false;
  const after = (a: number, b: number, c: number, d: number) => a > c || a === c && b >= d;
  return after(name_span[0], name_span[1], span.line, span.col) && span.end_line === body_span[2];
}

function markOf(line: number, items: readonly Item[]): CopyMark {
  const [most] = items as [Item];
  const heavy = items.some((i) => i.much >= HEAVY);
  const far = items.find((i) => !i.own);
  const title = [
    '大きな値を、計算のたびに丸ごと写しています',
    ...items.map(({ copy, words, much, where }) => `・${words} ${sizeOf(copy.bytes)}${much > 0 ? `、1 秒に約 ${sizeOf(much)}` : ''}${where ? `（${where}）` : ''}`),
    heavy && '音が間に合わなくなることがあります',
    items.some((i) => i.words === 'まとまりごとに') && 'まとまりは、一度に計算する分です。ふつうは 128 サンプルで、行の波形を見ている間は 1 サンプルです',
    '条件、繰り返し、.up~ や .down~ の中では、回数がこれと違います',
    far && '押すと、写している所を見ます',
  ].filter(Boolean).join('\n');
  return {
    line, heavy, title,
    label: `${most.own ? '' : '部品の中で '}${most.words} ${sizeOf(most.copy.bytes)} 写す${items.length > 1 ? `、ほか ${items.length - 1}` : ''}`,
    ...(far && { there: far.copy.span }),
  };
}

/** As `onsa build` writes it: `188 KiB`, `2 KiB`, `1.5 MiB`. */
export function sizeOf(bytes: number): string {
  const units = ['バイト', 'KiB', 'MiB', 'GiB'];
  let [value, unit] = [bytes, 0];
  for (; value >= 1024 && unit < units.length - 1; unit++) value /= 1024;
  return `${value < 10 ? Number(value.toFixed(1)) : Math.round(value)} ${units[unit]}`;
}
