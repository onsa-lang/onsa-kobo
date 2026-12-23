// One flow as files for another program (KT-14). `build` puts out every `@export` of the package at once and takes
// its target from `onsa.toml`, so it gets a copy in which only this flow is exported and the target is added. The
// project itself stays as it is. Until `build` takes a flow by name (docs/design/onsalang.md).
import { MANIFEST } from '../host/paths.ts';
import { toRange } from './places.ts';
import type { FlowShape, Query, Tree } from './protocol.ts';

export interface Form {
  /** The last part of the folder, and the name of a target of the project itself. */
  name: string;
  label: string;
  /** Of `[targets]`, for a form that the project does not have itself. */
  target?: string;
  html: boolean;
}

/** All machines with 64 bits get the same C. Another one needs a target of its own in the manifest. */
const FORMS: Form[] = [
  { name: 'c', label: 'C', target: 'kind = "source"\nlang = "c"\nplatform = "aarch64-apple-darwin"', html: false },
  { name: 'wasm', label: 'WASM（ブラウザ）', target: 'kind = "wasm-worklet"', html: true },
];

/** The forms that every project has, and the targets of this one that the compiler can build here. */
export function formsOf(manifest: string): Form[] {
  const own = tables(manifest).flatMap(({ name, body }): Form[] => {
    const target = /^targets\.(\w+)$/.exec(name)?.[1];
    const kind = /^\s*kind\s*=\s*"([\w-]+)"/m.exec(body)?.[1];
    return target !== undefined && (kind === 'source' || kind === 'wasm-worklet') ? [{ name: target, label: `${target}（${MANIFEST}）`, html: kind === 'wasm-worklet' }] : [];
  });
  return [...FORMS.filter((f) => !own.some((o) => o.name === f.name)), ...own];
}

export function exportQuery(flow: FlowShape, files: Tree, form: Form): Query {
  const manifest = files[MANIFEST] ?? '[package]\nname = "main"\nedition = "2026"\n';
  const all = tables(manifest);
  const name = /^\s*name\s*=\s*"(\w+)"/m.exec(all.find((t) => t.name === 'package')?.body ?? '')?.[1] ?? 'main';
  const exported = all.find((t) => t.name === 'export');
  const prefixed = exported && /^\s*prefix\s*=/m.test(exported.body);
  const prefix = `prefix = "${name}_"\n`;
  let text = exported && !prefixed ? `${manifest.slice(0, exported.from)}\n${prefix}${manifest.slice(exported.from)}` : manifest;
  if (!exported) text += `\n[export]\n${prefix}`;
  if (form.target !== undefined) text += `\n[targets.${form.name}]\n${form.target}\n`;

  const [line, col, end_line, end_col] = flow.span;
  const copy = Object.fromEntries(Object.entries(files).map(([path, source]) => {
    if (!path.endsWith('.onsa')) return [path, source];
    const { from } = path === flow.file ? toRange(source, { line, col, end_line, end_col }) : { from: -1 };
    // The words of strings and comments are no attributes.
    const cut = (part: string) => part.replace(/"(?:[^"\\\n]|\\.)*"|\/\/[^\n]*|@export\b/g, (m) => (m === '@export' ? '' : m));
    if (from < 0) return [path, cut(source)];
    // No line moves: a panic tells them.
    return [path, `${cut(source.slice(0, from))}@export ${cut(source.slice(from)).replace(/\b(?:pub\s+|priv\s+)?flow\b/, 'pub flow')}`];
  }));
  return { cmd: 'build', files: { ...copy, [MANIFEST]: text }, target: form.name, ...(form.html && { html: true }) };
}

/** The tables of a manifest: `from` is after the heading. */
function tables(manifest: string): { name: string; from: number; body: string }[] {
  const heads = [...manifest.matchAll(/^\s*\[([\w.]+)\][^\n]*/gm)];
  return heads.map((m, i) => {
    const from = m.index + m[0].length;
    return { name: m[1]!, from, body: manifest.slice(from, heads[i + 1]?.index) };
  });
}
