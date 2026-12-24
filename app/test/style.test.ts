import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import './page.ts';

const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
type Colour = [number, number, number];
/** `--soft: light-dark(#6d6e66, #9b9ea4)` as its two colours. */
const variables = new Map([...css.matchAll(/(--\w+): light-dark\((#\w{6}), (#\w{6})\)/g)].map((m) => [m[1]!, [m[2]!, m[3]!]]));
const colour = (value: string, dark: number): Colour => {
  const hex = value.startsWith('var(') ? variables.get(value.slice(4, -1))![dark]! : value;
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Colour;
};
/** WCAG 2: 4.5 is the least for text of this size. */
function contrast(a: Colour, b: Colour): number {
  const [x, y] = [a, b].map((c) => {
    const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as Colour;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }).sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

test('the list at the cursor can be read, light and dark, the chosen row too', () => {
  const row = (chosen: boolean) => `<li role="option" aria-selected="${chosen}"><span class="kind">a</span><span class="label">a</span><span class="detail">a</span></li>`;
  document.body.innerHTML = `<div class="window"><div class="code-editor"><div class="cm-tooltip cm-choices"><ul role="listbox">${row(true)}${row(false)}</ul><p class="doc">a</p></div></div></div>`;
  const rule = /^\.cm-choices \[aria-selected=true\] \{ background: color-mix\(in srgb, var\(--accent\) (\d+)%, transparent\)/m.exec(css)!;
  for (const dark of [0, 1]) {
    const panel = colour('var(--panel)', dark);
    const share = Number(rule[1]) / 100;
    const chosen = colour('var(--accent)', dark).map((v, i) => v * share + panel[i]! * (1 - share)) as Colour;
    for (const element of document.querySelectorAll('.cm-choices span, .cm-choices .doc')) {
      // The nearest colour that the rules give; the page's own is `--text`.
      let at: Element | null = element;
      let found = '';
      while (at && !found) {
        const rules = [...css.matchAll(/^([^@{}\n/]+) \{([^}]*)\}/gm)].filter(([, selector]) => at!.matches(selector!));
        const weight = (selector: string) => Math.max(...selector.split(',').filter((s) => at!.matches(s)).map((s) => (s.match(/[.[:]/g) ?? []).length));
        found = rules.map(([, selector, body]) => ({ w: weight(selector!), c: /(?:^|[;\s])color: ([^;]+);/.exec(body!)?.[1] }))
          .filter((r) => r.c).sort((a, b) => a.w - b.w).at(-1)?.c ?? '';
        at = at.parentElement;
      }
      const on = element.closest('[aria-selected=true]') ? chosen : panel;
      const ratio = contrast(colour(found || 'var(--text)', dark), on);
      assert.ok(ratio >= 4.5, `${dark ? 'dark' : 'light'} ${element.className} ${on === chosen ? '(chosen)' : ''}: ${ratio.toFixed(2)}`);
    }
  }
});

// `.level` of the mixer once made the line between two windows 160 px high, over the menu of the window under it.
test('a class with a rule of its own is of one part of the page, or is meant to be of many', () => {
  const folder = new URL('../src/ui/', import.meta.url);
  const makers = new Map<string, Set<string>>();
  for (const file of readdirSync(folder)) {
    const code = readFileSync(new URL(file, folder), 'utf8');
    const said = [...code.matchAll(/\bclass: *(`[^`]*`|'[^']*'|[^,\n]*)|classList\.(?:add|toggle)\(([^\n;]*)|className = ([^\n;]*)/g)].map((m) => m[1] ?? m[2] ?? m[3]!);
    // In a template, only the words between quotes and those outside of `${}` are classes.
    const words = said.flatMap((s) => [...s.matchAll(/'([^']*)'/g)].map((m) => m[1]!).concat([...s.matchAll(/`([^`]*)`/g)].map((m) => m[1]!.replace(/\$\{[^}]*\}/g, ' '))));
    for (const name of words.flatMap((w) => w.split(/\s+/)).filter(Boolean)) makers.set(name, (makers.get(name) ?? new Set()).add(file));
  }
  const alone = new Set([...css.replace(/\/\*[^]*?\*\//g, '').matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1]!.split(','))
    .flatMap((s) => /^\.([\w-]+)(?:::?[\w-]+(?:\([^)]*\))?|\[[^\]]*\])*$/.exec(s.trim())?.[1] ?? []));
  const shared = [...alone].filter((name) => (makers.get(name)?.size ?? 0) > 1).sort();
  assert.deepEqual(shared, SHARED, 'say it under its parent, as in `.column .level`, or give it another name');
});
/** They look the same wherever they are. */
const SHARED = ['about', 'bad', 'bar', 'corner', 'gui-face', 'knob', 'knobs', 'meter', 'name', 'note', 'plain', 'play', 'playline', 'reading', 'trace'];
