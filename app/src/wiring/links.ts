// Which lines of the code are seen in a face of a window, and where there (KT-45).
import { MIDI_MESSAGE } from '../audio/table.ts';
import type { FlowShape, Tree } from '../compiler/protocol.ts';
import { idsOf } from './diagram.ts';
import { columnsOf } from './mixer.ts';
import type { TableSet } from './tables.ts';
import { nameOfTable, tablesIn } from './tables.ts';
import { ruleBoxes } from './turn.ts';

/** A place in a face: the row of an input, of a box that plays, of the line of a knob or of tables, or a column. */
export type Spot =
  | { face: 'timeline'; what: 'input' | 'rule' | 'curve' | 'tables'; id: string }
  | { face: 'mixer'; id: string };

export interface Link {
  /** It stays when the line goes elsewhere. */
  key: string;
  /** From 1 on. */
  line: number;
  /** The flow whose window has it. */
  flow: string;
  spot: Spot;
  title: string;
}

export interface Seen {
  /** The ids of the knobs of a flow that have a line. */
  lines(flow: string): readonly string[];
  /** The window in which the tables of a flow are to be seen. */
  reader(table: string): { flow: string; set: TableSet } | undefined;
  unseen: readonly string[];
}

export function linksIn(file: string, shapes: readonly FlowShape[], files: Tree, seen: Seen): Link[] {
  const links: Link[] = [];
  for (const shape of shapes) {
    if (shape.file !== file || !shape.read) continue;
    const { path: flow } = shape;
    const ids = idsOf(shape);
    const lineOf = (box: string) => shape.lets[ids.indexOf(box)]?.span[2];
    const curves = seen.lines(flow);
    const curved = (line: number, id: string) => links.push({ key: `${flow} curve ${id}`, line, flow, spot: { face: 'timeline', what: 'curve', id }, title: '「並び」に、つまみの線があります。押すと、そこを見ます' });
    for (const { name, ty, clock, span } of shape.inputs) {
      if (clock === 'event' && ty === MIDI_MESSAGE) links.push({ key: `${flow} input ${name}`, line: span[2], flow, spot: { face: 'timeline', what: 'input', id: name }, title: '「並び」に、手で置くノートの行があります。押すと、そこを見ます' });
      else {
        // Of a struct or an array, the first of those in it that have one.
        const curve = curves.find((id) => id === name || id.startsWith(`${name}.`));
        if (curve !== undefined) curved(span[2], curve);
      }
    }
    for (const box of ruleBoxes(shape)) links.push({ key: `${flow} rule ${box}`, line: lineOf(box)!, flow, spot: { face: 'timeline', what: 'rule', id: box }, title: '「並び」に、この行が出すノートが見えます。押すと、そこを見ます' });
    for (const { id, level } of columnsOf(shape, shapes, files)) {
      const line = level === undefined ? undefined : lineOf(id);
      if (line !== undefined) links.push({ key: `${flow} mixer ${id}`, line, flow, spot: { face: 'mixer', id }, title: '「ミキサー」の列です。押すと、そこを見ます' });
    }
    for (const id of curves) {
      const box = /^\.(\w+)\./.exec(id)?.[1];
      const line = box === undefined ? undefined : lineOf(box);
      if (line !== undefined) curved(line, id);
    }
  }
  const text = files[file] ?? '';
  for (const table of tablesIn(file, text)) {
    const name = nameOfTable(table);
    const reader = seen.unseen.includes(name) ? undefined : seen.reader(name);
    if (reader) links.push({ key: `table ${name}`, line: text.slice(0, table.to).split('\n').length, flow: reader.flow, spot: { face: 'timeline', what: 'tables', id: reader.set.flow }, title: '「並び」の升目で直せます。押すと、そこを見ます' });
  }
  return links.sort((a, b) => a.line - b.line);
}
