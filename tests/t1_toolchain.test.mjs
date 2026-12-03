import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine } from './helpers.mjs';

test('engine.wasm loads and exports init, tick, memory', async () => {
  const e = await loadEngine();
  assert.equal(typeof e.init, 'function');
  assert.equal(typeof e.tick, 'function');
  assert.ok(e.memory instanceof WebAssembly.Memory);
});

test('layout offsets are exported as globals', async () => {
  const e = await loadEngine();
  assert.equal(e.STATE_TICK.value, 0);
});

test('memory is a single fixed 64 KiB page', async () => {
  const e = await loadEngine();
  assert.equal(e.memory.buffer.byteLength, 65536);
});

test('tick increments the tick counter', async () => {
  const e = await loadEngine();
  e.init(1);
  assert.equal(e.u32(e.STATE_TICK.value), 0);
  e.step(5);
  assert.equal(e.u32(e.STATE_TICK.value), 5);
});

test('init resets the tick counter', async () => {
  const e = await loadEngine();
  e.init(1);
  e.step(10);
  e.init(2);
  assert.equal(e.u32(e.STATE_TICK.value), 0);
});

test('memory size is unchanged after many ticks', async () => {
  const e = await loadEngine();
  e.init(1);
  e.step(100000, 3);
  assert.equal(e.memory.buffer.byteLength, 65536);
});
