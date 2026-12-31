// The screen of a flow that is a flow itself (KD-23), as far as it is a matter of the code: which flow it is, and the
// copy of the program in which it can be called from here. For the trial of docs/design/screen.md.
import type { FlowShape, PortShape, Tree } from '../compiler/protocol.ts';
import { childrenIn } from './family.ts';
import { kindsOf, leavesOf } from './kinds.ts';

export interface Edge {
  files: Tree;
  /** What to build of them. */
  flow: string;
  /** The fields of `Params` that the inputs `p0`, `p1` and so on of that flow are. */
  fields: string[];
}

/** The way to a knob, when it is one of the inputs of an edge: `p3.0.freq` is `eq.0.freq`. */
export const pathOf = (name: string, fields: readonly string[]): string => name.replace(/^p(\d+)/, (_, i: string) => fields[Number(i)] ?? '');

/** The field of the output that turns a knob: `eq.0.freq` is of `eq_freq`, a field that is an array when there are many of them. */
export const outOf = (path: string): string => path.split('.').filter((step) => !/^\d+$/.test(step)).join('_');

const NUMBERS = /^\[F32; \w+\]$/;
const moduleOf = (path: string) => path.slice(0, path.lastIndexOf('.'));
const lastOf = (path: string) => path.slice(path.lastIndexOf('.') + 1);

/** Its type says whose screen it is: it gets all the knobs of that flow in one input, and puts out a picture. */
export const screenOf = (flow: string, shapes: readonly FlowShape[]): FlowShape | undefined => screensOf(flow, shapes)[0];

/** The first one is taken. */
function screensOf(flow: string, shapes: readonly FlowShape[]): FlowShape[] {
  const all = whole(shapes.filter((s) => s.inputs.some((i) => ownKnobs(i, flow)) && hasPicture(s)), shapes);
  const named = all.find((s) => s.name === `${lastOf(flow)}_face`);
  return named ? [named, ...all.filter((s) => s !== named)] : all;
}

const hasPicture = ({ out }: FlowShape) => out.fields?.some(([name, ty]) => name === 'picture' && NUMBERS.test(ty)) === true;

/** Without the parts of others: one that is called may look the same. */
function whole(some: FlowShape[], shapes: readonly FlowShape[]): FlowShape[] {
  const called = new Set([...childrenIn(shapes).values()].flat());
  return some.filter((s) => !called.has(s.path));
}

export interface NearScreen { text: string; file: string; line: number }

/** What is seen nowhere, or does nothing, though it looks as if it was meant to (KT-46): nothing of it is an error. */
export function nearScreens(flow: string, shapes: readonly FlowShape[], files: Tree): NearScreen[] {
  const own = lastOf(flow);
  const at = ({ file, name_span: [line] }: FlowShape, text: string): NearScreen => ({ file, line, text });
  const [screen, ...others] = screensOf(flow, shapes);
  if (screen) {
    const knobs = new Set((screen.inputs.find((i) => ownKnobs(i, flow))?.fields ?? []).flatMap(([name, ty]) => {
      const kind = kindsOf(files).of(ty, moduleOf(screen.path));
      return kind ? leavesOf(kind, name).map((leaf) => outOf(leaf.way.join('.'))) : [name];
    }));
    return [
      ...others.map((s) => at(s, `${s.name} も ${own} の画面になれますが、出ているのは ${screen.name} です`)),
      ...(screen.out.fields ?? []).filter(([name, ty]) => !ty.startsWith('[') && !knobs.has(name))
        .map(([name]) => at(screen, `${screen.name} の出力の ${name} は、${own} のつまみの名前ではないので、何も回しません`)),
    ];
  }
  return whole([...shapes], shapes).flatMap((s) => {
    const gets = s.inputs.some((i) => ownKnobs(i, flow));
    const lists = (s.out.fields ?? []).filter(([, ty]) => NUMBERS.test(ty)).map(([name]) => name);
    if (gets && (lists.length > 0 || s.name === `${own}_face`)) return [at(s, `${s.name} は、出力に picture という名前の絵の欄が無いので、${own} の画面になりません${lists.length > 0 ? `（あるのは ${lists.join('、')}）` : ''}`)];
    return !gets && s.name === `${own}_face` ? [at(s, `${s.name} は、${own}.Params を param で受けていないので、${own} の画面になりません`)] : [];
  });
}

const ownKnobs = ({ ty, clock }: PortShape, flow: string) => clock === 'param' && ty === `${flow}.Params`;

/**
 * `Params` cannot be an input of what is built (onsalang E0809), so a flow around the screen gets the knobs one by one.
 * A text instead: why there is none.
 */
export function edgeOf(face: FlowShape, flow: string, files: Tree): Edge | string {
  const fields = face.inputs.find((i) => ownKnobs(i, flow))?.fields ?? [];
  const inputs: string[] = [];
  const args: string[] = [];
  /** By module: what of it the text names. */
  const uses = new Map<string, Set<string>>();
  const twice = new Set<string>();
  const use = (path: string) => {
    const [module, name] = [moduleOf(path), lastOf(path)];
    if ([...uses].some(([other, names]) => other !== module && names.has(name))) twice.add(name);
    uses.set(module, (uses.get(module) ?? new Set()).add(name));
  };
  /** A type as the compiler says it of the screen: one of its own module has none in front. */
  const typed = (ty: string) => ty.replace(/[A-Za-z_][\w.]*/g, (word) => {
    if (/^(?:F32|F64|Bool|[IU]\d+)$/.test(word)) return word;
    use(word.includes('.') ? word : `${moduleOf(face.path)}.${word}`);
    return lastOf(word);
  });
  for (const input of face.inputs) {
    const { name, ty = '', clock } = input;
    if (ownKnobs(input, flow)) {
      if (args.some((a) => a.includes('{'))) return `${name}: つまみを受ける入力は一つだけです`;
      inputs.push(...fields.map(([, ty], i) => `p${i}: ${typed(ty)} at param`));
      args.push(`${lastOf(flow)}.Params { ${fields.map(([field], i) => `${field}: p${i}`).join(', ')} }`);
    } else if (clock === 'event' && ty === 'U32' || clock === 'sample' && NUMBERS.test(ty)) {
      const own = clock === 'event' ? 'touch' : 'wave';
      if (args.includes(own)) return `${name}: ${own === 'touch' ? '手の動き' : '波形'}を受ける入力は一つだけです`;
      inputs.push(`${own}: ${ty} at ${clock}`);
      args.push(own);
    } else {
      return `${name}: ${ty} at ${clock} は、画面の flow の入力にできません`;
    }
  }
  const out = face.out.ty!;
  for (const path of [flow, face.path, out.includes('.') ? out : `${moduleOf(face.path)}.${out}`]) use(path);
  if (twice.size > 0) return `${[...twice].join('、')} という名前の型が、二つのファイルにあります。片方の名前を変えてください`;
  let name = 'kobo_edge';
  while (Object.keys(files).some((path) => path.startsWith(name))) name += '_x';
  const text = `${[...uses].map(([module, names]) => `use ${module}.{${[...names].join(', ')}}\n`).join('')}
pub flow ${name}(${inputs.join(', ')}) -> ${lastOf(out)} at sample {
  ${face.name}~(${args.join(', ')})
}
`;
  return { files: { ...files, [`${name}.onsa`]: text }, flow: `${name}.${name}`, fields: fields.map(([field]) => field) };
}
