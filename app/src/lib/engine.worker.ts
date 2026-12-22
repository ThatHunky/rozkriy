// The engine's worker: loads the WebAssembly build once and answers one JSON request at a time.

import init, { place_near, rebuild_layout, solve, summarize, validate } from '../wasm/cut_wasm.js';

const fns: Record<string, (request: string) => string> = { solve, rebuild_layout, place_near, validate, summarize };
const ready = init();

self.onmessage = async (e: MessageEvent<{ id: number; fn: string; request: string }>) => {
  const { id, fn, request } = e.data;
  try {
    await ready;
    const f = fns[fn];
    const out = f ? f(request) : JSON.stringify({ error: { BadRequest: `unknown function ${fn}` } });
    self.postMessage({ id, out });
  } catch (err) {
    self.postMessage({ id, out: JSON.stringify({ error: { Panic: String(err) } }), panic: true });
  }
};
