import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadEngine } from './helpers.mjs';

const NONE = 0, LEFT = 1, RIGHT = 2, ACTION = 4;
const FP = 65536;
const px = (v) => Math.round(v * FP);
const HALF = 2 * FP;
const COLS = 13, ROWS = 10, BW = 20, BH = 8, OX = 30, OY = 24;

async function engine(seed = 1) {
  const e = await loadEngine();
  e.init(seed);
  const g = (n) => e[n].value;
  const dv = () => new DataView(e.memory.buffer);
  const i32 = (off) => dv().getInt32(off, true);
  const set = (off, v) => dv().setInt32(off, v, true);
  const u8 = () => new Uint8Array(e.memory.buffer);
  let keeper = false;   // boards made by board() carry one extra normal brick (row 9, col 12) so that emptying them does not end the level (T8)
  const cell = (r, c) => u8()[g('BRICKS_OFFSET') + r * COLS + c];
  const b = {
    x: () => i32(g('BALL_X')), y: () => i32(g('BALL_Y')),
    vx: () => i32(g('BALL_VX')), vy: () => i32(g('BALL_VY')), state: () => i32(g('BALL_STATE')),
  };
  const s = {
    score: () => i32(g('STATE_SCORE')), left: () => i32(g('STATE_BRICKS_LEFT')) - (keeper ? 1 : 0),
    events: () => i32(g('STATE_EVENTS')), lives: () => i32(g('STATE_LIVES')),
    screen: () => i32(g('STATE_SCREEN')),
  };
  const playing = () => { e.tick(ACTION); e.tick(NONE); };
  // Test-only: replace the board with the given [row, col, byte] cells and fix the destructible count.
  const board = (cells) => {
    u8().fill(0, g('BRICKS_OFFSET'), g('BRICKS_OFFSET') + g('BRICKS_SIZE'));
    let left = 0;
    keeper = true;
    cells = [...cells, [9, 12, 0x11]];
    for (const [r, c, v] of cells) {
      u8()[g('BRICKS_OFFSET') + r * COLS + c] = v;
      if (v >> 4 !== g('BRICK_INDESTRUCTIBLE') && v) left++;
    }
    set(g('STATE_BRICKS_LEFT'), left);
  };
  const fly = (x, y, vx, vy) => {
    set(g('BALL_X'), px(x)); set(g('BALL_Y'), px(y)); set(g('BALL_VX'), px(vx)); set(g('BALL_VY'), px(vy));
    set(g('BALL_STATE'), g('BALL_FLYING'));
  };
  const overlaps = (r, c) => {
    const x0 = px(OX + c * BW), x1 = x0 + px(BW), y0 = px(OY + r * BH), y1 = y0 + px(BH);
    return b.x() + HALF > x0 && b.x() - HALF < x1 && b.y() + HALF > y0 && b.y() - HALF < y1;
  };
  /** Tick until a BRICK_HIT event; returns the number of ticks it took, or -1. */
  const untilHit = (max = 60) => {
    for (let i = 1; i <= max; i++) {
      e.tick(NONE);
      if (s.events() & g('EVT_BRICK_HIT')) return i;
    }
    return -1;
  };
  const loseBall = () => {
    fly(250, 100, 0, 3);
    for (let i = 0; i < 200; i++) { e.tick(NONE); if (s.events() & g('EVT_LIFE_LOST')) return; }
    throw new Error('ball never lost');
  };
  return { e, g, i32, set, u8, cell, b, s, playing, board, fly, overlaps, untilHit, loseBall };
}

// ---- grid and encoding ----

test('grid geometry constants', async () => {
  const { g } = await engine();
  assert.deepEqual([g('BRICK_COLS'), g('BRICK_ROWS')], [13, 10]);
  assert.equal(g('BRICKS_SIZE'), 130);
  assert.equal(g('BRICK_W'), 20 * FP);
  assert.equal(g('BRICK_H'), 8 * FP);
  assert.equal(g('BRICK_ORIGIN_X'), 30 * FP);
  assert.equal(g('BRICK_ORIGIN_Y'), 24 * FP);
  assert.ok(g('BRICK_ORIGIN_X') >= 2 * FP && g('BRICK_ORIGIN_X') + 13 * g('BRICK_W') <= 318 * FP, 'clear of the side walls');
  assert.ok(g('BRICK_ORIGIN_Y') >= 2 * FP && g('BRICK_ORIGIN_Y') + 10 * g('BRICK_H') < 224 * FP, 'above the paddle');
  assert.equal(g('STATE_BRICKS_LEFT') % 4, 0);
  assert.ok(g('STATE_BRICKS_LEFT') + 4 <= g('STATE_SIZE'));
});

test('type constants and cell encoding', async () => {
  const { g } = await engine();
  assert.deepEqual([g('BRICK_EMPTY'), g('BRICK_NORMAL'), g('BRICK_TOUGH'), g('BRICK_INDESTRUCTIBLE')], [0, 1, 2, 3]);
  assert.equal((g('BRICK_NORMAL') << 4) | 1, 0x11);
  assert.equal((g('BRICK_TOUGH') << 4) | 2, 0x22);
  assert.equal((g('BRICK_INDESTRUCTIBLE') << 4) | g('BRICK_INDESTRUCTIBLE_HITS'), 0x3f);
});

test('level 1 board after init: encoding, offsets and destructible count', async () => {
  const { g, cell, s } = await engine();
  for (let c = 0; c < COLS; c++) {
    assert.equal(cell(0, c), 0);
    for (const r of [1, 2, 3]) assert.equal(cell(r, c), 0x11);
    assert.equal(cell(4, c), 0);
  }
  for (let r = 5; r < ROWS; r++) for (let c = 0; c < COLS; c++) assert.equal(cell(r, c), 0);
  assert.equal(s.left(), 39);
  assert.equal(g('BRICKS_OFFSET') + 5 * COLS + 7, 192 + 72);
});
// ---- damage and score ----

test('normal brick: destroyed by one hit, +10 points, BRICK_HIT and BRICK_DESTROYED', async () => {
  const t = await engine();
  t.playing();
  t.board([[5, 6, 0x11]]);
  t.fly(160, 80, 0, -3);
  assert.ok(t.untilHit() > 0);
  assert.equal(t.cell(5, 6), 0);
  assert.equal(t.s.score(), 10);
  assert.equal(t.s.left(), 0);
  assert.equal(t.s.events(), t.g('EVT_BRICK_HIT') | t.g('EVT_BRICK_DESTROYED'));
});

test('tough brick: survives the first hit with no score, destroyed by the second for +20', async () => {
  const t = await engine();
  t.playing();
  t.board([[5, 6, 0x22]]);
  t.fly(160, 80, 0, -3);
  assert.ok(t.untilHit() > 0);
  assert.equal(t.cell(5, 6), 0x21);
  assert.equal(t.s.score(), 0);
  assert.equal(t.s.left(), 1);
  assert.equal(t.s.events(), t.g('EVT_BRICK_HIT'), 'hit but not destroyed');
  t.fly(160, 80, 0, -3);
  assert.ok(t.untilHit() > 0);
  assert.equal(t.cell(5, 6), 0);
  assert.equal(t.s.score(), 20);
  assert.equal(t.s.left(), 0);
  assert.equal(t.s.events(), t.g('EVT_BRICK_HIT') | t.g('EVT_BRICK_DESTROYED'));
});

test('indestructible brick never disappears, never scores and is never counted', async () => {
  const t = await engine();
  t.playing();
  t.board([[5, 6, 0x3f], [1, 1, 0x11]]);
  assert.equal(t.s.left(), 1);
  for (let i = 0; i < 25; i++) {
    t.fly(160, 80, 0, -3);
    assert.ok(t.untilHit() > 0);
    assert.equal(t.cell(5, 6), 0x3f);
    assert.equal(t.s.events(), t.g('EVT_BRICK_HIT'));
  }
  assert.equal(t.s.score(), 0);
  assert.equal(t.s.left(), 1);
});

test('score accumulates per destroyed brick only', async () => {
  const t = await engine();
  t.playing();
  t.board([[5, 6, 0x11], [5, 8, 0x22], [5, 10, 0x3f]]);
  for (const [c, hits] of [[6, 1], [8, 2], [10, 1]]) {
    for (let k = 0; k < hits; k++) {
      t.fly(OX + c * BW + 10, 80, 0, -3);
      assert.ok(t.untilHit() > 0);
    }
  }
  assert.equal(t.s.score(), 10 + 20);
  assert.equal(t.s.left(), 0);
  assert.equal(t.cell(5, 10), 0x3f);
});

// ---- collision sides ----

const SIDES = {
  left:   { from: [140, 68], v: [3, 0],  expect: (b) => b.vx() < 0 && b.vy() === 0 },
  right:  { from: [180, 68], v: [-3, 0], expect: (b) => b.vx() > 0 && b.vy() === 0 },
  top:    { from: [160, 56], v: [0, 3],  expect: (b) => b.vy() < 0 && b.vx() === 0 },
  bottom: { from: [160, 80], v: [0, -3], expect: (b) => b.vy() > 0 && b.vx() === 0 },
};
for (const [name, k] of Object.entries(SIDES)) {
  test(`${name} impact reflects the correct axis only and leaves the ball outside the brick`, async () => {
    const t = await engine();
    t.playing();
    t.board([[5, 6, 0x22]]);
    t.fly(...k.from, ...k.v);
    assert.ok(t.untilHit() > 0);
    assert.ok(k.expect(t.b), `velocity (${t.b.vx()}, ${t.b.vy()})`);
    assert.equal(Math.abs(t.b.vx()) + Math.abs(t.b.vy()), 3 * FP, 'speed kept');
    assert.ok(!t.overlaps(5, 6), 'ball is outside the brick');
    assert.equal(t.cell(5, 6), 0x21, 'exactly one hit');
  });
}

test('diagonal hit on a face flips only that axis', async () => {
  const t = await engine();
  t.playing();
  t.board([[5, 6, 0x22]]);
  t.fly(160, 56, 1, 2.5);                       // down and slightly right onto the top face, away from corners
  assert.ok(t.untilHit() > 0);
  assert.equal(t.b.vx(), px(1));
  assert.equal(t.b.vy(), -px(2.5));
});

test('exact corner impact reflects both axes', async () => {
  for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    const t = await engine();
    t.playing();
    t.board([[5, 6, 0x22]]);                     // brick spans x 150..170, y 64..72
    const cx = sx > 0 ? 150 : 170, cy = sy > 0 ? 64 : 72;
    // Ball box corner is 1 px diagonally away from the brick corner; one 1 px sub-step lands it 0.5 px inside.
    t.fly(cx - sx * (2 + 1.5), cy - sy * (2 + 1.5), sx * 1, sy * 1);
    assert.ok(t.untilHit() > 0);
    assert.equal(Math.sign(t.b.vx()), -sx, `vx for (${sx},${sy})`);
    assert.equal(Math.sign(t.b.vy()), -sy, `vy for (${sx},${sy})`);
    assert.equal(Math.abs(t.b.vx()), px(1));
    assert.equal(Math.abs(t.b.vy()), px(1));
    assert.ok(!t.overlaps(5, 6));
  }
});

test('non-corner diagonal near a corner reflects one axis (smaller penetration)', async () => {
  const t = await engine();
  t.playing();
  t.board([[5, 6, 0x22]]);
  t.fly(147.5, 61, 1, 1);                         // first contact: 1.5 px into x, 1 px into y at the top-left corner
  assert.ok(t.untilHit() > 0);
  assert.ok(t.b.vx() > 0 && t.b.vy() < 0, `(${t.b.vx()}, ${t.b.vy()})`);   // y penetration is smaller: only y flips
});

test('ball passing beside a brick without overlap causes no event', async () => {
  const t = await engine();
  t.playing();
  t.board([[5, 6, 0x22]]);
  t.fly(147.9, 90, 0, -3);                       // box right edge 149.9, brick starts at 150
  for (let i = 0; i < 20; i++) {
    t.e.tick(NONE);
    assert.equal(t.s.events() & t.g('EVT_BRICK_HIT'), 0);
    if (t.b.y() < px(50)) break;
  }
  assert.equal(t.cell(5, 6), 0x22);
});

// ---- multiple overlap ----

async function oneStep(bricks, x, y, vx, vy) {
  const t = await engine();
  t.playing();
  t.board(bricks);
  t.fly(x, y, vx, vy);                           // |v| <= 2 px, so exactly one sub-step
  t.e.tick(NONE);
  assert.equal(t.i32(t.g('BALL_SUBSTEPS')), 1);
  return t;
}

test('greatest overlap wins: left brick', async () => {
  const t = await oneStep([[5, 6, 0x11], [5, 7, 0x11]], 169, 74.5, 0, -1);   // box x 167..171: 3 px / 1 px
  assert.equal(t.cell(5, 6), 0);
  assert.equal(t.cell(5, 7), 0x11);
});

test('greatest overlap wins: right brick', async () => {
  const t = await oneStep([[5, 6, 0x11], [5, 7, 0x11]], 171, 74.5, 0, -1);   // 1 px / 3 px
  assert.equal(t.cell(5, 6), 0x11);
  assert.equal(t.cell(5, 7), 0);
});

test('equal overlap tie goes to the first brick in row-major order (same row)', async () => {
  const t = await oneStep([[5, 6, 0x11], [5, 7, 0x11]], 170, 74.5, 0, -1);   // 2 px / 2 px
  assert.equal(t.cell(5, 6), 0);
  assert.equal(t.cell(5, 7), 0x11);
  assert.equal(t.s.left(), 1);
});

test('equal overlap tie goes to the upper row (same column)', async () => {
  const t = await oneStep([[5, 6, 0x11], [6, 6, 0x11]], 147.5, 72, 1, 0);    // 2 px / 2 px vertically
  assert.equal(t.cell(5, 6), 0);
  assert.equal(t.cell(6, 6), 0x11);
});

test('greatest overlap wins across rows', async () => {
  const t = await oneStep([[5, 6, 0x11], [6, 6, 0x11]], 147.5, 73, 1, 0);    // 1 px in row 5, 3 px in row 6
  assert.equal(t.cell(5, 6), 0x11);
  assert.equal(t.cell(6, 6), 0);
});

test('ball touching four bricks damages exactly one per sub-step', async () => {
  const t = await oneStep([[5, 6, 0x11], [5, 7, 0x11], [6, 6, 0x11], [6, 7, 0x11]], 170, 72.5, 0, -1);
  assert.equal(t.s.left(), 3);
  assert.equal(t.s.score(), 10);
  assert.equal(t.s.events(), t.g('EVT_BRICK_HIT') | t.g('EVT_BRICK_DESTROYED'));
});

test('a tick has at most one brick damaged per sub-step (count never exceeds sub-steps)', async () => {
  const t = await engine();
  t.playing();
  t.board(Array.from({ length: 13 }, (_, c) => [5, c, 0x11]).concat(Array.from({ length: 13 }, (_, c) => [6, c, 0x11])));
  t.fly(165, 100, 0.5, -5.9);
  for (let i = 0; i < 12; i++) {
    const before = t.s.left();
    t.e.tick(NONE);
    assert.ok(before - t.s.left() <= t.i32(t.g('BALL_SUBSTEPS')), `tick ${i}`);
  }
});

// ---- embedded / repeated damage ----

test('a ball starting inside a tough brick is pushed out and hits it once', async () => {
  const t = await engine();
  t.playing();
  t.board([[5, 6, 0x22]]);
  t.fly(160, 70, 0, -1);                         // center inside the lower half of the brick
  t.e.tick(NONE);
  assert.equal(t.cell(5, 6), 0x21);
  assert.ok(!t.overlaps(5, 6));
  for (let i = 0; i < 40; i++) {
    t.e.tick(NONE);
    assert.equal(t.s.events() & t.g('EVT_BRICK_HIT'), 0, `tick ${i}`);
  }
  assert.equal(t.cell(5, 6), 0x21);
  assert.equal(t.s.score(), 0);
});

test('a ball inside a brick but moving away is pushed clear without a second hit', async () => {
  const t = await engine();
  t.playing();
  t.board([[5, 6, 0x22]]);
  t.fly(160, 66, 0, -1);                         // upper half, already moving up (away)
  t.e.tick(NONE);
  assert.equal(t.cell(5, 6), 0x21);
  assert.ok(t.b.vy() < 0);
  assert.ok(!t.overlaps(5, 6));
  for (let i = 0; i < 10; i++) t.e.tick(NONE);
  assert.equal(t.cell(5, 6), 0x21);
});

test('consecutive ticks next to a brick face do not damage it twice', async () => {
  const t = await engine();
  t.playing();
  t.board([[5, 6, 0x22]]);
  t.fly(160, 80, 0, -3);
  assert.ok(t.untilHit() > 0);
  const y = t.b.y();
  t.e.tick(NONE);
  assert.equal(t.s.events() & t.g('EVT_BRICK_HIT'), 0);
  assert.ok(t.b.y() > y, 'moving away');
});

// ---- tunnelling ----

test('no tunnelling at 6 px/tick through a full row, from below and above, at many angles', async () => {
  const row = Array.from({ length: COLS }, (_, c) => [5, c, 0x3f]);   // indestructible: always bounces
  for (let deg = -60; deg <= 60; deg += 5) {
    const vx = 6 * Math.sin(deg * Math.PI / 180) * 0.9999, vy = 6 * Math.cos(deg * Math.PI / 180) * 0.9999;
    for (const dir of [-1, 1]) {                 // -1: moving up from below, +1: moving down from above
      const t = await engine();
      t.playing();
      t.board(row);
      t.fly(160 - vx * dir * 4, dir < 0 ? 100 : 40, vx, vy * dir);
      for (let i = 0; i < 6; i++) {
        t.e.tick(NONE);
        if (dir < 0) assert.ok(t.b.y() >= px(74), `up ${deg} tick ${i} y=${t.b.y() / FP}`);
        else assert.ok(t.b.y() <= px(62), `down ${deg} tick ${i} y=${t.b.y() / FP}`);
      }
      assert.ok(t.i32(t.g('BALL_MAX_SUBSTEP')) <= 2 * FP);
    }
  }
});

test('no tunnelling past a single-height brick column at 6 px/tick sideways', async () => {
  const t = await engine();
  t.playing();
  t.board(Array.from({ length: ROWS }, (_, r) => [r, 6, 0x3f]));
  t.fly(100, 60, 5.9, 0.3);
  for (let i = 0; i < 12; i++) {
    t.e.tick(NONE);
    assert.ok(t.b.x() <= px(148), `x=${t.b.x() / FP}`);   // never reaches the column (150..170) interior
  }
});

// ---- events ----

test('WALL_HIT on left, right and top walls, alone', async () => {
  for (const [x, y, vx, vy] of [[5, 100, -3, 0], [315, 100, 3, 0], [100, 5, 0, -3]]) {
    const t = await engine();
    t.playing();
    t.board([]);
    t.fly(x, y, vx, vy);
    let seen = 0;
    for (let i = 0; i < 6; i++) { t.e.tick(NONE); seen |= t.s.events(); }
    assert.equal(seen, t.g('EVT_WALL_HIT'), `from (${x},${y})`);
  }
});

test('events last one tick: wall hit does not persist', async () => {
  const t = await engine();
  t.playing();
  t.board([]);
  t.fly(3, 100, -3, 0);
  t.e.tick(NONE);
  assert.equal(t.s.events(), t.g('EVT_WALL_HIT'));
  t.e.tick(NONE);
  assert.equal(t.s.events(), 0);
});

test('wall and paddle events combine in one tick without interfering', async () => {
  const t = await engine();
  t.playing();
  t.board([]);
  t.e.step(100, RIGHT);                           // paddle at 280..320
  t.fly(317, 218, 1.5, 2.6);                      // lands on the paddle while pushing into the right wall
  let seen = 0;
  for (let i = 0; i < 4; i++) { t.e.tick(NONE); seen |= t.s.events(); }
  assert.equal(seen, t.g('EVT_WALL_HIT') | t.g('EVT_PADDLE_HIT'));
});

test('brick events do not carry over to a following life-loss tick', async () => {
  const t = await engine();
  t.playing();
  t.board([[5, 6, 0x11]]);
  t.fly(160, 80, 0, -3);
  assert.ok(t.untilHit() > 0);
  t.e.tick(NONE);
  assert.equal(t.s.events() & (t.g('EVT_BRICK_HIT') | t.g('EVT_BRICK_DESTROYED')), 0);
  t.loseBall();
  assert.equal(t.s.events(), t.g('EVT_LIFE_LOST'));
});

test('only defined event bits are ever set', async () => {
  const t = await engine();
  const mask = ['PADDLE_HIT', 'WALL_HIT', 'BRICK_HIT', 'BRICK_DESTROYED', 'POWERUP_CAUGHT', 'LIFE_LOST', 'LEVEL_CLEAR', 'GAME_OVER', 'VICTORY'].reduce((m, n) => m | t.g(`EVT_${n}`), 0);
  let s = 11;
  for (let i = 0; i < 30000; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    t.e.tick((s >>> 16) & 15);
    assert.equal(t.s.events() & ~mask, 0);
  }
});

// ---- integration ----

test('score persists through life loss', async () => {
  const t = await engine();
  t.playing();
  t.board([[5, 6, 0x11]]);
  t.fly(160, 80, 0, -3);
  assert.ok(t.untilHit() > 0);
  assert.equal(t.s.score(), 10);
  t.loseBall();
  assert.equal(t.s.lives(), 2);
  assert.equal(t.s.score(), 10);
  assert.equal(t.cell(5, 6), 0, 'bricks are not restored by a life loss');
});

test('new game restores the board, the destructible count and the score', async () => {
  const t = await engine();
  t.playing();
  t.board([[5, 6, 0x11]]);
  t.set(t.g('STATE_SCORE'), 500);
  t.loseBall(); t.loseBall(); t.loseBall();
  assert.equal(t.s.screen(), t.g('SCREEN_GAME_OVER'));
  t.e.tick(NONE); t.e.tick(ACTION); t.e.tick(NONE);   // -> TITLE
  assert.equal(t.cell(1, 0), 0, 'board is only rebuilt when the new game starts');
  t.e.tick(ACTION); t.e.tick(NONE);                   // new game
  assert.equal(t.s.score(), 0);
  assert.equal(t.i32(t.g('STATE_BRICKS_LEFT')), 39);
  assert.equal(t.cell(1, 0), 0x11);
  assert.equal(t.cell(3, 5), 0x11);
  assert.equal(t.cell(4, 5), 0);
  assert.equal(t.cell(5, 6), 0);
});

test('init restores the board too', async () => {
  const t = await engine();
  t.board([]);
  t.e.init(2);
  assert.equal(t.cell(1, 0), 0x11);
  assert.equal(t.i32(t.g('STATE_BRICKS_LEFT')), 39);
});

test('real play from the launch: bricks, score and counts stay consistent on every tick', async () => {
  const t = await engine();
  t.playing();
  t.e.tick(ACTION); t.e.tick(NONE);
  let hits = 0, destroyed = 0;
  for (let i = 0; i < 40000; i++) {
    const center = t.i32(t.g('PADDLE_X')) + t.i32(t.g('PADDLE_W')) / 2;
    const input = t.b.x() < center - 3 * FP ? LEFT : t.b.x() > center + 3 * FP ? RIGHT : NONE;
    if (t.b.state() === t.g('BALL_STUCK')) t.e.tick(ACTION); else t.e.tick(input);
    if (t.s.events() & t.g('EVT_BRICK_HIT')) hits++;
    if (t.s.events() & t.g('EVT_BRICK_DESTROYED')) destroyed++;
    // Invariants
    let normal = 0, tough = 0, indestructible = 0;
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const v = t.cell(r, c);
      assert.ok([0, 0x11, 0x21, 0x22, 0x3f].includes(v), `bad cell ${v.toString(16)} at ${r},${c}`);
      if (v === 0x11) normal++;
      if (v === 0x22 || v === 0x21) tough++;
      if (v === 0x3f) indestructible++;
    }
    assert.equal(indestructible, 0);
    assert.equal(t.s.left(), normal + tough);
    assert.equal(tough, 0, 'level 1 has no tough bricks');
    assert.equal(t.s.score(), 10 * (39 - normal));
    assert.ok(t.b.x() >= HALF && t.b.x() <= 320 * FP - HALF && t.b.y() >= HALF);
    if (t.s.events() & t.g('EVT_LEVEL_CLEAR')) break;      // level 1 cleared: the board is replaced (T8)
  }
  assert.ok(hits > 20 && destroyed > 10, `hits ${hits} destroyed ${destroyed}`);
  assert.ok(destroyed >= hits - 1000);
  assert.equal(t.e.memory.buffer.byteLength, 65536);
});

test('determinism across separate instances including bricks and score', async () => {
  const hash = (e) => createHash('sha256').update(new Uint8Array(e.memory.buffer, 0, e.LEVELS_OFFSET.value)).digest('hex');
  const a = await engine(9), c = await engine(9);
  let s = 424242;
  for (let i = 0; i < 40000; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    const bits = (s >>> 16) & 15;
    a.e.tick(bits); c.e.tick(bits);
    if (i % 997 === 0) assert.equal(hash(a.e), hash(c.e), `tick ${i}`);
  }
  assert.equal(hash(a.e), hash(c.e));
  assert.equal(a.e.memory.buffer.byteLength, 65536);
});

test('brick code writes only inside STATE..BRICKS', async () => {
  const t = await engine();
  const end = t.g('BRICKS_OFFSET') + t.g('BRICKS_SIZE');
  const outside = () => createHash('sha256').update(new Uint8Array(t.e.memory.buffer, end)).digest('hex');
  const before = outside();
  t.playing();
  t.e.tick(ACTION);
  for (let i = 0; i < 20000; i++) t.e.tick(i % 5 === 0 ? ACTION : (i >> 3) & 3);
  assert.equal(outside(), before);
});
