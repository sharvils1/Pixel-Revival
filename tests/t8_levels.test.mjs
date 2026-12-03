import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadEngine } from './helpers.mjs';

const NONE = 0, LEFT = 1, RIGHT = 2, ACTION = 4;
const FP = 65536;
const px = (v) => Math.round(v * FP);
const COLS = 13, ROWS = 10, REC = 136;
const CODE = { '.': 0, n: 0x11, t: 0x22, X: 0x3f };

// Independent oracle: the intended layouts as ASCII art (this is the specification the data is checked against).
const ART = [
  ['.............', 'nnnnnnnnnnnnn', 'nnnnnnnnnnnnn', 'nnnnnnnnnnnnn', '.............', '.............', '.............', '.............', '.............', '.............'],
  ['.............', 'nnnnnnnnnnnnn', '.nnnnnnnnnnn.', '..nnnnnnnnn..', '...nnnnnnn...', '....nnnnn....', '.....nnn.....', '......n......', '.............', '.............'],
  ['.............', 'Xn.n.n.n.n.nX', 'X.t.t.t.t.t.X', 'Xn.n.n.n.n.nX', 'X.t.t.t.t.t.X', 'Xt.t.t.t.t.tX', 'X.t.t.t.t.t.X', 'Xt.t.t.t.t.tX', '.............', '.............'],
  ['.............', 'ttttttttttttt', 't.nnnnnnnnn.t', 't.nXXXXXXXn.t', 't.nnnnnnnnn.t', 'ttttttttttttt', '.............', '.............', '.............', '.............'],
  ['.............', 'nnnnnnnnnnnnn', 'XnnnXtttXnnnX', 'ttXtttXtttXtt', 'nnnnnn.nnnnnn', 'tttttt.tttttt', '..X...X...X..', 'ttttttttttttt', '.............', '.............'],
];
const DESTRUCTIBLE = [39, 49, 39, 52, 69];
const INDESTRUCTIBLE = [0, 0, 14, 7, 10];
const SPEEDS = [3, 3.5, 4, 4.5, 5].map((v) => v * FP);
const grid = (i) => ART[i].join('').split('').map((ch) => CODE[ch]);

async function engine(seed = 1) {
  const e = await loadEngine();
  e.init(seed);
  const g = (n) => e[n].value;
  const dv = () => new DataView(e.memory.buffer);
  const i32 = (off) => dv().getInt32(off, true);
  const set = (off, v) => dv().setInt32(off, v, true);
  const u8 = () => new Uint8Array(e.memory.buffer);
  const rec = (i) => g('LEVELS_OFFSET') + i * REC;
  const cell = (r, c) => u8()[g('BRICKS_OFFSET') + r * COLS + c];
  const board = () => Array.from(u8().slice(g('BRICKS_OFFSET'), g('BRICKS_OFFSET') + g('BRICKS_SIZE')));
  const b = {
    x: () => i32(g('BALL_X')), y: () => i32(g('BALL_Y')),
    vx: () => i32(g('BALL_VX')), vy: () => i32(g('BALL_VY')), state: () => i32(g('BALL_STATE')),
  };
  const s = {
    score: () => i32(g('STATE_SCORE')), left: () => i32(g('STATE_BRICKS_LEFT')), lives: () => i32(g('STATE_LIVES')),
    screen: () => i32(g('STATE_SCREEN')), events: () => i32(g('STATE_EVENTS')),
    level: () => i32(g('STATE_LEVEL')), timer: () => i32(g('STATE_LEVEL_TIMER')),
    paddleX: () => i32(g('PADDLE_X')), rng: () => i32(g('STATE_RNG')),
  };
  const playing = () => { e.tick(ACTION); e.tick(NONE); };
  const fly = (x, y, vx, vy) => {
    set(g('BALL_X'), px(x)); set(g('BALL_Y'), px(y)); set(g('BALL_VX'), px(vx)); set(g('BALL_VY'), px(vy));
    set(g('BALL_STATE'), g('BALL_FLYING'));
  };
  /** Test-only shortcut: make `level` (0-based) the active level without playing the earlier ones. */
  const setLevel = (level) => set(g('STATE_LEVEL'), level);
  /** Leave one normal brick on the board and break it with the ball: the engine itself ends the level. */
  const clearByHit = () => {
    u8().fill(0, g('BRICKS_OFFSET'), g('BRICKS_OFFSET') + g('BRICKS_SIZE'));
    u8()[g('BRICKS_OFFSET') + 5 * COLS + 6] = 0x11;
    set(g('STATE_BRICKS_LEFT'), 1);
    fly(160, 80, 0, -3);
    for (let i = 0; i < 60; i++) {
      e.tick(NONE);
      if (s.events() & (g('EVT_LEVEL_CLEAR') | g('EVT_VICTORY'))) return s.events();
    }
    throw new Error('level did not end');
  };
  const loseBall = () => {
    fly(250, 100, 0, 3);
    for (let i = 0; i < 200; i++) { e.tick(NONE); if (s.events() & g('EVT_LIFE_LOST')) return; }
    throw new Error('ball never lost');
  };
  const levelHash = () => createHash('sha256').update(u8().slice(g('LEVELS_OFFSET'), g('LEVELS_OFFSET') + g('LEVELS_SIZE'))).digest('hex');
  return { e, g, i32, set, u8, rec, cell, board, b, s, playing, fly, setLevel, clearByHit, loseBall, levelHash };
}

const hyp = (x, y) => Math.hypot(x, y);

// ---------------------------------------------------------------- level data

test('record layout: 5 records x 136 bytes fill the LEVELS region exactly', async () => {
  const { g } = await engine();
  assert.equal(g('LEVEL_COUNT'), 5);
  assert.equal(g('LEVEL_RECORD_SIZE'), 136);
  assert.equal(g('LEVEL_COUNT') * g('LEVEL_RECORD_SIZE'), g('LEVELS_SIZE'));
  assert.equal(g('LEVELS_OFFSET'), 324);
  assert.equal(g('LEVELS_OFFSET') + g('LEVELS_SIZE'), 1004);
  assert.ok(g('LEVELS_OFFSET') + g('LEVELS_SIZE') <= g('ANGLES_OFFSET'), 'does not run into the angle table');
  assert.equal(g('LEVEL_SPEED_OFFSET'), 132);
  assert.equal(g('LEVEL_SPEED_OFFSET') % 4, 0);
  assert.equal(g('LEVELS_OFFSET') % 4, 0);
  assert.equal(130 + 2 + 4, 136);
  assert.equal(g('BRICKS_SIZE'), 130);
});

test('each record matches its intended ASCII layout, with zero padding', async () => {
  const t = await engine();
  for (let i = 0; i < 5; i++) {
    const bytes = Array.from(t.u8().slice(t.rec(i), t.rec(i) + 130));
    assert.deepEqual(bytes, grid(i), `level ${i + 1}`);
    assert.equal(t.u8()[t.rec(i) + 130], 0);
    assert.equal(t.u8()[t.rec(i) + 131], 0);
  }
});

test('encoding: every cell is empty, normal 0x11, tough 0x22 or indestructible 0x3F', async () => {
  const t = await engine();
  for (let i = 0; i < 5; i++) {
    for (let k = 0; k < 130; k++) {
      const v = t.u8()[t.rec(i) + k];
      assert.ok([0, 0x11, 0x22, 0x3f].includes(v), `level ${i + 1} cell ${k}: ${v.toString(16)}`);
      assert.equal(v >> 4 === 0, v === 0);
      assert.equal(v >> 4 === t.g('BRICK_INDESTRUCTIBLE') ? v & 15 : 0, v >> 4 === 3 ? t.g('BRICK_INDESTRUCTIBLE_HITS') : 0);
    }
  }
});

test('five distinct layouts, none equal to another or to a trivial copy', async () => {
  const t = await engine();
  const keys = Array.from({ length: 5 }, (_, i) => Array.from(t.u8().slice(t.rec(i), t.rec(i) + 130)).join(','));
  assert.equal(new Set(keys).size, 5);
  // Different brick-type mixes, not only different positions.
  const sig = (i) => [0x11, 0x22, 0x3f].map((v) => grid(i).filter((x) => x === v).length).join('/');
  assert.equal(new Set([0, 1, 2, 3, 4].map(sig)).size, 5);
  // Layouts differ by more than a shift of one row.
  for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) {
    const diff = grid(i).filter((v, k) => v !== grid(j)[k]).length;
    assert.ok(diff >= 20, `levels ${i + 1} and ${j + 1} differ in only ${diff} cells`);
  }
});

test('destructible counts are correct and exclude indestructible bricks', async () => {
  const t = await engine();
  for (let i = 0; i < 5; i++) {
    const cells = Array.from(t.u8().slice(t.rec(i), t.rec(i) + 130));
    const destructible = cells.filter((v) => v === 0x11 || v === 0x22).length;
    const indestructible = cells.filter((v) => v === 0x3f).length;
    assert.equal(destructible, DESTRUCTIBLE[i], `level ${i + 1}`);
    assert.equal(indestructible, INDESTRUCTIBLE[i], `level ${i + 1}`);
    assert.ok(destructible > 0);
  }
});

test('loading each level sets BRICKS_LEFT to its destructible count', async () => {
  const t = await engine();
  t.playing();
  for (let i = 0; i < 5; i++) {
    t.setLevel(i);
    t.clearByHit();                                       // ends the level; the next level (if any) loads after 60 ticks
    if (i < 4) {
      for (let k = 0; k < 60; k++) t.e.tick(NONE);
      assert.equal(t.s.level(), i + 1);
      assert.equal(t.s.left(), DESTRUCTIBLE[i + 1]);
      assert.deepEqual(t.board(), grid(i + 1));
    }
  }
});

test('every destructible brick is reachable (not sealed in by indestructible bricks)', async () => {
  for (let i = 0; i < 5; i++) {
    const g = grid(i);
    const at = (r, c) => g[r * COLS + c];
    // Flood from below the grid through every cell that is not indestructible (destructible bricks can be cleared).
    const seen = new Set();
    const stack = [];
    for (let c = 0; c < COLS; c++) stack.push([ROWS - 1, c]);
    while (stack.length) {
      const [r, c] = stack.pop();
      if (r < 0 || r >= ROWS || c < 0 || c >= COLS || at(r, c) === 0x3f || seen.has(r * COLS + c)) continue;
      seen.add(r * COLS + c);
      stack.push([r + 1, c], [r - 1, c], [r, c + 1], [r, c - 1]);
    }
    for (let k = 0; k < 130; k++) if (g[k] === 0x11 || g[k] === 0x22) assert.ok(seen.has(k), `level ${i + 1} cell ${k} is sealed`);
  }
});

test('layouts keep clear of the paddle and difficulty rises (speed, destructible hits, indestructible blocks)', async () => {
  for (let i = 0; i < 5; i++) {
    const rows = ART[i].map((r, k) => (r !== '.............' ? k : -1)).filter((k) => k >= 0);
    assert.ok(Math.max(...rows) <= 7, `level ${i + 1} reaches row ${Math.max(...rows)}`);
    assert.ok(Math.min(...rows) >= 1);
  }
  const hitsTotal = (i) => grid(i).reduce((n, v) => n + (v === 0x11 ? 1 : v === 0x22 ? 2 : 0), 0);
  for (let i = 1; i < 5; i++) assert.ok(hitsTotal(i) > hitsTotal(i - 1), `level ${i + 1} needs more hits than level ${i}`);   // measured in T14: difficulty rises level by level
  assert.ok(hitsTotal(4) > hitsTotal(0));
  assert.ok(INDESTRUCTIBLE[4] > INDESTRUCTIBLE[1]);
});

test('speed table: 3.0, 3.5, 4.0, 4.5, 5.0 px/tick as 16.16 integers inside each record', async () => {
  const t = await engine();
  for (let i = 0; i < 5; i++) {
    assert.equal(t.i32(t.rec(i) + t.g('LEVEL_SPEED_OFFSET')), SPEEDS[i], `level ${i + 1}`);
    assert.ok(t.i32(t.rec(i) + 132) <= t.g('BALL_MAX_SPEED'));
  }
  assert.deepEqual(SPEEDS, [196608, 229376, 262144, 294912, 327680]);
});

test('level table is never written during play', async () => {
  const t = await engine();
  const before = t.levelHash();
  t.playing();
  let s = 5;
  for (let i = 0; i < 30000; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    t.e.tick((s >>> 16) & 15);
  }
  t.e.init(4);
  t.playing();
  t.setLevel(2); t.clearByHit();
  assert.equal(t.levelHash(), before);
  t.e.init(3);
  assert.equal(t.levelHash(), before);
});

// ---------------------------------------------------------------- initial state

test('a new game starts on level 1 with its board, count and speed', async () => {
  const t = await engine();
  assert.equal(t.s.level(), 0);
  assert.deepEqual(t.board(), grid(0));
  assert.equal(t.s.left(), 39);
  assert.equal(t.s.timer(), 0);
});

test('STATE fields for levels are free, aligned and inside STATE', async () => {
  const { g } = await engine();
  const used = ['STATE_TICK', 'STATE_RNG', 'STATE_SCREEN', 'STATE_PREV_INPUT', 'STATE_EVENTS', 'STATE_SCORE', 'STATE_LIVES', 'STATE_BRICKS_LEFT', 'STATE_LEVEL', 'STATE_LEVEL_TIMER'].map(g);
  assert.equal(new Set(used).size, used.length);
  for (const o of used) assert.ok(o % 4 === 0 && o + 4 <= g('STATE_SIZE'));
});

// ---------------------------------------------------------------- progression

test('clearing levels 1 to 4 loads the next level after exactly 60 LEVEL_CLEAR ticks', async () => {
  for (let i = 0; i < 4; i++) {
    const t = await engine();
    t.playing();
    t.setLevel(i);
    const ev = t.clearByHit();
    assert.equal(ev, t.g('EVT_BRICK_HIT') | t.g('EVT_BRICK_DESTROYED') | t.g('EVT_LEVEL_CLEAR'));
    assert.equal(t.s.screen(), t.g('SCREEN_LEVEL_CLEAR'));
    assert.equal(t.s.timer(), 60);
    assert.equal(t.s.level(), i, 'still the old level during the transition');
    for (let k = 1; k < 60; k++) {
      t.e.tick(NONE);
      assert.equal(t.s.screen(), t.g('SCREEN_LEVEL_CLEAR'), `tick ${k}`);
      assert.equal(t.s.events() & t.g('EVT_LEVEL_CLEAR'), 0, 'LEVEL_CLEAR is emitted once');
    }
    t.e.tick(NONE);                                         // 60th tick after the clearing tick
    assert.equal(t.s.screen(), t.g('SCREEN_PLAYING'));
    assert.equal(t.s.level(), i + 1);
    assert.equal(t.s.timer(), 0);
    assert.deepEqual(t.board(), grid(i + 1));
    assert.equal(t.s.left(), DESTRUCTIBLE[i + 1]);
  }
});

test('clearing level 5 gives VICTORY, emits EVT_VICTORY and loads no sixth level', async () => {
  const t = await engine();
  t.playing();
  t.setLevel(4);
  const ev = t.clearByHit();
  assert.equal(ev, t.g('EVT_BRICK_HIT') | t.g('EVT_BRICK_DESTROYED') | t.g('EVT_VICTORY'));
  assert.equal(t.s.screen(), t.g('SCREEN_VICTORY'));
  assert.equal(t.s.level(), 4);
  const boardAtVictory = t.board();
  for (let i = 0; i < 300; i++) t.e.tick(i % 3 ? NONE : LEFT);
  assert.equal(t.s.screen(), t.g('SCREEN_VICTORY'));
  assert.equal(t.s.level(), 4, 'level index never passes 4');
  assert.deepEqual(t.board(), boardAtVictory, 'no sixth level was loaded');
  assert.equal(t.s.events(), 0);
  assert.equal(t.s.timer(), 0);
});

test('the whole chain: play level 1 to VICTORY through five clears', async () => {
  const t = await engine();
  t.playing();
  let clears = 0, victories = 0;
  for (let level = 0; level < 5; level++) {
    assert.equal(t.s.level(), level);
    const ev = t.clearByHit();
    if (ev & t.g('EVT_LEVEL_CLEAR')) clears++;
    if (ev & t.g('EVT_VICTORY')) victories++;
    if (level < 4) for (let k = 0; k < 60; k++) t.e.tick(NONE);
  }
  assert.deepEqual([clears, victories], [4, 1]);
  assert.equal(t.s.screen(), t.g('SCREEN_VICTORY'));
});

test('no gameplay movement during LEVEL_CLEAR', async () => {
  const t = await engine();
  t.playing();
  t.clearByHit();
  const snap = () => [t.b.x(), t.b.y(), t.b.vx(), t.b.vy(), t.b.state(), t.s.paddleX(), t.s.score(), t.s.lives(), t.s.left(), t.s.level(), t.board().join()];
  const before = snap();
  for (let k = 1; k < 60; k++) {
    t.e.tick([NONE, LEFT, RIGHT, ACTION, LEFT | ACTION][k % 5]);
    assert.equal(t.s.screen(), t.g('SCREEN_LEVEL_CLEAR'));
    assert.deepEqual(snap(), before, `tick ${k}`);
  }
});

test('after the transition the ball is stuck above the paddle and ACTION must be pressed fresh', async () => {
  const t = await engine();
  t.playing();
  t.e.step(7, LEFT);
  const px0 = t.s.paddleX();
  t.clearByHit();
  for (let k = 0; k < 60; k++) t.e.tick(NONE);
  assert.equal(t.s.screen(), t.g('SCREEN_PLAYING'));
  assert.equal(t.b.state(), t.g('BALL_STUCK'));
  assert.equal(t.b.vx(), 0);
  assert.equal(t.b.vy(), 0);
  assert.equal(t.s.paddleX(), px0, 'paddle keeps its position');
  assert.equal(t.b.x(), px0 + t.i32(t.g('PADDLE_W')) / 2);
  assert.equal(t.b.y(), px(224) - px(2));
  t.e.step(120, NONE);
  assert.equal(t.b.state(), t.g('BALL_STUCK'));
  t.e.tick(ACTION);
  assert.equal(t.b.state(), t.g('BALL_FLYING'));
});

test('ACTION held through the transition does not launch; pressing during it does not either', async () => {
  const t = await engine();
  t.playing();
  t.clearByHit();
  t.e.step(60, ACTION);                 // key held for the whole transition, including the tick it ends
  assert.equal(t.s.screen(), t.g('SCREEN_PLAYING'));
  assert.equal(t.b.state(), t.g('BALL_STUCK'));
  t.e.step(30, ACTION);
  assert.equal(t.b.state(), t.g('BALL_STUCK'));
  t.e.tick(NONE);
  t.e.tick(ACTION);
  assert.equal(t.b.state(), t.g('BALL_FLYING'));
});

test('no repeated LEVEL_CLEAR event and no early re-clear while the board is empty', async () => {
  const t = await engine();
  t.playing();
  let count = (t.clearByHit() & t.g('EVT_LEVEL_CLEAR')) ? 1 : 0;
  for (let k = 0; k < 59; k++) {
    t.e.tick(NONE);
    if (t.s.events() & t.g('EVT_LEVEL_CLEAR')) count++;
  }
  assert.equal(count, 1);
  assert.equal(t.s.left(), 0, 'the board stays empty and does not re-trigger a clear');
});

test('pause is not possible during LEVEL_CLEAR and does not stop the timer', async () => {
  const t = await engine();
  t.playing();
  t.clearByHit();
  t.e.tick(8); t.e.tick(NONE);          // PAUSE edge
  assert.equal(t.s.screen(), t.g('SCREEN_LEVEL_CLEAR'));
  assert.equal(t.s.timer(), 58);
});

// ---------------------------------------------------------------- state preservation

test('score and lives carry over between levels; brick count is recalculated', async () => {
  const t = await engine();
  t.playing();
  t.set(t.g('STATE_SCORE'), 123);
  t.loseBall();
  assert.equal(t.s.lives(), 2);
  const score = t.s.score();
  t.clearByHit();
  const scoreAfterClear = t.s.score();
  assert.equal(scoreAfterClear, score + 10, 'the clearing brick scored');
  for (let k = 0; k < 60; k++) t.e.tick(NONE);
  assert.equal(t.s.level(), 1);
  assert.equal(t.s.lives(), 2);
  assert.equal(t.s.score(), scoreAfterClear);
  assert.equal(t.s.left(), 49);
});

test('score and lives persist all the way to VICTORY', async () => {
  const t = await engine();
  t.playing();
  t.loseBall();
  for (let level = 0; level < 5; level++) {
    t.clearByHit();
    if (level < 4) for (let k = 0; k < 60; k++) t.e.tick(NONE);
  }
  assert.equal(t.s.lives(), 2);
  assert.equal(t.s.score(), 50);
});

test('the PRNG is not reseeded or advanced by progression (only brick drops draw from it)', async () => {
  const t = await engine(4242);
  t.playing();
  t.clearByHit();                                         // the destroyed brick may draw drop numbers
  const r = t.s.rng();
  for (let k = 0; k < 60; k++) t.e.tick(NONE);
  assert.equal(t.s.level(), 1);
  assert.equal(t.s.rng(), r, 'loading the next level draws nothing and does not reseed');
  let x = r >>> 0;                                        // reference xorshift32 continuing from the saved state
  for (let k = 0; k < 5; k++) {
    x = (x ^ (x << 13)) >>> 0; x = (x ^ (x >>> 17)) >>> 0; x = (x ^ (x << 5)) >>> 0;
    assert.equal(t.e.rng_next() >>> 0, x);
  }
});
test('new game after GAME_OVER or VICTORY returns to level 1 with its board and speed', async () => {
  for (const how of ['gameover', 'victory']) {
    const t = await engine();
    t.playing();
    t.setLevel(2);
    if (how === 'gameover') { t.loseBall(); t.loseBall(); t.loseBall(); assert.equal(t.s.screen(), t.g('SCREEN_GAME_OVER')); }
    else { t.setLevel(4); t.clearByHit(); assert.equal(t.s.screen(), t.g('SCREEN_VICTORY')); }
    t.e.tick(NONE); t.e.tick(ACTION); t.e.tick(NONE);       // -> TITLE
    t.e.tick(ACTION); t.e.tick(NONE);                       // new game
    assert.equal(t.s.screen(), t.g('SCREEN_PLAYING'), how);
    assert.equal(t.s.level(), 0, how);
    assert.deepEqual(t.board(), grid(0), how);
    assert.equal(t.s.left(), 39);
    assert.equal(t.s.timer(), 0);
    assert.equal(t.s.score(), 0);
    assert.equal(t.s.lives(), 3);
    t.e.tick(ACTION);
    assert.ok(Math.abs(hyp(t.b.vx(), t.b.vy()) - 3 * FP) <= 3, 'level 1 speed again');
  }
});

test('init resets to level 1 even from a later level', async () => {
  const t = await engine();
  t.playing();
  t.setLevel(3);
  t.e.init(2);
  assert.equal(t.s.level(), 0);
  assert.deepEqual(t.board(), grid(0));
});

test('a level transition never clears the ball into an invalid state when lives are low', async () => {
  const t = await engine();
  t.playing();
  t.loseBall(); t.loseBall();
  assert.equal(t.s.lives(), 1);
  t.clearByHit();
  for (let k = 0; k < 60; k++) t.e.tick(NONE);
  assert.equal(t.s.lives(), 1);
  assert.equal(t.s.screen(), t.g('SCREEN_PLAYING'));
  assert.equal(t.b.state(), t.g('BALL_STUCK'));
});

// ---------------------------------------------------------------- speeds in play

test('launch uses the active level speed', async () => {
  for (let i = 0; i < 5; i++) {
    const t = await engine();
    t.playing();
    t.setLevel(i);
    t.e.tick(ACTION);
    assert.equal(t.b.state(), t.g('BALL_FLYING'));
    assert.ok(Math.abs(hyp(t.b.vx(), t.b.vy()) - SPEEDS[i]) <= 3, `level ${i + 1}: ${hyp(t.b.vx(), t.b.vy())}`);
    assert.equal(t.b.vx(), SPEEDS[i] / 2);                    // 30 degrees from vertical
    assert.ok(t.b.vy() < 0);
    assert.ok(hyp(t.b.vx(), t.b.vy()) <= t.g('BALL_MAX_SPEED'));
  }
});

test('level 1 launch is unchanged from T5 (documented constants)', async () => {
  const t = await engine();
  t.playing();
  t.e.tick(ACTION);
  assert.equal(t.b.vx(), t.g('BALL_LAUNCH_VX'));
  assert.equal(t.b.vy(), t.g('BALL_LAUNCH_VY'));
});

test('paddle bounce uses the active level speed in every zone, even for a ball that arrives at a different speed', async () => {
  for (let i = 0; i < 5; i++) {
    for (let z = 0; z < 16; z += 3) {
      const t = await engine();
      t.playing();
      t.setLevel(i);
      t.fly(140 + (z + 0.5) * 2.5, 200, 0.3, 3.9);                // arrives at about 3.9 px/tick
      for (let k = 0; k < 20 && !(t.s.events() & t.g('EVT_PADDLE_HIT')); k++) t.e.tick(NONE);
      assert.ok(t.s.events() & t.g('EVT_PADDLE_HIT'), `level ${i + 1} zone ${z}`);
      assert.ok(Math.abs(hyp(t.b.vx(), t.b.vy()) - SPEEDS[i]) <= 4, `level ${i + 1} zone ${z}: ${hyp(t.b.vx(), t.b.vy())}`);
    }
  }
});

test('speed does not drift: 5000 ticks of level 5 play keep |v| at 5 px/tick within rounding', async () => {
  const t = await engine();
  t.playing();
  t.setLevel(4);
  t.e.tick(ACTION);
  t.set(t.g('STATE_BRICKS_LEFT'), 9999);                          // keep the level alive
  let bounces = 0;
  for (let k = 0; k < 5000; k++) {
    const center = t.s.paddleX() + t.i32(t.g('PADDLE_W')) / 2;
    const input = t.b.x() < center - 3 * FP ? LEFT : t.b.x() > center + 3 * FP ? RIGHT : NONE;
    t.e.tick(t.b.state() === t.g('BALL_STUCK') ? ACTION : input);
    if (t.s.events() & t.g('EVT_PADDLE_HIT')) bounces++;
    if (t.b.state() === t.g('BALL_FLYING')) {
      const m = hyp(t.b.vx(), t.b.vy());
      assert.ok(Math.abs(m - 5 * FP) <= 6, `tick ${k}: ${m}`);
      assert.ok(m <= t.g('BALL_MAX_SPEED'));
    }
  }
  assert.ok(bounces > 20, `bounces ${bounces}`);
  assert.ok(t.i32(t.g('BALL_MAX_SUBSTEP')) <= 2 * FP, 'per-axis sub-step limit holds at 5 px/tick');
  assert.ok(t.i32(t.g('BALL_SUBSTEPS')) <= 3);
});

test('sub-step counts at every level speed stay at 3 or less with at most 2 px per axis', async () => {
  for (let i = 0; i < 5; i++) {
    const t = await engine();
    t.playing();
    t.setLevel(i);
    t.set(t.g('STATE_BRICKS_LEFT'), 9999);
    t.e.tick(ACTION);
    for (let k = 0; k < 800; k++) {
      const center = t.s.paddleX() + t.i32(t.g('PADDLE_W')) / 2;
      t.e.tick(t.b.state() === t.g('BALL_STUCK') ? ACTION : t.b.x() < center ? LEFT : RIGHT);
    }
    assert.ok(t.i32(t.g('BALL_MAX_SUBSTEP')) <= 2 * FP, `level ${i + 1}`);
    assert.ok(t.i32(t.g('BALL_MAX_SUBSTEP')) > 0);
  }
});

// ---------------------------------------------------------------- long soak, determinism, memory

test('autoplay soak: brick count always matches the board, 60 tick transitions, memory fixed', async () => {
  const t = await engine(2);                              // seed 2: the scripted player beats all five levels
  const count = () => t.board().filter((v) => (v >> 4) === 1 || (v >> 4) === 2).length;   // damaged tough bricks (0x21) still count
  t.playing();
  let transitions = 0, inClear = 0, maxLevel = 0;
  let aim = 0, lcg = 1;                     // aim at a different paddle offset after every bounce so the ball sweeps the board
  for (let k = 0; k < 120000; k++) {
    if (t.s.events() & t.g('EVT_PADDLE_HIT')) { lcg = (Math.imul(lcg, 1103515245) + 12345) >>> 0; aim = ((lcg >>> 16) % 33 - 16) * FP; }
    const center = t.s.paddleX() + t.i32(t.g('PADDLE_W')) / 2 - aim;
    const input = t.b.x() < center - 3 * FP ? LEFT : t.b.x() > center + 3 * FP ? RIGHT : NONE;
    t.e.tick(t.b.state() === t.g('BALL_STUCK') ? (k & 1 ? ACTION : NONE) : input);
    if (t.s.screen() === t.g('SCREEN_PLAYING') && t.s.left() !== count()) assert.fail(`tick ${k}: left ${t.s.left()} vs board ${count()}`);
    if (t.s.screen() === t.g('SCREEN_LEVEL_CLEAR')) {
      inClear++;
      assert.equal(t.s.left(), 0);
    } else if (inClear) {
      assert.equal(inClear, 60, 'LEVEL_CLEAR lasts 60 observed ticks');
      transitions++;
      inClear = 0;
    }
    maxLevel = Math.max(maxLevel, t.s.level());
    if (t.s.screen() === t.g('SCREEN_VICTORY') || t.s.screen() === t.g('SCREEN_GAME_OVER')) break;
  }
  assert.equal(maxLevel, 4, 'the scripted autoplayer reaches level 5');
  assert.equal(t.s.screen(), t.g('SCREEN_VICTORY'), 'and beats it: all five levels can be cleared by real play');
  assert.equal(transitions, maxLevel, 'every level change went through exactly one 60 tick LEVEL_CLEAR');
  assert.equal(t.e.memory.buffer.byteLength, 65536);
});

test('determinism: two instances with the same seed and inputs agree through level changes', async () => {
  const hash = (e) => createHash('sha256').update(new Uint8Array(e.memory.buffer, 0, 1152)).digest('hex');
  const run = async () => {
    const t = await engine(31);
    t.playing();
    const trace = [];
    for (let k = 0; k < 60000; k++) {
      const center = t.s.paddleX() + t.i32(t.g('PADDLE_W')) / 2;
      const input = t.b.x() < center - 3 * FP ? LEFT : t.b.x() > center + 3 * FP ? RIGHT : NONE;
      t.e.tick(t.b.state() === t.g('BALL_STUCK') ? (k & 1 ? ACTION : NONE) : input);
      if (k % 1500 === 0) trace.push(hash(t.e));
    }
    trace.push(hash(t.e), t.s.level());
    return trace;
  };
  assert.deepEqual(await run(), await run());
});

test('random-input regression soak keeps level, timer and counts in range', async () => {
  const t = await engine(5);
  let s = 99;
  for (let k = 0; k < 60000; k++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    t.e.tick((s >>> 16) & 15);
    assert.ok(t.s.level() >= 0 && t.s.level() <= 4);
    assert.ok(t.s.timer() >= 0 && t.s.timer() <= 60);
    assert.ok(t.s.left() >= 0 && t.s.left() <= 69);
    if (t.s.screen() !== t.g('SCREEN_LEVEL_CLEAR')) assert.equal(t.s.timer(), 0);
  }
  assert.equal(t.e.memory.buffer.byteLength, 65536);
});
