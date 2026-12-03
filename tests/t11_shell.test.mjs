// T11: the browser shell, tested in Node against the real engine. (The real-browser run is `npm run verify:browser`.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InputState, KEY_BITS, LEFT, RIGHT, ACTION, PAUSE } from '../src/web/input.js';
import { FixedStepper, TICK_MS } from '../src/web/clock.js';
import { EngineView, proofRows, SCREEN_NAMES } from '../src/web/view.js';
import { draw, screenLines } from '../src/web/render.js';
import { mockCtx } from './canvas_mock.mjs';
import { Shell } from '../src/web/shell.js';
import { createServer } from '../scripts/serve.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = join(ROOT, 'public');
const WEB = join(ROOT, 'src', 'web');
const FP = 65536;
const key = (code, extra = {}) => ({ code, ...extra });

async function instance() {
  const { instance } = await WebAssembly.instantiate(readFileSync(join(PUBLIC, 'engine.wasm')), {});
  return instance.exports;
}

// ================================================================ input mapping

test('input: keys map to the engine bits (arrows and WASD for movement, Space/Enter action, P/Esc pause)', () => {
  assert.deepEqual([LEFT, RIGHT, ACTION, PAUSE], [1, 2, 4, 8]);
  const expect = { ArrowLeft: LEFT, KeyA: LEFT, ArrowRight: RIGHT, KeyD: RIGHT, Space: ACTION, Enter: ACTION, KeyP: PAUSE, Escape: PAUSE };
  assert.deepEqual(KEY_BITS, expect);
  for (const [code, bit] of Object.entries(expect)) {
    const i = new InputState();
    assert.equal(i.keydown(key(code)), true, `${code} is handled`);
    assert.equal(i.sample(), bit);
    assert.equal(i.keyup(key(code)), true);
    assert.equal(i.sample(), 0);
  }
});

test('input: keydown/keyup combine bits; unknown keys do nothing; modifier combos are left to the browser', () => {
  const i = new InputState();
  i.keydown(key('ArrowLeft')); i.keydown(key('Space'));
  i.sample(); i.sample();
  assert.equal(i.sample(), LEFT | ACTION);
  i.keyup(key('ArrowLeft'));
  assert.equal(i.sample(), ACTION);
  assert.equal(i.keydown(key('KeyZ')), false);
  assert.equal(i.keydown(key('KeyP', { ctrlKey: true })), false, 'Ctrl+P (print) is not a pause');
  assert.equal(i.keydown(key('ArrowLeft', { metaKey: true })), false);
  assert.equal(i.sample(), ACTION);
  assert.equal(i.keydown(key('ArrowUp')), true, 'arrow keys must not scroll the page');
  assert.equal(i.keydown(key('ArrowDown')), true);
  assert.equal(i.sample(), ACTION, 'but they add no bits');
});

test('input: a key held down with auto-repeat stays one continuous press', () => {
  const i = new InputState();
  i.keydown(key('Space'));
  for (let n = 0; n < 20; n++) i.keydown(key('Space', { repeat: true }));
  const seen = Array.from({ length: 22 }, () => i.sample());
  assert.deepEqual(seen, new Array(22).fill(ACTION));
});

test('input: every press and release is delivered on its own tick, so quick taps still make edges', () => {
  const i = new InputState();
  i.keydown(key('Space')); i.keyup(key('Space'));                      // tap shorter than one frame
  assert.deepEqual([i.sample(), i.sample(), i.sample()], [ACTION, 0, 0]);
  i.keydown(key('Space')); i.keyup(key('Space')); i.keydown(key('Space'));  // release and press again within one frame
  assert.deepEqual([i.sample(), i.sample(), i.sample()], [ACTION, 0, ACTION]);
});

test('input: blur / hide clears held keys and anything not yet delivered; nothing is replayed', () => {
  const i = new InputState();
  i.keydown(key('ArrowLeft')); i.keydown(key('Space')); i.keydown(key('KeyP'));
  i.clear();
  assert.equal(i.sample(), 0);
  i.keyup(key('Space'));                                              // the physical release arrives later
  assert.equal(i.sample(), 0);
  i.keydown(key('Space'));
  assert.equal(i.sample(), ACTION, 'a new physical press works');
});

test('input: the pending queue is bounded', () => {
  const i = new InputState();
  for (let n = 0; n < 100; n++) { i.keydown(key('Space')); i.keyup(key('Space')); }
  assert.ok(i.queue.length <= 8);
});

// ================================================================ fixed timestep

const simulate = (hz, seconds, opts) => {
  const s = new FixedStepper(opts);
  let ticks = 0;
  const dt = 1000 / hz;
  for (let t = 0; t <= seconds * 1000 + 1e-6; t += dt) ticks += s.advance(1000 + t);
  return ticks;
};

test('timestep: 60 ticks per second whatever the display rate (30, 50, 60, 75, 120, 144, 240 Hz)', () => {
  for (const hz of [30, 50, 60, 75, 120, 144, 240]) {
    const ticks = simulate(hz, 10, {});
    assert.ok(Math.abs(ticks - 600) <= 2, `${hz} Hz display: ${ticks} ticks in 10 s`);
  }
});

test('timestep: irregular frame times still average 60 ticks per second', () => {
  const s = new FixedStepper();
  let t = 5000, ticks = 0, r = 12345;
  const total = 20000;
  const t0 = t;
  while (t - t0 < total) {
    r = (Math.imul(r, 1664525) + 1013904223) >>> 0;
    t += 4 + (r >>> 8) % 25;                                   // 4..28 ms frames
    ticks += s.advance(t);
  }
  const expected = ((t - t0) / 1000) * 60;
  assert.ok(Math.abs(ticks - expected) <= 3, `${ticks} vs ${expected}`);
});

test('timestep: first frame runs no tick; a long pause (background tab) is clamped and never bursts', () => {
  const s = new FixedStepper({ maxFrameMs: 100, maxSteps: 5 });
  assert.equal(s.advance(1000), 0);
  assert.equal(s.advance(1016.7), 1);
  assert.ok(s.advance(1016.7 + 60000) <= 5, 'a 60 second gap runs at most 5 ticks');
  assert.ok(s.advance(1016.7 + 60000 + 16.7) <= 2, 'and does not leave stored time behind');
  assert.equal(s.acc < TICK_MS + 1e-9, true);
});

test('timestep: a slow device is capped at maxSteps per frame and does not spiral', () => {
  const s = new FixedStepper({ maxFrameMs: 100, maxSteps: 5 });
  s.advance(0);
  for (let n = 1; n <= 50; n++) assert.ok(s.advance(n * 90) <= 5);            // 11 fps: wants 5.4 ticks per frame
  assert.ok(s.acc < TICK_MS + 1e-9);
});

test('timestep: time going backwards or standing still runs nothing; reset forgets stored time', () => {
  const s = new FixedStepper();
  s.advance(1000);
  assert.equal(s.advance(900), 0);
  assert.equal(s.advance(900), 0);
  s.advance(1010);
  s.reset();
  assert.equal(s.advance(5000), 0, 'first frame after reset');
  assert.equal(s.advance(5000 + TICK_MS), 1);
});

// ================================================================ memory reading

test('view: a fresh engine reads as the TITLE screen on level 1 with the level 1 board', async () => {
  const e = await instance();
  e.init(7);
  const v = new EngineView(e);
  const st = v.read();
  assert.equal(st.screenName, 'TITLE');
  assert.equal(st.level, 1);
  assert.equal(st.lives, 3);
  assert.equal(st.score, 0);
  assert.equal(st.bricksLeft, 39);
  assert.equal(st.bricks.length, 130);
  assert.equal(st.bricks[1 * 13 + 0], 0x11);
  assert.equal(st.bricks[3 * 13 + 12], 0x11);
  assert.equal(st.bricks[4 * 13 + 12], 0);
  assert.deepEqual(st.paddle, { x: 140, y: 224, w: 40, h: 6 });
  assert.deepEqual([st.ball.x, st.ball.y, st.ball.mode], [160, 222, 0]);
  assert.deepEqual(st.caps, []);
  assert.equal(v.memoryBytes, 65536);
  assert.deepEqual(SCREEN_NAMES, ['TITLE', 'PLAYING', 'PAUSED', 'LEVEL_CLEAR', 'GAME_OVER', 'VICTORY']);
  assert.deepEqual([v.layout.cols, v.layout.rows, v.layout.brickW, v.layout.brickH, v.layout.originX, v.layout.originY], [13, 10, 20, 8, 30, 24]);
});

test('view: reading never changes memory, and tracks the engine as it plays', async () => {
  const e = await instance();
  e.init(2);
  const v = new EngineView(e);
  const hash = () => createHash('sha256').update(new Uint8Array(e.memory.buffer)).digest('hex');
  for (let k = 0; k < 3000; k++) {
    e.tick(k === 0 ? ACTION : k === 2 ? ACTION : [0, LEFT, RIGHT][(k >> 5) % 3]);
    const before = hash();
    const st = v.read();
    assert.equal(hash(), before, 'read() is read-only');
    const dv = new DataView(e.memory.buffer);
    assert.equal(st.tick, dv.getUint32(e.STATE_TICK.value, true));
    assert.equal(st.score, dv.getInt32(e.STATE_SCORE.value, true));
    assert.equal(st.paddle.x, dv.getInt32(e.PADDLE_X.value, true) / FP);
    assert.equal(st.ball.y, dv.getInt32(e.BALL_Y.value, true) / FP);
    assert.equal(st.screenName, SCREEN_NAMES[dv.getInt32(e.STATE_SCREEN.value, true)]);
  }
  assert.equal(v.read().screenName, 'PLAYING');
});

test('view: capsules and effect timers are read from their engine slots', async () => {
  const e = await instance();
  e.init(1);
  e.tick(ACTION);
  const dv = new DataView(e.memory.buffer);
  const slot = (i, type, x, y) => { const a = e.CAPS_OFFSET.value + i * 16; dv.setInt32(a, 1, true); dv.setInt32(a + 4, type, true); dv.setInt32(a + 8, x * FP, true); dv.setInt32(a + 12, y * FP, true); };
  slot(1, 2, 50, 100); slot(3, 0, 200.5, 120);              // test setup writes (the shell itself never writes)
  dv.setInt32(e.PADDLE_WIDE_TIMER.value, 123, true); dv.setInt32(e.STATE_SLOW_TIMER.value, 45, true);
  const st = new EngineView(e).read();
  assert.deepEqual(st.caps, [{ type: 2, x: 50, y: 100 }, { type: 0, x: 200.5, y: 120 }]);
  assert.deepEqual([st.wideTimer, st.slowTimer], [123, 45]);
});

test('view: proof rows are live engine values, not constants', async () => {
  const e = await instance();
  e.init(1);
  const v = new EngineView(e);
  const info = { wasmBytes: readFileSync(join(PUBLIC, 'engine.wasm')).length, ticksSent: 0 };
  const rows = (st) => Object.fromEntries(proofRows(v, st, info));
  const a = rows(v.read());
  assert.equal(a['Loaded module'], `${info.wasmBytes} bytes`);
  assert.equal(a['WASM memory'], '65536 bytes (1 page)');
  assert.equal(a['Screen'], 'TITLE');
  assert.equal(a['Level'], '1 of 5');
  assert.equal(a['Gameplay engine'], 'hand-written WAT');
  e.tick(0); e.tick(0); e.tick(ACTION);
  const b = rows(v.read());
  assert.equal(b['Engine tick'], '3');
  assert.equal(b['Screen'], 'PLAYING');
  assert.notEqual(a['Engine tick'], b['Engine tick']);
  assert.ok(!Object.values(b).join(' ').match(/JavaScript (runs|executes|computes)/i), 'no claim that JS runs gameplay');
});

// ================================================================ shell loop against the real engine

test('shell: one init, then 60 engine ticks per second of frames, whatever the frame rate', async () => {
  for (const hz of [30, 60, 144]) {
    const e = await instance();
    let inits = 0;
    const wrapped = { ...e, init: (s) => { inits++; return e.init(s); } };      // a plain copy: the exports object itself is frozen
    const shell = new Shell(wrapped, { seed: 3 });
    for (let t = 0, f = 0; t <= 5000; f++, t = f * (1000 / hz)) shell.frame(1000 + t);
    assert.equal(inits, 1);
    assert.ok(Math.abs(shell.ticksSent - 300) <= 2, `${hz} Hz: ${shell.ticksSent}`);
    assert.equal(shell.state.tick, shell.ticksSent, 'the tick counter in WASM memory is the number of ticks the shell sent');
  }
});

test('shell: only init and tick are ever called on the engine; rng_next and memory writes never happen', async () => {
  const e = await instance();
  const calls = new Map();
  const spy = Object.fromEntries(Object.entries(e).map(([k, v]) => [k, typeof v === 'function' ? (...a) => { calls.set(k, (calls.get(k) ?? 0) + 1); return v(...a); } : v]));
  const shell = new Shell(spy, { seed: 9 });
  const input = shell.input;
  for (let f = 0, t = 0; f < 600; f++, t += 16.67) {
    if (f === 5) { input.keydown(key('Space')); }
    if (f === 7) input.keyup(key('Space'));
    if (f === 100) { input.keydown(key('ArrowRight')); }
    shell.frame(t);
  }
  assert.deepEqual([...calls.keys()].sort(), ['init', 'tick']);
  assert.equal(calls.get('init'), 1);
  assert.equal(calls.get('tick'), shell.ticksSent);
});

test('shell: keys drive the engine: start, move, launch, pause and resume come from the engine screen state', async () => {
  const e = await instance();
  const shell = new Shell(e, { seed: 2 });
  let t = 0;
  const frames = (n) => { for (let i = 0; i < n; i++) shell.frame((t += 1000 / 60)); return shell.state; };
  const tap = (code, hold = 3) => { shell.input.keydown(key(code)); frames(hold); shell.input.keyup(key(code)); frames(2); };
  frames(3);
  assert.equal(shell.state.screenName, 'TITLE');
  tap('Space');
  assert.equal(shell.state.screenName, 'PLAYING');
  assert.equal(shell.state.ball.mode, 0);
  const x0 = shell.state.paddle.x;
  shell.input.keydown(key('ArrowLeft')); frames(10); shell.input.keyup(key('ArrowLeft'));
  assert.ok(Math.abs(shell.state.paddle.x - (x0 - 40)) <= 8, `paddle ${x0} -> ${shell.state.paddle.x}`);
  tap('Space');
  assert.equal(shell.state.ball.mode, 1);
  tap('KeyP');
  assert.equal(shell.state.screenName, 'PAUSED');
  const frozen = JSON.stringify([shell.state.ball, shell.state.paddle]);
  shell.input.keydown(key('ArrowLeft')); frames(30); shell.input.keyup(key('ArrowLeft'));
  assert.equal(JSON.stringify([shell.state.ball, shell.state.paddle]), frozen);
  tap('Escape');
  assert.equal(shell.state.screenName, 'PLAYING');
});

test('shell: a tap shorter than a frame still launches exactly once', async () => {
  const e = await instance();
  const shell = new Shell(e, { seed: 2 });
  let t = 0;
  const frames = (n) => { for (let i = 0; i < n; i++) shell.frame((t += 1000 / 60)); };
  frames(3);
  shell.input.keydown(key('Space')); shell.input.keyup(key('Space'));       // down and up inside one frame
  frames(3);
  assert.equal(shell.state.screenName, 'PLAYING', 'the tap started the game');
  assert.equal(shell.state.ball.mode, 0);
  shell.input.keydown(key('Space')); shell.input.keyup(key('Space'));
  frames(3);
  assert.equal(shell.state.ball.mode, 1, 'the second tap launched the ball');
});

test('shell: blur / hidden stops the clock; returning neither bursts ticks nor invents ACTION or PAUSE edges', async () => {
  const e = await instance();
  const shell = new Shell(e, { seed: 2 });
  let t = 0;
  const frames = (n) => { for (let i = 0; i < n; i++) shell.frame((t += 1000 / 60)); };
  frames(5);
  shell.input.keydown(key('Space'));            // ACTION held while the window loses focus
  frames(3);
  assert.equal(shell.state.screenName, 'PLAYING');
  shell.input.keydown(key('KeyP'));             // PAUSE edge
  frames(3);
  assert.equal(shell.state.screenName, 'PAUSED');
  const tickBefore = shell.state.tick;
  shell.setActive(false);
  frames(120);                                  // 2 seconds "in the background"
  assert.equal(shell.state.tick, tickBefore, 'no engine ticks while inactive');
  t += 60000;                                   // and a long absence
  shell.setActive(true);
  frames(1);
  assert.equal(shell.state.tick - tickBefore, 0, 'first frame after returning runs nothing');
  frames(5);
  assert.ok(shell.state.tick - tickBefore <= 5, `no catch-up burst (${shell.state.tick - tickBefore})`);
  assert.equal(shell.state.screenName, 'PAUSED', 'still paused: returning did not press PAUSE again');
  assert.equal(shell.input.held, 0, 'held keys were dropped');
  shell.input.keyup(key('KeyP')); shell.input.keyup(key('Space'));          // the late physical releases change nothing
  frames(5);
  assert.equal(shell.state.screenName, 'PAUSED');
  shell.input.keydown(key('KeyP')); frames(3); shell.input.keyup(key('KeyP')); frames(2);
  assert.equal(shell.state.screenName, 'PLAYING', 'a fresh press works');
});

test('shell: engine events are collected across the frame and drive a cosmetic flash only', async () => {
  const e = await instance();
  const shell = new Shell(e, { seed: 2 });
  let t = 0;
  const frames = (n) => { for (let i = 0; i < n; i++) shell.frame((t += 1000 / 60)); };
  frames(3);
  shell.input.keydown(key('Space')); frames(2); shell.input.keyup(key('Space')); frames(2);
  const dv = new DataView(e.memory.buffer);
  dv.setInt32(e.BALL_X.value, 250 * FP, true); dv.setInt32(e.BALL_Y.value, 100 * FP, true);   // test setup: ball falls past the paddle
  dv.setInt32(e.BALL_VX.value, 0, true); dv.setInt32(e.BALL_VY.value, 3 * FP, true); dv.setInt32(e.BALL_STATE.value, 1, true);
  let sawLife = false, flash = false;
  for (let f = 0; f < 200; f++) {
    frames(1);
    if (shell.state.events & e.EVT_LIFE_LOST.value) { sawLife = true; flash = shell.fx.frames > 0 && shell.fx.color === '#ff2020'; break; }
  }
  assert.ok(sawLife && flash, 'LIFE_LOST seen through the view and flashed');
  assert.equal(shell.state.lives, 2, 'the engine, not the shell, removed the life');
});

// ================================================================ rendering and screen presentation

function recorder() {
  const ctx = mockCtx();
  return { ctx, calls: ctx.calls };
}
async function viewAt(setup) {
  const e = await instance();
  e.init(4);
  setup?.(e, new DataView(e.memory.buffer));
  const v = new EngineView(e);
  return { e, v, st: v.read() };
}

test('render: draws exactly the bricks, paddle, ball and capsules the engine reports', async () => {
  const { v, st } = await viewAt((e, dv) => {
    e.tick(ACTION);
    const a = e.CAPS_OFFSET.value + 2 * 16; dv.setInt32(a, 1, true); dv.setInt32(a + 4, 1, true); dv.setInt32(a + 8, 100 * FP, true); dv.setInt32(a + 12, 150 * FP, true);
  });
  const { ctx, calls } = recorder();
  draw(ctx, st, v.layout);
  const texts = calls.filter((c) => c.op === 'text').map((c) => c.s);
  const brickRects = calls.filter((c) => c.op === 'rect' && c.w === 19 && c.h === 7);
  assert.equal(brickRects.length, 39, 'one 19x7 body per non-empty cell (20x8 minus the 1 px gap)');
  assert.ok(calls.some((c) => c.op === 'rect' && c.x === 140 && c.y === 224 && c.w === 40 && c.h === 6), 'paddle at its engine position');
  assert.ok(calls.some((c) => c.op === 'arc' && c.x === 160 && c.y === 222 && c.r === 2), 'round ball (diameter 4) centered on its engine position');
  assert.ok(!calls.some((c) => c.op === 'rect' && c.w === 4 && c.h === 4), 'no square ball any more');
  assert.ok(calls.some((c) => c.op === 'rect' && c.x === 100 && c.y === 150 && c.w === 12 && c.h === 6 && c.color === '#e060c0'), 'slow capsule drawn in its color');
  assert.ok(texts.includes('SCORE 000000') && texts.includes('LEVEL 1') && texts.includes('S'));
  assert.ok(texts.includes('SPACE TO LAUNCH'), 'ball waiting on the paddle');
});

test('render: brick kinds look different (normal, tough, damaged tough, indestructible)', async () => {
  const { v, st } = await viewAt((e, dv) => {
    e.tick(ACTION);
    const u8 = new Uint8Array(e.memory.buffer); u8.fill(0, e.BRICKS_OFFSET.value, e.BRICKS_OFFSET.value + 130);
    u8[e.BRICKS_OFFSET.value + 0] = 0x11; u8[e.BRICKS_OFFSET.value + 1] = 0x22; u8[e.BRICKS_OFFSET.value + 2] = 0x21; u8[e.BRICKS_OFFSET.value + 3] = 0x3f;
  });
  const { ctx, calls } = recorder();
  draw(ctx, st, v.layout);
  const body = (col) => calls.find((c) => c.op === 'rect' && c.w === 19 && c.h === 7 && c.x === 30 + col * 20 && c.y === 24).color;
  const colors = [0, 1, 2, 3].map(body);
  assert.equal(new Set(colors).size, 4, `four distinct looks: ${colors}`);
  assert.equal(calls.filter((c) => c.op === 'rect' && c.w === 19 && c.h === 7).length, 4);
});

test('render: HUD shows score, level, lives and the active effects with seconds left', async () => {
  const { v, st } = await viewAt((e, dv) => {
    e.tick(ACTION);
    dv.setInt32(e.STATE_SCORE.value, 1234, true); dv.setInt32(e.STATE_LEVEL.value, 2, true); dv.setInt32(e.STATE_LIVES.value, 2, true);
    dv.setInt32(e.PADDLE_WIDE_TIMER.value, 601 - 1, true); dv.setInt32(e.STATE_SLOW_TIMER.value, 61, true);
  });
  const { ctx, calls } = recorder();
  draw(ctx, st, v.layout);
  const texts = calls.filter((c) => c.op === 'text').map((c) => c.s);
  assert.ok(texts.includes('SCORE 001234'));
  assert.ok(texts.includes('LEVEL 3'));
  assert.ok(texts.includes('WIDE 10S'));
  assert.ok(texts.includes('SLOW 2S'));
  assert.equal(calls.filter((c) => c.op === 'rect' && c.w === 9 && c.h === 3).length, 2, 'two life icons');
});

test('presentation: each engine screen has its own overlay text taken from engine state', async () => {
  const want = {
    TITLE: ['PIXEL REVIVAL', 'SPACE / ENTER  START'],
    PAUSED: ['PAUSED', 'P / ESC TO RESUME'],
    LEVEL_CLEAR: ['LEVEL 1 CLEAR', 'NEXT LEVEL IN 1'],
    GAME_OVER: ['GAME OVER', 'SCORE 77'],
    VICTORY: ['VICTORY', 'FINAL SCORE 77'],
  };
  for (const [name, [title, line]] of Object.entries(want)) {
    const id = SCREEN_NAMES.indexOf(name);
    const { v, st } = await viewAt((e, dv) => { dv.setInt32(e.STATE_SCREEN.value, id, true); dv.setInt32(e.STATE_SCORE.value, 77, true); dv.setInt32(e.STATE_LEVEL_TIMER.value, name === 'LEVEL_CLEAR' ? 45 : 0, true); });
    assert.equal(st.screenName, name);
    const lines = screenLines(st);
    assert.equal(lines.title, title);
    assert.ok(lines.lines.includes(line), `${name}: ${lines.lines}`);
    const { ctx, calls } = recorder();
    draw(ctx, st, v.layout);
    assert.ok(calls.some((c) => c.op === 'text' && c.s === title), `${name} title drawn`);
  }
  const { st } = await viewAt((e) => e.tick(ACTION));
  assert.equal(screenLines(st), null, 'PLAYING has no overlay');
  const { v: v2, st: st2 } = await viewAt((e) => { e.tick(ACTION); e.tick(0); e.tick(ACTION); });
  const { ctx, calls } = recorder();
  draw(ctx, st2, v2.layout);
  assert.ok(!calls.some((c) => c.op === 'text' && c.s === 'SPACE TO LAUNCH'), 'no launch hint once the ball is flying');
});

test('render: the cosmetic flash is drawn translucent and only while it lasts', async () => {
  const { v, st } = await viewAt((e) => e.tick(ACTION));
  const a = recorder(); draw(a.ctx, st, v.layout, { frames: 10, color: '#ff2020' });
  const b = recorder(); draw(b.ctx, st, v.layout, { frames: 0, color: '#ff2020' });
  assert.ok(a.calls.some((c) => c.op === 'rect' && c.color === '#ff2020' && c.alpha < 0.4 && c.w === 320));
  assert.ok(!b.calls.some((c) => c.color === '#ff2020'));
});

// ================================================================ boundary audit of the shell source

const webFiles = readdirSync(WEB).filter((f) => f.endsWith('.js'));

test('boundary: the shell source never writes WASM memory, calls rng_next, or uses engine exports beyond init, tick, memory and constants', () => {
  for (const f of webFiles) {
    const code = readFileSync(join(WEB, f), 'utf8').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
    assert.doesNotMatch(code, /rng_next/, `${f} must not call rng_next`);
    assert.doesNotMatch(code, /\.set(Int8|Uint8|Int16|Uint16|Int32|Uint32|Float32|Float64|BigInt64|BigUint64)\(/, `${f} must not write through a DataView`);
    assert.doesNotMatch(code, /memory\.grow|WebAssembly\.Memory\s*\(/, `${f} must not touch the memory object`);
    assert.doesNotMatch(code, /\.fill\([^)]|\.copyWithin\(/, `${f}: no bulk writes (a bare ctx.fill() that paints a path is not a memory write)`);
    assert.doesNotMatch(code, /Math\.random|Date\.now|new Date/, `${f}: no hidden randomness or clock in gameplay terms`);
    for (const m of code.matchAll(/\bexports\.(\w+)/g)) assert.ok(/^(init|tick|memory)$/.test(m[1]), `${f} uses exports.${m[1]}`);
    for (const m of code.matchAll(/this\.engine\.(\w+)/g)) assert.ok(/^(init|tick)$/.test(m[1]), `${f} calls engine.${m[1]}`);
  }
  const shell = readFileSync(join(WEB, 'shell.js'), 'utf8');
  assert.equal([...shell.matchAll(/\.init\(/g)].length, 1, 'init is called in one place');
  assert.equal([...shell.matchAll(/\.tick\(/g)].length, 1, 'tick is called in one place');
});

test('boundary: no gameplay rules in the shell (no collision, scoring, lives or level logic)', () => {
  for (const f of ['shell.js', 'view.js', 'input.js', 'clock.js', 'main.js']) {
    const code = readFileSync(join(WEB, f), 'utf8');
    assert.doesNotMatch(code, /\b(collide|collision|intersect|overlap|bounce|velocity|speed\s*[-+*]?=|lives\s*(-=|\+=|--|\+\+)|score\s*(\+=|-=)|nextLevel|levelUp)\b/i, f);
  }
});

// ================================================================ build output and static serving

test('build: public/ contains the complete static site and a valid WASM binary', () => {
  const html = readFileSync(join(PUBLIC, 'index.html'), 'utf8');
  for (const f of ['index.html', 'style.css', 'main.js', 'shell.js', 'input.js', 'clock.js', 'view.js', 'render.js', 'engine.wasm']) {
    assert.ok(existsSync(join(PUBLIC, f)), `public/${f}`);
  }
  for (const f of readdirSync(WEB)) assert.equal(readFileSync(join(PUBLIC, f), 'utf8'), readFileSync(join(WEB, f), 'utf8'), `${f} is current`);
  assert.match(html, /<script type="module" src="main\.js">/);
  assert.match(html, /href="style\.css"/);
  assert.match(html, /<canvas id="game" width="320" height="240"/);
  const wasm = readFileSync(join(PUBLIC, 'engine.wasm'));
  assert.deepEqual([...wasm.subarray(0, 4)], [0x00, 0x61, 0x73, 0x6d], 'WASM magic number');
  assert.equal(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).dependencies, undefined, 'no runtime dependencies');
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).devDependencies), ['wabt']);
  const css = readFileSync(join(PUBLIC, 'style.css'), 'utf8');
  assert.match(css, /image-rendering:\s*pixelated/);
  assert.match(css, /aspect-ratio:\s*4\s*\/\s*3/);
});

test('build: every file the page loads is a relative path that exists (no external assets or CDNs)', () => {
  const html = readFileSync(join(PUBLIC, 'index.html'), 'utf8');
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((r) => !r.startsWith('data:'));
  assert.ok(refs.length >= 2);
  for (const r of refs) { assert.doesNotMatch(r, /^(https?:)?\/\//); assert.ok(existsSync(join(PUBLIC, r)), r); }
  for (const f of webFiles) {
    const code = readFileSync(join(PUBLIC, f), 'utf8');
    for (const m of code.matchAll(/from '(\.\/[^']+)'/g)) assert.ok(existsSync(join(PUBLIC, m[1])), `${f} imports ${m[1]}`);
    assert.doesNotMatch(code, /https?:\/\//, `${f} has no external URLs`);
  }
});

test('serving: the dev server sends .wasm as application/wasm and the right type for every asset; no escapes', async () => {
  const server = createServer(PUBLIC);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const want = { '/': 'text/html', '/index.html': 'text/html', '/style.css': 'text/css', '/main.js': 'text/javascript', '/shell.js': 'text/javascript', '/engine.wasm': 'application/wasm' };
    for (const [path, type] of Object.entries(want)) {
      const r = await fetch(base + path);
      assert.equal(r.status, 200, path);
      assert.ok(r.headers.get('content-type').startsWith(type), `${path}: ${r.headers.get('content-type')}`);
    }
    const w = await fetch(`${base}/engine.wasm`);
    const body = new Uint8Array(await w.arrayBuffer());
    assert.deepEqual([...body], [...readFileSync(join(PUBLIC, 'engine.wasm'))]);
    const { instance } = await WebAssembly.instantiateStreaming(await fetch(`${base}/engine.wasm`), {});
    assert.equal(typeof instance.exports.tick, 'function', 'instantiateStreaming works with the served MIME type');
    assert.equal((await fetch(`${base}/missing.js`)).status, 404);
    for (const path of ['/..%2fpackage.json', '/%2e%2e/package.json', '/..%5cpackage.json', '/%2e%2e%2f%2e%2e%2fpackage.json']) {
      assert.notEqual((await fetch(base + path)).status, 200, ` must not escape public/`);
    }
  } finally { server.close(); }
});
