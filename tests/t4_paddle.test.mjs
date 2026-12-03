import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine } from './helpers.mjs';

const NONE = 0, LEFT = 1, RIGHT = 2, ACTION = 4, PAUSE = 8;
const FP = 65536;

async function engine() {
  const e = await loadEngine();
  e.init(1);
  const g = (n) => e[n].value;
  const i32 = (off) => new DataView(e.memory.buffer).getInt32(off, true);
  const px = () => i32(g('PADDLE_X'));
  const force = (s) => new DataView(e.memory.buffer).setUint32(g('STATE_SCREEN'), s, true);
  const playing = () => { e.tick(ACTION); e.tick(NONE); };   // TITLE -> PLAYING
  return { e, g, i32, px, force, playing };
}

test('paddle constants are documented values', async () => {
  const { g } = await engine();
  assert.equal(g('FIELD_W'), 320);
  assert.equal(g('FIELD_H'), 240);
  assert.equal(g('PADDLE_BASE_W'), 40 * FP);
  assert.equal(g('PADDLE_H'), 6 * FP);
  assert.equal(g('PADDLE_START_Y'), 224 * FP);
  assert.equal(g('PADDLE_SPEED'), 4 * FP);
});

test('paddle fields lie inside the PADDLE region without overlapping', async () => {
  const { g } = await engine();
  const names = ['PADDLE_X', 'PADDLE_Y', 'PADDLE_W', 'PADDLE_TARGET_W', 'PADDLE_WIDE_TIMER'];
  const offs = names.map(g);
  for (const o of offs) assert.ok(o >= g('PADDLE_OFFSET') && o + 4 <= g('PADDLE_OFFSET') + g('PADDLE_SIZE'));
  assert.equal(new Set(offs).size, offs.length);
  assert.ok(offs.every((o) => o % 4 === 0));
});

test('paddle starts centered at the start position', async () => {
  const { g, i32, px } = await engine();
  assert.equal(i32(g('PADDLE_W')), 40 * FP);
  assert.equal(px(), 140 * FP);                       // (320 - 40) / 2
  assert.equal(i32(g('PADDLE_Y')), 224 * FP);
  assert.equal(i32(g('PADDLE_X')) + i32(g('PADDLE_W')) / 2, 160 * FP); // center of field
});

test('paddle fits fully on screen vertically', async () => {
  const { g, i32 } = await engine();
  assert.ok(i32(g('PADDLE_Y')) + g('PADDLE_H') <= g('FIELD_H') * FP);
});

test('init resets the paddle after it moved', async () => {
  const { e, px, playing } = await engine();
  playing();
  e.step(10, LEFT);
  assert.notEqual(px(), 140 * FP);
  e.init(1);
  assert.equal(px(), 140 * FP);
});

test('LEFT moves the paddle by the paddle speed per tick', async () => {
  const { e, g, px, playing } = await engine();
  playing();
  const x0 = px();
  e.tick(LEFT);
  assert.equal(px(), x0 - g('PADDLE_SPEED'));
});

test('RIGHT moves the paddle by the paddle speed per tick', async () => {
  const { e, g, px, playing } = await engine();
  playing();
  const x0 = px();
  e.tick(RIGHT);
  assert.equal(px(), x0 + g('PADDLE_SPEED'));
});

test('no directional input means no movement', async () => {
  const { e, px, playing } = await engine();
  playing();
  const x0 = px();
  e.step(60, NONE);
  e.step(60, ACTION);
  assert.equal(px(), x0);
});

test('holding a direction moves on every consecutive tick (raw held input, not edges)', async () => {
  const { e, g, px, playing } = await engine();
  playing();
  let x = px();
  for (let i = 0; i < 10; i++) {
    e.tick(LEFT);
    assert.equal(px(), x - g('PADDLE_SPEED'), `tick ${i}`);
    x = px();
  }
  for (let i = 0; i < 10; i++) {
    e.tick(RIGHT);
    assert.equal(px(), x + g('PADDLE_SPEED'), `tick ${i}`);
    x = px();
  }
});

test('movement keeps working while ACTION is held and its edge is spent', async () => {
  const { e, g, px, playing } = await engine();
  playing();
  const x0 = px();
  e.step(3, LEFT | ACTION);
  assert.equal(px(), x0 - 3 * g('PADDLE_SPEED'));
});

test('simultaneous LEFT and RIGHT is neutral', async () => {
  const { e, px, playing } = await engine();
  playing();
  const x0 = px();
  e.step(30, LEFT | RIGHT);
  assert.equal(px(), x0);
});

test('paddle clamps at the left boundary', async () => {
  const { e, px, playing } = await engine();
  playing();
  e.step(200, LEFT);
  assert.equal(px(), 0);
  e.step(10, LEFT);
  assert.equal(px(), 0);
});

test('paddle clamps at the right boundary', async () => {
  const { e, g, i32, px, playing } = await engine();
  playing();
  e.step(200, RIGHT);
  assert.equal(px(), 320 * FP - i32(g('PADDLE_W')));
  assert.equal(px(), 280 * FP);
  e.step(10, RIGHT);
  assert.equal(px(), 280 * FP);
});

test('clamp lands exactly on the wall when a step would overshoot', async () => {
  const { e, px, playing } = await engine();
  playing();
  // Start at 140; 35 steps of 4 reach exactly 0. Offset the start so a step overshoots.
  e.step(34, LEFT);                 // 140 - 136 = 4
  assert.equal(px(), 4 * FP);
  e.tick(LEFT);
  assert.equal(px(), 0);
  e.tick(RIGHT);
  assert.equal(px(), 4 * FP);
});

test('paddle never leaves the playfield under scripted input', async () => {
  const { e, g, i32, px, playing } = await engine();
  playing();
  let s = 99;
  for (let i = 0; i < 20000; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;   // test-only input script
    e.tick((s >>> 16) & 3);
    const x = px();
    assert.ok(x >= 0 && x + i32(g('PADDLE_W')) <= g('FIELD_W') * FP, `tick ${i}: x=${x}`);
  }
});

test('paddle does not move on TITLE', async () => {
  const { e, px } = await engine();
  const x0 = px();
  e.step(30, LEFT);
  e.step(30, RIGHT);
  assert.equal(px(), x0);
});

test('paddle does not move while PAUSED', async () => {
  const { e, px, playing } = await engine();
  playing();
  e.tick(PAUSE); e.tick(NONE);
  const x0 = px();
  e.step(30, LEFT);
  e.step(30, RIGHT);
  assert.equal(px(), x0);
});

test('paddle does not move on the tick that enters PAUSED', async () => {
  const { e, px, playing } = await engine();
  playing();
  const x0 = px();
  e.tick(PAUSE | LEFT);
  assert.equal(px(), x0);
});

test('paddle resumes moving after unpausing', async () => {
  const { e, g, px, playing } = await engine();
  playing();
  e.tick(PAUSE); e.tick(NONE);
  e.tick(PAUSE); e.tick(NONE);
  const x0 = px();
  e.tick(LEFT);
  assert.equal(px(), x0 - g('PADDLE_SPEED'));
});

test('paddle does not move in LEVEL_CLEAR, GAME_OVER or VICTORY', async () => {
  const { e, g, px, force, playing } = await engine();
  playing();
  const x0 = px();
  for (const name of ['SCREEN_LEVEL_CLEAR', 'SCREEN_GAME_OVER', 'SCREEN_VICTORY']) {
    force(g(name));
    e.step(30, LEFT);
    e.step(30, RIGHT);
    assert.equal(px(), x0, name);
  }
});

test('paddle moves only on the PLAYING screen', async () => {
  const { e, g, px, force } = await engine();
  for (const name of ['TITLE', 'PLAYING', 'PAUSED', 'LEVEL_CLEAR', 'GAME_OVER', 'VICTORY']) {
    e.init(1);
    force(g(`SCREEN_${name}`));
    e.tick(NONE);
    const x0 = px();
    e.tick(LEFT);
    assert.equal(px() !== x0, name === 'PLAYING', name);
  }
});

test('paddle simulation is deterministic across instances', async () => {
  const a = await engine();
  const b = await engine();
  let s = 7;
  for (let i = 0; i < 5000; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    const bits = (s >>> 16) & 15;
    a.e.tick(bits);
    b.e.tick(bits);
    assert.equal(a.px(), b.px());
  }
});

test('paddle only writes PADDLE_X and memory size stays fixed', async () => {
  const { e, g, playing } = await engine();
  playing();
  const snap = () => Array.from(new Uint8Array(e.memory.buffer, g('PADDLE_OFFSET'), g('PADDLE_SIZE')));
  const before = snap();
  e.step(50, LEFT);
  const after = snap();
  const xi = g('PADDLE_X') - g('PADDLE_OFFSET');
  for (let i = 0; i < before.length; i++) {
    if (i >= xi && i < xi + 4) continue;
    assert.equal(after[i], before[i], `paddle byte ${i}`);
  }
  assert.equal(e.memory.buffer.byteLength, 65536);
});
