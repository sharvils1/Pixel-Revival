import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadEngine } from './helpers.mjs';

const NONE = 0, LEFT = 1, RIGHT = 2, ACTION = 4, PAUSE = 8;
const FP = 65536;
const HALF = 2 * FP;

async function engine(seed = 1) {
  const e = await loadEngine();
  e.init(seed);
  const g = (n) => e[n].value;
  const dv = () => new DataView(e.memory.buffer);
  const i32 = (off) => dv().getInt32(off, true);
  const set = (off, v) => dv().setInt32(off, v, true);
  const b = {
    x: () => i32(g('BALL_X')), y: () => i32(g('BALL_Y')),
    vx: () => i32(g('BALL_VX')), vy: () => i32(g('BALL_VY')), state: () => i32(g('BALL_STATE')),
  };
  const s = {
    lives: () => i32(g('STATE_LIVES')), score: () => i32(g('STATE_SCORE')),
    screen: () => i32(g('STATE_SCREEN')), events: () => i32(g('STATE_EVENTS')),
    paddleX: () => i32(g('PADDLE_X')), paddleW: () => i32(g('PADDLE_W')),
  };
  const playing = () => { e.tick(ACTION); e.tick(NONE); };
  const fly = (x, y, vx, vy) => {
    set(g('BALL_X'), x); set(g('BALL_Y'), y); set(g('BALL_VX'), vx); set(g('BALL_VY'), vy);
    set(g('BALL_STATE'), g('BALL_FLYING'));
  };
  const force = (name) => set(g('STATE_SCREEN'), g(`SCREEN_${name}`));
  /** Drop the ball beside the paddle (x = 250 px) until the tick that loses it. Returns that tick's events. */
  const loseBall = () => {
    fly(250 * FP, 100 * FP, 0, 3 * FP);
    for (let i = 0; i < 200; i++) {
      e.tick(NONE);
      if (s.events() & g('EVT_LIFE_LOST')) return s.events();
    }
    throw new Error('ball never lost');
  };
  /** Drop a ball straight down onto the paddle at pixel x; returns after the PADDLE_HIT tick. */
  const bounceAt = (xpx) => {
    if (s.screen() === g('SCREEN_TITLE')) playing();
    fly(Math.round(xpx * FP), 200 * FP, 0, 3 * FP);
    for (let i = 0; i < 40; i++) {
      e.tick(NONE);
      if (s.events() & g('EVT_PADDLE_HIT')) return;
    }
    throw new Error(`no bounce at ${xpx}`);
  };
  return { e, g, i32, set, b, s, playing, fly, force, loseBall, bounceAt };
}

const hyp = (x, y) => Math.hypot(x, y);

// ---- layout ----

test('angle table is inside its region, read-only data, and symmetric', async () => {
  const { e, g, i32 } = await engine();
  assert.equal(g('ANGLES_OFFSET'), 1024);
  assert.ok(g('ANGLES_OFFSET') >= g('LEVELS_OFFSET') + g('LEVELS_SIZE'));
  assert.ok(g('ANGLES_OFFSET') + g('ANGLES_SIZE') <= 65536);
  assert.equal(g('ANGLE_ZONES') * 8, g('ANGLES_SIZE'));
  for (let z = 0; z < 16; z++) {
    const sin = i32(g('ANGLES_OFFSET') + z * 8), cos = i32(g('ANGLES_OFFSET') + z * 8 + 4);
    const mirror = 15 - z;
    assert.equal(sin, -i32(g('ANGLES_OFFSET') + mirror * 8), `sin ${z}`);
    assert.equal(cos, i32(g('ANGLES_OFFSET') + mirror * 8 + 4), `cos ${z}`);
    assert.ok(cos > 0, 'cos always positive: no horizontal bounce');
    assert.ok(Math.abs(hyp(sin, cos) - FP) <= 2, `unit length ${z}`);
    assert.notEqual(sin, 0);
  }
  e.init(3);                                             // init must not touch the table
  assert.equal(i32(g('ANGLES_OFFSET') + 15 * 8), 56756);
});

test('state fields and event ids are valid and distinct', async () => {
  const { g } = await engine();
  const f = ['STATE_TICK', 'STATE_RNG', 'STATE_SCREEN', 'STATE_PREV_INPUT', 'STATE_EVENTS', 'STATE_SCORE', 'STATE_LIVES'].map(g);
  assert.equal(new Set(f).size, f.length);
  for (const o of f) assert.ok(o % 4 === 0 && o + 4 <= g('STATE_SIZE'));
  const ev = ['PADDLE_HIT', 'WALL_HIT', 'BRICK_HIT', 'BRICK_DESTROYED', 'POWERUP_CAUGHT', 'LIFE_LOST', 'LEVEL_CLEAR', 'GAME_OVER', 'VICTORY']
    .map((n) => g(`EVT_${n}`));
  for (const v of ev) assert.equal(v & (v - 1), 0, 'single bit');
  assert.equal(new Set(ev).size, ev.length);
});

test('initial state: 3 lives, score 0, no events', async () => {
  const { g, s } = await engine();
  assert.equal(g('LIVES_START'), 3);
  assert.equal(s.lives(), 3);
  assert.equal(s.score(), 0);
  assert.equal(s.events(), 0);
});

// ---- paddle bounce ----

test('center hit goes up, close to vertical', async () => {
  const { b, bounceAt, g } = await engine();
  for (const x of [159.9, 160.1]) {
    const t = await engine();
    t.bounceAt(x);
    assert.ok(t.b.vy() < 0, 'upward');
    assert.ok(Math.abs(t.b.vx()) <= 3 * 4572 + 2,   // 3 px * sin 4 degrees
       `nearly vertical, vx=${t.b.vx()}`);
    assert.ok(-t.b.vy() >= 2.9 * FP);
  }
});

test('left hit goes left, right hit goes right', async () => {
  const L = await engine(); L.bounceAt(142);
  const R = await engine(); R.bounceAt(178);
  assert.ok(L.b.vx() < 0 && L.b.vy() < 0);
  assert.ok(R.b.vx() > 0 && R.b.vy() < 0);
  assert.equal(L.b.vx(), -R.b.vx());
  assert.equal(L.b.vy(), R.b.vy());
  assert.ok(Math.abs(L.b.vx() / FP + 3 * Math.sin(60 * Math.PI / 180)) < 0.001);   // outermost zone: 60 degrees
});

test('angle progression: each zone is steeper-to-flatter in order across the paddle', async () => {
  const vxs = [], vys = [];
  for (let z = 0; z < 16; z++) {
    const t = await engine();
    t.bounceAt(140 + (z + 0.5) * 2.5);                  // middle of zone z
    vxs.push(t.b.vx()); vys.push(t.b.vy());
  }
  for (let z = 1; z < 16; z++) assert.ok(vxs[z] > vxs[z - 1], `vx rises at zone ${z}`);
  for (let z = 0; z < 8; z++) assert.ok(vxs[z] < 0, `zone ${z} leftward`);
  for (let z = 8; z < 16; z++) assert.ok(vxs[z] > 0, `zone ${z} rightward`);
  for (let z = 1; z < 8; z++) assert.ok(vys[z] < vys[z - 1], `left half gets steeper toward center (${z})`);
  for (let z = 9; z < 16; z++) assert.ok(vys[z] > vys[z - 1], `right half gets flatter (${z})`);
  for (let z = 0; z < 16; z++) assert.equal(vxs[z], -vxs[15 - z], `symmetry ${z}`);
});

test('bounce is never horizontal-only, at any overlapping x including the paddle edges', async () => {
  const minVy = 3 * FP * 0.5 - 4;                        // cos 60 degrees * speed
  for (let x = 138.25; x <= 181.75; x += 0.25) {          // ball box overlaps the paddle from 138 to 182
    const t = await engine();
    t.bounceAt(x);
    assert.ok(t.b.vx() !== 0, `x=${x}`);
    assert.ok(t.b.vy() <= -minVy, `x=${x} vy=${t.b.vy()}`);
  }
});

test('bounce preserves canonical speed (3 px/tick) in every zone', async () => {
  for (let z = 0; z < 16; z++) {
    const t = await engine();
    t.bounceAt(140 + (z + 0.5) * 2.5);
    assert.ok(Math.abs(hyp(t.b.vx(), t.b.vy()) - 3 * FP) <= 4, `zone ${z}: ${hyp(t.b.vx(), t.b.vy())}`);
  }
});

test('bounce speed is canonical even when the ball arrived fast', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.fly(160 * FP, 205 * FP, 0, 6 * FP);
  for (let i = 0; i < 10 && !(t.s.events() & t.g('EVT_PADDLE_HIT')); i++) t.e.tick(NONE);
  assert.ok(t.s.events() & t.g('EVT_PADDLE_HIT'), 'fast ball bounced, no tunneling');
  assert.ok(Math.abs(hyp(t.b.vx(), t.b.vy()) - 3 * FP) <= 4);
});

test('ball is placed just above the paddle and does not collide again', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.bounceAt(150);
  assert.equal(t.b.state(), t.g('BALL_FLYING'));
  const py = t.i32(t.g('PADDLE_Y'));
  assert.equal(t.b.y() - HALF >= 0, true);
  let hits = 0, prevY = t.b.y();
  for (let i = 0; i < 20; i++) {
    t.e.tick(NONE);
    if (t.s.events() & t.g('EVT_PADDLE_HIT')) hits++;
    assert.ok(t.b.y() < prevY, `rising on tick ${i}`);
    prevY = t.b.y();
  }
  assert.equal(hits, 0, 'no repeat collision');
  assert.ok(prevY < py - HALF);
});

test('bounce tick: ball ends the tick at or above the paddle top and PADDLE_HIT is emitted once', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.fly(160 * FP, 219 * FP, 0, 3 * FP);
  let hitTicks = 0;
  for (let i = 0; i < 10; i++) {
    t.e.tick(NONE);
    if (t.s.events() & t.g('EVT_PADDLE_HIT')) {
      hitTicks++;
      assert.ok(t.b.y() + HALF <= t.i32(t.g('PADDLE_Y')), 'ball box is above the paddle');
    }
  }
  assert.equal(hitTicks, 1);
});

test('events last one tick', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.bounceAt(160);
  assert.ok(t.s.events() & t.g('EVT_PADDLE_HIT'));
  t.e.tick(NONE);
  assert.equal(t.s.events(), 0);
});

test('ball moving up through the paddle does not bounce', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.fly(160 * FP, 226 * FP, 0, -FP);
  t.e.tick(NONE);
  assert.equal(t.s.events() & t.g('EVT_PADDLE_HIT'), 0);
  assert.equal(t.b.vy(), -FP);
});

test('ball beside or below the paddle middle falls past instead of bouncing', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.fly(160 * FP, 228 * FP, 0, FP);                     // center below the paddle's vertical middle (227 px)
  t.e.tick(NONE);
  assert.equal(t.s.events() & t.g('EVT_PADDLE_HIT'), 0);
  assert.equal(t.b.vy(), FP);
});

test('ball beside the paddle does not bounce', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.fly(137.9 * FP, 222 * FP, 0, 2 * FP);              // right edge of the ball box at 139.9, paddle starts at 140
  t.e.tick(NONE);
  assert.equal(t.s.events() & t.g('EVT_PADDLE_HIT'), 0);
});

test('a moving paddle can be used to steer: hitting with the left part sends the ball left', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.e.step(10, RIGHT);                                  // paddle at 180..220
  assert.equal(t.s.paddleX(), 180 * FP);
  t.bounceAt(182);
  assert.ok(t.b.vx() < 0);
  t.bounceAt(218);
  assert.ok(t.b.vx() > 0);
});

test('sub-step displacement stays within 2 px across bounces', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  for (const x of [141, 150, 160, 170, 179]) t.bounceAt(x);
  assert.ok(t.i32(t.g('BALL_MAX_SUBSTEP')) <= 2 * FP);
});

test('autoplay: a paddle that tracks the ball keeps it alive for 20000 ticks', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.e.tick(ACTION); t.e.tick(NONE);                     // launch
  let hits = 0, lost = 0;
  for (let i = 0; i < 20000; i++) {
    const center = t.s.paddleX() + t.s.paddleW() / 2;
    const input = t.b.x() < center - 3 * FP ? LEFT : t.b.x() > center + 3 * FP ? RIGHT : NONE;
    t.e.tick(input);
    if (t.s.events() & t.g('EVT_PADDLE_HIT')) hits++;
    if (t.s.events() & t.g('EVT_LIFE_LOST')) lost++;
    const x = t.b.x(), y = t.b.y();
    assert.ok(x >= HALF && x <= 320 * FP - HALF && y >= HALF && y <= 240 * FP);
  }
  assert.equal(lost, 0);
  assert.equal(t.s.lives(), 3);
  assert.ok(hits > 50, `hits ${hits}`);
  assert.equal(t.e.memory.buffer.byteLength, 65536);
});

// ---- life loss ----

test('bottom exit decrements lives exactly once and emits LIFE_LOST on that tick only', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.fly(250 * FP, 100 * FP, 0, 3 * FP);
  let lossTicks = 0;
  for (let i = 0; i < 200; i++) {
    const before = t.s.lives();
    t.e.tick(NONE);
    if (t.s.events() & t.g('EVT_LIFE_LOST')) {
      lossTicks++;
      assert.equal(t.s.lives(), before - 1);
      assert.equal(t.s.events(), t.g('EVT_LIFE_LOST'), 'only LIFE_LOST (lives remain)');
    } else {
      assert.equal(t.s.lives(), before);
    }
  }
  assert.equal(lossTicks, 1);
  assert.equal(t.s.lives(), 2);
});

test('after a life loss the ball is stuck above the paddle and needs ACTION', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.e.step(10, LEFT);                                   // paddle moved off the start position
  const px = t.s.paddleX();
  t.loseBall();
  assert.equal(t.s.paddleX(), px, 'paddle is not reset by a life loss');
  assert.equal(t.b.state(), t.g('BALL_STUCK'));
  assert.equal(t.b.vx(), 0);
  assert.equal(t.b.vy(), 0);
  assert.equal(t.b.x(), px + t.s.paddleW() / 2);
  assert.equal(t.b.y(), 224 * FP - HALF);
  assert.equal(t.s.screen(), t.g('SCREEN_PLAYING'));
  t.e.step(120, NONE);
  assert.equal(t.b.state(), t.g('BALL_STUCK'), 'stays put without input');
  t.e.step(10, RIGHT);
  assert.equal(t.b.x(), t.s.paddleX() + t.s.paddleW() / 2, 'follows the paddle');
  t.e.tick(ACTION);
  assert.equal(t.b.state(), t.g('BALL_FLYING'));
});

test('ACTION held through a life loss does not relaunch', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.e.tick(ACTION);                                      // launch, key stays down
  t.fly(250 * FP, 100 * FP, 0, 3 * FP);
  for (let i = 0; i < 100 && t.s.lives() === 3; i++) t.e.tick(ACTION);
  assert.equal(t.s.lives(), 2);
  t.e.step(60, ACTION);
  assert.equal(t.b.state(), t.g('BALL_STUCK'));
});

test('three life losses end the game; GAME_OVER is emitted on the last one only', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  const first = t.loseBall();
  assert.equal(first & t.g('EVT_GAME_OVER'), 0);
  const second = t.loseBall();
  assert.equal(second & t.g('EVT_GAME_OVER'), 0);
  assert.equal(t.s.lives(), 1);
  assert.equal(t.s.screen(), t.g('SCREEN_PLAYING'));
  const third = t.loseBall();
  assert.equal(third, t.g('EVT_LIFE_LOST') | t.g('EVT_GAME_OVER'));
  assert.equal(t.s.lives(), 0);
  assert.equal(t.s.screen(), t.g('SCREEN_GAME_OVER'));
  assert.equal(t.b.state(), t.g('BALL_EXITED'));
});

test('no repeated life loss after game over, and lives never go negative', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.loseBall(); t.loseBall(); t.loseBall();
  for (let i = 0; i < 500; i++) {
    t.e.tick(i % 3 ? NONE : LEFT);
    assert.equal(t.s.lives(), 0);
    assert.equal(t.s.events() & (t.g('EVT_LIFE_LOST') | t.g('EVT_GAME_OVER')), 0);
    assert.equal(t.s.screen(), t.g('SCREEN_GAME_OVER'));
  }
});

test('no life is lost while the ball is EXITED and the engine keeps ticking', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.set(t.g('STATE_LIVES'), 2);
  t.fly(100 * FP, 245 * FP, 0, 0);
  t.set(t.g('BALL_STATE'), t.g('BALL_EXITED'));
  t.e.step(200, NONE);
  assert.equal(t.s.lives(), 2);
});

test('life loss clears temporary effect fields', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.set(t.g('PADDLE_WIDE_TIMER'), 50);
  t.set(t.g('PADDLE_W'), 60 * FP);
  t.set(t.g('PADDLE_TARGET_W'), 60 * FP);
  t.loseBall();
  assert.equal(t.i32(t.g('PADDLE_WIDE_TIMER')), 0);
  assert.equal(t.s.paddleW(), t.g('PADDLE_BASE_W'));
  assert.equal(t.i32(t.g('PADDLE_TARGET_W')), t.g('PADDLE_BASE_W'));
});

test('life loss does not change the score', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.set(t.g('STATE_SCORE'), 123);
  t.loseBall();
  assert.equal(t.s.score(), 123);
});

// ---- new-game reset ----

test('starting from TITLE resets score, lives, paddle, ball and effects', async () => {
  const t = await engine();
  t.set(t.g('STATE_SCORE'), 999);
  t.set(t.g('STATE_LIVES'), 1);
  t.set(t.g('PADDLE_X'), 10 * FP);
  t.set(t.g('PADDLE_W'), 80 * FP);
  t.set(t.g('PADDLE_WIDE_TIMER'), 9);
  t.fly(5 * FP, 5 * FP, FP, FP);
  t.e.tick(ACTION);
  assert.equal(t.s.screen(), t.g('SCREEN_PLAYING'));
  assert.equal(t.s.score(), 0);
  assert.equal(t.s.lives(), 3);
  assert.equal(t.s.paddleX(), 140 * FP);
  assert.equal(t.s.paddleW(), 40 * FP);
  assert.equal(t.i32(t.g('PADDLE_WIDE_TIMER')), 0);
  assert.equal(t.b.state(), t.g('BALL_STUCK'));
  assert.equal(t.b.x(), 160 * FP);
  assert.equal(t.b.y(), 222 * FP);
  assert.equal(t.b.vx(), 0);
  assert.equal(t.b.vy(), 0);
});

test('restarting after GAME_OVER via real play works and gives a clean game', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.e.step(7, LEFT);
  t.set(t.g('STATE_SCORE'), 50);
  t.loseBall(); t.loseBall(); t.loseBall();
  assert.equal(t.s.screen(), t.g('SCREEN_GAME_OVER'));
  t.e.tick(ACTION); t.e.tick(NONE);                      // -> TITLE
  assert.equal(t.s.screen(), t.g('SCREEN_TITLE'));
  assert.equal(t.s.lives(), 0, 'old result stays visible on the title until a new game starts');
  t.e.tick(ACTION); t.e.tick(NONE);                      // -> PLAYING
  assert.equal(t.s.screen(), t.g('SCREEN_PLAYING'));
  assert.equal(t.s.lives(), 3);
  assert.equal(t.s.score(), 0);
  assert.equal(t.s.paddleX(), 140 * FP);
  assert.equal(t.b.state(), t.g('BALL_STUCK'));
  assert.equal(t.b.x(), 160 * FP);
  t.e.tick(ACTION);                                      // can launch and play
  assert.equal(t.b.state(), t.g('BALL_FLYING'));
});

test('starting a new game after VICTORY works', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.e.tick(ACTION); t.e.tick(NONE);                      // launched
  t.set(t.g('STATE_SCORE'), 4000);
  t.set(t.g('STATE_LIVES'), 2);
  t.force('VICTORY');
  t.e.tick(ACTION); t.e.tick(NONE);
  assert.equal(t.s.screen(), t.g('SCREEN_TITLE'));
  t.e.tick(ACTION); t.e.tick(NONE);
  assert.equal(t.s.screen(), t.g('SCREEN_PLAYING'));
  assert.equal(t.s.score(), 0);
  assert.equal(t.s.lives(), 3);
  assert.equal(t.b.state(), t.g('BALL_STUCK'));
});

test('previous-input edge state is kept, so a held ACTION never launches or restarts', async () => {
  const t = await engine();
  t.e.step(60, ACTION);                                  // start game and keep holding
  assert.equal(t.s.screen(), t.g('SCREEN_PLAYING'));
  assert.equal(t.b.state(), t.g('BALL_STUCK'));
  assert.equal(t.i32(t.g('STATE_PREV_INPUT')), ACTION);
  t.force('GAME_OVER');
  t.e.tick(NONE);
  t.e.tick(ACTION);                                      // -> TITLE
  t.e.step(60, ACTION);                                  // held: stays on TITLE
  assert.equal(t.s.screen(), t.g('SCREEN_TITLE'));
  t.e.tick(NONE);
  t.e.step(5, ACTION);                                   // fresh press starts a game, no launch
  assert.equal(t.s.screen(), t.g('SCREEN_PLAYING'));
  assert.equal(t.b.state(), t.g('BALL_STUCK'));
});

test('new game does not touch the PRNG; the stream continues deterministically', async () => {
  const t = await engine(77);
  t.e.rng_next(); t.e.rng_next();
  const r = t.i32(t.g('STATE_RNG'));
  t.e.tick(ACTION);                                      // new game
  assert.equal(t.i32(t.g('STATE_RNG')), r);
  t.force('GAME_OVER');
  t.e.tick(NONE); t.e.tick(ACTION); t.e.tick(NONE); t.e.tick(ACTION);
  assert.equal(t.i32(t.g('STATE_RNG')), r, 'restart did not reseed or advance');
  assert.notEqual(t.i32(t.g('STATE_RNG')), 77);
});

test('events are cleared when a new game starts', async () => {
  const t = await engine();
  t.set(t.g('STATE_EVENTS'), 0xff);
  t.e.tick(ACTION);
  assert.equal(t.s.events(), 0);
});

test('init(seed) fully re-initializes: TITLE, 3 lives, fresh paddle and ball, new PRNG seed', async () => {
  const t = await engine();
  t.e.tick(ACTION); t.e.tick(NONE);
  t.loseBall();
  t.e.step(5, LEFT);
  t.e.init(9);
  assert.equal(t.s.screen(), t.g('SCREEN_TITLE'));
  assert.equal(t.s.lives(), 3);
  assert.equal(t.s.score(), 0);
  assert.equal(t.s.paddleX(), 140 * FP);
  assert.equal(t.b.state(), t.g('BALL_STUCK'));
  assert.equal(t.i32(t.g('STATE_RNG')), 9);
  assert.equal(t.i32(t.g('STATE_PREV_INPUT')), 0);
});

// ---- determinism and memory ----

function scripted(seed, ticks, e) {
  let s = seed;
  for (let i = 0; i < ticks; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    e.tick((s >>> 16) & 15);
  }
}
const stateHash = (e) =>
  createHash('sha256').update(new Uint8Array(e.memory.buffer, 0, e.LEVELS_OFFSET.value)).digest('hex');

test('whole-game determinism: same seed and inputs give identical state, including restarts', async () => {
  const a = await engine(5), c = await engine(5);
  scripted(2024, 30000, a.e);
  scripted(2024, 30000, c.e);
  assert.equal(stateHash(a.e), stateHash(c.e));
  const d = await engine(6);
  scripted(2024, 30000, d.e);
  assert.notEqual(a.i32(a.g('STATE_RNG')), d.i32(d.g('STATE_RNG')));
});

test('scripted soak: invariants hold on every tick and memory outside gameplay regions is untouched', async () => {
  const t = await engine(3);
  const end = t.g('BRICKS_OFFSET') + t.g('BRICKS_SIZE');
  const outside = () => createHash('sha256').update(new Uint8Array(t.e.memory.buffer, end)).digest('hex');
  const before = outside();
  let s = 8;
  let games = 0, bounces = 0;
  for (let i = 0; i < 60000; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    t.e.tick((s >>> 16) & 15);
    const lives = t.s.lives();
    assert.ok(lives >= 0 && lives <= 3, `lives ${lives}`);
    if (t.s.screen() === t.g('SCREEN_GAME_OVER')) assert.equal(lives, 0);
    if (t.s.screen() === t.g('SCREEN_PLAYING')) assert.ok(lives >= 1);
    assert.ok(t.s.paddleX() >= 0 && t.s.paddleX() + t.s.paddleW() <= 320 * FP);
    if (t.s.events() & t.g('EVT_GAME_OVER')) games++;
    if (t.s.events() & t.g('EVT_PADDLE_HIT')) bounces++;
  }
  assert.ok(games >= 1 || bounces >= 1);
  assert.equal(outside(), before);
  assert.equal(t.e.memory.buffer.byteLength, 65536);
});
