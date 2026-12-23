import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FlowRunner } from '../src/audio/runner.ts';
import { readTable } from '../src/audio/table.ts';
import { exportQuery, formsOf } from '../src/compiler/export.ts';
import type { Tree } from '../src/compiler/protocol.ts';
import { audition, example, request, single } from './compiler.ts';

function make(files: Tree, path: string, name: string) {
  const { flows } = request({ cmd: 'check', files, flows: true });
  const answer = request(exportQuery(flows!.find((f) => f.path === path)!, files, formsOf(files['onsa.toml']!).find((f) => f.name === name)!));
  assert.ok(answer.files, JSON.stringify(answer));
  return answer.files;
}

const FRAMES = 128;
const BLOCKS = 200;

/** What a flow puts out, with noise in when it takes a sound. */
function sound(wasm: Uint8Array<ArrayBuffer>): Float32Array {
  const module = new WebAssembly.Module(wasm);
  const { flows } = readTable(module);
  assert.equal(flows.length, 1);
  const runner = new FlowRunner(module, flows[0]!, 48000, FRAMES);
  const all = new Float32Array(FRAMES * BLOCKS);
  for (let b = 0; b < BLOCKS; b++) {
    if (runner.inputs.length > 0) runner.writeInput(0, noise(b), FRAMES);
    assert.ok(runner.process(FRAMES));
    runner.readOutput(0, all.subarray(b * FRAMES, (b + 1) * FRAMES), FRAMES);
  }
  return all;
}
let seed = 0;
function noise(block: number): Float32Array {
  seed = block + 1;
  return Float32Array.from({ length: FRAMES }, () => ((seed = (seed * 48271) % 2147483647) / 2147483647) - 0.5);
}

test('the WASM of one flow sounds as the audition, bit for bit', () => {
  const files = example('first');
  for (const path of ['voice.voice', 'echo.echo']) {
    const made = make(files, path, 'wasm');
    assert.deepEqual(Object.keys(made).sort(), ['first_first.html', 'first_first.js', 'first_first.wasm']);
    assert.deepEqual(sound(made['first_first.wasm']!), sound(audition(files, path)));
  }
});

test('the C of one flow sounds as the audition', (t) => {
  try {
    execFileSync('cc', ['--version'], { stdio: 'ignore' });
  } catch {
    return t.skip('no C compiler');
  }
  const files = example('first');
  const directory = mkdtempSync(join(tmpdir(), 'onsa-kobo-'));
  try {
    for (const [path, name] of [['echo.echo', 'echo'], ['voice.voice', 'voice']] as const) {
      const made = make(files, path, 'c');
      assert.deepEqual(Object.keys(made).sort(), ['first_first.c', 'first_first.h', 'onsa.h', 'onsa__runtime.h']);
      for (const [file, bytes] of Object.entries(made)) writeFileSync(join(directory, file), bytes);
      const takes = name === 'echo';
      writeFileSync(join(directory, 'main.c'), `#include <stdio.h>
#include <stdlib.h>
#include "first_first.h"
int main(void) {
  float in[${FRAMES}], out[${FRAMES}];
  first_${name}* s = malloc(FIRST_${name.toUpperCase()}_SIZE);
  if (first_${name}_init(s, NULL, 48000.0f)) return 1;
  for (int b = 0; b < ${BLOCKS}; b++) {
    ${takes ? 'if (fread(in, 4, 128, stdin) != 128) return 1;' : '(void)in;'}
    if (first_${name}_process(s, NULL, ${takes ? 'in, ' : ''}out, ${FRAMES})) return 1;
    fwrite(out, 4, ${FRAMES}, stdout);
  }
  return 0;
}
`);
      const program = join(directory, name);
      execFileSync('cc', ['-std=c11', '-O2', '-ffp-contract=off', '-I', directory, '-o', program, join(directory, 'main.c'), join(directory, 'first_first.c'), '-lm']);
      const input = Buffer.concat(Array.from({ length: BLOCKS }, (_, b) => Buffer.from(noise(b).buffer)));
      const raw = execFileSync(program, { ...(takes && { input }), maxBuffer: 1 << 24 });
      const out = new Float32Array(new Uint8Array(raw).buffer);
      const heard = sound(audition(files, path));
      // `exp` and `cos` are those of each machine, so only a flow without them is the same to the bit (onsalang spec §15.5).
      if (takes) assert.deepEqual(out, heard);
      const far = out.reduce((p, v, i) => Math.max(p, Math.abs(v - heard[i]!)), 0);
      assert.equal(out.length, heard.length);
      assert.ok(far < 1e-3, `${name}: ${far}`);
    }
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test('a flow without @export, in a package with a manifest of any form', () => {
  const main = `// @export は字
use std.math.sin

@export // 出す
pub flow one(x: F32 at sample) -> F32 at sample { x }

@export
pub rt fn half(x: F32) -> F32 { x * 0.5 }

/// 部品
priv flow two(x: F32 at sample) -> F32 at sample { 2.0 * one~(x) }

flow three(k: F32 at param) -> F32 at sample { k }
`;
  const plain = single(main);
  assert.deepEqual(Object.keys(make(plain, 'main.two', 'wasm')).sort(), ['t_t.html', 't_t.js', 't_t.wasm']);
  const module = new WebAssembly.Module(make(plain, 'main.two', 'wasm')['t_t.wasm']!);
  assert.deepEqual(readTable(module).flows.map((f) => f.name), ['t_two']);
  assert.ok(!WebAssembly.Module.exports(module).some((e) => e.name.includes('half')));
  const { flows } = request({ cmd: 'check', files: plain, flows: true });
  const answer = request(exportQuery(flows!.find((f) => f.path === 'main.three')!, plain, formsOf('')[0]!));
  assert.deepEqual(answer.diagnostics?.map((d) => d.code), ['E0809']);

  const toml = `${plain['onsa.toml']}
[export]

[targets.daisy]
kind = "source"
lang = "c"
platform = "thumbv7em-none-eabihf"
fp = "strict-ftz"

[targets.daisy.memory]
bulk = true

[targets.app]
kind = "exe"
`;
  assert.deepEqual(formsOf(toml).map((f) => f.name), ['c', 'wasm', 'daisy']);
  for (const name of ['c', 'daisy']) assert.ok(make({ ...plain, 'onsa.toml': toml }, 'main.one', name)['t_t.h']);
  assert.ok(make({ ...plain, 'onsa.toml': toml.replace('[export]\n', '[export]\nprefix = "vc_"\n') }, 'main.one', 'c')['vc_t.h']);
});
