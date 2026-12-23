// Builds the compiler for the browser from the pinned commit of onsalang.
//   node compiler/build.mjs [<a local clone of onsalang>]
// The pinned commit is in onsalang.json. The clone given (or ../onsalang beside this repository) is
// only read: the sources are copied to compiler/onsalang and built there. The result is compiler/out,
// which git ignores (docs/design/onsalang.md says why it is never committed).
// The patches in compiler/patches are put on the sources: what is proposed to onsalang and not there yet (KD-20).
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const here = import.meta.dirname;
const { repository, commit } = JSON.parse(readFileSync(join(here, 'onsalang.json'), 'utf8'));
const source = join(here, 'onsalang');
const out = join(here, 'out');

function run(command, args, options = {}) {
  const r = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (r.error) throw new Error(`cannot run ${command}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${r.status ?? r.signal})`);
}
const git = (...args) => run('git', ['-C', source, ...args]);
const has = () => spawnSync('git', ['-C', source, 'cat-file', '-e', `${commit}^{commit}`]).status === 0;

const given = process.argv[2] ?? process.env.ONSALANG;
const beside = resolve(here, '../../onsalang');
const local = given ? resolve(given) : existsSync(join(beside, '.git')) ? beside : undefined;

if (!existsSync(join(source, '.git'))) {
  mkdirSync(source, { recursive: true });
  run('git', ['init', '--quiet', source]);
}
if (!has() && local) {
  console.log(`reading ${local}`);
  // The commit may be on no branch of the clone, so ask for it by name and go on if it is not there.
  spawnSync('git', ['-C', source, 'fetch', '--quiet', local, commit], { stdio: 'ignore' });
}
if (!has()) {
  console.log(`fetching ${commit.slice(0, 9)} from ${repository}`);
  git('fetch', '--quiet', '--depth', '1', repository, commit);
}
git('checkout', '--quiet', '--detach', '--force', commit);
// Also the files that a patch made the last time. What git ignores there, the results of cargo, stays.
git('clean', '--quiet', '-fd');
const patches = readdirSync(join(here, 'patches')).filter((p) => p.endsWith('.patch')).sort();
for (const patch of patches) git('apply', join(here, 'patches', patch));

console.log('building (a few minutes the first time)');
const target = process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR) : join(source, 'target');
run('cargo', ['web'], { cwd: source, env: { ...process.env, CARGO_TARGET_DIR: target } });

mkdirSync(out, { recursive: true });
copyFileSync(join(target, 'wasm32-unknown-unknown/web/onsa_web.wasm'), join(out, 'onsa_web.wasm'));
copyFileSync(join(source, 'crates/onsa_web/onsa_web.js'), join(out, 'onsa_web.js'));
writeFileSync(join(out, 'commit'), [commit, ...patches].join('\n') + '\n');
console.log(`compiler/out: ${(statSync(join(out, 'onsa_web.wasm')).size / 1e6).toFixed(1)} MB, onsalang ${[commit.slice(0, 9), ...patches].join(' + ')}`);
