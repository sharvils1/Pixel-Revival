// T14 refinement: ceiling collision defect.
// Root cause found in manual play: the engine's ceiling was y = 0, but the top 20 logical pixels of the canvas are
// the HUD bar, which is drawn on top of the ball. A ball between y = 0 and y = 22 (center) was therefore hidden,
// "disappeared" above the visible playfield and reappeared when it came back down. The fix is in WAT: the playfield
// now starts at FIELD_TOP (20 px, the bottom of the HUD) and the ball's box is reflected there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine } from './helpers.mjs';
import { HUD_H } from '../src/web/render.js';
const NONE = 0, ACTION = 4;
const FP = 65536;
const HALF = 2 * FP;
const HUD_BOTTOM_PX = 20;                      // literal on purpose: what the player sees as the top of the playfield
const CEIL = HUD_BOTTOM_PX * FP + HALF;        // lowest legal center y
async function engine(seed = 1) {
  const e = await loadEngine();
  e.init(seed);
  const g = (n) => e[n].value;
  const dv = () => new DataView(e.memory.buffer);
  const i32 = (o) => dv().getInt32(o, true);
  const set = (o, v) => dv().setInt32(o, v, true);
  const b = { x: () => i32(g('BALL_X')), y: () => i32(g('BALL_Y')), vx: () => i32(g('BALL_VX')), vy: () => i32(g('BALL_VY')), state: () => i32(g('BALL_STATE')) };
  e.tick(ACTION); e.tick(NONE);                // TITLE -> PLAYING
  const fly = (x, y, vx, vy) => { set(g('BALL_X'), x); set(g('BALL_Y'), y); set(g('BALL_VX'), vx); set(g('BALL_VY'), vy); set(g('BALL_STATE'), g('BALL_FLYING')); };
  const clearBricks = () => new Uint8Array(e.memory.buffer).fill(0, g('BRICKS_OFFSET'), g('BRICKS_OFFSET') + g('BRICKS_SIZE'));
  let lcg = 12345;
  // test-only: a perfect paddle that always catches the ball, at a pseudo-random offset so the bounce angles vary
  const keepPaddleUnder = () => { lcg = (Math.imul(lcg, 1664525) + 1013904223) >>> 0; const off = ((lcg >>> 8) % 33 - 16) * FP; set(g('PADDLE_X'), Math.min(Math.max(b.x() - (i32(g('PADDLE_W')) >> 1) + off, 0), 320 * FP - i32(g('PADDLE_W')))); };
  return { e, g, b, set, i32, fly, clearBricks, keepPaddleUnder };
}
test('the playfield top is exported and equals the bottom of the HUD that is drawn over the canvas', async () => {
  const { g } = await engine();
  assert.equal(g('FIELD_TOP'), HUD_BOTTOM_PX);
  assert.equal(HUD_H, g('FIELD_TOP'), 'render.js HUD height and the engine ceiling are the same line');
});
test('original failure: a ball sent straight up is never hidden under the HUD (its box stays at or below y = 20)', async () => {
  for (const x of [20, 100.5, 160, 233.25, 300]) {
    for (const vy of [-1, -2.5, -3, -4.5, -6]) {
      const { e, b, fly, clearBricks } = await engine();
      clearBricks();
      fly(Math.round(x * FP), 200 * FP, 0, Math.round(vy * FP));
      let hitCeiling = false, minTop = Infinity;
      for (let i = 0; i < 200; i++) {
        e.tick(NONE);
        minTop = Math.min(minTop, b.y() - HALF);
        if (b.vy() > 0) hitCeiling = true;
        if (b.y() > 200 * FP) break;
      }
      assert.ok(minTop >= HUD_BOTTOM_PX * FP, `x ${x} vy ${vy}: top edge reached ${minTop / FP}`);
      assert.ok(hitCeiling, `x ${x} vy ${vy}: reflected downward`);
    }
  }
});
test('ceiling contact: placed exactly at the ceiling, reflected downward, x velocity kept, no sticking', async () => {
  const { e, b, fly, clearBricks, g } = await engine();
  clearBricks();
  fly(160 * FP, 40 * FP, 1.25 * FP, -3 * FP);
  let first = -1;
  for (let i = 0; i < 20 && first < 0; i++) { e.tick(NONE); if (b.vy() > 0) first = i; }
  assert.ok(first >= 0);
  assert.equal(b.y(), CEIL + 1.5 * FP, 'clamped to the ceiling in sub-step 1, then moved 1.5 px away in sub-step 2');
  assert.equal(b.vy(), 3 * FP);
  assert.equal(b.vx(), 1.25 * FP);
  e.tick(NONE);
  assert.ok(b.y() > CEIL, 'moves away the next tick');
  assert.equal(b.state(), g('BALL_FLYING'));
});
test('a wall hit event is raised once per ceiling contact (not every tick)', async () => {
  const { e, b, fly, clearBricks, g, i32 } = await engine();
  clearBricks();
  fly(160 * FP, 30 * FP, 0, -3 * FP);
  let events = 0;
  for (let i = 0; i < 12; i++) { e.tick(NONE); if (i32(g('STATE_EVENTS')) & g('EVT_WALL_HIT')) events++; }
  assert.equal(events, 1);
  assert.ok(b.y() > CEIL);
});
test('repeated ceiling contacts stay stable: 40 bounces off the ceiling and the paddle, every tick inside the playfield', async () => {
  for (const seed of [1, 7, 99]) {
    const t = await engine(seed);
    t.clearBricks();
    t.fly(100 * FP, 150 * FP, 0.7 * FP, -2.9 * FP);
    let ceilingHits = 0, prevVy = t.b.vy();
    for (let i = 0; i < 20000 && ceilingHits < 40; i++) {
      t.keepPaddleUnder();                      // test-only: a perfect paddle so the ball never exits
      t.e.tick(NONE);
      assert.ok(t.b.y() >= CEIL, `seed ${seed} tick ${i}: y ${t.b.y() / FP}`);
      assert.ok(t.b.x() >= HALF && t.b.x() <= 320 * FP - HALF);
      if (prevVy < 0 && t.b.vy() > 0) ceilingHits++;   // bricks are cleared, so a - to + flip can only be the ceiling
      prevVy = t.b.vy();
    }
    assert.equal(ceilingHits, 40, `seed ${seed}`);
  }
});
test('corners and near-corners: both axes reflect, the ball ends inside the field and moves away', async () => {
  const cases = [
    [HALF + 0, CEIL + 0, -3, -3], [HALF + 1, CEIL + 1, -3, -3], [HALF + 30, CEIL + 30, -3, -3],
    [320 * FP - HALF, CEIL, 3, -3], [320 * FP - HALF - 7, CEIL + 9, 3, -3], [320 * FP - HALF - 100, CEIL + 100, 3, -3],
    [HALF + 2000, CEIL + 2000, -0.4, -5.9], [320 * FP - HALF - 2000, CEIL + 2000, 0.4, -5.9],
    [HALF + 2000, CEIL + 2000, -5.9, -0.4], [4 * FP, 24 * FP, -4.2, -4.2], [316 * FP, 24 * FP, 4.2, -4.2],
  ];
  for (const [x, y, vx, vy] of cases) {
    const t = await engine();
    t.clearBricks();
    t.fly(x, y, Math.round(vx * FP), Math.round(vy * FP));
    for (let i = 0; i < 40; i++) {
      t.e.tick(NONE);
      assert.ok(t.b.y() >= CEIL && t.b.x() >= HALF && t.b.x() <= 320 * FP - HALF, `case ${[x, y, vx, vy]} tick ${i}: ${t.b.x() / FP}, ${t.b.y() / FP}`);
    }
    assert.ok(t.b.vy() > 0 || t.b.y() > 100 * FP, `case ${[x, y, vx, vy]}: ended moving down`);
  }
  const t = await engine();
  t.clearBricks();
  t.fly(4 * FP, 24 * FP, -3 * FP, -3 * FP);   // the exact corner of the old test, now at the new ceiling
  t.e.tick(NONE);
  assert.deepEqual([t.b.x(), t.b.y(), t.b.vx(), t.b.vy()], [HALF, CEIL, 3 * FP, 3 * FP]);
});
test('maximum speed: 6 px/tick straight up and diagonal, every start height near the ceiling (sub-step sweep)', async () => {
  const t = await engine();
  t.clearBricks();
  let runs = 0;
  for (let y = CEIL; y <= CEIL + 12 * FP; y += FP / 8 + 17) {
    for (const [vx, vy] of [[0, -6], [0, -5.99], [1, -5.9], [-4.2, -4.2], [4.2, -4.2], [3, -5.1], [0, -2], [0.5, -1]]) {
      t.fly(160 * FP, y, Math.round(vx * FP), Math.round(vy * FP));
      for (let i = 0; i < 6; i++) {
        t.e.tick(NONE);
        assert.ok(t.b.y() >= CEIL, `y0 ${y / FP} v ${vx},${vy} tick ${i}: ${t.b.y() / FP}`);
        assert.ok(t.i32(t.g('BALL_MAX_SUBSTEP')) <= 2 * FP, 'sub-step limit of 2 px is preserved');
      }
      runs++;
    }
  }
  assert.ok(runs > 700);
});
test('a ball that is somehow above the ceiling is pulled back inside on the next tick (corrupted-state guard)', async () => {
  const t = await engine();
  t.clearBricks();
  t.fly(160 * FP, 3 * FP, 0, -3 * FP);
  t.e.tick(NONE);
  assert.ok(t.b.y() >= CEIL);
  assert.ok(t.b.vy() > 0);
});
test('the corridor between the ceiling and the top brick row (4 px) is passable and never registers a brick hit', async () => {
  const t = await engine();
  t.fly(HALF + FP, CEIL, 3 * FP, 0);
    for (let i = 0; i < 60; i++) {
      t.e.tick(NONE);
      assert.equal(t.i32(t.g('STATE_EVENTS')) & t.g('EVT_BRICK_HIT'), 0, `tick ${i}`);
      assert.equal(t.b.y(), CEIL);
    }
});
test('ceiling ordering with bricks: a ball hitting the underside of the top row is never pushed above the ceiling', async () => {
  const t = await engine();
  t.fly(160 * FP, 40 * FP, 0, -3 * FP);        // straight up into the top row's underside (row 0 sits at y = 24..32)
  for (let i = 0; i < 40; i++) { t.e.tick(NONE); assert.ok(t.b.y() >= CEIL); }
  t.fly(160 * FP, 22 * FP, 0, -3 * FP);        // ball squeezed between the ceiling and a brick top edge
  t.e.tick(NONE);
  assert.ok(t.b.y() >= CEIL);
});
test('determinism is unchanged: the same ceiling run twice gives identical memory', async () => {
  const run = async () => {
    const t = await engine(5);
    t.fly(90 * FP, 120 * FP, 1.1 * FP, -2.7 * FP);
    for (let i = 0; i < 1500; i++) { t.keepPaddleUnder(); t.e.tick(NONE); }
    return Buffer.from(new Uint8Array(t.e.memory.buffer)).toString('base64');
  };
  assert.equal(await run(), await run());
});
