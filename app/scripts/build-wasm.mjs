// Builds the engine to WebAssembly and generates its JS glue into src/wasm/ (not committed).
// Needs the wasm32-unknown-unknown target and wasm-bindgen-cli 0.2.130 (the crate's pinned version).
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const out = path.resolve(here, '..', 'src', 'wasm');
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' });

// Whole-program optimisation for the WebAssembly only (the native release profile stays as it is):
// one codegen unit and LTO make the module smaller. The function-name section (a fifth of the file,
// used only for readable stack traces) is dropped by wasm-bindgen; `strip = true` instead would make
// wasm-bindgen warn about the missing custom sections it reads.
run('cargo', [
  'build', '-p', 'cut-wasm', '--target', 'wasm32-unknown-unknown', '--release',
  '--config', 'profile.release.lto=true',
  '--config', 'profile.release.codegen-units=1',
]);
run('wasm-bindgen', [
  path.join(root, 'target', 'wasm32-unknown-unknown', 'release', 'cut_wasm.wasm'),
  '--target', 'web',
  '--remove-name-section',
  '--out-dir', out,
]);
console.log(`wasm glue written to ${out}`);
