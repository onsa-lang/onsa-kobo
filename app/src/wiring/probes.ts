// Which value of the state belongs to which line of the code (KT-32). A build that keeps its signals comes with a table
// of them (`ProbeBody`); this finds the parts of a flow in it, and the place of a value by its names.
import type { Reading } from '../audio/watching.ts';
import type { FlowShape, ProbeBody, ProbeNode, ProbeSignal } from '../compiler/protocol.ts';

/** The table, with the flow that each body is of. */
export interface Inside {
  table: readonly ProbeBody[];
  flows: readonly (string | undefined)[];
}

/** One of the places where a flow is in the one that sounds. The path of the one that sounds itself is empty. */
export interface Instance {
  /** `f1`, `saws.2.saw_0`. */
  path: string;
  body: number;
  /** Where its state begins. */
  base: number;
}

/** A number that is to be read, by its names: they stay when the places change. */
export interface Want {
  path: string;
  signal: string;
  /** In a struct, a tuple or an array: `level`, `2.x`. */
  leaf: string;
}
export const keyOf = ({ path, signal, leaf }: Want): string => `${path}/${signal}/${leaf}`;

/** So many places of one flow are found. */
const PLACES = 256;
/** More values of a frame than this are not read one by one. */
const BURST = 16;

/** `shapes` are those of the sources that were built. The copy for the ear has other columns than they, but the same lines. */
export function insideOf(table: readonly ProbeBody[], shapes: readonly FlowShape[]): Inside {
  return {
    table,
    flows: table.map(({ signals }) => {
      const names = new Set(signals.map((s) => s.names[0]));
      return shapes.find(({ file, span, body_span, inputs, lets }) => signals.some((s) => s.span.file === file && s.span.line >= span[0] && s.span.line <= (body_span ?? span)[2])
        // Two flows may share a line.
        && [...inputs.map((i) => i.name), ...lets.flatMap((l) => l.names)].every((n) => n === '_' || names.has(n)))?.path;
    }),
  };
}

/** Where a flow is in the one that sounds, in the order of the code. */
export function instancesOf({ table, flows }: Inside, flow: string): Instance[] {
  const found: Instance[] = [];
  let seen = 0;
  const go = (path: string, body: number, base: number): void => {
    // Replicas in replicas can be more than anyone would choose from.
    if (seen++ > 20 * PLACES || found.length === PLACES) return;
    if (flows[body] === flow) found.push({ path, body, base });
    for (const { name, body: next, offset, replicas } of table[body]?.parts ?? []) {
      const at = path === '' ? name : `${path}.${name}`;
      if (!replicas) go(at, next, base + offset);
      else for (let i = 0; i < replicas[0] && found.length < PLACES && seen < 20 * PLACES; i++) go(`${at}.${i}`, next, base + offset + i * replicas[1]);
    }
  };
  if (table.length > 0) go('', 0, 0);
  return found;
}

/** The instance with this path. */
function placeOf({ table }: Inside, path: string): Instance | undefined {
  const go = (rest: string, body: number, base: number): Instance | undefined => {
    if (rest === '') return { path, body, base };
    for (const { name, body: next, offset, replicas } of table[body]?.parts ?? []) {
      if (rest !== name && !rest.startsWith(`${name}.`)) continue;
      const after = rest.slice(name.length + 1);
      if (!replicas) {
        const found = go(after, next, base + offset);
        if (found) return found;
        continue;
      }
      const [index = '', ...more] = after.split('.');
      if (!/^\d+$/.test(index) || Number(index) >= replicas[0]) continue;
      const found = go(more.join('.'), next, base + offset + Number(index) * replicas[1]);
      if (found) return found;
    }
    return undefined;
  };
  return go(path, 0, 0);
}

export const signalOf = ({ table }: Inside, { body }: Instance, name: string): ProbeSignal | undefined =>
  table[body]?.signals.find((s) => s.names[0] === name);

/** How many numbers are in a value. */
export function sizeOf({ shape = [] }: ProbeSignal): number {
  const known: number[] = [];
  const count = (i: number): number => known[i] ??= (() => {
    const node = shape[i];
    if (node === undefined || typeof node === 'string') return 0;
    if ('Leaf' in node) return 1;
    if ('Fields' in node) return node.Fields.reduce((all, [, , next]) => all + count(next), 0);
    return 'Array' in node ? node.Array[0] * count(node.Array[2]) : count(node.Burst[2]);
  })();
  return count(0);
}

/** The names of the numbers in a value, from the one with this number on. */
export function leavesOf({ shape = [] }: ProbeSignal, from: number, most: number): string[] {
  const found: string[] = [];
  let skip = from;
  const go = (i: number, name: string): void => {
    const node = shape[i];
    if (found.length === most || node === undefined || typeof node === 'string') return;
    const next = (own: string) => (name === '' ? own : `${name}.${own}`);
    if ('Leaf' in node) {
      if (skip-- <= 0) found.push(name);
    } else if ('Fields' in node) for (const [own, , child] of node.Fields) go(child, next(own));
    else if ('Burst' in node) go(node.Burst[2], name);
    else for (let k = 0; k < node.Array[0] && found.length < most; k++) go(node.Array[2], next(String(k)));
  };
  go(0, '');
  return found;
}

/** Whether a value is another one within the blocks of the sound. */
export function isFine(stage: string): boolean {
  if (stage === 'constant' || stage === 'init' || stage === 'param' || stage === 'event') return false;
  const slow = /\/\s*(\d+)/.exec(stage)?.[1];
  return slow === undefined || Number(slow) < 128;
}

/** Where to read a number. `undefined`: this build does not have it. */
export function readingOf(inside: Inside, { path, signal: name, leaf }: Want): Reading | undefined {
  const place = placeOf(inside, path);
  const signal = place && signalOf(inside, place, name);
  if (!signal?.shape || signal.offset === undefined || signal.mark === undefined) return undefined;
  let node: ProbeNode | undefined = signal.shape[0];
  let offset = place!.base + signal.offset;
  let [count, stride] = [1, 0];
  if (typeof node === 'object' && 'Burst' in node) {
    [count, stride] = node.Burst;
    if (count > BURST) [offset, count] = [offset + (count - 1) * stride, 1];
    node = signal.shape[node.Burst[2]];
  }
  for (const own of leaf === '' ? [] : leaf.split('.')) {
    if (typeof node !== 'object') return undefined;
    if ('Fields' in node) {
      const field: [string, number, number] | undefined = node.Fields.find(([n]) => n === own);
      if (!field) return undefined;
      offset += field[1];
      node = signal.shape[field[2]];
    } else if ('Array' in node) {
      if (!(Number(own) < node.Array[0])) return undefined;
      offset += Number(own) * node.Array[1];
      node = signal.shape[node.Array[2]];
    } else return undefined;
  }
  if (typeof node !== 'object' || !('Leaf' in node)) return undefined;
  const ty = node.Leaf === 'Bool' ? 'Bool' : 'Int' in node.Leaf ? node.Leaf.Int : node.Leaf.Float;
  return { ty, offset, mark: place!.base + signal.mark, count, stride, fine: isFine(signal.stage) };
}
