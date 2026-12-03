import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const wasmPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'engine.wasm');

/** Instantiate a fresh engine. Returns the exports plus small memory readers. */
export async function loadEngine() {
  const { instance } = await WebAssembly.instantiate(readFileSync(wasmPath), {});
  const e = instance.exports;
  const view = () => new DataView(e.memory.buffer);
  return {
    ...e,
    u32: (offset) => view().getUint32(offset, true),
    /** Run n ticks with the same input. */
    step(n, input = 0) {
      for (let i = 0; i < n; i++) e.tick(input);
    },
  };
}
