// The screen may be written in Onsa one day (KD-23), so nothing outside of src/ui knows it.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const src = new URL('../src/', import.meta.url);
/** They make the page, or are the joints to the browser. The trial is a page of its own. */
const FREE = /^(?:ui\/|trial\/|main\.ts$|check\.ts$)/;
const JOINTS = /^(?:host\/(?:browser|remember)|compiler\/worker|audio\/worklet)\.ts$/;
const SCREEN = /\b(?:document|localStorage|navigator|globalThis|requestAnimationFrame|(?:HTML|SVG)\w*Element|(?:Pointer|Keyboard|Mouse|Wheel|Focus)?Event|DOMRect|ResizeObserver)\b/;

test('what is not of the screen knows neither it nor the browser', () => {
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).map((f) => f.replaceAll('\\', '/')).filter((f) => f.endsWith('.ts') && !FREE.test(f));
  assert.ok(files.length > 20);
  for (const file of files) {
    const text = readFileSync(new URL(file, src), 'utf8');
    for (const [, from] of text.matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)) {
      assert.ok(from!.startsWith('.') && !from!.includes('/ui/'), `${file} imports ${from}`);
    }
    if (JOINTS.test(file)) continue;
    text.replace(/\/\*[^]*?\*\/|\/\/.*/g, (c) => c.replace(/[^\n]/g, ' ')).replace(/'(?:[^'\\\n]|\\.)*'/g, "''").split('\n').forEach((line, i) => {
      assert.doesNotMatch(line, SCREEN, `${file}:${i + 1}`);
    });
  }
});
