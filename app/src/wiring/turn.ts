// Notes that the code plays become notes of a hand, and notes of a hand become code (KT-40). Both change the flow in
// one place: what was a box is an input of the same name then, or the other way around, so all that reads it stays as
// it is. Whether the result is a program is for the compiler to say.
import { MIDI_MESSAGE } from '../audio/table.ts';
import type { Note } from '../audio/notes.ts';
import type { FlowShape, Tree } from '../compiler/protocol.ts';
import { idsOf } from './diagram.ts';
import { Trouble } from './edit.ts';
import { Page, apply, fresh, readsOf, tidied, withUses } from './gather.ts';
import { headOf, wordsOf } from './knobs.ts';

/** The boxes that put out messages: their notes can be known before they are played. */
export function ruleBoxes(shape: FlowShape): string[] {
  return idsOf(shape).flatMap((id, i) => {
    const { value } = shape.lets[i]!;
    return id !== undefined && !id.startsWith('_') && value.kind === 'flow' && value.out?.ty === MIDI_MESSAGE && value.out.clock === 'event' ? [id] : [];
  });
}

/** After the type and the clock of an input. The span of the compiler is of its name. */
function inputEnd(page: Page, index: number): number {
  const { from } = page.range(page.shape.inputs[index]!.span);
  const words = wordsOf(page.source);
  let depth = 0;
  for (let at = from; at < words.length; at++) {
    if ('([{'.includes(words[at]!)) depth++;
    else if (depth === 0 && ',)'.includes(words[at]!)) return at - (/\s*$/.exec(words.slice(from, at))![0].length);
    else if (')]}'.includes(words[at]!)) depth--;
  }
  return from;
}

const MIDI = { module: 'std', name: 'midi' };

/** The same project with one more flow, which has the inputs of this one and puts out what the box does. */
export function aheadOf(shape: FlowShape, files: Tree, box: string): { files: Tree; flow: string } {
  const page = new Page(shape, files);
  const ids = idsOf(shape);
  const wanted = new Set<number>();
  const want = (name: string) => {
    const at = shape.lets.findIndex((l, i) => ids[i] === name || l.names.includes(name));
    if (at < 0 || wanted.has(at)) return;
    wanted.add(at);
    for (const read of readsOf(shape.lets[at]!.value)) want(read.name);
  };
  want(box);
  const open = headOf(page.source, page.range(shape.name_span).to)!;
  const inputs = shape.inputs.length > 0 ? page.source.slice(open, inputEnd(page, shape.inputs.length - 1)) : '';
  const lines = [...wanted].sort((a, b) => a - b).map((i) => {
    const { from, to } = page.block(i);
    return page.source.slice(from, to);
  });
  const name = fresh('kobo_ahead', (n) => page.has(n));
  const text = `${page.source}\npub flow ${name}(${inputs}\n) -> midi.Message at event {\n${lines.join('')}  Some(${box})\n}\n`;
  return { files: { ...files, [shape.file]: withUses(text, [MIDI]) }, flow: `${shape.path.slice(0, shape.path.lastIndexOf('.'))}.${name}` };
}

function alone(shape: FlowShape, shapes: readonly FlowShape[]): void {
  const callers = shapes.filter((s) => [...s.lets.map((l) => l.value), ...(s.output ? [s.output] : [])].some((v) => v.kind === 'flow' && v.flow === shape.path));
  if (callers.length > 0) throw new Trouble(`${callers.map((s) => s.name).join('、')} がこの flow を呼んでいて、入力が変わると、そちらも直すことになります`);
}

/** The box goes, and an input of its name comes. */
export function toInput(shape: FlowShape, files: Tree, box: string, shapes: readonly FlowShape[]): string {
  const page = new Page(shape, files);
  alone(shape, shapes);
  const index = idsOf(shape).indexOf(box);
  if (index < 0) throw new Trouble(`${box} がありません`);
  const open = headOf(page.source, page.range(shape.name_span).to)!;
  const last = shape.inputs.length - 1;
  const at = last < 0 ? open : inputEnd(page, last);
  const input = `${box}: midi.Message at event`;
  const rest = /^\s*,?/.exec(page.source.slice(at))![0];
  const lines = /^,?[ \t]*(?:\/\/[^\n]*)?\n/.test(page.source.slice(at));
  const insert = last < 0 ? input : lines ? `,\n  ${input}` : `, ${input}`;
  const { from, to } = page.block(index);
  const text = apply(page.source, [{ from: at, to: at, insert: rest.includes(',') || !lines ? insert : `${insert},` }, { from, to, insert: '' }], 0, page.source.length);
  return tidied(withUses(text, [MIDI]), page.source);
}

/** The input goes, and a box of its name comes, which plays a file of its own. */
export function toCode(shape: FlowShape, files: Tree, input: string, notes: readonly Note[], shapes: readonly FlowShape[]): { text: string; file: string; clip: string } {
  const page = new Page(shape, files);
  alone(shape, shapes);
  if (notes.length === 0) throw new Trouble('ノートがありません');
  const at = shape.inputs.findIndex((i) => i.name === input);
  if (at < 0) throw new Trouble(`${input} がありません`);
  const ids = idsOf(shape);
  const has = (fields: readonly [string, string][] | undefined, name: string, ty: string) => fields?.some(([n, t]) => n === name && t === ty) === true;
  const head = shape.lets.findIndex((l, i) => ids[i] !== undefined && l.value.kind === 'flow' && has(l.value.out?.fields ?? l.fields, 'beat', 'F64') && has(l.value.out?.fields ?? l.fields, 'playing', 'Bool'));
  if (head < 0) throw new Trouble('曲の拍を読む箱がこの flow にありません。「曲の見本」の time.onsa の playhead~ のように、beat と playing を出す箱を足してください');
  if (shape.lets.some((l, i) => i <= head && readsOf(l.value).some((r) => r.name === input))) throw new Trouble(`${ids[head]} が ${input} より下にあるので、置き換えられません`);
  const own = `${input}_clip`;
  const clip = clipText(own, input, notes);
  const name = files[`${own}.onsa`] === undefined || files[`${own}.onsa`] === clip ? own : fresh(own, (n) => files[`${n}.onsa`] !== undefined || page.has(n));
  const { to } = page.block(head);
  const edits = [{ from: to, to, insert: `  let ${input} = ${name}~(${ids[head]}.beat, ${ids[head]}.playing)\n` }, { ...inputPlace(page, at), insert: '' }];
  return {
    text: tidied(withUses(apply(page.source, edits, 0, page.source.length), [{ module: name, name }]), page.source),
    file: `${name}.onsa`,
    clip: name === own ? clip : clipText(name, input, notes),
  };
}

/** An input with its attributes and its comma, and its line when it has one of its own. */
function inputPlace(page: Page, index: number): { from: number; to: number } {
  const { source, shape } = page;
  const open = headOf(source, page.range(shape.name_span).to)!;
  const own = { from: page.range(shape.inputs[index]!.span).from, to: inputEnd(page, index) };
  const before = index === 0 ? open : inputEnd(page, index - 1);
  const after = /^[ \t]*,[ \t]*/.exec(source.slice(own.to))?.[0].length ?? 0;
  const between = source.slice(before, own.from);
  if (between.includes('\n')) {
    // From the line after the one of the input before.
    const line = source.indexOf('\n', before);
    const end = source.indexOf('\n', own.to + after);
    return /^\s*$/.test(source.slice(own.to + after, end)) ? { from: line, to: end } : { from: line, to: own.to + after };
  }
  return index > 0 ? { from: before, to: own.to } : { from: before, to: own.to + after };
}

const decimal = (x: number): string => (Number.isInteger(x) ? x.toFixed(1) : String(x));

/** So many events can come at one sample. */
function crowd(notes: readonly Note[]): number {
  const ends = notes.map(([at, long]) => at + long);
  let most = 2;
  for (const [at] of notes) {
    const begin = notes.filter((n) => n[0] === at).length;
    // As many as sound are let go when the song goes elsewhere, and others may begin there.
    const sounding = notes.filter((n, i) => n[0] <= at && ends[i]! >= at).length;
    most = Math.max(most, begin + sounding);
  }
  return Math.min(64, 2 ** Math.ceil(Math.log2(most)));
}

/** A module with one flow, which plays the notes by the beat that it is given. It sounds as the notes of the hand do. */
export function clipText(name: string, input: string, notes: readonly Note[]): string {
  const count = notes.length;
  const times = crowd(notes);
  return `//! 「並び」の ${input} のノートをコードにした物。並びを直すときは、NOTES の数を書き換える。

use std.midi

/// 一音。頭と終わりは、曲の頭からの四分音符の数。
struct Note {
  from: F64,
  to: F64,
  key: U8,
  vel: U8,
}

const NOTES: [Note; ${count}] = [
${notes.map(([at, long, key, vel]) => `  Note { from: ${decimal(at)}, to: ${decimal(Number((at + long).toPrecision(12)))}, key: ${key}, vel: ${vel} },`).join('\n')}
]

/// \`on\` は一音ずつの今（0 鳴っていない、1 鳴っている、2 離すのを待つ）。\`does\` は今出す物（1 押す、2 離す）。
struct Now {
  on: [U8; ${count}],
  begun: F64,
  last: F64,
  until: F64,
  does: U32,
  note: U32,
}

const FAR: F64 = 1.0e18
const REST: Now = Now { on: [0; ${count}], begun: 0.0, last: FAR, until: 0.0, does: 0, note: 0 }

/// 一回に一つだけ出す。離す物が先。止める、飛ぶ、くり返す時は、鳴っている物を全て離す。
rt fn next(was: Now, beat: F64, playing: Bool) -> Now {
  var now = was
  now.does = 0
  now.last = if playing { beat } else { FAR }
  let jump = !playing || beat < was.last || beat - was.last > 0.015625
  if !jump && beat < was.until {
    return now
  }
  if jump {
    // 着いた所で始まる音は出し、それより前に始まった音は出さない。
    now.begun = beat - 0.000244140625
    for i in 0 ..< ${count} {
      if now.on[i] == 1 { now.on[i] = 2 }
    }
  }
  now.until = FAR
  for i in 0 ..< ${count} {
    if now.on[i] == 2 || (now.on[i] == 1 && NOTES[i].to <= beat) {
      now.on[i] = 0
      now.until = 0.0
      now.does = 2
      now.note = i
      return now
    }
  }
  if !playing {
    return now
  }
  for i in 0 ..< ${count} {
    let n = NOTES[i]
    if now.on[i] == 0 && n.from >= now.begun && n.from <= beat && beat < n.to {
      now.on[i] = 1
      now.until = 0.0
      now.does = 1
      now.note = i
      return now
    }
    let edge = if n.from > beat { n.from } else if now.on[i] == 1 { n.to } else { FAR }
    if edge < now.until { now.until = edge }
  }
  now
}

/// 和音と、離して押すのが同じサンプルに収まるように、一サンプルを ${times} 回に分ける。
flow beats(x: F64 at sample) -> F64 at (sample * ${times}) {
  [x; ${times}]
}

flow gates(x: Bool at sample) -> Bool at (sample * ${times}) {
  [x; ${times}]
}

flow say(beat: F64 at sample, playing: Bool at sample) -> midi.Message at event {
  let now = next(prev~(^now, REST), beat, playing)
  let n = NOTES[now.note]
  if now.does == 1 {
    Some(midi.Message.note_on(0, n.key, n.vel))
  } else if now.does == 2 {
    Some(midi.Message.note_off(0, n.key, 0))
  } else {
    None
  }
}

pub flow ${name}(beat: F64 at sample, playing: Bool at sample) -> midi.Message at event {
  Some(say~(beats~(beat), gates~(playing)).up~(${times}))
}
`;
}
