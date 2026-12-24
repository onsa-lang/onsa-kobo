// The screen of a flow that is a flow itself (KD-23), as far as it is a matter of the code: which flow it is, and the
// copy of the program in which it can be called from here. For the trial of docs/design/screen.md.
import type { FlowShape, PortShape, Tree } from '../compiler/protocol.ts';

export interface Edge {
  files: Tree;
  /** What to build of them. */
  flow: string;
  /** The fields of `Params` that the inputs `p0`, `p1` and so on of that flow are. */
  fields: string[];
}

const NUMBERS = /^\[F32; \w+\]$/;
const moduleOf = (path: string) => path.slice(0, path.lastIndexOf('.'));
const lastOf = (path: string) => path.slice(path.lastIndexOf('.') + 1);

/** Its type says whose screen it is: it gets all the knobs of that flow in one input, and puts out a picture. */
export function screenOf(flow: string, shapes: readonly FlowShape[]): FlowShape | undefined {
  const all = shapes.filter((s) => s.inputs.some((i) => ownKnobs(i, flow)) && s.out.fields?.some(([name, ty]) => name === 'picture' && NUMBERS.test(ty)));
  // A part of a screen may look the same.
  return all.find((s) => s.name === `${lastOf(flow)}_face`) ?? all[0];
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
  for (const input of face.inputs) {
    const { name, ty = '', clock } = input;
    if (ownKnobs(input, flow)) {
      if (args.some((a) => a.includes('{'))) return `${name}: つまみを受ける入力は一つだけです`;
      inputs.push(...fields.map(([, ty], i) => `p${i}: ${ty} at param`));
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
  const uses = new Map<string, Set<string>>();
  for (const path of [flow, face.path, out.includes('.') ? out : `${moduleOf(face.path)}.${out}`]) {
    uses.set(moduleOf(path), (uses.get(moduleOf(path)) ?? new Set()).add(lastOf(path)));
  }
  let name = 'kobo_edge';
  while (Object.keys(files).some((path) => path.startsWith(name))) name += '_x';
  const text = `${[...uses].map(([module, names]) => `use ${module}.{${[...names].join(', ')}}\n`).join('')}
pub flow ${name}(${inputs.join(', ')}) -> ${lastOf(out)} at sample {
  ${face.name}~(${args.join(', ')})
}
`;
  return { files: { ...files, [`${name}.onsa`]: text }, flow: `${name}.${name}`, fields: fields.map(([field]) => field) };
}
