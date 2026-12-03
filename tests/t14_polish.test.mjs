// T14: final polish. Corner collision accuracy, level balance, high score, cosmetic effects, audio levels, presentation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HighScore, STORAGE_KEY, parseStored, browserStorage } from '../src/web/highscore.js';
import { Effects } from '../src/web/effects.js';
import { draw, screenLines } from '../src/web/render.js';
import { mockCtx } from './canvas_mock.mjs';
import { proofRows, EngineView } from '../src/web/view.js';
import { SOUNDS } from '../src/web/audio.js';
import { SKILLS, playLevel } from '../scripts/playtest.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FP = 65536;
const WASM = readFileSync(join(ROOT, 'public', 'engine.wasm'));
const inst = async () => (await WebAssembly.instantiate(WASM, {})).instance.exports;

// ================================================================ corner collisions

// Brick (row 5, col 6): x 150..170, y 64..72; the ball is a 4x4 box. The oracle is an exact swept-box test (floating point is fine in a test).
const BX0 = 150, BX1 = 170, BY0 = 64, BY1 = 72, H = 2;
function contactAxis(px, py, vx, vy) {
  const ent = (p, v, lo, hi) => (v > 0 ? (lo - p) / v : v < 0 ? (hi - p) / v : -Infinity);
  const ext = (p, v, lo, hi) => (v > 0 ? (hi - p) / v : v < 0 ? (lo - p) / v : Infinity);
  const tx0 = ent(px, vx, BX0 - H, BX1 + H), ty0 = ent(py, vy, BY0 - H, BY1 + H);
  const t0 = Math.max(tx0, ty0), t1 = Math.min(ext(px, vx, BX0 - H, BX1 + H), ext(py, vy, BY0 - H, BY1 + H));
  if (!(t0 < t1) || t0 < 0) return null;
  if (Math.abs(tx0 - ty0) < 1e-6) return 'xy';
  return tx0 > ty0 ? 'x' : 'y';
}
async function hit(px, py, vx, vy) {
  const e = await inst();
  const dv = new DataView(e.memory.buffer), u8 = new Uint8Array(e.memory.buffer);
  e.init(1); e.tick(4); e.tick(0);
  u8.fill(0, e.BRICKS_OFFSET.value, e.BRICKS_OFFSET.value + 130);
  u8[e.BRICKS_OFFSET.value + 5 * 13 + 6] = 0x22;
  u8[e.BRICKS_OFFSET.value + 9 * 13 + 12] = 0x3f;
  dv.setInt32(e.STATE_BRICKS_LEFT.value, 2, true);
  const set = (n, v) => dv.setInt32(e[n].value, Math.round(v * FP), true);
  set('BALL_X', px); set('BALL_Y', py); set('BALL_VX', vx); set('BALL_VY', vy); dv.setInt32(e.BALL_STATE.value, 1, true);
  for (let k = 0; k < 40; k++) {
    e.tick(0);
    if (dv.getInt32(e.STATE_EVENTS.value, true) & e.EVT_BRICK_HIT.value) {
      const nvx = dv.getInt32(e.BALL_VX.value, true) / FP, nvy = dv.getInt32(e.BALL_VY.value, true) / FP;
      return { flipped: (Math.sign(nvx) !== Math.sign(vx) ? 'x' : '') + (Math.sign(nvy) !== Math.sign(vy) ? 'y' : ''), x: dv.getInt32(e.BALL_X.value, true) / FP, y: dv.getInt32(e.BALL_Y.value, true) / FP, vx: nvx, vy: nvy };
    }
  }
  return null;
}

test('corner: a steep ball clipping the side of a top face bounces off the top (it used to bounce sideways)', async () => {
  const r = await hit(148.05, 46.47, 0.15, 3.0);               // measured failure of the old rule: reflected x, the ball slid through
  assert.equal(r.flipped, 'y');
  assert.ok(r.vy < 0 && r.vx > 0);
});

test('corner: a ball that is already moving away on an axis is never "reflected" on it (no sideways teleport through the brick)', async () => {
  for (const [px, py, vx, vy] of [[163.59, 92.36, 1.68, -4.17], [164.72, 87.08, -3.81, -3.24], [159.93, 83.51, -2.63, -2.31]]) {
    const r = await hit(px, py, vx, vy);
    assert.equal(r.flipped, 'y', `from (${px},${py}) v=(${vx},${vy})`);
    assert.ok(Math.abs(r.vx - vx) < 1e-3, 'x velocity untouched');
    assert.ok(r.y >= BY1 + H - 1e-3 && r.y <= BY1 + H + 4.5, `pushed out below the brick, y=${r.y}`);
  }
});

test('corner: exact corners (equal time of entry on both axes) still reflect both axes; unequal speeds choose the face', async () => {
  assert.equal((await hit(147.5, 61.5, 1, 1)).flipped, 'xy');
  assert.equal((await hit(172.5 + 0, 74.5, -1, -1)).flipped, 'xy');
  assert.equal((await hit(147.5, 61, 1, 1)).flipped, 'y', 'enters y last');
  assert.equal((await hit(147.8, 59.5, 0.4, 2)).flipped, 'y', 'steep: top face');
  assert.equal((await hit(145, 61.9, 2, 0.4)).flipped, 'x', 'shallow: left face');
});

test('corner: over 1500 random approaches the engine reflects the oracle axis in at least 99.5% (near corners at least 99%)', async () => {
  let r = 1;
  const rnd = () => ((r = (Math.imul(r, 1664525) + 1013904223) >>> 0) >>> 8) / 16777216;
  let n = 0, ok = 0, nearN = 0, nearOk = 0;
  for (let i = 0; i < 1500; i++) {
    const speed = 3 + Math.floor(rnd() * 5) * 0.5, ang = (rnd() * 2 - 1) * 70 * Math.PI / 180, above = rnd() < 0.5;
    const vx = speed * Math.sin(ang) * (rnd() < 0.5 ? 1 : -1), vy = speed * Math.cos(ang) * (above ? 1 : -1);
    const tx = BX0 - 3 + rnd() * 26, ty = (above ? BY0 : BY1) + (rnd() * 2 - 1) * 3, d = 12 + rnd() * 18, len = Math.hypot(vx, vy);
    const px = tx - vx / len * d, py = ty - vy / len * d;
    const truth = contactAxis(px, py, vx, vy);
    if (!truth) continue;
    const got = await hit(px, py, vx, vy);
    if (!got) continue;
    const good = got.flipped === truth || (truth === 'xy' && got.flipped.length >= 1);
    const near = Math.min(Math.abs(tx - BX0), Math.abs(tx - BX1)) < 4;
    n++; if (good) ok++;
    if (near) { nearN++; if (good) nearOk++; }
    assert.ok(got.flipped !== '', `a brick hit always reflects something (from ${px.toFixed(2)},${py.toFixed(2)} v=${vx.toFixed(2)},${vy.toFixed(2)})`);
  }
  assert.ok(n > 1200, `trials ${n}`);
  assert.ok(ok / n >= 0.995, `overall ${(100 * ok / n).toFixed(2)}%`);
  assert.ok(nearOk / nearN >= 0.99, `near corners ${(100 * nearOk / nearN).toFixed(2)}%`);
});

// ================================================================ level balance (measured with scripted players)

test('balance: hits needed rise level by level and the ball speed table rises with them', async () => {
  const e = await inst();
  const u8 = new Uint8Array(e.memory.buffer), dv = new DataView(e.memory.buffer);
  const hits = [0, 1, 2, 3, 4].map((l) => Array.from(u8.slice(e.LEVELS_OFFSET.value + l * 136, e.LEVELS_OFFSET.value + l * 136 + 130)).reduce((s, v) => s + (v === 0x11 ? 1 : v === 0x22 ? 2 : 0), 0));
  assert.deepEqual(hits, [39, 49, 66, 84, 107]);
  const speeds = [0, 1, 2, 3, 4].map((l) => dv.getInt32(e.LEVELS_OFFSET.value + l * 136 + 132, true));
  for (let i = 1; i < 5; i++) { assert.ok(hits[i] > hits[i - 1]); assert.ok(speeds[i] > speeds[i - 1]); }
});

test('balance: a player who anticipates the landing point clears every level, losing at most one ball per level on average (3 seeds per level)', async () => {
  const good = SKILLS['predicts landing (good)'];
  for (let level = 0; level < 5; level++) {
    const runs = [];
    for (let seed = 1; seed <= 3; seed++) runs.push(await playLevel(level, seed, good));
    assert.ok(runs.every((r) => r.cleared), `level ${level + 1}: ${runs.map((r) => r.cleared)}`);
    const lost = runs.reduce((s, r) => s + r.lives, 0) / runs.length;
    assert.ok(lost <= 1, `level ${level + 1}: ${lost} balls lost on average`);
    const mean = runs.reduce((s, r) => s + r.ticks, 0) / runs.length / 3600, worst = Math.max(...runs.map((r) => r.ticks)) / 3600;
    assert.ok(mean <= 6 && worst <= 10, `level ${level + 1}: mean ${mean.toFixed(1)} min, worst ${worst.toFixed(1)} min`);   // measured: median about 2.5 min, rare tails up to 9 min
  }
});

test('balance: level 1 is the gentlest (normal bricks only) and tough bricks first appear on level 2', async () => {
  const e = await inst();
  const u8 = new Uint8Array(e.memory.buffer);
  const cells = (l) => Array.from(u8.slice(e.LEVELS_OFFSET.value + l * 136, e.LEVELS_OFFSET.value + l * 136 + 130));
  assert.ok(cells(0).every((v) => v === 0 || v === 0x11));
  assert.ok(cells(1).some((v) => v === 0x11) && !cells(1).some((v) => v === 0x3f));
  assert.ok(cells(2).some((v) => v === 0x3f), 'indestructible bricks arrive on level 3');
});

// ================================================================ high score

const store = (initial) => {
  const m = new Map(initial === undefined ? [] : [[STORAGE_KEY, initial]]);
  return { m, calls: { get: 0, set: 0 }, getItem(k) { this.calls.get++; return m.has(k) ? m.get(k) : null; }, setItem(k, v) { this.calls.set++; m.set(k, String(v)); } };
};
const snap = (score, screenName = 'PLAYING') => ({ score, screenName });

test('high score: missing, empty and invalid stored values start at 0 and are never trusted', () => {
  for (const raw of [undefined, '', 'abc', '-5', '12.5', '1e9', ' 12', '12 ', '0x10', 'NaN', 'Infinity', '99999999999', '2147483648', '00000000000', '1,000', '{"a":1}', 'null']) {
    const hs = new HighScore(store(raw));
    assert.equal(hs.best, 0, `stored ${JSON.stringify(raw)}`);
    assert.equal(hs.persistent, true, 'the store itself works');
  }
  assert.equal(parseStored(null), 0);
  assert.equal(parseStored(5), 0);
  assert.equal(parseStored('2147483647'), 2147483647);
  assert.equal(parseStored('0'), 0);
  assert.equal(parseStored('007'), 7);
});

test('high score: a valid stored value is loaded; only a higher score replaces it and is saved at once', () => {
  const s = store('1200');
  const hs = new HighScore(s);
  assert.equal(hs.best, 1200);
  hs.observe(snap(0)); hs.observe(snap(500)); hs.observe(snap(1200));
  assert.equal(hs.best, 1200);
  assert.equal(hs.record, false);
  assert.equal(s.calls.set, 0, 'nothing is written until a record is beaten');
  hs.observe(snap(1210));
  assert.equal(hs.best, 1210);
  assert.equal(hs.record, true);
  assert.equal(s.m.get(STORAGE_KEY), '1210');
  hs.observe(snap(1230)); hs.observe(snap(1230)); hs.observe(snap(900));
  assert.equal(s.m.get(STORAGE_KEY), '1230');
  assert.equal(s.calls.set, 2, 'one write per new record, none for repeated or lower scores');
  assert.equal(new HighScore(s).best, 1230, 'survives a reload');
});

test('high score: the new-record flag lasts through game over and clears when the next game starts', () => {
  const hs = new HighScore(store('100'));
  hs.observe(snap(150));
  hs.observe(snap(150, 'GAME_OVER'));
  hs.observe(snap(150, 'TITLE'));
  assert.equal(hs.record, true);
  hs.observe(snap(0, 'PLAYING'));
  assert.equal(hs.record, false);
  assert.equal(hs.best, 150);
  hs.observe(snap(40));
  assert.equal(hs.record, false, 'a lower score in the next game is not a record');
});

test('high score: storage that throws on read, write or access never breaks the game; the best is kept for the session', () => {
  const bad = (what) => ({ getItem() { if (what === 'get') throw new Error('denied'); return null; }, setItem() { if (what === 'set') throw new DOMException('quota', 'QuotaExceededError'); } });
  let hs = new HighScore(bad('get'));
  assert.equal(hs.persistent, false);
  hs.observe(snap(70));
  assert.equal(hs.best, 70, 'works in memory');
  hs = new HighScore(bad('set'));
  assert.equal(hs.persistent, true, 'reading worked');
  hs.observe(snap(30));
  assert.equal(hs.best, 30);
  assert.equal(hs.persistent, false, 'a failed write is reported');
  assert.doesNotThrow(() => hs.observe(snap(40)));
  for (const none of [null, undefined]) {
    hs = new HighScore(none);
    assert.equal(hs.persistent, false);
    hs.observe(snap(5));
    assert.equal(hs.best, 5);
  }
});

test('high score: browserStorage() survives a missing or throwing localStorage', () => {
  assert.equal(browserStorage(), null, 'Node has no localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new DOMException('denied', 'SecurityError'); } });
  try { assert.equal(browserStorage(), null); } finally { delete globalThis.localStorage; }
  globalThis.localStorage = store('5');
  try { assert.equal(browserStorage().getItem(STORAGE_KEY), '5'); } finally { delete globalThis.localStorage; }
});

test('high score: weird scores from the snapshot are ignored (never NaN, negative or beyond 32 bits)', () => {
  const s = store('10');
  const hs = new HighScore(s);
  for (const v of [NaN, -1, Infinity, 2 ** 31, 1.5, undefined, null]) hs.observe(snap(v));
  assert.equal(hs.best, 10);
  assert.equal(s.calls.set, 0);
});

test('high score: the module cannot touch the engine', () => {
  const code = readFileSync(join(ROOT, 'src', 'web', 'highscore.js'), 'utf8').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
  for (const re of [/rng_next/, /\bexports\b/, /WebAssembly/, /DataView|Uint8Array|Int32Array/, /\.tick\(|\.init\(/, /\bmemory\b/i]) assert.doesNotMatch(code, re, String(re));
});

test('high score: shown in the HUD, on the title and on the end screens; flagged when a record was set', async () => {
  const e = await inst();
  e.init(3);
  const v = new EngineView(e);
  const rec = () => { const ctx = mockCtx(); return { ctx, get calls() { return ctx.calls.filter((c) => c.op === 'text').map((c) => c.s); } }; };
  let st = v.read();
  let r = rec(); draw(r.ctx, st, v.layout, null, { highScore: 4321, newRecord: false, persistent: true });
  assert.ok(r.calls.includes('HI 004321'), 'HUD');
  assert.ok(r.calls.includes('HIGH SCORE 4321'), 'title');
  r = rec(); draw(r.ctx, st, v.layout, null, { highScore: 4321, persistent: false });
  assert.ok(r.calls.includes('HIGH SCORE 4321 (THIS SESSION)'), 'storage unavailable is said honestly');
  r = rec(); draw(r.ctx, st, v.layout);
  assert.ok(r.calls.includes('HI 000000'), 'default meta');
  const go = { ...st, screenName: 'GAME_OVER', score: 90 };
  assert.deepEqual(screenLines(go, { highScore: 90, newRecord: true }).lines.slice(0, 2), ['SCORE 90', 'NEW HIGH SCORE!']);
  assert.deepEqual(screenLines(go, { highScore: 500, newRecord: false }).lines.slice(0, 2), ['SCORE 90', 'HIGH SCORE 500']);
  const vic = { ...st, screenName: 'VICTORY', score: 900 };
  assert.deepEqual(screenLines(vic, { highScore: 900, newRecord: true }).lines.slice(0, 2), ['FINAL SCORE 900', 'NEW HIGH SCORE!']);
  const info = { wasmBytes: 1, ticksSent: 0, highScoreText: '7 (not saved)' };
  assert.deepEqual(proofRows(v, st, info).find(([k]) => k === 'High score'), ['High score', '7 (not saved)']);
});

// ================================================================ cosmetic effects

async function fx() {
  const e = await inst();
  const v = new EngineView(e);
  const dv = new DataView(e.memory.buffer), u8 = new Uint8Array(e.memory.buffer);
  const set = (n, x) => dv.setInt32(e[n].value, x, true);
  return { e, v, dv, u8, set, effects: new Effects(v.layout, { POWERUP_CAUGHT: e.EVT_POWERUP_CAUGHT.value }) };
}

test('effects: a destroyed brick throws debris from where it was; a cracked tough brick throws a few sparks', async () => {
  const { e, v, u8, effects } = await fx();
  e.init(1); e.tick(4); e.tick(0);
  u8[e.BRICKS_OFFSET.value + 4 * 13 + 6] = 0x22;
  effects.observe(v.read(), 0);
  assert.equal(effects.particles.length, 0);
  u8[e.BRICKS_OFFSET.value + 4 * 13 + 6] = 0x21;
  effects.observe(v.read(), 0);
  assert.equal(effects.particles.length, 3);
  u8[e.BRICKS_OFFSET.value + 4 * 13 + 6] = 0;
  u8[e.BRICKS_OFFSET.value + 1 * 13 + 0] = 0;
  effects.observe(v.read(), 0);
  assert.equal(effects.particles.length, 3 + 9 + 9);
  const first = effects.particles[3], last = effects.particles.slice(-1)[0];       // after the 3 sparks: the brick at row 1, column 0 (cell 13), then row 4, column 6 (cell 58)
  assert.ok(Math.abs(first.x - 40) < 8 && Math.abs(first.y - 36) < 8, `debris of the first brick starts at its centre (40, 36): ${first.x}, ${first.y}`);
  assert.ok(Math.abs(last.x - 160) < 8 && Math.abs(last.y - 60) < 8, `debris of the second brick starts at its centre (160, 60): ${last.x}, ${last.y}`);
});

test('effects: a new board (new game or level change) is not mistaken for destroyed bricks', async () => {
  const { e, v, effects } = await fx();
  e.init(1);
  effects.observe(v.read(), 0);                                  // title
  e.tick(4);
  effects.observe(v.read(), 0);                                  // game starts: board appears
  assert.equal(effects.particles.length, 0);
});

test('effects: power-up labels come from what changed (timer restarted, life gained, fallback score)', async () => {
  const { e, v, set, effects } = await fx();
  e.init(1); e.tick(4); e.tick(0);
  const ev = e.EVT_POWERUP_CAUGHT.value;
  effects.observe(v.read(), 0);
  set('PADDLE_WIDE_TIMER', 600); effects.observe(v.read(), ev);
  set('STATE_SLOW_TIMER', 600); effects.observe(v.read(), ev);
  set('STATE_LIVES', 4); effects.observe(v.read(), ev);
  set('STATE_SCORE', 50); effects.observe(v.read(), ev);
  assert.deepEqual(effects.floaters.map((f) => f.text), ['WIDE PADDLE', 'SLOW BALL', 'EXTRA LIFE', '+50']);
  effects.observe(v.read(), 0);
  assert.equal(effects.floaters.length, 4, 'no label without the engine event');
  effects.step(61);
  assert.equal(effects.floaters.length, 0, 'labels fade out');
});

test('effects: losing a life shakes the screen and bursts; level banner at the start of each level; confetti at victory', async () => {
  const { e, v, dv, set, effects } = await fx();
  e.init(1); e.tick(4); e.tick(0);
  effects.observe(v.read(), 0);
  assert.equal(effects.banner, null);
  set('STATE_LIVES', 2); effects.observe(v.read(), 0);
  assert.ok(effects.shake > 0 && effects.particles.length > 0);
  const offsets = new Set();
  for (let i = 0; i < 14; i++) { effects.step(1); const [x, y] = effects.shakeOffset(); assert.ok(Math.abs(x) <= 3 && Math.abs(y) <= 1); offsets.add(`${x},${y}`); }
  assert.ok(offsets.size > 2, 'it really moves');
  assert.deepEqual(effects.shakeOffset(), [0, 0], 'and stops');
  set('STATE_LEVEL', 1); effects.observe(v.read(), 0);
  assert.equal(effects.banner.text, 'LEVEL 2');
  effects.step(101);
  assert.equal(effects.banner, null);
  set('STATE_SCREEN', 5); effects.observe(v.read(), 0);
  assert.ok(effects.confetti > 0);
  effects.step(120);
  assert.ok(effects.particles.length > 5);
  effects.step(400);
  assert.equal(effects.particles.length, 0, 'everything fades out');
});

test('effects: bounded and leak-free; a long burst-heavy run keeps the particle count under the cap', async () => {
  const { effects } = await fx();
  for (let i = 0; i < 20000; i++) {
    if (i % 3 === 0) effects.burst(100, 100, '#fff', 12);
    if (i % 500 === 0) effects.sparkle(30);
    if (i % 50 === 0) effects.float('X', 10, 10, '#fff');
    effects.step(1);
    assert.ok(effects.particles.length <= 160);
    assert.ok(effects.floaters.length <= 4);
  }
  effects.step(500);
  assert.equal(effects.particles.length + effects.floaters.length, 0);
});

test('effects: deterministic (a fixed generator, no Math.random) and drawn through the canvas only', async () => {
  const a = await fx(), b = await fx();
  for (const f of [a, b]) { f.effects.burst(50, 50, '#abc', 9); f.effects.step(10); }
  assert.deepEqual(a.effects.particles, b.effects.particles);
  const code = readFileSync(join(ROOT, 'src', 'web', 'effects.js'), 'utf8').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
  assert.doesNotMatch(code, /Math\.random|Date\.now|performance|rng_next|exports|WebAssembly|\.set(Int|Uint)/);
  const ctx = mockCtx();
  const calls = [];
  ctx.fillRect = (...a) => calls.push(['rect', ...a]); ctx.fillText = (...a) => calls.push(['text', ...a]);
  a.effects.float('HELLO', 100, 100, '#0f0');
  a.effects.banner = { text: 'LEVEL 3', life: 60 };
  a.effects.draw(ctx);
  assert.ok(calls.some((c) => c[0] === 'text' && c[1] === 'HELLO') && calls.some((c) => c[0] === 'text' && c[1] === 'LEVEL 3') && calls.some((c) => c[0] === 'rect'));
  assert.equal(ctx.globalAlpha, 1, 'alpha is restored');
});

// ================================================================ audio levels

test('audio: frequent sounds are the quietest and the important ones the loudest, everything below the cap', () => {
  const peak = (n) => Math.max(...SOUNDS[n].map((c) => c.gain));
  for (const frequent of ['paddle', 'wall', 'brickHit']) for (const rare of ['lifeLost', 'levelClear', 'gameOver', 'victory']) assert.ok(peak(frequent) < peak(rare), `${frequent} < ${rare}`);
  for (const n of Object.keys(SOUNDS)) for (const c of SOUNDS[n]) assert.ok(c.gain >= 0.1 && c.gain <= 0.4, `${n}: ${c.gain}`);
  assert.ok(peak('brickHit') <= peak('brickBreak') && peak('wall') <= peak('powerup'));
});
