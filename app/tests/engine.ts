// The engine for tests: the same WebAssembly build the app uses, called directly instead of
// through the worker. Needs `npm run wasm` first.
import { readFileSync } from 'node:fs';
import { makeEngine, type Engine } from '../src/lib/engine';
import * as wasm from '../src/wasm/cut_wasm.js';

let loaded = false;

export function testEngine(): Engine {
  if (!loaded) {
    wasm.initSync({ module: readFileSync(new URL('../src/wasm/cut_wasm_bg.wasm', import.meta.url)) });
    loaded = true;
  }
  const fns: Record<string, (req: string) => string> = {
    solve: wasm.solve,
    rebuild_layout: wasm.rebuild_layout,
    place_near: wasm.place_near,
    validate: wasm.validate,
    summarize: wasm.summarize,
  };
  return makeEngine(async (fn, req) => fns[fn](req));
}
