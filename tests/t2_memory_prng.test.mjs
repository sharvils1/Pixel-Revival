import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadEngine } from './helpers.mjs';

const NAMES = ['STATE', 'PADDLE', 'BALL', 'CAPS', 'BRICKS', 'LEVELS'];
const EXPECTED = {
  STATE: [0, 64], PADDLE: [64, 32], BALL: [96, 32],
  CAPS: [128, 64], BRICKS: [192, 130], LEVELS: [324, 680],
};

async function regions() {
  const e = await loadEngine();
  const r = NAMES.map((n) => ({ name: n, off: e[`${n}_OFFSET`].value, size: e[`${n}_SIZE`].value }));
  return { e, r };
}

// Independent reference implementation of xorshift32 (test oracle only).
function* refXorshift(seed) {
  let x = (seed === 0 ? 0x9e3779b9 : seed) >>> 0;
  while (true) {
    x = (x ^ (x << 13)) >>> 0;
    x = (x ^ (x >>> 17)) >>> 0;
    x = (x ^ (x << 5)) >>> 0;
    yield x;
  }
}
const seq = (e, n) => Array.from({ length: n }, () => e.rng_next() >>> 0);
const hashRange = (e, from, to) =>
  createHash('sha256').update(new Uint8Array(e.memory.buffer, from, to - from)).digest('hex');

// ---- memory layout ----

test('region offsets and sizes match design.md', async () => {
  const { r } = await regions();
  for (const x of r) assert.deepEqual([x.off, x.size], EXPECTED[x.name], x.name);
});

test('regions do not overlap', async () => {
  const { r } = await regions();
  const sorted = [...r].sort((a, b) => a.off - b.off);
  for (let i = 1; i < sorted.length; i++) {
    assert.ok(sorted[i - 1].off + sorted[i - 1].size <= sorted[i].off,
      `${sorted[i - 1].name} overlaps ${sorted[i].name}`);
  }
});

test('all regions fit inside the 64 KiB page', async () => {
  const { e, r } = await regions();
  assert.equal(e.MEM_SIZE.value, 65536);
  assert.equal(e.memory.buffer.byteLength, 65536);
  for (const x of r) {
    assert.ok(x.off >= 0 && x.size > 0 && x.off + x.size <= 65536, x.name);
  }
});

test('regions are 4-byte aligned where they hold i32 data', async () => {
  const { r } = await regions();
  for (const x of r) assert.equal(x.off % 4, 0, x.name);
});

test('STATE fields lie inside the STATE region', async () => {
  const { e } = await regions();
  for (const f of ['STATE_TICK', 'STATE_RNG']) {
    const o = e[f].value;
    assert.ok(o >= 0 && o + 4 <= e.STATE_SIZE.value, f);
  }
  assert.notEqual(e.STATE_TICK.value, e.STATE_RNG.value);
});

// ---- PRNG ----

test('xorshift32 matches the reference sequence', async () => {
  const e = await loadEngine();
  e.init(1);
  const ref = refXorshift(1);
  for (let i = 0; i < 1000; i++) assert.equal(e.rng_next() >>> 0, ref.next().value);
});

test('known xorshift32 values for seed 1', async () => {
  const e = await loadEngine();
  e.init(1);
  assert.deepEqual(seq(e, 3), [270369, 67634689, 2647435461]);
});

test('same seed gives the same sequence in one instance', async () => {
  const e = await loadEngine();
  e.init(12345);
  const a = seq(e, 500);
  e.init(12345);
  assert.deepEqual(seq(e, 500), a);
});

test('separate instances with the same seed agree', async () => {
  const a = await loadEngine();
  const b = await loadEngine();
  a.init(0xdeadbeef | 0);
  b.init(0xdeadbeef | 0);
  assert.deepEqual(seq(a, 500), seq(b, 500));
});

test('different seeds give different sequences', async () => {
  const e = await loadEngine();
  e.init(1);
  const a = seq(e, 20);
  e.init(2);
  assert.notDeepEqual(seq(e, 20), a);
});

test('seed 0 is replaced by 0x9E3779B9', async () => {
  const e = await loadEngine();
  e.init(0);
  assert.equal(e.u32(e.STATE_RNG.value), 0x9e3779b9);
  const ref = refXorshift(0x9e3779b9);
  for (let i = 0; i < 100; i++) assert.equal(e.rng_next() >>> 0, ref.next().value);
});

test('seed 0 matches explicit 0x9E3779B9 seed', async () => {
  const e = await loadEngine();
  e.init(0);
  const a = seq(e, 50);
  e.init(0x9e3779b9 | 0);
  assert.deepEqual(seq(e, 50), a);
});

test('rng state never becomes 0 and values are not constant', async () => {
  const e = await loadEngine();
  for (const seed of [0, 1, -1, 0x7fffffff, 0x80000000 | 0]) {
    e.init(seed);
    const seen = new Set();
    for (let i = 0; i < 10000; i++) {
      const v = e.rng_next() >>> 0;
      assert.notEqual(v, 0);
      seen.add(v);
    }
    assert.ok(seen.size > 9990, `seed ${seed}`);
    assert.notEqual(e.u32(e.STATE_RNG.value), 0);
  }
});

// ---- init / reset ----

test('init resets the PRNG state after use', async () => {
  const e = await loadEngine();
  e.init(7);
  const before = e.u32(e.STATE_RNG.value);
  seq(e, 100);
  assert.notEqual(e.u32(e.STATE_RNG.value), before);
  e.init(7);
  assert.equal(e.u32(e.STATE_RNG.value), before);
});

test('init clears STATE..BRICKS but leaves LEVELS untouched', async () => {
  const e = await loadEngine();
  const bytes = new Uint8Array(e.memory.buffer);
  const levelsEnd = e.LEVELS_OFFSET.value + e.LEVELS_SIZE.value;
  bytes.fill(0xab, 0, levelsEnd);
  e.init(5);
  for (let i = 0; i < e.LEVELS_OFFSET.value; i++) {
    if (i >= 4 && i < 8) continue; // STATE_RNG holds the seed
    if (i >= e.STATE_LIVES.value && i < e.STATE_LIVES.value + 4) continue; // lives start at 3 (T6)
    if (i >= e.PADDLE_OFFSET.value && i < e.BALL_OFFSET.value + e.BALL_SIZE.value) continue; // paddle (T4) and ball (T5) are initialized
    if (i >= e.BRICKS_OFFSET.value) continue;                                                  // placeholder board (T7)
    if (i >= e.STATE_LIVES.value + 4 && i < e.STATE_LIVES.value + 8) continue;               // bricks left (T7)
    assert.equal(bytes[i], 0, `byte ${i}`);
  }
  for (let i = e.LEVELS_OFFSET.value; i < levelsEnd; i++) assert.equal(bytes[i], 0xab, `levels byte ${i}`);
  assert.equal(e.u32(e.STATE_RNG.value), 5);
  assert.equal(e.u32(e.STATE_TICK.value), 0);
});

test('tick does not disturb the PRNG state', async () => {
  const e = await loadEngine();
  e.init(9);
  const s = e.u32(e.STATE_RNG.value);
  e.step(100, 3);
  assert.equal(e.u32(e.STATE_RNG.value), s);
});

// ---- bounds ----

test('init, tick and rng_next write only inside STATE, PADDLE, BALL, CAPS and BRICKS', async () => {
  const e = await loadEngine();
  const end = e.BRICKS_OFFSET.value + e.BRICKS_SIZE.value; // STATE..BRICKS are contiguous
  const total = e.memory.buffer.byteLength;
  const before = hashRange(e, end, total);
  e.init(3);
  e.step(5000, 7);
  seq(e, 5000);
  assert.equal(hashRange(e, end, total), before);
  assert.equal(e.memory.buffer.byteLength, 65536);
});

test('memory size is unchanged after long init/tick/rng soak', async () => {
  const e = await loadEngine();
  for (let i = 0; i < 100; i++) {
    e.init(i);
    e.step(1000, i & 15);
    seq(e, 1000);
  }
  assert.equal(e.memory.buffer.byteLength, 65536);
});
