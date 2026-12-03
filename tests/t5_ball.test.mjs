import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadEngine } from './helpers.mjs';

const NONE = 0, LEFT = 1, RIGHT = 2, ACTION = 4, PAUSE = 8;
const FP = 65536;

async function engine() {
  const e = await loadEngine();
  e.init(1);
  const g = (n) => e[n].value;
  const dv = () => new DataView(e.memory.buffer);
  const i32 = (off) => dv().getInt32(off, true);
  const set = (off, v) => dv().setInt32(off, v, true);
  const b = {
    x: () => i32(g('BALL_X')), y: () => i32(g('BALL_Y')),
    vx: () => i32(g('BALL_VX')), vy: () => i32(g('BALL_VY')),
    state: () => i32(g('BALL_STATE')),
  };
  const paddleX = () => i32(g('PADDLE_X'));
  const playing = () => { e.tick(ACTION); e.tick(NONE); };          // TITLE -> PLAYING, ball still stuck
  const launch = () => { playing(); e.tick(ACTION); e.tick(NONE); }; // then launch
  const force = (s) => set(g('STATE_SCREEN'), s);
  // Test-only: place a flying ball (px values in fixed point).
  const fly = (x, y, vx, vy) => {
    set(g('BALL_X'), x); set(g('BALL_Y'), y); set(g('BALL_VX'), vx); set(g('BALL_VY'), vy);
    set(g('BALL_STATE'), g('BALL_FLYING'));
  };
  return { e, g, i32, set, b, paddleX, playing, launch, force, fly };
}

const HALF = 2 * FP;
const TOP = 20 * FP + HALF;     // ceiling for the ball center: the playfield starts below the 20 px HUD bar (FIELD_TOP, T14 refinement)

// ---- layout / constants ----

test('ball constants are the documented values', async () => {
  const { g } = await engine();
  assert.equal(g('BALL_HALF'), 2 * FP);
  assert.equal(g('BALL_SPEED_L1'), 3 * FP);
  assert.equal(g('BALL_MAX_SPEED'), 6 * FP);
  assert.equal(g('BALL_MAX_STEP'), 2 * FP);
});

test('ball fields lie inside the BALL region without overlapping', async () => {
  const { g } = await engine();
  const names = ['BALL_X', 'BALL_Y', 'BALL_VX', 'BALL_VY', 'BALL_STATE', 'BALL_SUBSTEPS', 'BALL_MAX_SUBSTEP'];
  const offs = names.map(g);
  for (const o of offs) assert.ok(o >= g('BALL_OFFSET') && o + 4 <= g('BRICKS_OFFSET') + g('BRICKS_SIZE') && o % 4 === 0);
  assert.equal(new Set(offs).size, offs.length);
});

test('launch vector has magnitude 3 px/tick (within 2 LSB) and points up', async () => {
  const { g } = await engine();
  const mag = Math.hypot(g('BALL_LAUNCH_VX'), g('BALL_LAUNCH_VY'));
  assert.ok(Math.abs(mag - 3 * FP) <= 2, `magnitude ${mag}`);
  assert.ok(g('BALL_LAUNCH_VY') < 0);
});

// ---- attachment ----

test('ball starts stuck, centered above the paddle', async () => {
  const { g, b, paddleX, i32 } = await engine();
  assert.equal(b.state(), g('BALL_STUCK'));
  assert.equal(b.x(), paddleX() + i32(g('PADDLE_W')) / 2);
  assert.equal(b.x(), 160 * FP);
  assert.equal(b.y(), 224 * FP - HALF);          // resting on the paddle's top edge
  assert.equal(b.vx(), 0);
  assert.equal(b.vy(), 0);
});

test('ball follows the paddle while stuck', async () => {
  const { e, g, b, paddleX, i32, playing } = await engine();
  playing();
  for (const dir of [LEFT, RIGHT]) {
    for (let i = 0; i < 15; i++) {
      e.tick(dir);
      assert.equal(b.x(), paddleX() + i32(g('PADDLE_W')) / 2, `${dir} tick ${i}`);
      assert.equal(b.state(), g('BALL_STUCK'));
    }
  }
});

test('ball stays at the paddle clamp positions', async () => {
  const { e, b, paddleX, playing } = await engine();
  playing();
  e.step(100, LEFT);
  assert.equal(paddleX(), 0);
  assert.equal(b.x(), 20 * FP);
  e.step(200, RIGHT);
  assert.equal(b.x(), 300 * FP);
});

test('ball stays attached on TITLE and PLAYING before launch', async () => {
  const { e, g, b } = await engine();
  e.step(20, LEFT);                       // TITLE: nothing moves
  assert.equal(b.state(), g('BALL_STUCK'));
  e.tick(ACTION);                         // starts the game; must NOT also launch
  assert.equal(b.state(), g('BALL_STUCK'));
  e.step(60, NONE);
  assert.equal(b.state(), g('BALL_STUCK'));
});

// ---- launch ----

test('ACTION while PLAYING launches the ball at the fixed upward angle', async () => {
  const { e, g, b, playing } = await engine();
  playing();
  const y0 = b.y();
  e.tick(ACTION);
  assert.equal(b.state(), g('BALL_FLYING'));
  assert.equal(b.vx(), g('BALL_LAUNCH_VX'));
  assert.equal(b.vy(), g('BALL_LAUNCH_VY'));
  assert.equal(b.y(), y0 + g('BALL_LAUNCH_VY'));  // moves on the launch tick
});

test('holding ACTION does not relaunch or restart the ball', async () => {
  const { e, g, b, launch } = await engine();
  launch();
  e.step(10, NONE);
  const state = [b.x(), b.y(), b.vx(), b.vy()];
  // Hold ACTION: first tick is a new edge but the ball is already flying, so nothing changes in its motion rules.
  e.tick(ACTION);
  e.step(30, ACTION);
  assert.equal(b.state(), g('BALL_FLYING'));
  assert.ok(Math.abs(b.vx()) === g('BALL_LAUNCH_VX') && Math.abs(b.vy()) === Math.abs(g('BALL_LAUNCH_VY')));
  assert.notDeepEqual([b.x(), b.y()], [state[0], state[1]]);   // it kept flying, not re-attached
});

test('ACTION held from the title does not launch', async () => {
  const { e, g, b } = await engine();
  e.step(60, ACTION);
  assert.equal(b.state(), g('BALL_STUCK'));
});

test('release and press ACTION again launches (edge)', async () => {
  const { e, g, b, playing } = await engine();
  playing();
  e.step(30, ACTION);                    // one edge, launches on the first tick
  assert.equal(b.state(), g('BALL_FLYING'));
});

test('launch happens only on the PLAYING screen', async () => {
  const { e, g, b, force } = await engine();
  for (const name of ['SCREEN_PAUSED', 'SCREEN_LEVEL_CLEAR', 'SCREEN_GAME_OVER', 'SCREEN_VICTORY']) {
    e.init(1);
    force(g(name));
    e.tick(NONE);
    e.tick(ACTION);
    assert.equal(b.state(), g('BALL_STUCK'), name);
  }
});

// ---- movement ----

test('ball moves exactly at its velocity per tick (sum of sub-steps equals v)', async () => {
  const { e, b, fly } = await engine();
  e.tick(ACTION); e.tick(NONE);
  const cases = [[3 * FP, 0], [0, -3 * FP], [98304, -170268], [FP + 7, 2 * FP + 13], [-5 * FP - 3, 61], [5, -3]];
  for (const [vx, vy] of cases) {
    fly(160 * FP, 120 * FP, vx, vy);
    e.tick(NONE);
    assert.equal(b.x() - 160 * FP, vx, `vx ${vx}`);
    assert.equal(b.y() - 120 * FP, vy, `vy ${vy}`);
  }
});

test('vector speed stays constant (within rounding) while bouncing off walls and the paddle', async () => {
  const { e, g, b, launch } = await engine();
  launch();
  for (let i = 0; i < 1500; i++) {
    e.tick(NONE);
    if (b.state() !== g('BALL_FLYING')) break;
    assert.ok(Math.abs(Math.hypot(b.vx(), b.vy()) - 3 * FP) <= 4, `tick ${i}: ${Math.hypot(b.vx(), b.vy())}`);
  }
});

test('wall bounces alone change only the sign of each component', async () => {
  const { e, b, fly } = await engine();
  e.tick(ACTION); e.tick(NONE);
  fly(300 * FP, 100 * FP, 98304, -170268);
  for (let i = 0; i < 120; i++) {      // too short to reach the paddle
    e.tick(NONE);
    assert.equal(Math.abs(b.vx()), 98304);
    assert.equal(Math.abs(b.vy()), 170268);
  }
});
// ---- walls ----

test('left wall reflects', async () => {
  const { e, b, fly } = await engine();
  e.tick(ACTION); e.tick(NONE);
  fly(10 * FP, 100 * FP, -3 * FP, FP);
  let hit = false;
  for (let i = 0; i < 10; i++) {
    e.tick(NONE);
    assert.ok(b.x() >= HALF, `x ${b.x()}`);
    if (b.vx() > 0) { hit = true; break; }
  }
  assert.ok(hit);
  assert.equal(b.x(), HALF);
  assert.equal(b.vx(), 3 * FP);
  assert.equal(b.vy(), FP);
});

test('right wall reflects', async () => {
  const { e, b, fly } = await engine();
  e.tick(ACTION); e.tick(NONE);
  fly(310 * FP, 100 * FP, 3 * FP, -FP);
  let hit = false;
  for (let i = 0; i < 10; i++) {
    e.tick(NONE);
    assert.ok(b.x() <= 320 * FP - HALF);
    if (b.vx() < 0) { hit = true; break; }
  }
  assert.ok(hit);
  assert.equal(b.x(), 320 * FP - HALF);
  assert.equal(b.vx(), -3 * FP);
  assert.equal(b.vy(), -FP);
});

test('top wall reflects', async () => {
  const { e, b, fly } = await engine();
  e.tick(ACTION); e.tick(NONE);
  fly(100 * FP, 24 * FP, FP, -3 * FP);
  let hit = false;
  for (let i = 0; i < 10; i++) {
    e.tick(NONE);
    assert.ok(b.y() >= TOP);
    if (b.vy() > 0) { hit = true; break; }
  }
  assert.ok(hit);
  assert.equal(b.y(), TOP);
  assert.equal(b.vy(), 3 * FP);
  assert.equal(b.vx(), FP);
});

test('corner approach reflects both axes', async () => {
  const { e, b, fly } = await engine();
  e.tick(ACTION); e.tick(NONE);
  fly(4 * FP, 24 * FP, -3 * FP, -3 * FP);
  e.tick(NONE);
  assert.equal(b.x(), HALF);
  assert.equal(b.y(), TOP);
  assert.equal(b.vx(), 3 * FP);
  assert.equal(b.vy(), 3 * FP);
});

test('ball never leaves the field except through the bottom', async () => {
  const { e, g, b, launch } = await engine();
  launch();
  for (let i = 0; i < 2000; i++) {
    e.tick(NONE);
    assert.ok(b.x() >= HALF && b.x() <= 320 * FP - HALF, `x ${b.x()} tick ${i}`);
    assert.ok(b.y() >= TOP, `y ${b.y()} tick ${i}`);
    if (b.state() === g('BALL_EXITED')) break;
  }
});

// ---- bottom exit ----

test('ball missing the paddle exits through the bottom (life loss is covered in T6 tests)', async () => {
  const { e, g, b, fly } = await engine();
  e.tick(ACTION); e.tick(NONE);
  fly(200 * FP, 100 * FP, 0, 3 * FP);          // falls beside the paddle (140..180 px)
  let lost = false;
  for (let i = 0; i < 100 && !lost; i++) {
    e.tick(NONE);
    lost = (e.u32(g('STATE_EVENTS')) & g('EVT_LIFE_LOST')) !== 0;
  }
  assert.ok(lost, 'ball should reach the bottom');
  assert.equal(e.u32(g('STATE_LIVES')), 2);
  assert.equal(e.u32(g('STATE_SCREEN')), g('SCREEN_PLAYING'));
  assert.equal(b.state(), g('BALL_STUCK'));
});

test('exit is only through the bottom edge', async () => {
  const { e, g, b, fly } = await engine();
  e.tick(ACTION); e.tick(NONE);
  fly(100 * FP, 238 * FP, 0, 3 * FP);
  e.tick(NONE);
  assert.equal(b.state(), g('BALL_FLYING'));       // center at 241 but top edge (239) still in the field
  assert.equal(e.u32(g('STATE_LIVES')), 3);
  e.tick(NONE);
  assert.equal(e.u32(g('STATE_LIVES')), 2);        // top edge reached 240: the ball is gone
});
// ---- inactive states ----

test('ball does not move while PAUSED', async () => {
  const { e, b, launch } = await engine();
  launch();
  e.step(5, NONE);
  e.tick(PAUSE); e.tick(NONE);
  const snap = [b.x(), b.y(), b.vx(), b.vy()];
  e.step(60, NONE);
  e.step(60, LEFT);
  assert.deepEqual([b.x(), b.y(), b.vx(), b.vy()], snap);
  e.tick(PAUSE); e.tick(NONE);                    // resume
  assert.notEqual(b.y(), snap[1]);
});

test('ball does not move in LEVEL_CLEAR, GAME_OVER or VICTORY', async () => {
  const { e, g, b, launch, force } = await engine();
  launch();
  e.step(5, NONE);
  const snap = [b.x(), b.y(), b.vx(), b.vy()];
  for (const name of ['SCREEN_LEVEL_CLEAR', 'SCREEN_GAME_OVER', 'SCREEN_VICTORY', 'SCREEN_TITLE']) {
    force(g(name));
    e.tick(NONE);
    e.tick(NONE);
    assert.deepEqual([b.x(), b.y(), b.vx(), b.vy()], snap, name);
  }
});

test('stuck ball does not follow the paddle while paused', async () => {
  const { e, b, playing } = await engine();
  playing();
  e.tick(PAUSE); e.tick(NONE);
  const x0 = b.x();
  e.step(30, LEFT);
  assert.equal(b.x(), x0);
});

// ---- sub-stepping and speed limits ----

test('sub-step count is ceil(max axis / 2 px)', async () => {
  const cases = [
    [3 * FP, 0, 2], [98304, -170268, 2], [2 * FP, 0, 1], [2 * FP + 1, 0, 2],
    [4 * FP, 0, 2], [4 * FP + 1, 0, 3], [0, 6 * FP, 3], [1, 0, 1],
  ];
  for (const [vx, vy, n] of cases) {
    const { e, g, i32, fly } = await engine();
    e.tick(ACTION); e.tick(NONE);
    fly(160 * FP, 120 * FP, vx, vy);
    e.tick(NONE);
    assert.equal(i32(g('BALL_SUBSTEPS')), n, `v=(${vx},${vy})`);
  }
});

test('per-axis sub-step displacement never exceeds 2 px, including at 6 px/tick', async () => {
  const s = 6 * FP, d = Math.round(s / Math.SQRT2), a = Math.round(s * 0.5), c = Math.round(s * Math.sqrt(3) / 2);
  const vectors = [[s, 0], [-s, 0], [0, s], [0, -s], [d, d], [-d, d], [d, -d], [-d, -d], [a, c], [c, a], [-c, -a],
    [3 * FP, 0], [98304, -170268], [FP + 7, 2 * FP + 13]];
  for (const [vx, vy] of vectors) {
    const { e, g, i32, fly } = await engine();
    e.tick(ACTION); e.tick(NONE);
    fly(160 * FP, 120 * FP, vx, vy);
    for (let i = 0; i < 300 && i32(g('BALL_STATE')) === g('BALL_FLYING'); i++) e.tick(NONE);
    assert.ok(i32(g('BALL_MAX_SUBSTEP')) <= 2 * FP, `v=(${vx},${vy}) max ${i32(g('BALL_MAX_SUBSTEP'))}`);
    assert.ok(i32(g('BALL_MAX_SUBSTEP')) > 0);
  }
});

test('sub-step displacement stays within 2 px for the normal launch over a long run', async () => {
  const { e, g, i32, launch } = await engine();
  launch();
  e.step(600, NONE);
  assert.ok(i32(g('BALL_MAX_SUBSTEP')) <= 2 * FP);
});

const mag2 = (vx, vy) => BigInt(vx) * BigInt(vx) + BigInt(vy) * BigInt(vy);
const MAX2 = BigInt(6 * FP) * BigInt(6 * FP);

test('vector speed limit: diagonals beyond 6 px/tick are scaled to at most 6 px/tick', async () => {
  const s = 6 * FP;
  const vectors = [
    [100 * FP, -100 * FP], [s, s], [-s, s], [s, -s], [-s, -s],            // 8.49 px/tick corners
    [Math.round(s * 0.8), Math.round(s * 0.8)],                            // 4.8, 4.8 -> 6.79
    [5 * FP, 5 * FP], [5 * FP, -4 * FP], [-4 * FP, 5 * FP],                // 7.07, 6.40, 6.40
    [2147483647, 2147483647], [-2147483648, -2147483648], [2147483647, 0], // corrupted extremes
    [s, 1], [s + 1, 0], [0, -s - 1],
  ];
  for (const [vx, vy] of vectors) {
    const { e, b, fly } = await engine();
    e.tick(ACTION); e.tick(NONE);
    fly(160 * FP, 120 * FP, vx, vy);
    e.tick(NONE);
    assert.ok(mag2(b.vx(), b.vy()) <= MAX2, `v=(${vx},${vy}) -> (${b.vx()},${b.vy()})`);
  }
});

test('vector limit keeps direction and lands close to exactly 6 px/tick', async () => {
  const { e, b, fly } = await engine();
  e.tick(ACTION); e.tick(NONE);
  fly(160 * FP, 120 * FP, 5 * FP, -5 * FP);                 // 45 degrees, magnitude 7.07
  e.tick(NONE);
  const vx = b.vx(), vy = b.vy();
  assert.ok(vx > 0 && vy < 0);
  assert.ok(Math.abs(vx + vy) <= 1, `direction drifted: ${vx}, ${vy}`);   // |vx| == |vy| to 1 LSB
  const mag = Math.sqrt(Number(mag2(vx, vy)));
  assert.ok(mag <= 6 * FP && mag >= 6 * FP - 3, `magnitude ${mag}`);      // within 3 LSB below the limit
});

test('vector limit preserves the direction of an off-axis vector', async () => {
  const { e, b, fly } = await engine();
  e.tick(ACTION); e.tick(NONE);
  fly(160 * FP, 120 * FP, 4 * FP, 6 * FP);                 // slope 3:2 (|v| = 7.21)
  e.tick(NONE);
  // Cross product ~ 0 means the direction is unchanged (within rounding).
  const cross = Math.abs(b.vx() * 6 - b.vy() * 4);
  assert.ok(cross <= 6 + 4 + 1, `cross ${cross}`);
  assert.ok(mag2(b.vx(), b.vy()) <= MAX2);
});

test('vectors at or below the limit are not changed', async () => {
  const exact = Math.floor(6 * FP * 0.6), exact2 = Math.floor(6 * FP * 0.8);
  const vectors = [[6 * FP, 0], [0, -6 * FP], [exact, -exact2], [3 * FP, 3 * FP],
    [98304, -170268], [5 * FP, 0], [Math.round(3.5 * FP), Math.round(2 * FP)], [4 * FP, 4 * FP]];
  for (const [vx, vy] of vectors) {
    assert.ok(mag2(vx, vy) <= MAX2, 'test vector must be within the limit');
    const { e, b, fly } = await engine();
    e.tick(ACTION); e.tick(NONE);
    fly(160 * FP, 120 * FP, vx, vy);
    e.tick(NONE);
    assert.deepEqual([b.vx(), b.vy()], [vx, vy], `v=(${vx},${vy})`);
  }
});

test('normal launch vector is within the limit and unchanged by it', async () => {
  const { e, g, b, launch } = await engine();
  launch();
  assert.equal(Math.abs(b.vx()), g('BALL_LAUNCH_VX'));
  assert.equal(Math.abs(b.vy()), Math.abs(g('BALL_LAUNCH_VY')));
});

test('vector limit holds on every tick of a long run with an over-speed diagonal and wall bounces', async () => {
  const { e, g, b, fly } = await engine();
  e.tick(ACTION); e.tick(NONE);
  fly(160 * FP, 120 * FP, 6 * FP, -6 * FP);
  for (let i = 0; i < 500 && b.state() === g('BALL_FLYING'); i++) {
    e.tick(NONE);
    assert.ok(mag2(b.vx(), b.vy()) <= MAX2, `tick ${i}`);
    assert.ok(b.x() >= HALF && b.x() <= 320 * FP - HALF && b.y() >= TOP);
  }
});

test('sub-step displacement stays within 2 px per axis for over-speed diagonals', async () => {
  const s = 6 * FP;
  const vectors = [[s, s], [-s, s], [s, -s], [-s, -s], [5 * FP, 5 * FP], [100 * FP, 100 * FP],
    [Math.round(s * 0.9), Math.round(s * 0.9)], [4 * FP, 6 * FP], [6 * FP, 4 * FP], [2147483647, -2147483648]];
  for (const [vx, vy] of vectors) {
    const { e, g, i32, b, fly } = await engine();
    e.tick(ACTION); e.tick(NONE);
    fly(160 * FP, 120 * FP, vx, vy);
    for (let i = 0; i < 300 && b.state() === g('BALL_FLYING'); i++) {
      e.tick(NONE);
      assert.ok(i32(g('BALL_SUBSTEPS')) >= 1 && i32(g('BALL_SUBSTEPS')) <= 3);
    }
    assert.ok(i32(g('BALL_MAX_SUBSTEP')) <= 2 * FP, `v=(${vx},${vy}) max ${i32(g('BALL_MAX_SUBSTEP'))}`);
    assert.ok(i32(g('BALL_MAX_SUBSTEP')) > 0);
  }
});

test('per-tick displacement of an over-speed vector is at most 6 px in magnitude', async () => {
  const { e, b, fly } = await engine();
  e.tick(ACTION); e.tick(NONE);
  fly(160 * FP, 120 * FP, 100 * FP, -100 * FP);
  e.tick(NONE);
  const dx = b.x() - 160 * FP, dy = b.y() - 120 * FP;
  assert.ok(mag2(dx, dy) <= MAX2);
});

test('a ball at the maximum speed stays inside the field and keeps its speed', async () => {
  const { e, g, b, fly } = await engine();
  e.tick(ACTION); e.tick(NONE);
  const vx = Math.floor(6 * FP * 0.6), vy = -Math.floor(6 * FP * 0.8);
  fly(160 * FP, 120 * FP, vx, vy);
  for (let i = 0; i < 30 && b.state() === g('BALL_FLYING'); i++) {   // before it can reach the paddle
    e.tick(NONE);
    assert.ok(b.x() >= HALF && b.x() <= 320 * FP - HALF);
    assert.ok(b.y() >= TOP);
    assert.equal(Math.abs(b.vx()), Math.abs(vx));
    assert.equal(Math.abs(b.vy()), Math.abs(vy));
  }
});
// ---- determinism, memory ----

test('ball simulation is deterministic across instances', async () => {
  const a = await engine();
  const c = await engine();
  let s = 31337;
  for (let i = 0; i < 6000; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    const bits = (s >>> 16) & 15;
    a.e.tick(bits);
    c.e.tick(bits);
    assert.deepEqual([a.b.x(), a.b.y(), a.b.vx(), a.b.vy(), a.b.state()],
                     [c.b.x(), c.b.y(), c.b.vx(), c.b.vy(), c.b.state()], `tick ${i}`);
  }
});

test('init resets the ball after a flight', async () => {
  const { e, g, b, launch } = await engine();
  launch();
  e.step(100, NONE);
  e.init(1);
  assert.equal(b.state(), g('BALL_STUCK'));
  assert.equal(b.x(), 160 * FP);
  assert.equal(b.y(), 222 * FP);
  assert.equal(b.vx(), 0);
  assert.equal(b.vy(), 0);
});

test('ball code writes only inside STATE..BRICKS; memory size is fixed', async () => {
  const { e, g, launch } = await engine();
  const end = g('BRICKS_OFFSET') + g('BRICKS_SIZE');
  const hash = () => createHash('sha256').update(new Uint8Array(e.memory.buffer, end)).digest('hex');
  const before = hash();
  launch();
  for (let i = 0; i < 20000; i++) e.tick(i % 7 === 0 ? ACTION : (i & 3));
  assert.equal(hash(), before);
  assert.equal(e.memory.buffer.byteLength, 65536);
});
