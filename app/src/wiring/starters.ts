// The parts that Kobo writes into a project that has none of its own (KT-44). They are meant to be read and changed:
// each is short, and says by which words it is seen in the faces.

export type Starter = 'strip' | 'tone' | 'hit' | 'steps' | 'melody';

const STRIP = `//! ミキサーの列。音量と、鳴らすか。

use std.dsp.{db_to_amp, smooth}

/// 単位が "dB" の数は「ミキサー」のフェーダーに、\`on\` は M になる。
pub flow strip(
  x: F32 at sample,
  @param(min: -60.0, max: 6.0, default: 0.0, unit: "dB")
  level: F32 at param,
  @param(default: true)
  on: Bool at param,
) -> F32 at sample {
  let gain = if on { db_to_amp(level) } else { 0.0 }
  x * smooth~(gain, 0.01)
}
`;

const TONE = `//! 簡単な音源。鍵を押している間、丸い音が鳴る。

use std.dsp.smooth
use std.math.{exp2, floor, sin}
use std.midi

/// 今の鍵と強さ。離した後も、消えるまで鍵は残る。
struct Held: Default {
  key: U8,
  level: F32,
}

rt fn next(was: Held, m: midi.Message) -> Held {
  if midi.is_note_on(m) {
    Held { key: midi.note(m), level: (midi.velocity(m) as F32) / 127.0 }
  } else if midi.is_note_off(m) && midi.note(m) == was.key {
    Held { key: was.key, level: 0.0 }
  } else {
    was
  }
}

pub flow tone(m: midi.Message at event) -> F32 at sample {
  let held = next(prev~(^held), m)
  let hz = 440.0 * exp2(((held.key as F32) - 69.0) / 12.0)
  let p = prev~(^phase) + hz / sample_rate()
  let phase = p - floor(p)
  let level = held.level at sample
  let wave = sin(2.0 * F32.PI * phase)
  0.4 * (wave + 0.3 * wave * wave * wave) * smooth~(level, 0.01)
}
`;

const HIT = `//! 簡単な打楽器。脈が来るたびに、低い音がひとつ鳴って消える。

use std.math.{exp, floor, sin}

pub flow hit(
  on: Bool at sample,
  @param(min: 40.0, max: 1000.0, default: 90.0, unit: "Hz", scale: "log")
  tune: F32 at param,
  @param(min: 0.02, max: 1.0, default: 0.15, unit: "s", scale: "log")
  time: F32 at param,
) -> F32 at sample {
  let last = prev~(^level)
  let level = if on { 1.0 } else { last * exp(-1.0 / (time * sample_rate())) }
  let p = prev~(^phase) + tune * (1.0 + 2.0 * level * level) / sample_rate()
  let phase = p - floor(p)
  0.7 * level * sin(2.0 * F32.PI * phase)
}
`;

const STEPS = `//! 升目の列。1 の所で、脈を一つ出す。

/// 16 分音符 16 段。flow が読む数の表なので、「並び」の升目に出る。
const STEPS: [U8; 16] = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]

pub flow steps(beat: F64 at sample, playing: Bool at sample) -> Bool at sample {
  let count = if playing { 1 + U32.trunc_sat(beat * 4.0) } else { 0 }
  let new = count != prev~(count) && playing
  new && STEPS[(count +% 15) % 16] != 0
}
`;

const MELODY = `//! 音の高さの列。数は鍵の番号（60 が真ん中のド）で、0 は休み。

use std.midi

/// 16 分音符 16 段。flow が読む数の表なので、「並び」の升目に出る。
const KEYS: [U8; 16] = [57, 0, 60, 0, 64, 0, 60, 0, 57, 0, 60, 0, 64, 0, 67, 0]

pub flow melody(beat: F64 at sample, playing: Bool at sample) -> midi.Message at event {
  let place = beat * 4.0
  let count = U32.trunc_sat(place)
  let was = prev~(^key)
  let key: U8 = if playing && place - (count as F64) < 0.6 { KEYS[count % 16] } else { 0 }
  if key == was {
    None
  } else if key != 0 {
    Some(midi.Message.note_on(0, key, 100))
  } else {
    Some(midi.Message.note_off(0, was, 0))
  }
}
`;

const TEXTS: Record<Starter, string> = { strip: STRIP, tone: TONE, hit: HIT, steps: STEPS, melody: MELODY };

/** With another name for the flow, so that a second one can stand beside the first. */
export const starterText = (kind: Starter, name: string = kind): string => TEXTS[kind].replace(`pub flow ${kind}(`, `pub flow ${name}(`);
