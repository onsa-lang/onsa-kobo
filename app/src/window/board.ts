// How many knobs stand together: those of one struct in a frame of their own, and those of one array in a row.
import type { Knob } from '../audio/table.ts';

/** One knob, or the values of an array. */
export interface Row {
  knobs: readonly Knob[];
  /** Of an array: its name, and what each knob is called in the row. */
  title?: string;
  marks?: readonly string[];
}

export interface Frame {
  /** `EQ 1`. `''`: they stand in none. */
  title: string;
  rows: readonly Row[];
}

/** In the order of the code. What is in no struct may come from before and after one. */
export function framesOf(knobs: readonly Knob[]): Frame[] {
  const groups = new Map<string, Knob[]>();
  for (const knob of knobs) groups.set(knob.group, [...groups.get(knob.group) ?? [], knob]);
  return [...groups].map(([title, all]) => ({ title: title.replaceAll('/', ' / '), rows: rowsOf(all) }));
}

function rowsOf(knobs: readonly Knob[]): Row[] {
  const arrays = new Map<string, Knob[]>();
  for (const knob of knobs) {
    const array = /^(.*)\.\d+$/.exec(knob.path)?.[1];
    // The path of a knob that is alone is the name of no array.
    const key = array === undefined ? knob.path : `${array}.`;
    arrays.set(key, [...arrays.get(key) ?? [], knob]);
  }
  return [...arrays.values()].map((all) => {
    if (all.length < 2) return { knobs: all };
    // The numbers of `steps 1 4` count from 1 (onsalang spec §11.7).
    const cut = all.map(({ label }) => /^(.*) (\d+)$/.exec(label));
    return { knobs: all, title: cut[0]?.[1] ?? '', marks: cut.map((c, i) => c?.[2] ?? String(i + 1)) };
  });
}

/** `EQ 1 / Freq` */
export const nameOf = ({ group, label }: Knob): string => [...group.split('/').filter(Boolean), label].join(' / ');
