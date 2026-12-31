import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FlowShape, Tree } from '../src/compiler/protocol.ts';
import { diagramOf } from '../src/wiring/diagram.ts';
import type { Step } from '../src/wiring/edit.ts';
import { Trouble, edit } from '../src/wiring/edit.ts';
import { emptyFlow } from '../src/wiring/family.ts';
import { check as checked, example } from './compiler.ts';

const files = {
  'onsa.toml': '[package]\nname = "p"\nedition = "2026"\n',
  'parts.onsa': `pub struct Wide: Default {
  l: F32,
  r: F32,
}

pub struct Note: Default {
  key: U8,
  level: F32,
}

pub flow osc(@param(min: 20.0, max: 2000.0, default: 110.0) f0: F32 at param) -> F32 at sample {
  let p = prev~(^q)
  let q = p + f0 / sample_rate()
  q
}

pub flow filter(
  x: F32 at sample,
  @param(min: 20.0, max: 8000.0, default: 800.0, unit: "Hz")
  cutoff: F32 at param,
) -> F32 at sample {
  let y = prev~(^z)
  let z = y + (x - y) * (cutoff / sample_rate())
  z
}

pub flow split(x: F32 at sample) -> Wide at sample {
  Wide { l: x, r: 0.0 - x }
}

pub flow env(n: Note at event) -> F32 at sample {
  n.level at sample
}
`,
};
const HEAD = `//! 配線。

use parts.{Note, Wide, filter, osc, split}

pub flow patch(
  @param(min: 20.0, max: 2000.0, default: 110.0)
  pitch: F32 at param,
  n: Note at event,
) -> F32 at sample {
`;
const BODY = `  // 音の元
  let osc1 = osc~(pitch) // 主
  let osc2 = osc~(3.0)
  let filter1 = filter~(osc1, 800.0)

  // 左右に
  let split1 = split~(filter1)
  let _ = osc2
  split1.l
}
`;
/** Forms that a hand writes and the diagram does not. */
const RICH = `  let hit = n.level at sample
  let (a, b) = (osc~(pitch), osc~(2.0 * pitch))
  let loud = if hit > 0.5 { a } else { b * 0.5 }

  // 戻り
  let far = delay~(^low + 0.2 * loud, 300)
  let low = filter~(
    loud - 0.3 * far,
    pitch,
  )
  let _ = env~(n)
  let Wide { l: left, r: right } = split~(low)
  let same = prev~(prev~(left) * 0.5)
  0.5 * (left + right) - same
}
`;
const tree = (body = BODY, head = HEAD): Tree => ({ ...files, 'main.onsa': head + body });

function check(t: Tree): { shapes: FlowShape[]; codes: string[] } {
  const { shapes, diagnostics } = checked(t);
  return { shapes, codes: diagnostics.map((d) => `${d.code} ${d.message} ${d.span.line}`) };
}
const shapeOf = (t: Tree, path = 'main.patch') => check(t).shapes.find((s) => s.path === path)!;
const drawn = (t: Tree) => diagramOf(shapeOf(t), t['main.onsa']!);
const wires = (t: Tree) => {
  const { boxes, wires: all } = drawn(t);
  return all.map((w) => {
    const [from, to] = [w.from, w.to].map((id) => boxes.find((b) => b.id === id)!);
    const [out, inlet] = [from!.outs[w.outlet]!.name, to!.ins[w.inlet]!.label];
    return `${w.from}${out && `.${out}`} ${w.back ? '~>' : '->'} ${w.to}${inlet && `:${inlet}`}`;
  });
};
/** The body after the steps. The code is whole after each one. */
function after(t: Tree, ...steps: Step[]): Tree {
  for (const step of steps) {
    const { text } = edit(shapeOf(t), t, step);
    t = { ...t, 'main.onsa': text };
    assert.deepEqual(check(t).codes, [], `${JSON.stringify(step)}\n${text}`);
  }
  return t;
}
const body = (t: Tree) => t['main.onsa']!.slice(t['main.onsa']!.indexOf('sample {\n') + 9);
const at = (box: string, port = 0) => ({ box, port });
const connect = (from: string, outlet: number, to: string, inlet = 0): Step => ({ do: 'connect', from: at(from, outlet), to: at(to, inlet) });
const cut = (from: string, outlet: number, to: string, inlet = 0): Step => ({ do: 'cut', from: at(from, outlet), to: at(to, inlet) });
const change = (text: string, ...pairs: [string, string][]) => pairs.reduce((all, [a, b]) => {
  assert.ok(all.includes(a), a);
  return all.replace(a, b);
}, text);
const refuses = (t: Tree, step: Step, why: RegExp) => assert.throws(() => edit(shapeOf(t), t, step), (e) => e instanceof Trouble && why.test(e.message));

test('a wire changes the argument and nothing else', () => {
  // The number gives way, a signal is added to, and what only kept the box goes.
  assert.equal(body(after(tree(), connect('osc2', 0, 'filter1'))), change(BODY, ['filter~(osc1,', 'filter~(osc1 + osc2,'], ['  let _ = osc2\n', '']));
  assert.equal(body(after(tree(), connect('pitch', 0, 'osc2'))), change(BODY, ['osc~(3.0)', 'osc~(pitch)']));
  assert.equal(body(after(tree(), connect('split1', 2, '_out'))), change(BODY, ['  split1.l\n', '  split1.l + split1.r\n']));
  const condition = tree(change(BODY, ['filter~(osc1,', 'filter~(if pitch > 9.0 { osc1 } else { 0.0 },']));
  assert.match(body(after(condition, connect('osc2', 0, 'filter1'))), /filter~\(\(if pitch > 9\.0 \{ osc1 \} else \{ 0\.0 \}\) \+ osc2, 800\.0\)/);
});

test('a wire that is cut leaves what is right for the rest', () => {
  assert.equal(body(after(tree(), connect('osc2', 0, 'filter1'), cut('osc2', 0, 'filter1'))), change(BODY, ['  let osc2 = osc~(3.0)\n', '  let osc2 = osc~(3.0)\n  let _ = osc2\n'], ['split~(filter1)\n  let _ = osc2\n', 'split~(filter1)\n']));
  assert.match(body(after(tree(), connect('osc2', 0, 'filter1'), cut('osc1', 0, 'filter1'))), /filter~\(osc2, 800\.0\)/);
  assert.match(body(after(tree(), cut('osc1', 0, 'filter1'))), /let osc1 = osc~\(pitch\) \/\/ 主\n  let _ = osc1\n[^]*filter~\(0\.0, 800\.0\)/);
  const mixed = tree(change(BODY, ['filter~(osc1,', 'filter~(0.5 * osc1 - osc2,'], ['  let _ = osc2\n', '']));
  assert.match(body(after(mixed, cut('osc2', 0, 'filter1'))), /filter~\(0\.5 \* osc1, /);
  assert.match(body(after(mixed, cut('osc1', 0, 'filter1'))), /filter~\(0\.5 \* 0\.0 - osc2, /);
  assert.match(body(after(tree(), cut('split1', 1, '_out'))), /let _ = split1\n[^]*\n  0\.0\n\}/);
});

test('a box that is read has to stand above: its lines move, with their comments', () => {
  const t = tree(change(BODY, ['  let osc2 = osc~(3.0)\n', ''], ['  let _ = osc2\n', '  let osc2 = osc~(3.0)\n  let _ = osc2\n']));
  assert.equal(body(after(t, connect('osc2', 0, 'filter1'))), change(BODY, ['filter~(osc1,', 'filter~(osc1 + osc2,'], ['  let _ = osc2\n', '']));
  // One line down is less than two lines up.
  const long = tree(`  // 効き
  let filter1 = filter~(0.0, 800.0)
  let osc1 = osc~(pitch)
  let osc2 = osc~(3.0)
  let mix = osc1 + osc2
  mix + filter1
}
`);
  assert.equal(body(after(long, connect('mix', 0, 'filter1'))), `  let osc1 = osc~(pitch)
  let osc2 = osc~(3.0)
  let mix = osc1 + osc2
  // 効き
  let filter1 = filter~(mix, 800.0)
  mix + filter1
}
`);
});

test('a loop goes through a prev~ of its own', () => {
  const t = after(tree(), connect('split1', 1, 'filter1'));
  assert.equal(body(t), change(BODY, ['  let filter1 = filter~(osc1,', '  let split1_prev = prev~(^split1.l)\n  let filter1 = filter~(osc1 + split1_prev,'], ['let split1 =', 'let split1: Wide =']));
  assert.deepEqual(wires(t).filter((w) => w.includes('split1_prev')), ['split1.l ~> split1_prev:x', 'split1_prev -> filter1:x']);
  // The type has no name in this file.
  const plain = tree(BODY, HEAD.replace('Note, Wide, ', 'Note, '));
  assert.match(body(after(plain, connect('split1', 1, 'filter1'))), /prev~\(\^split1_l\)[^]*let split1 = split~\(filter1\)\n  let split1_l = split1\.l\n/);
  // Of a box to itself.
  assert.match(body(after(tree(), connect('filter1', 0, 'filter1'))), /let filter1_prev = prev~\(\^filter1\)\n  let filter1 = filter~\(osc1 \+ filter1_prev, 800\.0\)/);
  // A delay that is there already takes the wire from below as it is.
  const made = after(tree(), { do: 'add', what: 'prev' }, connect('back1', 0, 'filter1'), connect('filter1', 0, 'back1'));
  assert.match(body(made), /let back1: F32 = prev~\(\^filter1\)\n[^]*filter~\(osc1 \+ back1, 800\.0\)/);
  assert.deepEqual(check(after(made, cut('filter1', 0, 'back1'))).codes, []);
});

test('a new box takes a wire of any type', () => {
  const t = after(tree(), { do: 'add', what: 'expr' }, { do: 'add', what: 'prev' }, connect('split1', 0, 'back1'), connect('n', 1, 'value1'));
  assert.match(body(t), /let value1 = n\.key\n  let _ = value1\n  let back1 = prev~\(split1\)\n  let _ = back1\n/);
  refuses(t, connect('osc1', 0, 'back1'), /型が違う/);
  refuses(after(tree(), { do: 'add', what: 'delay' }), connect('pitch', 0, 'echo1', 1), /決まった数/);
});

test('a delay that is read keeps its samples when it gets an event', () => {
  const made = after(tree(), { do: 'add', what: 'prev' }, connect('back1', 0, 'filter1'));
  const t = after(made, connect('n', 2, 'back1'));
  assert.match(body(t), /let back1: F32 = prev~\(n\.level at sample\)\n/);
  assert.match(body(after(t, connect('osc2', 0, 'back1'), cut('osc2', 0, 'back1'))), /prev~\(\(?n\.level at sample\)?\)/);
  assert.equal(body(after(t, cut('n', 2, 'back1'))), body(made));
  // Nothing reads it: it may be a delay of the events.
  assert.match(body(after(tree(), { do: 'add', what: 'prev' }, connect('n', 2, 'back1'))), /let back1: F32 = prev~\(n\.level\)\n/);
});

test('^ goes along when lines change places', () => {
  const t = tree(`  let filter1 = filter~(0.0, 800.0)
  let back = prev~(filter1)
  let osc1 = osc~(pitch) + 0.1 * prev~(^gain)
  let gain = osc1 * 0.5
  back + gain
}
`);
  assert.equal(body(after(t, connect('gain', 0, 'filter1'))), `  let back = prev~(^filter1)
  let osc1 = osc~(pitch) + 0.1 * prev~(^gain)
  let gain = osc1 * 0.5
  let filter1 = filter~(gain, 800.0)
  back + gain
}
`);
});

test('what the language does not take is said, and nothing changes', () => {
  refuses(tree(), connect('osc2', 0, 'filter1', 1), /cutoff はつまみ/);
  refuses(tree(), connect('split1', 0, '_out'), /欄の口（l、r）/);
  refuses(tree(), connect('n', 2, 'osc2'), /つまみ/);
  refuses(tree(), connect('osc1', 0, 'filter1'), /もう/);
  for (const [name, why] of [['Osc', /英小文字/], ['a__b', /英小文字/], ['osc2', /使われて/], ['filter', /使われて/]] as const) refuses(tree(), { do: 'rename', box: 'osc1', name }, why);
  for (const text of ['', '1.0, 2.0', '(1.0', '1.0 // x']) refuses(tree(), { do: 'write', to: at('osc2'), text }, /一つの値/);
  refuses(tree(change(BODY, ['split~(filter1)', 'split~(filter1'])), connect('osc2', 0, 'filter1'), /構文/);
});

test('a new box stands before the output, with its use and the defaults of its knobs', () => {
  const add = (what: Extract<Step, { do: 'add' }>['what']): Step => ({ do: 'add', what });
  const filter = shapeOf(tree(), 'parts.filter');
  assert.equal(body(after(tree(), add(filter))), change(BODY, ['  let _ = osc2\n', '  let _ = osc2\n  let filter2 = filter~(0.0, 800.0)\n  let _ = filter2\n']));
  const none = tree('  0.0\n}\n', HEAD.replace('use parts.{Note, Wide, filter, osc, split}', 'use parts.{Note, split}'));
  assert.match(after(none, add(filter))['main.onsa']!, /^use parts\.\{Note, filter, split\}$/m);
  const other = tree('  0.0\n}\n', HEAD.replace('use parts.{Note, Wide, filter, osc, split}', 'use parts.Note // 音\nuse std.math.exp'));
  assert.match(after(other, add(filter))['main.onsa']!, /^use parts\.Note \/\/ 音\nuse std\.math\.exp\nuse parts\.filter\n\npub flow/m);
  const bare = { ...files, 'main.onsa': '//! 一行\n\npub flow patch(x: F32 at sample) -> F32 at sample { x }\n' };
  assert.equal(after(bare, add(filter), connect('filter1', 0, '_out'), connect('x', 0, 'filter1'))['main.onsa'],
    '//! 一行\n\nuse parts.filter\n\npub flow patch(x: F32 at sample) -> F32 at sample {\n  let filter1 = filter~(x, 800.0)\n  x + filter1\n}\n');
  for (const what of ['prev', 'delay', 'vdelay', 'expr'] as const) after(tree(), add(what), add(what));
});

test('a part with an event input gets the events of the flow, which gets an input for them when it has none', () => {
  const add = (t: Tree, path: string, file = 'main.onsa'): Tree => {
    const { shapes } = check(t);
    const next = { ...t, [file]: edit(shapes.find((s) => s.path === `${file.replace('.onsa', '')}.patch`)!, t, { do: 'add', what: shapes.find((s) => s.path === path)! }).text };
    assert.deepEqual(check(next).codes, [], next[file]);
    return next;
  };
  // The input `n` is there already.
  assert.match(add(tree(), 'parts.env')['main.onsa']!, /use parts\.\{Note, Wide, env, filter, osc, split\}[^]*  let env1 = env~\(n\)\n/);
  // A flow made from nothing: one keyboard for all its parts, and the words of the type as in the file of the part.
  let empty: Tree = { ...example('first'), 'patch.onsa': emptyFlow('patch') };
  for (const path of ['keys.keys', 'keys.keys', 'echo.echo']) empty = add(empty, path, 'patch.onsa');
  assert.equal(empty['patch.onsa'], `use std.midi
use keys.keys
use echo.echo

@export
pub flow patch(m: midi.Message at event) -> F32 at sample {
  let keys1 = keys~(m, 1200.0, 0.05, false)
  let _ = keys1
  let keys2 = keys~(m, 1200.0, 0.05, false)
  let _ = keys2
  let echo1 = echo~(0.0, 0.3, 0.5)
  let _ = echo1
  0.0
}
`);
  // The place of the song and its tempo come from the host, the same for all.
  const time = `use std.transport\n\npub flow playhead(t: transport.Event at event, @host(beat) beat: F64 at param, @host(tempo) tempo: F64 at param) -> F32 at sample {\n  let now = transport.playhead~(t, beat, tempo)\n  F32.from(now.beat)\n}\n`;
  let timed: Tree = { ...example('song'), 'time.onsa': time, 'patch.onsa': emptyFlow('patch') };
  for (const path of ['time.playhead', 'song.song']) timed = add(timed, path, 'patch.onsa');
  assert.match(timed['patch.onsa']!, /^pub flow patch\(t: transport\.Event at event, @host\(beat\) beat: F64 at param, @host\(tempo\) tempo: F64 at param, lead_notes: midi\.Message at event\) -> /m);
  assert.match(timed['patch.onsa']!, /let playhead1 = playhead~\(t, beat, tempo\)\n[^]*let song1 = song~\(t, beat, tempo, lead_notes, 1800\.0\)/);
  // A type of the file of the part, in a head of several lines.
  const hits = { ...files, 'main.onsa': `${HEAD.replace('  n: Note at event,\n', '')}  let osc1 = osc~(pitch)\n  osc1\n}\n` };
  assert.match(add(hits, 'parts.env')['main.onsa']!, /  pitch: F32 at param,\n  n: Note at event,\n\) [^]*let env1 = env~\(n\)/);
  // No other file can name this type.
  const hidden = { ...hits, 'parts.onsa': files['parts.onsa']!.replace(/pub struct Note/, 'priv struct Note').replace('pub flow env', 'flow env') };
  assert.throws(() => add(hidden, 'parts.env'), Trouble);
});

test('a flow gets inputs of every kind, with names and ranges', () => {
  let t: Tree = { 'onsa.toml': files['onsa.toml'], 'patch.onsa': emptyFlow('patch') };
  const step = (what: Step) => {
    const { text, box } = edit(shapeOf(t, 'patch.patch'), t, what);
    t = { ...t, 'patch.onsa': text };
    assert.deepEqual(check(t).codes, [], text);
    return box;
  };
  assert.deepEqual((['knob', 'switch', 'sound', 'keys', 'trigger', 'knob'] as const).map((kind) => step({ do: 'input', kind })), ['knob', 'enabled', 'sound', 'm', 'trigger', 'knob2']);
  step({ do: 'rename', box: 'knob', name: 'cutoff' });
  step({ do: 'knob', input: 'cutoff', keys: { max: '8000' } });
  step({ do: 'knob', input: 'cutoff', keys: { min: '20', unit: 'Hz' } });
  step({ do: 'connect', from: at('cutoff'), to: at('_out') });
  assert.match(t['patch.onsa']!, /@param\(min: 20\.0, max: 8000\.0, default: 20\.0, unit: "Hz"\) cutoff: F32 at param/);
  const wrong = (keys: Record<string, string>, why: RegExp) => assert.throws(() => edit(shapeOf(t, 'patch.patch'), t, { do: 'knob', input: 'cutoff', keys }), (e) => e instanceof Trouble && why.test(e.message));
  wrong({ min: '9000' }, /最小/);
  wrong({ default: '1' }, /初めの値/);
  wrong({ max: 'x' }, /数を/);
  step({ do: 'rename', box: 'cutoff', name: 'tone' });
  assert.match(t['patch.onsa']!, /tone: F32 at param[^]*\{\n  tone/);
  for (const box of ['tone', 'enabled', 'm', 'trigger', 'sound', 'knob2']) step({ do: 'remove', box });
  // The number that the knob began with stays where the knob was.
  assert.match(t['patch.onsa']!, /pub flow patch\(\) -> F32 at sample \{\n  20\.0/);
});

test('the flows that call a flow get and lose the argument with its input', () => {
  const t: Tree = {
    'onsa.toml': files['onsa.toml'],
    'child.onsa': 'pub flow child(x: F32 at sample, @param(min: 0.0, max: 1.0, default: 0.5) k: F32 at param) -> F32 at sample {\n  x * k\n}\n\npub flow near() -> F32 at sample {\n  child~(0.0, 0.1)\n}\n\npub flow bare() -> F32 at sample {\n  0.0\n}\n',
    'main.onsa': `use child.{bare, child}

pub flow patch(x: F32 at sample) -> F32 at sample {
  let a = child~(x, 0.2)
  let b = child~(a, 0.3)
  let c = bare~()
  let d = if x > 0.0 { child~(a, 0.4) } else { -child~(child~(b, 0.6), 0.5) }
  b + c + d
}
`,
  };
  const step = (path: string, what: Step) => {
    const { shapes } = check(t);
    const { text, others, open } = edit(shapes.find((s) => s.path === path)!, t, what, shapes);
    const next: Tree = { ...t, ...others, 'child.onsa': text };
    if (!open) assert.deepEqual(check(next).codes, [], JSON.stringify(next));
    return { child: text, main: next['main.onsa']!, open };
  };
  const more = step('child.child', { do: 'input', kind: 'knob' });
  assert.match(more.child, /child~\(0\.0, 0\.1, 0\.5\)/);
  assert.match(more.main, /child~\(x, 0\.2, 0\.5\)\n  let b = child~\(a, 0\.3, 0\.5\)/);
  assert.match(more.main, /\{ child~\(a, 0\.4, 0\.5\) \} else \{ -child~\(child~\(b, 0\.6, 0\.5\), 0\.5, 0\.5\) \}/);
  assert.match(step('child.bare', { do: 'input', kind: 'sound' }).main, /bare~\(0\.0\)/);
  const less = step('child.child', { do: 'remove', box: 'k' });
  assert.match(less.main, /child~\(x\)\n  let b = child~\(a\)/);
  assert.match(less.main, /\{ child~\(a\) \} else \{ -child~\(child~\(b\)\) \}/);
  // What nothing reads any more is kept (KD-15).
  assert.match(step('child.child', { do: 'remove', box: 'x' }).main, /let a = child~\(0\.2\)\n  let _ = a\n  let b = child~\(0\.3\)\n.*\n  let d = if x > 0\.0 \{ child~\(0\.4\) \} else \{ -child~\(0\.5\) \}/);
  assert.deepEqual(step('child.child', { do: 'input', kind: 'keys' }).open, ['near', 'patch']);
});

test('an input that nothing reads goes out of the head, with its knob', () => {
  const heads: [string, string, string][] = [
    ['(m: () at event)', 'm', '()'],
    ['(m: () at event, k: F32 at event)', 'm', '(k: F32 at event)'],
    ['(m: () at event, k: F32 at event)', 'k', '(m: () at event)'],
    ['(@param(min: 0.0, max: 1.0, default: 0.5, label: "a, (b") a: F32 at param, k: F32 at event)', 'a', '(k: F32 at event)'],
    ['(\n  m: () at event,\n)', 'm', '()'],
    ['(\n  m: () at event,\n  @param(min: 0.0, max: 1.0, default: 0.5)\n  a: F32 at param,\n  k: F32 at event,\n)', 'a', '(\n  m: () at event,\n  k: F32 at event,\n)'],
    ['(\n  m: () at event,\n  k: F32 at event\n)', 'k', '(\n  m: () at event\n)'],
    ['(\n  m: () at event,\n  k: F32 at event,\n)', 'm', '(\n  k: F32 at event,\n)'],
  ];
  for (const [head, box, left] of heads) {
    const t = { 'onsa.toml': files['onsa.toml'], 'main.onsa': `pub flow patch${head} -> F32 at sample {\n  0.0\n}\n` };
    const next = { ...t, 'main.onsa': edit(shapeOf(t), t, { do: 'remove', box }).text };
    assert.equal(next['main.onsa'], `pub flow patch${left} -> F32 at sample {\n  0.0\n}\n`);
    assert.deepEqual(check(next).codes, []);
  }
  const said = { 'onsa.toml': files['onsa.toml'], 'main.onsa': 'pub flow patch(\n  m: () at event, // 鍵\n  k: F32 at event,\n) -> F32 at sample {\n  0.0\n}\n' };
  refuses(said, { do: 'remove', box: 'k' }, /コメント/);
});

test('a box goes with its wires, and gets another name everywhere', () => {
  assert.equal(body(after(tree(), { do: 'remove', box: 'osc2' })), change(BODY, ['  let osc2 = osc~(3.0)\n', ''], ['  let _ = osc2\n', '']));
  assert.match(body(after(tree(), { do: 'remove', box: 'filter1' })), /osc~\(pitch\) \/\/ 主\n  let _ = osc1\n[^]*split~\(0\.0\)/);
  assert.match(body(after(tree(), { do: 'remove', box: 'split1' })), /\n  \/\/ 左右に\n[^]*\n  0\.0\n\}/);
  const t = after(tree(), connect('filter1', 0, 'filter1'), { do: 'rename', box: 'filter1', name: 'low' });
  assert.match(body(t), /prev~\(\^low\)\n  let low = filter~\(osc1 \+ filter1_prev, 800\.0\)\n[^]*split~\(low\)/);
  const nameless = tree(change(BODY, ['let _ = osc2', 'let _ = split~(osc2)']));
  assert.match(body(after(nameless, { do: 'rename', box: '_0', name: 'sides' })), /let sides = split~\(osc2\)\n  let _ = sides\n/);
});

test('words for an inlet', () => {
  const write = (box: string, port: number, text: string): Step => ({ do: 'write', to: at(box, port), text });
  assert.match(body(after(tree(), write('filter1', 1, ' pitch * 2.0 '))), /filter~\(osc1, pitch \* 2\.0\)/);
  assert.match(body(after(tree(), write('filter1', 0, '0.5 * osc2'))), /let _ = osc1\n[^]*filter~\(0\.5 \* osc2, 800\.0\)/);
  assert.match(body(after(tree(), { do: 'add', what: 'expr' }, write('value1', 0, '0.5 * osc1 * osc2'), connect('value1', 0, 'filter1'))), /let value1: F32 = 0\.5 \* osc1 \* osc2\n  let filter1 = filter~\(osc1 \+ value1/);
});

test('any steps one after another leave whole code, and the other wires as they were', () => {
  // A small generator, so that a failure comes again.
  let seed = Number(process.env.SEED ?? 7);
  const rounds = Number(process.env.ROUNDS ?? 30);
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const pick = <T>(all: readonly T[]) => all[random(all.length)]!;
  const { shapes } = check(tree());
  let done = 0;
  for (let round = 0; round < rounds; round++) {
    let t = round % 2 ? tree() : tree(RICH, HEAD.replace('Wide, ', 'Wide, env, '));
    for (let i = 0; i < 12; i++) {
      const { shapes: known } = check(t);
      const shape = known.find((s) => s.path === 'main.patch')!;
      const { boxes, wires: all } = diagramOf(shape, t['main.onsa']!);
      const [from, to] = [pick(boxes.filter((b) => b.outs.length > 0)), pick(boxes.filter((b) => b.ins.length > 0))];
      const wire = all.length > 0 ? pick(all) : undefined;
      const steps: Step[] = [
        connect(from.id, random(from.outs.length), to.id, random(to.ins.length)), connect(from.id, random(from.outs.length), to.id, 0),
        { do: 'add', what: pick([...shapes.filter((s) => ['env', 'filter', 'osc', 'split'].includes(s.name)), 'prev', 'expr'] as const) },
        ...(wire ? [cut(wire.from, wire.outlet, wire.to, wire.inlet)] : []),
        ...(boxes.length > 9 ? [{ do: 'remove', box: from.id } as const] : []),
        { do: 'rename', box: from.id, name: `name${random(9)}` },
        ...(boxes.some((b) => b.kind === 'input' && !['pitch', 'n'].includes(b.id)) ? [] : [{ do: 'input', kind: pick(['knob', 'switch', 'sound', 'trigger'] as const) } as const]),
        ...boxes.flatMap((b) => {
          const called = known.find((s) => s.path === b.flow);
          const port = called?.inputs.findIndex((i) => i.clock === 'param') ?? -1;
          return called && port >= 0 ? [{ do: 'expose', to: { box: b.id, port }, called } as const] : [];
        }),
      ];
      const step = pick(steps);
      let text: string;
      try {
        ({ text } = edit(shape, t, step));
      } catch (e) {
        if (!(e instanceof Trouble)) throw e;
        continue;
      }
      const next = { ...t, 'main.onsa': text };
      const say = `${JSON.stringify(step)}\n${t['main.onsa']}\n${text}`;
      assert.deepEqual(check(next).codes, [], say);
      const head = (code: string) => code.slice(code.indexOf('pub flow'), code.indexOf('sample {'));
      const inHead = step.do === 'expose' || step.do === 'input' || (step.do === 'remove' || step.do === 'rename') && shape.inputs.some((i) => i.name === step.box) || step.do === 'add' && !shape.inputs.some((i) => i.name === 'n');
      if (!inHead) assert.equal(head(text), head(t['main.onsa']!), say);
      const [was, is] = [wires(t), new Set(wires(next))];
      const name = (e: { box: string; port: number }, side: 'outs' | 'ins') => {
        const port = boxes.find((b) => b.id === e.box)![side][e.port]!;
        const words = 'label' in port ? port.label && `:${port.label}` : port.name && `.${port.name}`;
        return e.box + words;
      };
      if (step.do === 'connect' || step.do === 'cut') {
        const [a, b] = [name(step.from, 'outs'), name(step.to, 'ins')];
        const made = [...is].some((w) => w === `${a} -> ${b}` || w === `${a} ~> ${b}` || w.startsWith(`${step.from.box}`) && w.includes(' ~> ') || w.startsWith(`${a} -> `));
        assert.equal(step.do === 'connect' ? made : !is.has(`${a} -> ${b}`) && !is.has(`${a} ~> ${b}`), true, say);
        for (const w of was) if (w !== `${a} -> ${b}` && w !== `${a} ~> ${b}` && !w.endsWith(b)) assert.ok(is.has(w) || step.do === 'connect' && w.startsWith(`${step.from.box}.`), `${w}\n${say}`);
      }
      done++;
      t = next;
    }
  }
  assert.ok(done > 6 * rounds, `${done} steps`);
});
