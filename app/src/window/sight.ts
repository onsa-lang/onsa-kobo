// What is seen of the signals in one editor (KT-32): which of the flows that sound has the flow that is written there,
// where in it, and which numbers belong to which line. It knows no screen: `src/ui/line-scopes.ts` shows it.
import type { CheckResult } from '../compiler/checker.ts';
import type { FlowShape } from '../compiler/protocol.ts';
import { flowAt } from '../compiler/protocol.ts';
import type { Instance, Want } from '../wiring/probes.ts';
import { instancesOf, keyOf, leavesOf, readingOf, signalOf, sizeOf } from '../wiring/probes.ts';
import type { Speed } from '../wiring/speeds.ts';
import { speedOf } from '../wiring/speeds.ts';
import type { FlowWindow, Glimpse } from './flow-window.ts';

/** One place where a flow of the file sounds. */
export interface Choice {
  id: string;
  /** `voice の f1`. */
  label: string;
  model: FlowWindow;
  instance: Instance;
}

export interface Head {
  flow: string;
  line: number;
  choices: readonly Choice[];
  chosen: string;
}

export interface Shown {
  want: Want;
  model: FlowWindow;
  /** In front of its value, when the line has several. */
  label: string;
  speed: Speed;
  bool: boolean;
  /** What the model has seen of it. */
  readonly glimpse: Glimpse | undefined;
}

/** What stands after the last letter of a line. */
export interface Row {
  /** It stays when the line goes elsewhere. */
  id: string;
  line: number;
  shown: Shown[];
  /** Numbers of the values of this line that are not shown. `more` shows the next ones. */
  rest: number;
  /** The names of those that are too large to be kept for the eye. */
  large: string[];
}

/** Whose sound is meant when nobody has chosen. */
export interface First { model?: FlowWindow; box?: () => string | undefined }

/** Numbers of a value that are shown at a time. */
const LEAVES = 2;
const LITERAL = /^\(?-?(?:\d[\d_]*(?:\.[\d_]+)?(?:[eE][-+]?\d+)?|true|false)\)?$/;

export class Sight {
  readonly file: string;
  #first: First;
  /** By flow. */
  #chosen = new Map<string, string>();
  /** By the id of a row: how many of its numbers were passed over. */
  #passed = new Map<string, number>();

  constructor(file: string, first: First) {
    this.file = file;
    this.#first = first;
  }

  choose(flow: string, id: string): void {
    this.#chosen.set(flow, id);
  }

  more(row: string): void {
    this.#passed.set(row, (this.#passed.get(row) ?? 0) + LEAVES);
  }

  /** `models`: the flows on the screen, the nearest first. The lines are those of the text that was checked. */
  see({ shapes, files }: Pick<CheckResult, 'shapes' | 'files'>, models: readonly FlowWindow[]): { heads: Head[]; rows: Row[] } {
    const { model: own } = this.#first;
    const box = this.#first.box?.();
    const near = [...models].sort((a, b) => Number(b === own) - Number(a === own)).filter((m) => m.inside);
    const heads: Head[] = [];
    const rows: Row[] = [];
    for (const shape of shapes) {
      if (shape.file !== this.file) continue;
      const choices = near.flatMap((model) => instancesOf(model.inside!, shape.path).map((instance): Choice => ({ id: `${model.flow}|${instance.path}`, label: labelOf(model.flow, instance.path), model, instance })));
      const inBox = choices.find(({ model, instance: { path } }) => model === own && box !== undefined && (path === box || path.startsWith(`${box}.`)));
      const choice = choices.find((c) => c.id === this.#chosen.get(shape.path)) ?? inBox ?? choices[0];
      if (!choice) continue;
      // It stays when another window comes to the front.
      if (!own) this.#chosen.set(shape.path, choice.id);
      // The window of a flow says itself what is heard there.
      if (choices.length > 1 || choice.model !== own || choice.instance.path !== '') heads.push({ flow: shape.path, line: shape.name_span[2], choices, chosen: choice.id });
      rows.push(...this.#rowsOf(shape, choice, files[shape.file] ?? ''));
    }
    return { heads, rows };
  }

  #rowsOf(shape: FlowShape, { model, instance }: Choice, text: string): Row[] {
    const source = text.split('\n');
    const lines = new Map<number, string[]>();
    const put = (line: number, name: string) => lines.set(line, [...lines.get(line) ?? [], name]);
    for (const { name, span } of shape.inputs) put(span[2], name);
    for (const { names, span, value: { span: [line, col, end_line, end_col] } } of shape.lets) {
      // The code says it already.
      if (line === end_line && LITERAL.test([...source[line - 1] ?? ''].slice(col - 1, end_col - 1).join('').trim())) continue;
      for (const name of names) if (name !== '_') put(span[2], name);
    }
    return [...lines].flatMap(([line, names]): Row[] => {
      const id = `${shape.path} ${names.join()}`;
      const all = names.flatMap((name) => {
        const signal = signalOf(model.inside!, instance, name);
        return signal ? [{ name, signal, size: sizeOf(signal) }] : [];
      });
      // The other reasons need no word: there is nothing that anyone would look for. New ones may come.
      const large = all.filter((s) => s.signal.reason === 'large').map((s) => s.name);
      const found = all.filter((s) => s.size > 0);
      if (found.length + large.length === 0) return [];
      const size = Math.max(0, ...found.map((s) => s.size));
      const from = size > LEAVES ? (this.#passed.get(id) ?? 0) % size : 0;
      const shown = found.flatMap(({ name, signal }) => leavesOf(signal, from, LEAVES).map((leaf): Shown => {
        const want = { path: instance.path, signal: name, leaf };
        const key = keyOf(want);
        return {
          want, model, speed: speedOf(signal.stage === 'constant' ? undefined : signal.stage),
          label: [found.length + large.length > 1 && name, leaf].filter(Boolean).join('.'),
          bool: readingOf(model.inside!, want)?.ty === 'Bool',
          get glimpse() { return model.glimpses.get(key); },
        };
      }));
      return [{ id, line, shown, rest: Math.max(0, size - LEAVES), large }];
    });
  }
}

function labelOf(flow: string, path: string): string {
  const { name } = flowAt(flow);
  return path === '' ? name : `${name} の ${path.replace(/^_out\.?/, '出力 ').trim()}`;
}

/** The lowest and the highest of a line, with as many figures as tell the two apart. */
export function bounds(least: number, most: number): string {
  if (least === most) return figures(least);
  const places = Math.min(100, Math.max(0, 2 - Math.floor(Math.log10(most - least))));
  if (places > 7 || Math.max(-least, most) >= 1e7) return `${figures(least)} … ${figures(most)}`;
  // Not `-0.00`.
  return [least, most].map((v) => (Number(v.toFixed(places)) || 0).toFixed(places)).join(' … ');
}

/** Few figures, as the code would write them. */
export function figures(value: number): string {
  if (Number.isNaN(value)) return 'NaN';
  if (!Number.isFinite(value)) return value > 0 ? '∞' : '-∞';
  const size = Math.abs(value);
  if (size !== 0 && (size >= 1e7 || size < 1e-3)) return value.toExponential(2).replace('e+', 'e');
  return Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(4)));
}
