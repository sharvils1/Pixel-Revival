// Shared test infrastructure for the T10 hardening tests: a Sim that wraps one engine instance, checks invariants
// after EVERY tick against the previous tick's memory, and records coverage. Test code only; it never changes
// game state (the engine is driven through init() and tick() alone).
import assert from 'node:assert/strict';
import { loadEngine } from './helpers.mjs';

export const FP = 65536;
export const NONE = 0, LEFT = 1, RIGHT = 2, ACTION = 4, PAUSE = 8;
export const SPEEDS = [196608, 229376, 262144, 294912, 327680];
export const SLOWED = SPEEDS.map((s) => Math.floor((s * 70) / 100));
export const DESTRUCTIBLE = [39, 49, 39, 52, 69];
export const INDESTRUCTIBLE = [0, 0, 14, 7, 10];
const SNAP = 1152;                  // everything below the free area: STATE .. ANGLES
const TOUGH = 0x22, TOUGH1 = 0x21, NORMAL = 0x11, INDEST = 0x3f;
const COLS = 13, ROWS = 10;

export function xorshift32(x) {
  x = (x ^ (x << 13)) >>> 0; x = (x ^ (x >>> 17)) >>> 0; x = (x ^ (x << 5)) >>> 0;
  return x;
}

/** Read every exported global (the engine's constants and field offsets) into a plain object. */
function exportsOf(e) {
  const O = {};
  for (const [k, v] of Object.entries(e)) if (v instanceof WebAssembly.Global) O[k] = v.value;
  return O;
}

export class Sim {
  constructor(e, seed, { checks = true } = {}) {
    this.e = e; this.seed = seed; this.checks = checks;
    this.O = exportsOf(e);
    this.cov = {
      ticks: 0, newGames: 0, gameOvers: 0, victories: 0, levelClears: 0, lifeLosses: 0, pauses: 0, resumes: 0,
      bricksDestroyed: 0, drops: [0, 0, 0], lostDrops: 0, caught: [0, 0, 0], lifeFallbacks: 0, paddleHits: 0, wallHits: 0,
      maxLevel: 0, maxLives: 0, wideSeen: 0, slowSeen: 0, screens: new Set(), titleReturns: 0,
    };
    this.init(seed);
  }

  init(seed) {
    this.e.init(seed);
    this.seed = seed;
    this.snap = this.take();
    this._count = undefined;
    this.base = this.snap.u8.slice(0);          // for read-only region comparison
    this.sawFree = this.freeHash();
    this.inputs = 0;
  }

  take() {
    const u8 = new Uint8Array(this.e.memory.buffer.slice(0, SNAP));
    return { u8, dv: new DataView(u8.buffer) };
  }
  get(s, off) { return s.dv.getInt32(off, true); }
  freeHash() {
    // The unused tail of the page must stay all zero.
    const m = new Uint8Array(this.e.memory.buffer, SNAP);
    for (let i = 0; i < m.length; i++) if (m[i] !== 0) return i + SNAP;
    return 0;
  }

  // ---- convenience readers on the latest snapshot ----
  v(name) { return this.get(this.snap, this.O[name]); }
  board(s = this.snap) { return Array.from(s.u8.slice(this.O.BRICKS_OFFSET, this.O.BRICKS_OFFSET + 130)); }
  template(level, s = this.snap) { return Array.from(s.u8.slice(this.O.LEVELS_OFFSET + level * 136, this.O.LEVELS_OFFSET + level * 136 + 130)); }
  caps(s = this.snap) {
    return [0, 1, 2, 3].map((i) => {
      const a = this.O.CAPS_OFFSET + i * 16;
      return { active: this.get(s, a), type: this.get(s, a + 4), x: this.get(s, a + 8), y: this.get(s, a + 12) };
    });
  }

  tick(input) {
    const prev = this.snap;
    this.e.tick(input);
    this.snap = this.take();
    this.inputs = input;
    if (this.checks) this.check(prev, this.snap, input);
    return this.snap;
  }

  // ---------------------------------------------------------------- invariants
  check(p, s, input) {
    const O = this.O, g = (sn, n) => this.get(sn, O[n]), c = this.cov;
    const at = (msg) => `seed ${this.seed} tick ${c.ticks}: ${msg}`;
    c.ticks++;
    assert.equal(this.e.memory.buffer.byteLength, 65536, at('memory size'));

    // counters and inputs
    assert.equal(g(s, 'STATE_TICK') >>> 0, (g(p, 'STATE_TICK') + 1) >>> 0, at('tick counter advances by exactly 1'));
    assert.equal(g(s, 'STATE_PREV_INPUT'), input & 15, at('previous input'));

    // read-only and unused memory never change
    for (const [a, b] of [[O.LEVELS_OFFSET - 2, O.LEVELS_OFFSET + O.LEVELS_SIZE + 20], [O.ANGLES_OFFSET, O.ANGLES_OFFSET + O.ANGLES_SIZE]]) {
      assert.ok(Buffer.compare(s.u8.subarray(a, b), this.base.subarray(a, b)) === 0, at(`bytes ${a}..${b} changed`));
    }
    for (const [a, b] of [[O.STATE_OFFSET + 44, O.STATE_OFFSET + 64], [O.PADDLE_OFFSET + 20, O.PADDLE_OFFSET + 32], [O.BALL_OFFSET + 28, O.BALL_OFFSET + 32]]) {
      for (let i = a; i < b; i++) assert.equal(s.u8[i], 0, at(`reserved byte ${i} is not 0`));
    }

    // screen
    const ps = g(p, 'STATE_SCREEN'), ss = g(s, 'STATE_SCREEN');
    const S = { T: O.SCREEN_TITLE, P: O.SCREEN_PLAYING, Z: O.SCREEN_PAUSED, L: O.SCREEN_LEVEL_CLEAR, G: O.SCREEN_GAME_OVER, V: O.SCREEN_VICTORY };
    const legal = new Set([
      `${S.T}>${S.T}`, `${S.T}>${S.P}`, `${S.P}>${S.P}`, `${S.P}>${S.Z}`, `${S.P}>${S.L}`, `${S.P}>${S.G}`, `${S.P}>${S.V}`,
      `${S.Z}>${S.Z}`, `${S.Z}>${S.P}`, `${S.Z}>${S.L}`, `${S.Z}>${S.G}`, `${S.Z}>${S.V}`,   // resuming runs that tick's gameplay, which may end the game or level
      `${S.L}>${S.L}`, `${S.L}>${S.P}`, `${S.G}>${S.G}`, `${S.G}>${S.T}`, `${S.V}>${S.V}`, `${S.V}>${S.T}`,
    ]);
    assert.ok(legal.has(`${ps}>${ss}`), at(`illegal screen transition ${ps} -> ${ss}`));
    c.screens.add(ss);
    const newGame = ps === S.T && ss === S.P;
    const pressedAction = (input & ACTION) && !(g(p, 'STATE_PREV_INPUT') & ACTION);
    const pressedPause = (input & PAUSE) && !(g(p, 'STATE_PREV_INPUT') & PAUSE);
    if (ps !== ss) {
      // the transition must have been caused by the documented input edge or by gameplay
      if (ps === S.T) assert.ok(pressedAction, at('TITLE needs an ACTION edge'));
      if (ps === S.G || ps === S.V) assert.ok(pressedAction && ss === S.T, at('terminal screens leave on an ACTION edge'));
      if (ps === S.Z) assert.ok(pressedPause, at('PAUSED needs a PAUSE edge'));
      if (ss === S.Z) assert.ok(pressedPause, at('PAUSE edge'));
      if (ps === S.L) assert.equal(g(p, 'STATE_LEVEL_TIMER'), 1, at('LEVEL_CLEAR ends when its timer reaches 0'));
    }
    // Did the paddle / power-up / ball logic run this tick? They run when the screen AFTER the input transition is PLAYING.
    const levelLoaded = ps === S.L && ss === S.P;
    const ran = (ps === S.P && !pressedPause) || (ps === S.Z && pressedPause) || newGame || levelLoaded;
    if (!ran) assert.equal(g(s, 'STATE_EVENTS'), 0, at('no events when the game logic does not run'));
    if (ps === S.T && ss === S.P) c.newGames++;
    if (ss === S.G && ps !== S.G) c.gameOvers++;
    if (ss === S.V && ps !== S.V) c.victories++;
    if (ss === S.Z && ps === S.P) c.pauses++;
    if (ss === S.P && ps === S.Z) c.resumes++;
    if (ss === S.T && ps !== S.T) c.titleReturns++;

    // events
    const ev = g(s, 'STATE_EVENTS');
    const known = ['PADDLE_HIT', 'WALL_HIT', 'BRICK_HIT', 'BRICK_DESTROYED', 'POWERUP_CAUGHT', 'LIFE_LOST', 'LEVEL_CLEAR', 'GAME_OVER', 'VICTORY'].reduce((m, n) => m | O[`EVT_${n}`], 0);
    assert.equal(ev & ~known, 0, at('unknown event bit'));
    const has = (n) => (ev & O[`EVT_${n}`]) !== 0;
    if (has('PADDLE_HIT')) c.paddleHits++;
    if (has('WALL_HIT')) c.wallHits++;
    if (has('LEVEL_CLEAR')) { c.levelClears++; assert.equal(ss, S.L); assert.equal(g(s, 'STATE_LEVEL_TIMER'), 60); }
    if (has('VICTORY')) { assert.equal(ss, S.V); assert.equal(g(s, 'STATE_LEVEL'), 4); assert.ok(!has('LEVEL_CLEAR')); }
    if (has('GAME_OVER')) { assert.equal(ss, S.G); assert.equal(g(s, 'STATE_LIVES'), 0); assert.ok(has('LIFE_LOST')); }
    // (the PAUSE-resume tick runs gameplay, so it may carry events even though both of its screens are not PLAYING)

    // level, timers
    const lvlP = g(p, 'STATE_LEVEL'), lvl = g(s, 'STATE_LEVEL');
    assert.ok(lvl >= 0 && lvl <= 4, at('level range'));
    c.maxLevel = Math.max(c.maxLevel, lvl);
    if (levelLoaded) assert.equal(lvl, lvlP + 1, at('next level'));
    else if (newGame) assert.equal(lvl, 0, at('new game starts on level 1'));
    else assert.equal(lvl, lvlP, at('level changes only on load'));
    const lt = g(s, 'STATE_LEVEL_TIMER');
    assert.ok(lt >= 0 && lt <= 60, at('level timer range'));
    assert.equal(lt > 0, ss === S.L, at('level timer is running exactly during LEVEL_CLEAR'));
    if (ps === S.L && ss === S.L) assert.equal(lt, g(p, 'STATE_LEVEL_TIMER') - 1, at('level timer counts down'));

    // lives and score
    const lives = g(s, 'STATE_LIVES'), livesP = g(p, 'STATE_LIVES');
    const score = g(s, 'STATE_SCORE'), scoreP = g(p, 'STATE_SCORE');
    assert.ok(lives >= 0 && lives <= 5, at('lives range'));
    c.maxLives = Math.max(c.maxLives, lives);
    if (ss === S.P || ss === S.Z || ss === S.L) assert.ok(lives >= 1, at('alive while playing'));
    if (ss === S.G) assert.equal(lives, 0);
    assert.ok(score >= 0, at('score sign'));
    if (has('LIFE_LOST')) c.lifeLosses++;
    if (newGame) {
      assert.equal(lives, 3, at('new game lives'));
      assert.equal(score, 0, at('new game score'));
    }

    // bricks
    // Fast path: when the 130 board bytes did not change (and no board was loaded) the detailed per-cell checks of
    // the previous tick still hold, so only the cheap count comparison is repeated.
    let destroyed = 0, brickPoints = 0, damaged = 0;
    const brickBytes = (sn) => sn.u8.subarray(O.BRICKS_OFFSET, O.BRICKS_OFFSET + 130);
    const unchanged = !levelLoaded && !newGame && this._count !== undefined && Buffer.compare(brickBytes(p), brickBytes(s)) === 0;
    if (!unchanged) {
      const bp = this.board(p), bs = this.board(s), tpl = this.template(lvl, s);
      for (const v of bs) assert.ok([0, NORMAL, TOUGH1, TOUGH, INDEST].includes(v), at(`brick byte ${v}`));
      if (levelLoaded || newGame) {
        assert.deepEqual(bs, tpl, at('a loaded board equals its level record'));
      } else {
        for (let k = 0; k < 130; k++) {
          const a = bp[k], b = bs[k];
          if (a === b) continue;
          if ((a === NORMAL && b === 0)) { destroyed++; brickPoints += 10; }
          else if ((a === TOUGH1 || a === TOUGH) && b === 0) { destroyed++; brickPoints += 20; }   // 0x22 -> 0 means two hits in one tick
          else if (a === TOUGH && b === TOUGH1) damaged++;
          else assert.fail(at(`illegal brick change ${a.toString(16)} -> ${b.toString(16)} at ${k}`));
          assert.ok(ran, at('bricks change only while the game logic runs'));
        }
        for (let k = 0; k < 130; k++) assert.ok(bs[k] === 0 || bs[k] === tpl[k] || (tpl[k] === TOUGH && bs[k] === TOUGH1), at(`cell ${k} is not derived from the level record`));
      }
      assert.equal(bs.filter((v) => v === INDEST).length, INDESTRUCTIBLE[lvl], at('indestructible bricks are permanent'));
      this._count = bs.filter((v) => v === NORMAL || v === TOUGH || v === TOUGH1).length;
    }
    const count = this._count;
    assert.equal(g(s, 'STATE_BRICKS_LEFT'), count, at('BRICKS_LEFT matches the board'));
    assert.ok(count <= DESTRUCTIBLE[lvl], at('count bound'));
    assert.equal(has('BRICK_DESTROYED'), destroyed > 0, at('BRICK_DESTROYED event'));
    if (destroyed + damaged > 0) assert.ok(has('BRICK_HIT'));
    c.bricksDestroyed += destroyed;
    assert.ok(destroyed <= 3, at('at most one brick per sub-step, 3 sub-steps'));

    // score: exact accounting
    if (!newGame) {
      const delta = score - scoreP;
      const extra = delta - brickPoints;
      assert.ok(extra >= 0 && extra % 50 === 0, at(`score delta ${delta} vs bricks ${brickPoints}`));
      if (extra > 0) { assert.ok(has('POWERUP_CAUGHT') && livesP >= 4, at('50 point fallback needs a catch at the cap')); c.lifeFallbacks += extra / 50; }
    }

    // power-up RNG: exact number of draws, and the capsules those draws create
    const r0 = g(p, 'STATE_RNG') >>> 0, r1 = g(s, 'STATE_RNG') >>> 0;
    const drew = !(levelLoaded || newGame) ? destroyed : 0;
    let st = r0;
    const expTypes = [];
    for (let i = 0; i < drew; i++) {
      st = xorshift32(st);
      if ((st & 7) === 0) { st = xorshift32(st); expTypes.push(st % 3); }
    }
    assert.equal(r1, st, at(`PRNG draws: ${drew} brick(s) destroyed must consume exactly their draws`));
    if (drew === 0) assert.equal(r1, r0, at('no brick destroyed: no PRNG draw'));
    const cp = this.caps(p), cs = this.caps(s);
    const reset = newGame || levelLoaded || has('LIFE_LOST');
    const cont = cs.map((q, i) => q.active && cp[i].active && cp[i].type === q.type && cp[i].x === q.x && q.y === cp[i].y + 98304);
    const fresh = cs.filter((q, i) => q.active && !cont[i]);
    if (!reset) {
      if (ran) {
        for (const q of fresh) c.drops[q.type]++;
        const got = fresh.map((q) => q.type).sort();
        const want = [...expTypes].sort();
        if (got.length === want.length) assert.deepEqual(got, want, at('capsule types follow the PRNG'));
        else {
          assert.ok(got.length < want.length, at('more capsules than draws'));
          assert.equal(cs.filter((q) => q.active).length, 4, at('a drop is only lost when all four slots are busy'));
          c.lostDrops += want.length - got.length;
        }
      } else {
        assert.ok(Buffer.compare(s.u8.subarray(O.CAPS_OFFSET, O.CAPS_OFFSET + O.CAPS_SIZE), p.u8.subarray(O.CAPS_OFFSET, O.CAPS_OFFSET + O.CAPS_SIZE)) === 0, at('capsules are frozen while the game logic does not run'));
      }
    }
    for (const q of cs) {
      assert.ok(q.active === 0 || q.active === 1, at('capsule flag'));
      if (q.active) {
        assert.ok(q.type >= 0 && q.type <= 2, at('capsule type'));
        assert.ok(q.x >= 0 && q.x + 12 * FP <= 320 * FP, at('capsule x'));
        assert.ok(q.y >= 0 && q.y < 240 * FP, at('capsule y'));
      }
    }

    // paddle and effects
    const pw = g(s, 'PADDLE_W'), pxl = g(s, 'PADDLE_X'), wide = g(s, 'PADDLE_WIDE_TIMER'), slow = g(s, 'STATE_SLOW_TIMER');
    const widieP = g(p, 'PADDLE_WIDE_TIMER'), slowP = g(p, 'STATE_SLOW_TIMER');
    assert.ok(pw === 40 * FP || pw === 64 * FP, at('paddle width'));
    assert.equal(pw === 64 * FP, wide > 0, at('wide width follows its timer'));
    assert.equal(g(s, 'PADDLE_TARGET_W'), pw, at('target width'));
    assert.ok(pxl >= 0 && pxl + pw <= 320 * FP, at('paddle in the field'));
    assert.equal(g(s, 'PADDLE_Y'), 224 * FP);
    if (g(p, 'PADDLE_W') === pw && !ran) assert.equal(pxl, g(p, 'PADDLE_X'), at('paddle only moves on PLAYING'));
    if (g(p, 'PADDLE_W') === pw && ran && !newGame) assert.ok(Math.abs(pxl - g(p, 'PADDLE_X')) <= 4 * FP, at('paddle speed'));
    for (const [name, now, before, countsAsCaught] of [['wide', wide, widieP, 1], ['slow', slow, slowP, 1]]) {
      assert.ok(now >= 0 && now <= 600, at(`${name} timer range`));
      if (reset) assert.equal(now, 0, at(`${name} timer cleared by reset`));
      else if (ran && has('POWERUP_CAUGHT') && now === 600) { /* restarted by a catch */ }
      else if (ran) assert.equal(now, Math.max(before - 1, 0), at(`${name} timer counts down 1 per PLAYING tick`));
      else assert.equal(now, before, at(`${name} timer frozen off PLAYING`));
    }
    if (wide === 600) c.wideSeen++;
    if (slow === 600) c.slowSeen++;
    if (has('POWERUP_CAUGHT')) {
      assert.ok(ran, at('catches only while the game logic runs'));
      const lifeUp = lives === livesP + 1 && !has('LIFE_LOST');
      if (wide === 600) c.caught[0]++;
      if (slow === 600) c.caught[1]++;
      if (lifeUp || (score - scoreP - brickPoints) > 0) c.caught[2]++;
    }
    if (!newGame) {
      if (lives > livesP) assert.ok(has('POWERUP_CAUGHT') && lives === livesP + 1, at('lives only rise by one through Extra Life'));
      if (lives < livesP) assert.ok(has('LIFE_LOST') && lives === livesP - 1, at('a life is lost exactly once'));
    }
    // ball
    const bst = g(s, 'BALL_STATE'), bx = g(s, 'BALL_X'), by = g(s, 'BALL_Y'), vx = g(s, 'BALL_VX'), vy = g(s, 'BALL_VY');
    assert.ok(bst >= 0 && bst <= 2, at('ball state'));
    const speed = Math.hypot(vx, vy);
    assert.ok(speed <= 6 * FP, at(`ball speed ${speed / FP} px/tick exceeds the cap`));
    const sub = g(s, 'BALL_SUBSTEPS');
    assert.ok(sub >= 0 && sub <= 3, at('sub-step count'));
    assert.ok(g(s, 'BALL_MAX_SUBSTEP') <= 2 * FP, at('per-axis sub-step displacement'));
    if (bst === O.BALL_FLYING) {
      assert.ok(bx >= 2 * FP && bx <= 318 * FP && by >= 2 * FP && by - 2 * FP < 240 * FP, at(`ball inside the field (${bx / FP}, ${by / FP})`));
      const want = slow > 0 ? SLOWED[lvl] : SPEEDS[lvl];
      assert.ok(Math.abs(speed - want) <= 8, at(`ball speed ${speed} vs ${want} (slow ${slow}, level ${lvl})`));
    }
    if (bst === O.BALL_STUCK) {
      assert.equal(vx, 0); assert.equal(vy, 0);
      assert.equal(bx, pxl + (pw >>> 1), at('stuck ball is centered on the paddle'));
      assert.equal(by, 224 * FP - 2 * FP, at('stuck ball sits on the paddle'));
    }
    if (bst === O.BALL_EXITED) assert.ok(ss === S.G || ss === S.T, at('an exited ball only exists after game over'));

    // inactive screens freeze all gameplay memory
    if (ps === ss && ps !== S.P) {
      for (const [a, b] of [[O.PADDLE_OFFSET, O.PADDLE_OFFSET + O.PADDLE_SIZE], [O.BALL_OFFSET, O.BALL_OFFSET + O.BALL_SIZE], [O.CAPS_OFFSET, O.CAPS_OFFSET + O.CAPS_SIZE], [O.BRICKS_OFFSET, O.BRICKS_OFFSET + O.BRICKS_SIZE]]) {
        assert.ok(Buffer.compare(s.u8.subarray(a, b), p.u8.subarray(a, b)) === 0, at(`gameplay bytes ${a}..${b} changed on inactive screen ${ss}`));
      }
      for (const n of ['STATE_RNG', 'STATE_SCORE', 'STATE_LIVES', 'STATE_BRICKS_LEFT', 'STATE_LEVEL', 'STATE_SLOW_TIMER']) assert.equal(g(s, n), g(p, n), at(`${n} changed on inactive screen`));
    }
  }
}

export async function makeSim(seed, opts) {
  const e = await loadEngine();
  return new Sim(e, seed, opts);
}

/** Reproducible pseudo-random numbers for test drivers (not the engine's PRNG). */
export function lcg(seed) {
  let s = (seed ^ 0x9e3779b9) >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s >>> 8; };
}

/**
 * A scripted player that reads the engine's memory like a human reads the screen:
 * starts games, launches, tracks the ball with a varying aim, pauses now and then, deliberately misses in
 * "chaos" phases to lose lives, and presses ACTION at game over / victory to start over.
 */
export function autoplayer(sim, { chaos = true, pauses = true } = {}) {
  const O = sim.O;
  const rnd = lcg(sim.seed);
  let aim = 0, pauseHold = 0, k = 0, prevPause = false;
  return () => {
    k++;
    const s = sim.snap;
    const screen = sim.get(s, O.STATE_SCREEN);
    const ev = sim.get(s, O.STATE_EVENTS);
    if (ev & O.EVT_PADDLE_HIT) aim = ((rnd() % 33) - 16) * FP;
    let input = NONE;
    if (screen === O.SCREEN_TITLE || screen === O.SCREEN_GAME_OVER || screen === O.SCREEN_VICTORY) {
      input = (k & 1) ? ACTION : NONE;
    } else if (screen === O.SCREEN_PAUSED) {
      if (pauseHold-- <= 0 && !prevPause) { input = PAUSE; prevPause = true; return input; }
      input = NONE;
    } else if (screen === O.SCREEN_LEVEL_CLEAR) {
      input = [LEFT, RIGHT, ACTION, PAUSE, LEFT | ACTION, NONE][rnd() % 6];   // junk that must be ignored
    } else {
      if (pauses && k % 2500 === 1200 && !prevPause) { pauseHold = 80; prevPause = true; return PAUSE; }
      const ballState = sim.get(s, O.BALL_STATE);
      const bx = sim.get(s, O.BALL_X);
      const center = sim.get(s, O.PADDLE_X) + (sim.get(s, O.PADDLE_W) >>> 1) - aim;
      if (chaos && k % 4000 < 160) input = (k & 512) ? RIGHT : LEFT;                         // wander off: lose the ball
      else if (ballState === O.BALL_STUCK) input = (k & 1) ? ACTION : NONE;
      else input = bx < center - 3 * FP ? LEFT : bx > center + 3 * FP ? RIGHT : NONE;
    }
    prevPause = false;
    return input;
  };
}
