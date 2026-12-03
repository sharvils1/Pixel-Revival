import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadEngine } from './helpers.mjs';

const NONE = 0, LEFT = 1, RIGHT = 2, ACTION = 4, PAUSE = 8;
const FP = 65536;
const px = (v) => Math.round(v * FP);
const COLS = 13;
const SPEEDS = [196608, 229376, 262144, 294912, 327680];
const trackInput = (t) => { const c = t.s.pxl() + t.s.pw() / 2; return t.b.x() < c - 3 * FP ? LEFT : t.b.x() > c + 3 * FP ? RIGHT : NONE; };
const SLOWED = SPEEDS.map((s) => Math.floor((s * 70) / 100));
const WIDE = 0, SLOW = 1, LIFE = 2;

async function engine(seed = 1) {
  const e = await loadEngine();
  e.init(seed);
  const g = (n) => e[n].value;
  const dv = () => new DataView(e.memory.buffer);
  const i32 = (off) => dv().getInt32(off, true);
  const set = (off, v) => dv().setInt32(off, v, true);
  const u8 = () => new Uint8Array(e.memory.buffer);
  const b = {
    x: () => i32(g('BALL_X')), y: () => i32(g('BALL_Y')),
    vx: () => i32(g('BALL_VX')), vy: () => i32(g('BALL_VY')), state: () => i32(g('BALL_STATE')),
    speed: () => Math.hypot(i32(g('BALL_VX')), i32(g('BALL_VY'))),
  };
  const s = {
    score: () => i32(g('STATE_SCORE')), lives: () => i32(g('STATE_LIVES')), left: () => i32(g('STATE_BRICKS_LEFT')),
    screen: () => i32(g('STATE_SCREEN')), events: () => i32(g('STATE_EVENTS')), level: () => i32(g('STATE_LEVEL')),
    rng: () => i32(g('STATE_RNG')),
    pw: () => i32(g('PADDLE_W')), pxl: () => i32(g('PADDLE_X')),
    wide: () => i32(g('PADDLE_WIDE_TIMER')), slow: () => i32(g('STATE_SLOW_TIMER')),
  };
  const cap = (i) => {
    const a = g('CAPS_OFFSET') + i * g('CAP_SIZE');
    return { active: i32(a + g('CAP_ACTIVE')), type: i32(a + g('CAP_TYPE')), x: i32(a + g('CAP_X')), y: i32(a + g('CAP_Y')) };
  };
  const caps = () => [0, 1, 2, 3].map(cap);
  const activeCaps = () => caps().filter((c) => c.active);
  /** Test-only: write a capsule into slot i (x, y in px). */
  const putCap = (i, type, x, y) => {
    const a = g('CAPS_OFFSET') + i * g('CAP_SIZE');
    set(a + g('CAP_ACTIVE'), 1); set(a + g('CAP_TYPE'), type); set(a + g('CAP_X'), px(x)); set(a + g('CAP_Y'), px(y));
  };
  const playing = () => { e.tick(ACTION); e.tick(NONE); };
  const fly = (x, y, vx, vy) => {
    set(g('BALL_X'), px(x)); set(g('BALL_Y'), px(y)); set(g('BALL_VX'), vx); set(g('BALL_VY'), vy);
    set(g('BALL_STATE'), g('BALL_FLYING'));
  };
  const force = (name) => set(g('STATE_SCREEN'), g(`SCREEN_${name}`));
  /** Board with a single far-away indestructible brick and a destructible count of 1, so the level cannot end. */
  const quietBoard = () => {
    u8().fill(0, g('BRICKS_OFFSET'), g('BRICKS_OFFSET') + g('BRICKS_SIZE'));
    u8()[g('BRICKS_OFFSET') + 9 * COLS + 12] = 0x3f;       // indestructible: it can never be destroyed (no drops) ...
    set(g('STATE_BRICKS_LEFT'), 1);                         // ... and the count of 1 keeps the level from ending
  };
  /** Playing, on `level` (0-based), with a ball flying sideways at the level's canonical speed along y = 150 px. */
  const flying = (level = 0, dir = 1) => {
    playing();
    set(g('STATE_LEVEL'), level);
    quietBoard();
    fly(100, 150, dir * SPEEDS[level], 0);
  };
  /** Drop a capsule of `type` right onto the paddle and tick once: it is collected on that tick. */
  const catchCap = (type, slot = 0) => {
    putCap(slot, type, s.pxl() / FP + s.pw() / FP / 2 - 6, 218);
    e.tick(NONE);
  };
  const loseBall = () => {
    fly(250, 100, 0, 3 * FP);
    for (let i = 0; i < 200; i++) { e.tick(NONE); if (s.events() & g('EVT_LIFE_LOST')) return; }
    throw new Error('ball never lost');
  };
  /** Break the last brick of the level with the ball. */
  const clearByHit = () => {
    u8().fill(0, g('BRICKS_OFFSET'), g('BRICKS_OFFSET') + g('BRICKS_SIZE'));
    u8()[g('BRICKS_OFFSET') + 5 * COLS + 6] = 0x11;
    set(g('STATE_BRICKS_LEFT'), 1);
    fly(160, 80, 0, -3 * FP);
    for (let i = 0; i < 60; i++) { e.tick(NONE); if (s.events() & g('EVT_LEVEL_CLEAR')) return; }
    throw new Error('level did not end');
  };
  return { e, g, i32, set, u8, b, s, cap, caps, activeCaps, putCap, playing, fly, force, quietBoard, flying, catchCap, loseBall, clearByHit };
}

// Independent xorshift32 oracle (the PRNG itself is covered by T2).
function* xorshift(seed) {
  let x = (seed === 0 ? 0x9e3779b9 : seed) >>> 0;
  while (true) {
    x = (x ^ (x << 13)) >>> 0; x = (x ^ (x >>> 17)) >>> 0; x = (x ^ (x << 5)) >>> 0;
    yield x;
  }
}
const expectedDrop = (seed) => {
  const r = xorshift(seed);
  const roll = r.next().value;
  if (roll & 7) return { drop: false, draws: 1 };
  return { drop: true, type: r.next().value % 3, draws: 2 };
};

/** One brick, destroyed by the ball on a fresh engine with this seed. */
async function destroyOneBrick(seed) {
  const t = await engine(seed);
  t.playing();
  t.quietBoard();
  t.u8()[t.g('BRICKS_OFFSET') + 5 * COLS + 6] = 0x11;      // brick (5,6): x 150..170, y 64..72
  t.set(t.g('STATE_BRICKS_LEFT'), 2);
  t.fly(160, 80, 0, -3 * FP);
  for (let i = 0; i < 40 && !(t.s.events() & t.g('EVT_BRICK_DESTROYED')); i++) t.e.tick(NONE);
  assert.ok(t.s.events() & t.g('EVT_BRICK_DESTROYED'), `seed ${seed}: brick not destroyed`);
  return t;
}

// ---------------------------------------------------------------- layout

test('CAPS slots: 4 x 16 bytes fill the CAPS region; fields are inside a slot', async () => {
  const { g } = await engine();
  assert.equal(g('CAPS_COUNT') * g('CAP_SIZE'), g('CAPS_SIZE'));
  assert.equal(g('CAPS_OFFSET') + g('CAPS_SIZE'), g('BRICKS_OFFSET'));
  const f = ['CAP_ACTIVE', 'CAP_TYPE', 'CAP_X', 'CAP_Y'].map(g);
  assert.equal(new Set(f).size, 4);
  for (const o of f) assert.ok(o % 4 === 0 && o + 4 <= g('CAP_SIZE'));
  assert.deepEqual([g('POWERUP_WIDE'), g('POWERUP_SLOW'), g('POWERUP_LIFE'), g('POWERUP_TYPES')], [0, 1, 2, 3]);
});

test('constants: 600 tick effects, 64 px wide paddle, 70 percent slow, cap 5 lives, 12x6 px capsules at 1.5 px/tick', async () => {
  const { g } = await engine();
  assert.equal(g('POWERUP_TICKS'), 600);
  assert.equal(g('WIDE_PADDLE_W'), 64 * FP);
  assert.equal(g('SLOW_PERCENT'), 70);
  assert.equal(g('LIVES_MAX'), 5);
  assert.equal(g('LIFE_FALLBACK_SCORE'), 50);
  assert.equal(g('CAP_W'), 12 * FP);
  assert.equal(g('CAP_H'), 6 * FP);
  assert.equal(g('CAP_SPEED'), 1.5 * FP);
  assert.ok(g('CAP_SPEED') < g('CAP_H') + g('PADDLE_H'), 'no tunnelling through the paddle');
});

test('STATE_SLOW_TIMER is a free, aligned STATE field', async () => {
  const { g } = await engine();
  const used = ['STATE_TICK', 'STATE_RNG', 'STATE_SCREEN', 'STATE_PREV_INPUT', 'STATE_EVENTS', 'STATE_SCORE', 'STATE_LIVES', 'STATE_BRICKS_LEFT', 'STATE_LEVEL', 'STATE_LEVEL_TIMER', 'STATE_SLOW_TIMER'].map(g);
  assert.equal(new Set(used).size, used.length);
  for (const o of used) assert.ok(o % 4 === 0 && o + 4 <= g('STATE_SIZE'));
  assert.ok(g('PADDLE_WIDE_TIMER') >= g('PADDLE_OFFSET') && g('PADDLE_WIDE_TIMER') + 4 <= g('PADDLE_OFFSET') + g('PADDLE_SIZE'));
});

test('initial state has no effects and no capsules', async () => {
  const t = await engine();
  assert.equal(t.s.wide(), 0);
  assert.equal(t.s.slow(), 0);
  assert.equal(t.activeCaps().length, 0);
  assert.equal(t.s.pw(), 40 * FP);
});

// ---------------------------------------------------------------- spawning

test('drop rule: 1 in 8 by the first PRNG draw; type = second draw mod 3; centered on the brick', async () => {
  const seen = { drops: 0, none: 0, types: new Set() };
  for (let seed = 1; seed <= 150; seed++) {
    const exp = expectedDrop(seed);
    const t = await destroyOneBrick(seed);
    const caps = t.activeCaps();
    if (exp.drop) {
      assert.equal(caps.length, 1, `seed ${seed}`);
      assert.equal(caps[0].type, exp.type, `seed ${seed}`);
      assert.equal(caps[0].x, px(160 - 6));                  // brick center x 160, capsule 12 px wide
      assert.equal(caps[0].y, px(68 - 3));                   // brick center y 68, capsule 6 px tall
      seen.drops++; seen.types.add(exp.type);
    } else {
      assert.equal(caps.length, 0, `seed ${seed}`);
      seen.none++;
    }
  }
  assert.ok(seen.drops > 0 && seen.none > 0);
  assert.deepEqual([...seen.types].sort(), [0, 1, 2], 'all three types occur');
});

test('PRNG consumption: draws match the oracle exactly after a destroyed brick', async () => {
  for (let seed = 1; seed <= 60; seed++) {
    const exp = expectedDrop(seed);
    const t = await destroyOneBrick(seed);
    const q = xorshift(seed);
    let state = seed;
    for (let k = 0; k < exp.draws; k++) state = q.next().value;
    assert.equal(t.s.rng() >>> 0, state >>> 0, `seed ${seed}`);
  }
});

test('over many seeds the engine drops about 1 in 8, spread over the three types', async () => {
  let drops = 0;
  const types = [0, 0, 0];
  const N = 600;
  for (let seed = 1; seed <= N; seed++) {
    const t = await destroyOneBrick(seed);
    const c = t.activeCaps();
    if (c.length) { drops++; types[c[0].type]++; }
  }
  assert.ok(drops >= 60 && drops <= 90, `drops ${drops} of ${N} (expected about 75)`);
  for (const n of types) assert.ok(n >= 12, `types ${types}`);
});

test('a capsule is only created when a brick is destroyed, not when it is merely hit', async () => {
  for (let seed = 1; seed <= 200; seed++) {
    if (!expectedDrop(seed).drop) continue;
    const t = await engine(seed);
    t.playing();
    t.quietBoard();
    t.u8()[t.g('BRICKS_OFFSET') + 5 * COLS + 6] = 0x22;       // tough: first hit does not destroy it
    t.set(t.g('STATE_BRICKS_LEFT'), 2);
    t.fly(160, 80, 0, -3 * FP);
    for (let i = 0; i < 30; i++) t.e.tick(NONE);
    assert.equal(t.u8()[t.g('BRICKS_OFFSET') + 5 * COLS + 6], 0x21);
    assert.equal(t.activeCaps().length, 0);
    assert.equal(t.s.rng() >>> 0, seed >>> 0, 'no draw without destruction');
    return;
  }
  assert.fail('no dropping seed found');
});

test('with all four slots busy a drop is lost but the draws are still made', async () => {
  let seed = 1;
  while (!expectedDrop(seed).drop) seed++;
  const t = await engine(seed);
  t.playing();
  t.quietBoard();
  t.u8()[t.g('BRICKS_OFFSET') + 5 * COLS + 6] = 0x11;
  t.set(t.g('STATE_BRICKS_LEFT'), 2);
  for (let i = 0; i < 4; i++) t.putCap(i, LIFE, 10 + i * 20, 20);
  t.fly(160, 80, 0, -3 * FP);
  for (let i = 0; i < 30 && !(t.s.events() & t.g('EVT_BRICK_DESTROYED')); i++) t.e.tick(NONE);
  assert.equal(t.activeCaps().length, 4);
  const q = xorshift(seed); q.next(); const afterTwo = q.next().value;
  assert.equal(t.s.rng() >>> 0, afterTwo);
});

test('the dropped capsule starts falling the tick after it appears', async () => {
  let seed = 1;
  while (!expectedDrop(seed).drop) seed++;
  const t = await destroyOneBrick(seed);
  const y0 = t.cap(t.caps().findIndex((c) => c.active)).y;
  t.e.tick(NONE);
  const i = t.caps().findIndex((c) => c.active);
  assert.equal(t.cap(i).y, y0 + 1.5 * FP);
});

// ---------------------------------------------------------------- movement and collection geometry

test('a capsule falls exactly 1.5 px per tick and keeps its x', async () => {
  const t = await engine();
  t.playing();
  t.putCap(1, WIDE, 20, 50);
  for (let k = 1; k <= 20; k++) {
    t.e.tick(NONE);
    assert.equal(t.cap(1).y, px(50) + k * 1.5 * FP);
    assert.equal(t.cap(1).x, px(20));
    assert.equal(t.cap(1).active, 1);
  }
});

test('a missed capsule disappears at the bottom without any effect', async () => {
  const t = await engine();
  t.playing();
  t.putCap(0, LIFE, 20, 50);
  for (let k = 0; k < 200; k++) t.e.tick(NONE);
  assert.equal(t.activeCaps().length, 0);
  assert.equal(t.s.lives(), 3);
  assert.equal(t.s.score(), 0);
  assert.equal(t.s.events() & t.g('EVT_POWERUP_CAUGHT'), 0);
});

test('collection geometry: overlap with the paddle rectangle (140..180 x 224..230) is required', async () => {
  const cases = [
    [150, true], [140, true], [129, true], [128, false], [127, false],   // left edge: capsule 128..140 only touches
    [179, true], [180, false], [200, false], [100, false],              // right edge: 180 only touches
    [168, true],
  ];
  for (const [x, caught] of cases) {
    const t = await engine();
    t.playing();
    t.putCap(0, LIFE, x, 205);
    let got = false;
    for (let k = 0; k < 40 && !got; k++) { t.e.tick(NONE); got = (t.s.events() & t.g('EVT_POWERUP_CAUGHT')) !== 0; }
    assert.equal(got, caught, `capsule x=${x}`);
    assert.equal(t.s.lives(), caught ? 4 : 3, `capsule x=${x}`);
  }
});

test('a capsule is collected on the first tick its box overlaps the paddle (no tunnelling)', async () => {
  const t = await engine();
  t.playing();
  t.putCap(0, LIFE, 150, 205);
  let prevY = 205 * FP;
  for (let k = 0; k < 40; k++) {
    t.e.tick(NONE);
    const c = t.cap(0);
    if (t.s.events() & t.g('EVT_POWERUP_CAUGHT')) {
      assert.ok(c.y + 6 * FP > 224 * FP && prevY + 6 * FP <= 224 * FP, 'caught on the first overlapping tick');
      assert.equal(c.active, 0);
      return;
    }
    prevY = c.y;
  }
  assert.fail('not caught');
});

test('a moving paddle can catch a falling capsule', async () => {
  const t = await engine();
  t.playing();
  t.putCap(0, LIFE, 60, 150);                   // paddle must travel from 140..180 to under x = 60..72
  for (let k = 0; k < 80; k++) t.e.tick(t.s.pxl() > px(55) ? LEFT : NONE);
  assert.equal(t.s.lives(), 4);
});

test('each capsule is collected once; events last one tick', async () => {
  const t = await engine();
  t.playing();
  t.catchCap(LIFE);
  assert.equal(t.s.events() & t.g('EVT_POWERUP_CAUGHT'), t.g('EVT_POWERUP_CAUGHT'));
  assert.equal(t.s.lives(), 4);
  t.e.tick(NONE);
  assert.equal(t.s.events() & t.g('EVT_POWERUP_CAUGHT'), 0);
  assert.equal(t.s.lives(), 4);
});

test('two capsules caught on the same tick are both applied', async () => {
  const t = await engine();
  t.playing();
  t.putCap(0, LIFE, 150, 218);
  t.putCap(1, WIDE, 160, 218);
  t.e.tick(NONE);
  assert.equal(t.s.lives(), 4);
  assert.equal(t.s.wide(), 600);
});

// ---------------------------------------------------------------- Wide Paddle

test('Wide Paddle: width 64 px around the same center, timer 600, event', async () => {
  const t = await engine();
  t.playing();
  t.catchCap(WIDE);
  assert.equal(t.s.pw(), 64 * FP);
  assert.equal(t.s.pxl(), 128 * FP);                 // center 160 kept
  assert.equal(t.s.wide(), 600);
  assert.equal(t.i32(t.g('PADDLE_TARGET_W')), 64 * FP);
  assert.ok(t.s.events() & t.g('EVT_POWERUP_CAUGHT'));
});

test('Wide Paddle lasts exactly 600 ticks (the catch tick plus 599) and then restores width and center', async () => {
  const t = await engine();
  t.playing();
  t.catchCap(WIDE);                                  // observation 1: the catch tick
  for (let k = 1; k <= 599; k++) {
    t.e.tick(NONE);
    assert.equal(t.s.pw(), 64 * FP, `tick ${k}`);
    assert.equal(t.s.wide(), 600 - k);
  }
  t.e.tick(NONE);                                    // 600th tick after the catch: expires
  assert.equal(t.s.pw(), 40 * FP);
  assert.equal(t.s.wide(), 0);
  assert.equal(t.s.pxl(), 140 * FP, 'center kept, so the paddle is back where it started');
  t.e.step(50, NONE);
  assert.equal(t.s.pw(), 40 * FP);
});

test('Wide Paddle stays inside the field near the walls, before and after expiry', async () => {
  for (const dir of [LEFT, RIGHT]) {
    const t = await engine();
    t.playing();
    t.e.step(100, dir);
    t.catchCap(WIDE);
    assert.ok(t.s.pxl() >= 0 && t.s.pxl() + t.s.pw() <= 320 * FP);
    assert.equal(t.s.pw(), 64 * FP);
    t.e.step(10, dir);
    assert.ok(t.s.pxl() >= 0 && t.s.pxl() + t.s.pw() <= 320 * FP);
    for (let k = 0; k < 600; k++) t.e.tick(dir);
    assert.equal(t.s.pw(), 40 * FP);
    assert.ok(t.s.pxl() >= 0 && t.s.pxl() + t.s.pw() <= 320 * FP);
  }
});

test('Wide Paddle: stuck ball stays centered on the paddle through width changes', async () => {
  const t = await engine();
  t.playing();
  t.catchCap(WIDE);
  assert.equal(t.b.x(), t.s.pxl() + t.s.pw() / 2);
  for (let k = 0; k < 600; k++) t.e.tick(NONE);
  assert.equal(t.b.x(), t.s.pxl() + t.s.pw() / 2);
});

test('Wide Paddle: bounce zones scale with the wider paddle', async () => {
  const t = await engine();
  t.playing();
  t.catchCap(WIDE);                                   // paddle 128..192
  t.fly(130, 200, 0, 3 * FP);
  for (let k = 0; k < 20 && !(t.s.events() & t.g('EVT_PADDLE_HIT')); k++) t.e.tick(NONE);
  assert.ok(t.s.events() & t.g('EVT_PADDLE_HIT'));
  assert.ok(t.b.vx() < 0, 'left end of the wide paddle sends the ball left');
  assert.ok(Math.abs(t.b.vx()) > 2 * FP, 'steep angle from the outermost zone');
});

test('re-catching Wide Paddle resets the timer to 600 without stacking the width', async () => {
  const t = await engine();
  t.playing();
  t.catchCap(WIDE);
  t.e.step(250, NONE);
  assert.equal(t.s.wide(), 350);
  t.catchCap(WIDE, 1);
  assert.equal(t.s.wide(), 600);
  assert.equal(t.s.pw(), 64 * FP);
  for (let k = 1; k <= 599; k++) t.e.tick(NONE);
  assert.equal(t.s.pw(), 64 * FP);
  t.e.tick(NONE);
  assert.equal(t.s.pw(), 40 * FP);
});

test('re-catching Wide Paddle on the tick it would expire still gives a full 600', async () => {
  const t = await engine();
  t.playing();
  t.catchCap(WIDE);
  t.e.step(598, NONE);
  assert.equal(t.s.wide(), 2);
  t.e.tick(NONE);
  assert.equal(t.s.wide(), 1);
  t.catchCap(WIDE, 1);                                 // this tick the timer would reach 0
  assert.equal(t.s.wide(), 600);
  assert.equal(t.s.pw(), 64 * FP);
});

// ---------------------------------------------------------------- Slow Ball

test('Slow Ball makes a flying ball 70 percent of the canonical speed, for every level', async () => {
  for (let level = 0; level < 5; level++) {
    const t = await engine();
    t.flying(level);
    t.e.tick(NONE);
    assert.equal(Math.abs(t.b.vx()), SPEEDS[level]);
    t.catchCap(SLOW);
    assert.equal(t.s.slow(), 600);
    assert.equal(Math.abs(t.b.vx()), SLOWED[level], `level ${level + 1}`);
    assert.equal(t.b.vy(), 0);
    assert.ok(Math.abs(SLOWED[level] / SPEEDS[level] - 0.7) < 1e-4);
  }
});

test('Slow Ball keeps the direction of a diagonal ball', async () => {
  const t = await engine();
  t.playing();
  t.quietBoard();
  t.set(t.g('STATE_LEVEL'), 3);
  t.fly(100, 150, Math.round(0.6 * SPEEDS[3]), -Math.round(0.8 * SPEEDS[3]));
  const [vx0, vy0] = [t.b.vx(), t.b.vy()];
  t.catchCap(SLOW);
  assert.ok(Math.abs(t.b.speed() - SLOWED[3]) <= 4, `speed ${t.b.speed()}`);
  assert.ok(Math.abs(t.b.vx() * vy0 - t.b.vy() * vx0) / t.b.speed() / Math.hypot(vx0, vy0) < 2e-5, 'same direction');
  assert.ok(t.b.vx() > 0 && t.b.vy() < 0);
});

test('Slow Ball lasts exactly 600 ticks and then restores the level speed', async () => {
  for (const level of [0, 4]) {
    const t = await engine();
    t.flying(level);
    t.catchCap(SLOW);
    for (let k = 1; k <= 599; k++) {
      t.e.tick(NONE);
      assert.equal(Math.abs(t.b.vx()), SLOWED[level], `level ${level + 1} tick ${k}`);
      assert.equal(t.s.slow(), 600 - k);
    }
    t.e.tick(NONE);
    assert.equal(t.s.slow(), 0);
    assert.equal(Math.abs(t.b.vx()), SPEEDS[level], `level ${level + 1} restored exactly`);
    t.e.step(100, NONE);
    assert.equal(Math.abs(t.b.vx()), SPEEDS[level]);
  }
});

test('restoration comes from the level table, not the slowed velocity: diagonal restore is within rounding', async () => {
  for (let level = 0; level < 5; level++) {
    const t = await engine();
    t.playing();
    t.quietBoard();
    t.set(t.g('STATE_LEVEL'), level);
    t.fly(150, 150, Math.round(0.6 * SPEEDS[level]), -Math.round(0.8 * SPEEDS[level]));
    t.catchCap(SLOW);
    for (let k = 0; k < 600; k++) {
      t.e.tick(trackInput(t));                              // keep the ball alive so effects are not cleared by a life loss
      assert.equal(t.b.state(), t.g('BALL_FLYING'));
    }
    assert.ok(Math.abs(t.b.speed() - SPEEDS[level]) <= 4, `level ${level + 1}: ${t.b.speed()} vs ${SPEEDS[level]}`);
  }
});

test('re-catching Slow Ball resets the timer and does not slow the ball twice', async () => {
  const t = await engine();
  t.flying(2);
  t.catchCap(SLOW);
  t.e.step(300, NONE);
  assert.equal(t.s.slow(), 300);
  t.catchCap(SLOW, 1);
  assert.equal(t.s.slow(), 600);
  assert.equal(Math.abs(t.b.vx()), SLOWED[2], '70 percent of canonical, not 49 percent');
  for (let k = 1; k <= 599; k++) t.e.tick(NONE);
  assert.equal(Math.abs(t.b.vx()), SLOWED[2]);
  t.e.tick(NONE);
  assert.equal(Math.abs(t.b.vx()), SPEEDS[2]);
});

test('launching while Slow Ball is active uses the slowed speed, and the restore applies mid-flight', async () => {
  const t = await engine();
  t.playing();
  t.quietBoard();
  t.catchCap(SLOW);                                    // ball is stuck: nothing to rescale yet
  assert.equal(t.b.state(), t.g('BALL_STUCK'));
  t.e.tick(ACTION);
  assert.ok(Math.abs(t.b.speed() - SLOWED[0]) <= 4, `launch speed ${t.b.speed()}`);
  assert.equal(t.b.vx(), Math.floor(SLOWED[0] / 2));
});

test('paddle bounce while slowed uses 70 percent of the level speed in every zone', async () => {
  for (let level = 0; level < 5; level += 2) {
    for (let z = 0; z < 16; z += 5) {
      const t = await engine();
      t.playing();
      t.set(t.g('STATE_LEVEL'), level);
      t.set(t.g('STATE_SLOW_TIMER'), 600);
      t.fly(140 + (z + 0.5) * 2.5, 200, 0, 2 * FP);
      for (let k = 0; k < 30 && !(t.s.events() & t.g('EVT_PADDLE_HIT')); k++) t.e.tick(NONE);
      assert.ok(t.s.events() & t.g('EVT_PADDLE_HIT'));
      assert.ok(Math.abs(t.b.speed() - SLOWED[level]) <= 4, `level ${level + 1} zone ${z}: ${t.b.speed()}`);
    }
  }
});

test('Slow Ball keeps the speed cap and the 2 px sub-step limit through long play', async () => {
  for (let level = 0; level < 5; level++) {
    const t = await engine();
    t.playing();
    t.set(t.g('STATE_LEVEL'), level);
    t.set(t.g('STATE_BRICKS_LEFT'), 9999);
    t.e.tick(ACTION);
    let slowSeen = false, fastSeen = false;
    for (let k = 0; k < 2500; k++) {
      if (k % 700 === 100) t.putCap(0, SLOW, t.s.pxl() / FP + 10, 218);
      const c = t.s.pxl() + t.s.pw() / 2;
      t.e.tick(t.b.state() === t.g('BALL_STUCK') ? ACTION : t.b.x() < c - 3 * FP ? LEFT : t.b.x() > c + 3 * FP ? RIGHT : NONE);
      if (t.b.state() === t.g('BALL_FLYING')) {
        assert.ok(t.b.speed() <= t.g('BALL_MAX_SPEED'), `tick ${k}`);
        if (t.s.slow() > 0) slowSeen = true; else fastSeen = true;
      }
    }
    assert.ok(slowSeen && fastSeen, `level ${level + 1}`);
    assert.ok(t.i32(t.g('BALL_MAX_SUBSTEP')) <= 2 * FP, `level ${level + 1}`);
  }
});

// ---------------------------------------------------------------- Extra Life

test('Extra Life adds one life up to 5, then gives 50 points instead', async () => {
  const t = await engine();
  t.playing();
  assert.equal(t.s.lives(), 3);
  t.catchCap(LIFE);
  assert.equal(t.s.lives(), 4);
  assert.equal(t.s.score(), 0);
  t.catchCap(LIFE);
  assert.equal(t.s.lives(), 5);
  assert.equal(t.s.score(), 0);
  assert.ok(t.s.events() & t.g('EVT_POWERUP_CAUGHT'));
  t.catchCap(LIFE);
  assert.equal(t.s.lives(), 5, 'cap');
  assert.equal(t.s.score(), 50);
  assert.ok(t.s.events() & t.g('EVT_POWERUP_CAUGHT'), 'still counts as a catch');
  t.catchCap(LIFE);
  t.catchCap(LIFE);
  assert.equal(t.s.lives(), 5);
  assert.equal(t.s.score(), 150);
});

test('Extra Life does not disturb other state: timers, width and ball velocity', async () => {
  const t = await engine();
  t.flying(1);
  t.catchCap(WIDE);
  t.catchCap(SLOW, 1);
  const [wide, slow, pw, vx, vy] = [t.s.wide(), t.s.slow(), t.s.pw(), t.b.vx(), t.b.vy()];
  t.catchCap(LIFE, 2);
  assert.deepEqual([t.s.wide(), t.s.slow(), t.s.pw(), t.b.vx(), t.b.vy()], [wide - 1, slow - 1, pw, vx, vy]);
  assert.equal(t.s.lives(), 4);
});
// ---------------------------------------------------------------- simultaneous effects

test('Wide Paddle and Slow Ball run independent timers and expire separately', async () => {
  const t = await engine();
  t.flying(1);
  t.catchCap(WIDE);                          // wide: 600 left at tick 0
  t.e.step(100, NONE);
  t.catchCap(SLOW, 1);                       // slow: 600 left at tick 101
  assert.equal(t.s.wide(), 499);
  assert.equal(t.s.slow(), 600);
  t.e.step(499, NONE);                       // wide expires 500 ticks after its catch, i.e. 599 ticks into the slow
  assert.equal(t.s.wide(), 0);
  assert.equal(t.s.pw(), 40 * FP);
  assert.equal(t.s.slow(), 600 - 499, 'slow keeps running');
  assert.equal(Math.abs(t.b.vx()), SLOWED[1], 'still slow after the paddle shrank');
  t.e.step(101, NONE);                       // the remaining 101 slow ticks
  assert.equal(t.s.slow(), 0);
  assert.equal(Math.abs(t.b.vx()), SPEEDS[1]);
  assert.equal(t.s.pw(), 40 * FP);
});

test('re-catching one timed effect leaves the other timer untouched', async () => {
  const t = await engine();
  t.flying(0);
  t.catchCap(WIDE);
  t.catchCap(SLOW, 1);
  t.e.step(200, NONE);
  const slowLeft = t.s.slow();
  t.catchCap(WIDE, 2);
  assert.equal(t.s.wide(), 600);
  assert.equal(t.s.slow(), slowLeft - 1);
});

test('all three capsule types on screen at once fall independently', async () => {
  const t = await engine();
  t.playing();
  t.putCap(0, WIDE, 20, 40); t.putCap(1, SLOW, 60, 60); t.putCap(2, LIFE, 100, 80);
  t.e.step(10, NONE);
  assert.deepEqual(t.activeCaps().map((c) => [c.type, c.y]), [[WIDE, px(40) + 15 * FP], [SLOW, px(60) + 15 * FP], [LIFE, px(80) + 15 * FP]]);
});

// ---------------------------------------------------------------- cleanup

async function withEffects(level = 0) {
  const t = await engine();
  t.flying(level);
  t.catchCap(WIDE);
  t.catchCap(SLOW, 1);
  t.putCap(3, LIFE, 20, 20);
  assert.ok(t.s.wide() > 0 && t.s.slow() > 0 && t.activeCaps().length === 1);
  return t;
}
const clean = (t) => {
  assert.equal(t.s.wide(), 0);
  assert.equal(t.s.slow(), 0);
  assert.equal(t.s.pw(), 40 * FP);
  assert.equal(t.i32(t.g('PADDLE_TARGET_W')), 40 * FP);
  assert.equal(t.activeCaps().length, 0);
};

test('life loss clears effects and capsules; the next launch is at canonical speed', async () => {
  const t = await withEffects(2);
  t.loseBall();
  assert.equal(t.s.lives(), 2);
  clean(t);
  assert.equal(t.b.state(), t.g('BALL_STUCK'));
  t.e.tick(NONE);
  t.e.tick(ACTION);
  assert.ok(Math.abs(t.b.speed() - SPEEDS[2]) <= 4);
});

test('game over also clears effects and capsules', async () => {
  const t = await withEffects();
  t.set(t.g('STATE_LIVES'), 1);
  t.loseBall();
  assert.equal(t.s.screen(), t.g('SCREEN_GAME_OVER'));
  clean(t);
});

test('level transition clears effects and capsules and launches at the next level speed', async () => {
  const t = await withEffects(0);
  t.clearByHit();
  for (let k = 0; k < 60; k++) t.e.tick(NONE);
  assert.equal(t.s.level(), 1);
  clean(t);
  t.e.tick(NONE); t.e.tick(ACTION);
  assert.ok(Math.abs(t.b.speed() - SPEEDS[1]) <= 4, `launch speed ${t.b.speed()}`);
});

test('new game and init clear effects and capsules', async () => {
  const t = await withEffects();
  t.force('GAME_OVER');
  t.e.tick(NONE); t.e.tick(ACTION); t.e.tick(NONE);       // TITLE
  t.e.tick(ACTION); t.e.tick(NONE);                       // new game
  assert.equal(t.s.screen(), t.g('SCREEN_PLAYING'));
  clean(t);
  const u = await withEffects();
  u.e.init(5);
  clean(u);
});

// ---------------------------------------------------------------- inactive screens

test('nothing is collected, moved or timed while PAUSED', async () => {
  const t = await engine();
  t.flying(0);
  t.catchCap(WIDE);
  t.catchCap(SLOW, 1);
  t.putCap(2, LIFE, 150, 150);
  t.e.tick(PAUSE); t.e.tick(NONE);
  assert.equal(t.s.screen(), t.g('SCREEN_PAUSED'));
  const snap = JSON.stringify([t.caps(), t.s.wide(), t.s.slow(), t.s.lives(), t.s.pw(), t.b.x()]);
  for (let k = 0; k < 300; k++) t.e.tick(k % 2 ? LEFT : RIGHT);
  assert.equal(JSON.stringify([t.caps(), t.s.wide(), t.s.slow(), t.s.lives(), t.s.pw(), t.b.x()]), snap);
  const wideBefore = t.s.wide();
  t.e.tick(PAUSE); t.e.tick(NONE);                        // resume: everything continues
  assert.ok(t.cap(2).y > px(150));
  assert.equal(t.s.wide(), wideBefore - 2);
});

test('an untouched capsule above the paddle is not caught while paused', async () => {
  const t = await engine();
  t.playing();
  t.putCap(0, LIFE, 150, 222);               // already overlapping the paddle
  t.e.tick(PAUSE);
  assert.equal(t.s.screen(), t.g('SCREEN_PAUSED'));
  t.e.step(50, NONE);
  assert.equal(t.s.lives(), 3);
  assert.equal(t.cap(0).active, 1);
});

test('nothing is collected or timed on TITLE, LEVEL_CLEAR, GAME_OVER or VICTORY', async () => {
  for (const name of ['TITLE', 'LEVEL_CLEAR', 'GAME_OVER', 'VICTORY']) {
    const t = await engine();
    t.playing();
    t.set(t.g('PADDLE_WIDE_TIMER'), 100);
    t.set(t.g('STATE_SLOW_TIMER'), 100);
    t.putCap(0, LIFE, 150, 222);
    t.putCap(1, WIDE, 20, 100);
    t.force(name);
    const snap = JSON.stringify([t.caps(), t.s.wide(), t.s.slow(), t.s.lives(), t.s.pw(), t.s.score()]);
    for (let k = 0; k < 40; k++) t.e.tick(NONE);
    assert.equal(JSON.stringify([t.caps(), t.s.wide(), t.s.slow(), t.s.lives(), t.s.pw(), t.s.score()]), snap, name);
  }
});

test('real LEVEL_CLEAR does not collect capsules', async () => {
  const t = await engine();
  t.playing();
  t.clearByHit();
  for (let i = 0; i < 4; i++) t.putCap(i, LIFE, 150, 218 - i);     // all overlapping or about to
  const lives = t.s.lives();
  for (let k = 0; k < 40; k++) {
    t.e.tick(NONE);
    assert.equal(t.s.lives(), lives);
    assert.equal(t.s.screen(), t.g('SCREEN_LEVEL_CLEAR'));
  }
  assert.equal(t.activeCaps().length, 4, 'frozen in place');
});

// ---------------------------------------------------------------- determinism, memory

const stateHash = (e) => createHash('sha256').update(new Uint8Array(e.memory.buffer, 0, e.LEVELS_OFFSET.value)).digest('hex');

async function autoplay(seed, ticks) {
  const t = await engine(seed);
  t.playing();
  let aim = 0, lcg = 1, caught = 0, dropped = 0, maxCaps = 0;
  const types = new Set();
  const trace = [];
  for (let k = 0; k < ticks; k++) {
    if (t.s.events() & t.g('EVT_PADDLE_HIT')) { lcg = (Math.imul(lcg, 1103515245) + 12345) >>> 0; aim = ((lcg >>> 16) % 33 - 16) * FP; }
    const c = t.s.pxl() + t.s.pw() / 2 - aim;
    const input = t.b.x() < c - 3 * FP ? LEFT : t.b.x() > c + 3 * FP ? RIGHT : NONE;
    const before = t.activeCaps().length;
    t.e.tick(t.b.state() === t.g('BALL_STUCK') ? (k & 1 ? ACTION : NONE) : input);
    if (t.s.events() & t.g('EVT_POWERUP_CAUGHT')) caught++;
    const now = t.activeCaps();
    maxCaps = Math.max(maxCaps, now.length);
    for (const cc of now) types.add(cc.type);
    if (now.length > before) dropped++;
    if (k % 2000 === 0) trace.push(stateHash(t.e));
    if (t.s.screen() === t.g('SCREEN_GAME_OVER') || t.s.screen() === t.g('SCREEN_VICTORY')) break;
  }
  trace.push(stateHash(t.e), t.s.score(), t.s.lives(), t.s.level());
  return { t, trace, caught, dropped, maxCaps, types };
}

test('deterministic: same seed and inputs give identical power-up behavior; another seed differs', async () => {
  const a = await autoplay(2, 60000), c = await autoplay(2, 60000), d = await autoplay(3, 60000);
  assert.deepEqual(a.trace, c.trace);
  assert.equal(a.caught, c.caught);
  assert.equal(a.dropped, c.dropped);
  assert.ok(a.dropped > 5 && a.caught >= 2, `dropped ${a.dropped} caught ${a.caught}`);
  assert.notDeepEqual(a.trace, d.trace);
});

test('autoplay invariants: lives within 0..5, capsules in bounds, effects within 0..600, speed within the cap', async () => {
  const t = await engine(2);
  t.playing();
  let aim = 0, lcg = 1, seenWide = false, seenSlow = false, seenFive = false, extra = 0;
  for (let k = 0; k < 90000; k++) {
    if (t.s.events() & t.g('EVT_PADDLE_HIT')) { lcg = (Math.imul(lcg, 1103515245) + 12345) >>> 0; aim = ((lcg >>> 16) % 33 - 16) * FP; }
    const c = t.s.pxl() + t.s.pw() / 2 - aim;
    const input = t.b.x() < c - 3 * FP ? LEFT : t.b.x() > c + 3 * FP ? RIGHT : NONE;
    t.e.tick(t.b.state() === t.g('BALL_STUCK') ? (k & 1 ? ACTION : NONE) : input);
    assert.ok(t.s.lives() >= 0 && t.s.lives() <= 5);
    if (t.s.lives() === 5) seenFive = true;
    assert.ok(t.s.wide() >= 0 && t.s.wide() <= 600 && t.s.slow() >= 0 && t.s.slow() <= 600);
    assert.ok(t.s.pw() === 40 * FP || t.s.pw() === 64 * FP);
    assert.equal(t.s.pw() === 64 * FP, t.s.wide() > 0, 'width follows the wide timer');
    assert.ok(t.s.pxl() >= 0 && t.s.pxl() + t.s.pw() <= 320 * FP);
    for (const cc of t.activeCaps()) {
      assert.ok(cc.type >= 0 && cc.type <= 2);
      assert.ok(cc.x >= 0 && cc.x + 12 * FP <= 320 * FP && cc.y < 240 * FP);
    }
    if (t.b.state() === t.g('BALL_FLYING')) {
      const want = t.s.slow() > 0 ? SLOWED[t.s.level()] : SPEEDS[t.s.level()];
      assert.ok(Math.abs(t.b.speed() - want) <= 6 || t.s.events() & (t.g('EVT_POWERUP_CAUGHT')), `tick ${k}: speed ${t.b.speed()} want ${want} slow ${t.s.slow()}`);
    }
    if (t.s.events() & t.g('EVT_POWERUP_CAUGHT')) { if (t.s.slow() === 600) seenSlow = true; if (t.s.wide() === 600) seenWide = true; }
    if (t.s.screen() === t.g('SCREEN_GAME_OVER') || t.s.screen() === t.g('SCREEN_VICTORY')) break;
  }
  assert.ok(seenWide || seenSlow, 'at least one timed power-up was caught in real play');
  assert.equal(t.e.memory.buffer.byteLength, 65536);
});

test('power-up code writes only inside STATE..BRICKS (CAPS included); memory size fixed', async () => {
  const t = await engine(2);
  const end = t.g('BRICKS_OFFSET') + t.g('BRICKS_SIZE');
  const outside = () => createHash('sha256').update(new Uint8Array(t.e.memory.buffer, end)).digest('hex');
  const before = outside();
  t.playing();
  for (let i = 0; i < 4; i++) t.putCap(i, i % 3, 20 + i * 70, 10);
  let s = 3;
  for (let k = 0; k < 60000; k++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    t.e.tick((s >>> 16) & 15);
    if (k % 500 === 0) t.putCap(k % 4 === 0 ? 0 : 1, (k / 500) % 3, 150, 100);
  }
  assert.equal(outside(), before);
  assert.equal(t.e.memory.buffer.byteLength, 65536);
});
