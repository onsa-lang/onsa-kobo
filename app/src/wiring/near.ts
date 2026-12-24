// What is nearly in a face, and what is missing for it (KT-46): so that nobody has to know the rules before writing.
import { MIDI_MESSAGE, TRANSPORT_EVENT } from '../audio/table.ts';
import type { FlowShape, Tree } from '../compiler/protocol.ts';
import type { Craft } from './craft.ts';
import { freeSounds } from './craft.ts';
import { attributeOf } from './knobs.ts';
import type { Column } from './mixer.ts';

export interface Hint {
  text: string;
  /** What mends it, when Kobo can write that. */
  fix?: { label: string; craft: Craft };
}

const LOUDNESS = /^(?:level|gain|volume|vol|amp|db)$|_(?:db|level|gain|volume)$/;

/** Why a column has no fader, or no M and S. */
export function hintOf(column: Column, shape: FlowShape, shapes: readonly FlowShape[], files: Tree): Hint | undefined {
  const { id, level, mute } = column;
  const part = shapes.find((s) => s.path === column.flow);
  if (level === undefined) {
    const at = part ? part.inputs.findIndex((i) => i.clock === 'param' && i.ty === 'F32' && LOUDNESS.test(i.name)) : -1;
    const near = part?.inputs[at];
    const keys = part && near ? attributeOf(part, at, files) : undefined;
    if (part && near && keys && keys.unit === undefined && Number(keys.min ?? 0) < 0) {
      return { text: `${near.name} の単位が書いてないので、フェーダーになりません`, fix: { label: '単位を dB にする', craft: { do: 'unit', flow: part.path, input: near.name } } };
    }
    const text = near ? `フェーダーになるのは、単位が "dB" の数です（${near.name} は、そうではありません）` : '単位が "dB" の数が無いので、フェーダーが付きません';
    if (!freeSounds(shape, shapes, files).includes(id)) return { text };
    return { text, fix: { label: 'フェーダーを足す', craft: { do: 'column', box: id } } };
  }
  if (mute) return undefined;
  const text = '切るための入力（on）が無いので、M と S がありません';
  return part && files[part.file] !== undefined ? { text, fix: { label: `${part.name} に on を足す`, craft: { do: 'mute', flow: part.path } } } : { text };
}

/** The inputs that take events, but no notes. */
export function otherEvents(shape: FlowShape): { name: string; text: string }[] {
  return shape.inputs.filter((i) => i.clock === 'event' && i.ty !== undefined && i.ty !== MIDI_MESSAGE && i.ty !== TRANSPORT_EVENT)
    .map(({ name, ty }) => ({ name, text: `${ty === '()' ? '値の無いイベント' : ty!.split('.').at(-1)} の入力です。ノートを置けるのは midi.Message の入力だけです` }));
}
