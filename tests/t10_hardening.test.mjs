// T10: determinism and memory hardening. Verification only: nothing here adds or changes gameplay.
//
// Durations and seeds used (all reproducible; no wall-clock input anywhere):
//   determinism matrix  : 14 seeds x 5 input patterns x 5000 ticks, two independent instances each
//   autoplay soak       : seeds 2, 3, 5, 77 x 60000 ticks with invariants checked on EVERY tick (chaos phases, pauses)
//   victory soak        : seeds 4, 31 play levels 1-5 to VICTORY (about 46k and 49k ticks) plus 8000 more, every tick checked
//   random-input soak   : seeds 0, 1, 9, 0xC0FFEE x 30000 ticks, every tick checked
//   autoplay determinism: seeds 2, 31 x 50000 ticks, two instances compared every 1000 ticks and at the end
//   inactive screens    : 25000 ticks each on TITLE, PAUSED, GAME_OVER, VICTORY
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import wabt from 'wabt';
import { loadEngine } from './helpers.mjs';
import { makeSim, autoplayer, lcg, xorshift32, FP, NONE, LEFT, RIGHT, ACTION, PAUSE, DESTRUCTIBLE } from './harness.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src', 'engine');
const stripComments = (s) => s.split('\n').map((l) => l.replace(/;;.*$/, '')).join('\n');
const SEEDS = [0, 1, 2, 3, 5, 9, 31, 77, 4242, 12345, 0xc0ffee, 0x7fffffff, -1, 0x80000000 | 0];   // includes T7-T9 seeds
const hash = (e, end = 1152) => createHash('sha256').update(new Uint8Array(e.memory.buffer, 0, end)).digest('hex');

// ================================================================ 1. static audit of the engine

test('audit: the compiled module has no imports, no mutable globals, one fixed memory page and only the intended exports', async () => {
  const bytes = readFileSync(join(ROOT, 'public', 'engine.wasm'));
  const mod = await WebAssembly.compile(bytes);
  assert.deepEqual(WebAssembly.Module.imports(mod), [], 'no imports: no clock, no host calls');
  const exps = WebAssembly.Module.exports(mod);
  const funcs = exps.filter((x) => x.kind === 'function').map((x) => x.name).sort();
  assert.deepEqual(funcs, ['init', 'rng_next', 'tick']);
  assert.equal(exps.filter((x) => x.kind === 'memory').length, 1);
  assert.equal(exps.filter((x) => x.kind === 'table').length, 0);
  const { instance } = await WebAssembly.instantiate(bytes, {});
  for (const x of exps.filter((y) => y.kind === 'global')) {
    assert.throws(() => { instance.exports[x.name].value = 1; }, TypeError, `${x.name} must be immutable`);
  }
  assert.equal(instance.exports.memory.buffer.byteLength, 65536);
});

test('audit: the binary contains no memory.grow, no floating-point, no indirect calls, no tables, no mutable globals', async () => {
  const w = await wabt();
  const m = w.readWasm(new Uint8Array(readFileSync(join(ROOT, 'public', 'engine.wasm'))), {});
  const text = stripComments(m.toText({}));
  m.destroy();
  assert.ok(text.includes('(memory'), 'sanity: decompiled text was produced');
  assert.match(text, /\(memory[^\n]*\b1 1\)/, 'memory is declared with min 1 and max 1 page');
  for (const [re, what] of [
    [/memory\.grow/, 'memory.grow'], [/\bf32\b/, 'f32'], [/\bf64\b/, 'f64'], [/call_indirect/, 'call_indirect'],
    [/\(table/, 'table'], [/\(import/, 'import'], [/\(mut /, 'mutable global'], [/memory\.size/, 'memory.size'],
    [/\bunreachable\b/, 'unreachable'], [/\bdata\.drop\b|\bmemory\.init\b/, 'passive data'],
  ]) assert.doesNotMatch(text, re, `engine must not contain ${what}`);
  // Only the intended data segments exist: five level records and the angle table.
  const segs = [...text.matchAll(/\(data[^\n]*?\(i32\.const (\d+)\)/g)].map((x) => Number(x[1])).sort((a, b) => a - b);
  assert.deepEqual(segs, [324, 460, 596, 732, 868, 1024]);
});

test('audit: WAT sources use only integer arithmetic, no allocation and no host time', () => {
  for (const f of readdirSync(SRC).filter((n) => n.endsWith('.wat'))) {
    const code = stripComments(readFileSync(join(SRC, f), 'utf8'));
    for (const re of [/memory\.grow/, /\bf32\b/, /\bf64\b/, /\(import/, /\(mut /, /call_indirect/, /\(table/, /memory\.size/]) {
      assert.doesNotMatch(code, re, `${f} contains ${re}`);
    }
    assert.doesNotMatch(code, /\bi32\.(div|rem)_[su]\s*\(\s*[^()]*\(i32\.const 0\)\s*\)/, `${f}: constant division by zero`);
  }
});

// ================================================================ 2. documented memory map

function documentedMap() {
  const text = readFileSync(join(SRC, '00_memory.wat'), 'utf8');
  const rows = [...text.matchAll(/^;;\s{3}([A-Z_]+)\s+(\d+)\s+(\d+)\b/gm)].map((m) => ({ name: m[1], off: Number(m[2]), size: Number(m[3]) }));
  return rows;
}

test('memory map: the documented regions tile the 64 KiB page exactly, with no gaps and no overlaps', () => {
  const rows = documentedMap();
  assert.deepEqual(rows.map((r) => r.name), ['STATE', 'PADDLE', 'BALL', 'CAPS', 'BRICKS', 'GAP_A', 'LEVELS', 'GAP_B', 'ANGLES', 'FREE']);
  let next = 0;
  for (const r of rows) {
    assert.equal(r.off, next, `${r.name} must start where the previous region ended`);
    assert.ok(r.size > 0);
    next = r.off + r.size;
  }
  assert.equal(next, 65536);
});

test('memory map: the documentation matches the exported offsets and sizes', async () => {
  const e = await loadEngine();
  for (const r of documentedMap()) {
    if (r.name.startsWith('GAP') || r.name === 'FREE') continue;
    assert.equal(e[`${r.name}_OFFSET`].value, r.off, r.name);
    assert.equal(e[`${r.name}_SIZE`].value, r.size, r.name);
  }
  assert.equal(e.MEM_SIZE.value, 65536);
});

test('memory map: every exported field offset lies inside its region and fields do not overlap', async () => {
  const e = await loadEngine();
  const g = (n) => e[n].value;
  const fields = [
    ['STATE', ['STATE_TICK', 'STATE_RNG', 'STATE_SCREEN', 'STATE_PREV_INPUT', 'STATE_EVENTS', 'STATE_SCORE', 'STATE_LIVES', 'STATE_BRICKS_LEFT', 'STATE_LEVEL', 'STATE_LEVEL_TIMER', 'STATE_SLOW_TIMER']],
    ['PADDLE', ['PADDLE_X', 'PADDLE_Y', 'PADDLE_W', 'PADDLE_TARGET_W', 'PADDLE_WIDE_TIMER']],
    ['BALL', ['BALL_X', 'BALL_Y', 'BALL_VX', 'BALL_VY', 'BALL_STATE', 'BALL_SUBSTEPS', 'BALL_MAX_SUBSTEP']],
  ];
  for (const [region, names] of fields) {
    const lo = g(`${region}_OFFSET`), hi = lo + g(`${region}_SIZE`);
    const used = new Set();
    for (const n of names) {
      const o = g(n);
      assert.ok(o >= lo && o + 4 <= hi, `${n} inside ${region}`);
      assert.equal(o % 4, 0, `${n} aligned`);
      assert.ok(!used.has(o), `${n} overlaps another field`);
      used.add(o);
    }
  }
  // Capsule slots
  assert.equal(g('CAPS_OFFSET') + g('CAPS_COUNT') * g('CAP_SIZE'), g('CAPS_OFFSET') + g('CAPS_SIZE'));
  assert.equal(g('LEVELS_OFFSET') + g('LEVEL_COUNT') * g('LEVEL_RECORD_SIZE'), g('LEVELS_OFFSET') + g('LEVELS_SIZE'));
  assert.equal(g('ANGLES_OFFSET') + g('ANGLE_ZONES') * 8, g('ANGLES_OFFSET') + g('ANGLES_SIZE'));
});

// ================================================================ 3. PRNG

function* refStream(seed) {
  let x = (seed === 0 ? 0x9e3779b9 : seed) >>> 0;
  while (true) { x = xorshift32(x); yield x; }
}

test('PRNG: matches an independent xorshift32 over 14 seeds x 20000 draws; state always equals the last output', async () => {
  const e = await loadEngine();
  const state = () => new DataView(e.memory.buffer).getUint32(e.STATE_RNG.value, true);
  for (const seed of SEEDS) {
    e.init(seed);
    const ref = refStream(seed);
    for (let i = 0; i < 20000; i++) {
      const got = e.rng_next() >>> 0;
      assert.equal(got, ref.next().value, `seed ${seed} draw ${i}`);
      assert.equal(state(), got, 'state advanced to the returned value');
      assert.notEqual(got, 0);
    }
  }
});

test('PRNG: published reference vectors', async () => {
  const e = await loadEngine();
  e.init(1);
  assert.deepEqual([e.rng_next() >>> 0, e.rng_next() >>> 0, e.rng_next() >>> 0], [270369, 67634689, 2647435461]);
  e.init(2463534242 | 0);                                   // Marsaglia's xorshift32 test seed
  assert.equal(e.rng_next() >>> 0, 723471715);
});

test('PRNG: zero seed is replaced by 0x9E3779B9 and behaves identically to it', async () => {
  const a = await loadEngine(), b = await loadEngine();
  a.init(0); b.init(0x9e3779b9 | 0);
  assert.equal(new DataView(a.memory.buffer).getUint32(a.STATE_RNG.value, true), 0x9e3779b9);
  for (let i = 0; i < 1000; i++) assert.equal(a.rng_next(), b.rng_next());
});

test('PRNG: different seeds give different sequences; the same seed repeats', async () => {
  const e = await loadEngine();
  const first = (seed) => { e.init(seed); return Array.from({ length: 24 }, () => e.rng_next()); };
  const seqs = new Map();
  for (const seed of SEEDS) {
    const s = first(seed).join(',');
    assert.equal(first(seed).join(','), s, `seed ${seed} repeats`);
    assert.ok(!seqs.has(s), `seed ${seed} duplicates the sequence of seed ${seqs.get(s)}`);
    seqs.set(s, seed);
  }
  assert.equal(first(0).join(','), first(0x9e3779b9 | 0).join(','), 'documented alias of the zero seed');
});

test('PRNG: init, ticks outside brick destruction, level loads and new games never draw', async () => {
  const e = await loadEngine();
  for (const seed of [0, 7, -1]) {
    e.init(seed);
    const rng = () => new DataView(e.memory.buffer).getUint32(e.STATE_RNG.value, true);
    const r0 = rng();
    assert.equal(r0, (seed === 0 ? 0x9e3779b9 : seed) >>> 0);
    for (let i = 0; i < 20000; i++) e.tick([NONE, LEFT, RIGHT, PAUSE, LEFT | RIGHT][i % 5]);   // TITLE only
    assert.equal(rng(), r0);
    e.init(seed);
    e.tick(ACTION); e.tick(NONE);                       // new game start
    for (let i = 0; i < 2000; i++) e.tick(i & 3);       // playing, ball stuck: no brick can be hit
    assert.equal(rng(), r0, 'a stuck ball destroys nothing and draws nothing');
  }
});

test('PRNG: the per-tick draw-count check really detects an unexpected draw', async () => {
  // The per-tick check in harness.mjs replays the documented rule (roll & 7 == 0, then type = draw % 3) from the
  // previous PRNG state for each destroyed brick and requires the engine's state to match exactly. This proves the
  // check can fail: one stray draw between two ticks must be caught.
  const sim = await makeSim(2);
  const play = autoplayer(sim, { chaos: false, pauses: false });
  let destroyed = false;
  for (let k = 0; k < 20000 && !destroyed; k++) {
    sim.tick(play());
    destroyed = (sim.v('STATE_EVENTS') & sim.O.EVT_BRICK_DESTROYED) !== 0;
  }
  assert.ok(destroyed, 'autoplay destroyed a brick, and the replay matched');
  sim.e.rng_next();                                             // one unexpected draw
  assert.throws(() => sim.tick(NONE), /PRNG|draw/);
});
// ================================================================ 4. determinism: two independent instances

const PATTERNS = {
  none: (k) => (k === 0 ? ACTION : NONE),
  alternatingLeftRight: (k) => (k === 0 ? ACTION : k === 2 ? ACTION : Math.floor(k / 25) % 2 ? LEFT : RIGHT),
  actionPauseEdges: (k) => [ACTION, NONE, PAUSE, NONE, ACTION | PAUSE, NONE, LEFT, ACTION][k % 8],
  randomReproducible: ((cache) => (k) => { if (!(k in cache)) cache[k] = k === 0 ? ACTION : (lcg(k * 2654435761 >>> 0)() & 15); return cache[k]; })({}),
  randomNoPause: (k) => (k === 0 ? ACTION : (lcg(k + 17)() & 7)),
};

test('determinism matrix: 14 seeds x 5 input patterns, two fresh instances agree at every checkpoint and at the end', async () => {
  const TICKS = 5000;
  for (const seed of SEEDS) {
    for (const [name, pat] of Object.entries(PATTERNS)) {
      const a = await loadEngine(), b = await loadEngine();
      a.init(seed); b.init(seed);
      for (let k = 0; k < TICKS; k++) {
        const input = pat(k);
        a.tick(input); b.tick(input);
        if (k % 750 === 0) assert.equal(hash(a), hash(b), `seed ${seed} ${name} tick ${k}`);
      }
      assert.equal(hash(a), hash(b), `seed ${seed} ${name} end`);
      assert.equal(Buffer.compare(Buffer.from(a.memory.buffer), Buffer.from(b.memory.buffer)), 0, `seed ${seed} ${name}: full 64 KiB equal`);
    }
  }
});

test('determinism: a reused instance after init(seed) is bit-identical to a fresh instance (no state survives init)', async () => {
  const used = await loadEngine();
  used.init(99);
  for (let k = 0; k < 20000; k++) used.tick(PATTERNS.randomReproducible(k));
  for (const seed of [0, 5, 2]) {
    used.init(seed);
    const fresh = await loadEngine();
    fresh.init(seed);
    assert.equal(Buffer.compare(Buffer.from(used.memory.buffer), Buffer.from(fresh.memory.buffer)), 0, `seed ${seed}: just after init`);
    for (let k = 0; k < 8000; k++) { const i = PATTERNS.randomReproducible(k); used.tick(i); fresh.tick(i); }
    assert.equal(Buffer.compare(Buffer.from(used.memory.buffer), Buffer.from(fresh.memory.buffer)), 0, `seed ${seed}: after replay`);
  }
});

test('determinism: gameplay never depends on the tick counter, including across its 32-bit wrap', async () => {
  const mask = (e) => { const u = new Uint8Array(e.memory.buffer.slice(0, 1152)); u.fill(0, e.STATE_TICK.value, e.STATE_TICK.value + 4); return createHash('sha256').update(u).digest('hex'); };
  const a = await loadEngine(), b = await loadEngine();
  a.init(31); b.init(31);
  new DataView(b.memory.buffer).setUint32(b.STATE_TICK.value, 0xfffffff0, true);
  for (let k = 0; k < 9000; k++) {
    const i = PATTERNS.randomReproducible(k);
    a.tick(i); b.tick(i);
    if (k % 300 === 0) assert.equal(mask(a), mask(b), `tick ${k}`);
  }
  assert.equal(mask(a), mask(b));
  assert.equal(new DataView(b.memory.buffer).getUint32(b.STATE_TICK.value, true), (0xfffffff0 + 9000) >>> 0, 'counter wrapped without trapping');
});

test('determinism: two instances play the same long autoplay run (seeds 2 and 31, 50000 ticks, compared every 1000 ticks)', async () => {
  for (const seed of [2, 31]) {
    const a = await makeSim(seed, { checks: false }), b = await makeSim(seed, { checks: false });
    const pa = autoplayer(a), pb = autoplayer(b);
    for (let k = 0; k < 50000; k++) {
      const ia = pa(), ib = pb();
      assert.equal(ia, ib, `seed ${seed} tick ${k}: the scripted player saw different state`);
      a.tick(ia); b.tick(ib);
      if (k % 1000 === 0) assert.equal(hash(a.e), hash(b.e), `seed ${seed} tick ${k}`);
    }
    assert.equal(Buffer.compare(Buffer.from(a.e.memory.buffer), Buffer.from(b.e.memory.buffer)), 0);
  }
});

// ================================================================ 5. memory guards

test('guards: bytes outside every written region stay untouched through 30000 ticks of play (sentinels)', async () => {
  const sim = await makeSim(2, { checks: false });
  const u8 = () => new Uint8Array(sim.e.memory.buffer);
  const O = sim.O;
  const guard = [[322, 324], [O.LEVELS_OFFSET + O.LEVELS_SIZE, O.ANGLES_OFFSET], [O.ANGLES_OFFSET + O.ANGLES_SIZE, 65536]];
  const reserved = [[O.STATE_OFFSET + 44, O.STATE_OFFSET + 64], [O.PADDLE_OFFSET + 20, O.PADDLE_OFFSET + 32], [O.BALL_OFFSET + 28, O.BALL_OFFSET + 32]];
  for (const [a, b] of [...guard, ...reserved]) u8().fill(0xa5, a, b);      // sentinel pattern in every byte the engine must not write
  const data = () => createHash('sha256').update(u8().slice(O.LEVELS_OFFSET, O.LEVELS_OFFSET + O.LEVELS_SIZE)).digest('hex') +
                     createHash('sha256').update(u8().slice(O.ANGLES_OFFSET, O.ANGLES_OFFSET + O.ANGLES_SIZE)).digest('hex');
  const before = data();
  const play = autoplayer(sim);
  for (let k = 0; k < 30000; k++) sim.tick(play());
  for (const [a, b] of [...guard, ...reserved]) for (let i = a; i < b; i++) assert.equal(u8()[i], 0xa5, `byte ${i} in ${a}..${b} was written`);
  assert.equal(data(), before, 'LEVELS and ANGLES data unchanged');
  assert.equal(u8().length, 65536);
});
test('guards: init clears exactly 0..323 and leaves LEVELS, ANGLES, the second gap and the free area alone', async () => {
  const e = await loadEngine();
  const u8 = () => new Uint8Array(e.memory.buffer);
  e.init(1);
  const snapshot = u8().slice(0);
  u8().fill(0xcc, 0, 324);
  u8().fill(0xcc, 1004, 1024);
  u8().fill(0xcc, 1152, 65536);
  e.init(1);
  const now = u8();
  for (let i = 0; i < 324; i++) assert.equal(now[i], snapshot[i], `byte ${i} rebuilt by init`);
  for (let i = 324; i < 1004; i++) assert.equal(now[i], snapshot[i], `LEVELS byte ${i}`);
  for (let i = 1004; i < 1024; i++) assert.equal(now[i], 0xcc, `gap byte ${i} touched by init`);
  for (let i = 1024; i < 1152; i++) assert.equal(now[i], snapshot[i], `ANGLES byte ${i}`);
  for (let i = 1152; i < 65536; i += 97) assert.equal(now[i], 0xcc, `free byte ${i} touched by init`);
});

test('guards: LEVELS and ANGLES hold their intended data after init and after every kind of reset', async () => {
  const sim = await makeSim(5, { checks: false });
  const O = sim.O;
  const region = () => createHash('sha256').update(new Uint8Array(sim.e.memory.buffer, O.LEVELS_OFFSET, O.ANGLES_OFFSET + O.ANGLES_SIZE - O.LEVELS_OFFSET)).digest('hex');
  const h = region();
  for (let r = 0; r < 4; r++) {
    sim.init(r * 11);
    const play = autoplayer(sim);
    for (let k = 0; k < 5000; k++) sim.tick(play());
    assert.equal(region(), h, `round ${r}`);
  }
});

// ================================================================ 6. soak runs with per-tick invariants

const coverage = { ticks: 0, runs: 0, newGames: 0, gameOvers: 0, victories: 0, levelClears: 0, lifeLosses: 0, pauses: 0, bricks: 0, lost: 0,
  drops: [0, 0, 0], caught: [0, 0, 0], fallbacks: 0, maxLevel: 0, maxLives: 0, hits: 0, walls: 0 };
function absorb(sim) {
  const c = sim.cov;
  coverage.runs++;
  coverage.ticks += c.ticks; coverage.newGames += c.newGames; coverage.gameOvers += c.gameOvers; coverage.victories += c.victories;
  coverage.levelClears += c.levelClears; coverage.lifeLosses += c.lifeLosses; coverage.pauses += c.pauses; coverage.bricks += c.bricksDestroyed;
  coverage.lost += c.lostDrops; coverage.fallbacks += c.lifeFallbacks; coverage.hits += c.paddleHits; coverage.walls += c.wallHits;
  for (let i = 0; i < 3; i++) { coverage.drops[i] += c.drops[i]; coverage.caught[i] += c.caught[i]; }
  coverage.maxLevel = Math.max(coverage.maxLevel, c.maxLevel); coverage.maxLives = Math.max(coverage.maxLives, c.maxLives);
}

for (const seed of [2, 3, 5, 77]) {
  test(`soak: scripted autoplay, seed ${seed}, 60000 ticks, invariants checked every tick`, async () => {
    const sim = await makeSim(seed);
    const play = autoplayer(sim);
    for (let k = 0; k < 60000; k++) sim.tick(play());
    assert.equal(sim.freeHash(), 0, 'the free area stayed zero');
    absorb(sim);
  });
}

for (const seed of [0, 1, 9, 0xc0ffee]) {
  test(`soak: random inputs incl. ACTION and PAUSE edges, seed ${seed}, 30000 ticks, invariants checked every tick`, async () => {
    const sim = await makeSim(seed);
    const r = lcg(seed + 1);
    for (let k = 0; k < 30000; k++) sim.tick(k === 0 ? ACTION : r() & 15);
    assert.equal(sim.freeHash(), 0);
    absorb(sim);
  });
}

for (const seed of [4, 31]) {
  test(`soak: real play from level 1 to VICTORY and on into a new game, seed ${seed}, invariants checked every tick`, async () => {
    const sim = await makeSim(seed);
    const play = autoplayer(sim, { chaos: false, pauses: false });
    let k = 0;
    for (; k < 120000 && sim.v('STATE_SCREEN') !== sim.O.SCREEN_VICTORY; k++) sim.tick(play());
    assert.equal(sim.v('STATE_SCREEN'), sim.O.SCREEN_VICTORY, `seed ${seed} reaches VICTORY by tick ${k} (45711 for seed 4, 48939 for seed 31)`);
    assert.equal(sim.v('STATE_LEVEL'), 4);
    assert.equal(sim.cov.levelClears, 4, 'five levels means four LEVEL_CLEAR screens');
    for (let j = 0; j < 8000; j++) sim.tick(play());     // victory, back to the title, a fresh game on level 1
    assert.ok(sim.cov.newGames >= 2);
    assert.equal(sim.freeHash(), 0);
    absorb(sim);
  });
}
test('soak: the runs above exercised every system (coverage of the invariant checks)', () => {
  assert.ok(coverage.runs >= 10, `runs ${coverage.runs}`);
  assert.ok(coverage.victories >= 2, `victories ${coverage.victories}`);
  assert.ok(coverage.ticks >= 400000, `ticks ${coverage.ticks}`);
  assert.ok(coverage.bricks >= 100, `bricks destroyed ${coverage.bricks}`);
  assert.ok(coverage.hits >= 100 && coverage.walls >= 100, `paddle hits ${coverage.hits}, wall hits ${coverage.walls}`);
  assert.ok(coverage.drops.every((n) => n >= 1), `drops by type ${coverage.drops}`);
  assert.ok(coverage.caught.every((n) => n >= 1), `catches by type ${coverage.caught}`);
  assert.ok(coverage.levelClears >= 4, `level clears ${coverage.levelClears}`);
  assert.ok(coverage.maxLevel >= 3, `deepest level ${coverage.maxLevel + 1}`);
  assert.ok(coverage.lifeLosses >= 10, `life losses ${coverage.lifeLosses}`);
  assert.ok(coverage.gameOvers >= 2, `game overs ${coverage.gameOvers}`);
  assert.ok(coverage.newGames >= 3, `new games ${coverage.newGames}`);
  assert.ok(coverage.pauses >= 10, `pauses ${coverage.pauses}`);
  assert.ok(coverage.maxLives >= 4, `max lives ${coverage.maxLives}`);
  console.log('# soak coverage', JSON.stringify(coverage));
});

// ================================================================ 7. long periods on inactive and terminal screens

/** Inputs that must be inert on TITLE / PAUSED / GAME_OVER / VICTORY: no ACTION and no PAUSE edges. */
const idleInput = (k) => [NONE, LEFT, RIGHT, LEFT | RIGHT, LEFT, RIGHT, NONE][k % 7];

async function idleRun(sim, screenId, ticks = 25000) {
  sim.tick(NONE);                       // the first idle tick clears the previous tick's event flags
  const before = sim.snap;
  for (let k = 0; k < ticks; k++) sim.tick(idleInput(k));
  assert.equal(sim.v('STATE_SCREEN'), screenId);
  const keep = (s) => { const u = s.u8.slice(0); u.fill(0, sim.O.STATE_TICK, sim.O.STATE_TICK + 4); u.fill(0, sim.O.STATE_PREV_INPUT, sim.O.STATE_PREV_INPUT + 4); return createHash('sha256').update(u).digest('hex'); };
  assert.equal(keep(sim.snap), keep(before), 'nothing but the tick counter and previous-input byte changed');
  assert.equal(sim.freeHash(), 0);
}

test('inactive screens: 25000 ticks on TITLE change nothing but the tick counter', async () => {
  const sim = await makeSim(7);
  await idleRun(sim, sim.O.SCREEN_TITLE);
});

test('inactive screens: 25000 ticks while PAUSED mid-game change nothing but the tick counter', async () => {
  const sim = await makeSim(7);
  const play = autoplayer(sim, { chaos: false, pauses: false });
  for (let k = 0; k < 4000; k++) sim.tick(play());
  assert.equal(sim.v('STATE_SCREEN'), sim.O.SCREEN_PLAYING);
  sim.tick(PAUSE); sim.tick(NONE);
  assert.equal(sim.v('STATE_SCREEN'), sim.O.SCREEN_PAUSED);
  await idleRun(sim, sim.O.SCREEN_PAUSED);
  sim.tick(PAUSE); sim.tick(NONE);
  assert.equal(sim.v('STATE_SCREEN'), sim.O.SCREEN_PLAYING, 'and it resumes cleanly');
  for (let k = 0; k < 2000; k++) sim.tick(play());
});

test('inactive screens: 25000 ticks on GAME_OVER (reached by playing) change nothing but the tick counter; then a new game works', async () => {
  const sim = await makeSim(4);
  let k = 0;
  const wander = (n) => (n & 256 ? RIGHT : LEFT);
  sim.tick(ACTION); sim.tick(NONE);
  for (; k < 100000 && sim.v('STATE_SCREEN') !== sim.O.SCREEN_GAME_OVER; k++) sim.tick(sim.v('BALL_STATE') === sim.O.BALL_STUCK ? (k & 1 ? ACTION : NONE) : wander(k));
  assert.equal(sim.v('STATE_SCREEN'), sim.O.SCREEN_GAME_OVER, 'a paddle that never tracks the ball loses all three lives');
  assert.equal(sim.v('STATE_LIVES'), 0);
  await idleRun(sim, sim.O.SCREEN_GAME_OVER);
  sim.tick(ACTION); sim.tick(NONE); sim.tick(ACTION); sim.tick(NONE);
  assert.equal(sim.v('STATE_SCREEN'), sim.O.SCREEN_PLAYING);
  assert.equal(sim.v('STATE_LIVES'), 3);
  assert.equal(sim.v('STATE_LEVEL'), 0);
});

test('inactive screens: 25000 ticks on VICTORY change nothing but the tick counter; then a new game works', async () => {
  const sim = await makeSim(4, { checks: false });
  const O = sim.O;
  // Shortcut to the last level using test-only memory writes (the engine decides the clear and the victory itself).
  const dv = () => new DataView(sim.e.memory.buffer);
  sim.tick(ACTION); sim.tick(NONE);
  dv().setInt32(O.STATE_LEVEL, 4, true);
  const mem = new Uint8Array(sim.e.memory.buffer);
  const rec = O.LEVELS_OFFSET + 4 * 136;
  for (let i = 0; i < 130; i++) { const v = mem[rec + i]; mem[O.BRICKS_OFFSET + i] = v === 0x3f ? v : 0; }   // keep level 5's indestructible bricks, remove the rest
  mem[O.BRICKS_OFFSET + 4 * 13 + 1] = 0x11;                                                              // one normal brick left, row 5 column 2
  dv().setInt32(O.STATE_BRICKS_LEFT, 1, true);
  dv().setInt32(O.BALL_X, 60 * FP, true); dv().setInt32(O.BALL_Y, 80 * FP, true);
  dv().setInt32(O.BALL_VX, 0, true); dv().setInt32(O.BALL_VY, -327680, true);      // level 5 canonical speed
  dv().setInt32(O.BALL_STATE, O.BALL_FLYING, true);
  for (let k = 0; k < 40 && sim.get(sim.take(), O.STATE_SCREEN) !== O.SCREEN_VICTORY; k++) sim.tick(NONE);
  assert.equal(sim.get(sim.take(), O.STATE_SCREEN), O.SCREEN_VICTORY);
  sim.snap = sim.take();
  sim.checks = true;
  sim.base = sim.snap.u8.slice(0);
  await idleRun(sim, O.SCREEN_VICTORY);
  sim.tick(ACTION); sim.tick(NONE);
  assert.equal(sim.v('STATE_SCREEN'), O.SCREEN_TITLE);
  sim.tick(ACTION); sim.tick(NONE);
  assert.equal(sim.v('STATE_SCREEN'), O.SCREEN_PLAYING);
  assert.equal(sim.v('STATE_LEVEL'), 0);
  assert.equal(sim.v('STATE_BRICKS_LEFT'), DESTRUCTIBLE[0]);
});

// ================================================================ 8. fixed 60 Hz model and API surface

test('model: tick(input) is the only way time advances; exactly one tick per call, nothing happens between calls', async () => {
  const e = await loadEngine();
  e.init(3);
  const before = hash(e, 65536);
  for (let i = 0; i < 1000; i++) assert.equal(typeof e.rng_next, 'function');   // calling nothing but reading
  assert.equal(hash(e, 65536), before, 'memory is inert between calls');
  e.tick(ACTION);
  assert.equal(new DataView(e.memory.buffer).getUint32(e.STATE_TICK.value, true), 1);
  e.tick(0xffffff00 | ACTION);                                                 // high input bits are ignored
  assert.equal(new DataView(e.memory.buffer).getUint32(e.STATE_TICK.value, true), 2);
});

test('model: only the low four input bits are read (determinism does not depend on junk in the high bits)', async () => {
  const a = await loadEngine(), b = await loadEngine();
  a.init(5); b.init(5);
  for (let k = 0; k < 20000; k++) {
    const i = PATTERNS.randomReproducible(k);
    a.tick(i); b.tick(i | (lcg(k)() << 4));
  }
  assert.equal(Buffer.compare(Buffer.from(a.memory.buffer), Buffer.from(b.memory.buffer)), 0);
});
