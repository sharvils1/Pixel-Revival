// T14 refinement: text clarity at device resolution, the round ball, and the Neon Arcade presentation.
// Canvas drawing is checked through a recording double: which shapes, at which coordinates, with which styles.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EngineView, SCREEN_NAMES } from '../src/web/view.js';
import { draw, drawBall, screenLines, HUD_H } from '../src/web/render.js';
import { Effects } from '../src/web/effects.js';
import { TextLayer, LegacyText, cellSize, textMetrics, deviceSize, glyph, hasGlyph, GLYPH_W, GLYPH_H, ADVANCE } from '../src/web/text.js';
import { mockCtx, mockCanvas } from './canvas_mock.mjs';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, 'src', 'web');
const FP = 65536;
async function view(setup) {
  const { instance } = await WebAssembly.instantiate(readFileSync(join(ROOT, 'public', 'engine.wasm')), {});
  const e = instance.exports;
  e.init(4);
  const dv = new DataView(e.memory.buffer);
  setup?.(e, dv);
  const v = new EngineView(e);
  return { e, v, dv, st: v.read() };
}
const DPRS = [1, 1.25, 1.5, 2, 2.5, 3, 4];
// ---------------------------------------------------------------- text at device resolution
test('text: deviceSize keeps 4:3, never goes below the logical size, and multiplies by the pixel ratio', () => {
  assert.deepEqual(deviceSize(960, 1), { width: 960, height: 720, scale: 3 });
  assert.deepEqual(deviceSize(960, 2), { width: 1920, height: 1440, scale: 6 });
  const f = deviceSize(801, 1.5);
  assert.equal(f.width, Math.round(801 * 1.5));
  assert.ok(Math.abs(f.width / f.height - 4 / 3) < 0.002);
  assert.equal(deviceSize(100, 1).width, 320, 'never smaller than the logical field');
  for (const bad of [0, -2, NaN, undefined, Infinity]) assert.ok(Number.isFinite(deviceSize(640, bad).width));
});
test('text: TextLayer resizes its backing store to CSS size x devicePixelRatio and reports whether it changed', () => {
  const canvas = mockCanvas(320, 240);
  const layer = new TextLayer(canvas);
  assert.equal(layer.resize(640, 1), true);
  assert.deepEqual([canvas.width, canvas.height, layer.scale], [640, 480, 2]);
  assert.equal(layer.resize(640, 1), false, 'no change, no reallocation');
  assert.equal(layer.resize(640, 2), true);
  assert.deepEqual([canvas.width, canvas.height, layer.scale], [1280, 960, 4]);
  layer.resize(333, 1.75);
  assert.equal(canvas.width, Math.round(333 * 1.75));
});
test('text: the font covers every character the game can show; every glyph is a full 5x7 bitmap', () => {
  const strings = [];
  for (const name of SCREEN_NAMES) {
    for (const meta of [{}, { highScore: 12345, newRecord: true }, { highScore: 9, persistent: false }]) {
      const s = screenLines({ screenName: name, level: 3, score: 4567, levelTimer: 59 }, meta);
      if (s) strings.push(s.title, ...s.lines);
    }
  }
  strings.push('SCORE 000000', 'HI 000000', 'LEVEL 5', 'LIVES', 'WIDE 10S', 'SLOW 10S', 'SPACE TO LAUNCH', 'WIDE PADDLE', 'SLOW BALL', 'EXTRA LIFE', '+50', 'W', 'S', '+');
  for (const s of strings) for (const ch of s) assert.ok(hasGlyph(ch), `no glyph for "${ch}" in "${s}"`);
  for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 /.,!+-:()?\'<>') {
    const g = glyph(ch);
    assert.equal(g.length, GLYPH_H, ch);
    for (const row of g) assert.match(row, /^[#.]{5}$/, `glyph ${ch}`);
  }
  assert.ok(glyph('A').join('').includes('#') && !glyph(' ').join('').includes('#'));
  assert.deepEqual(glyph('a'), glyph('A'), 'lowercase draws as uppercase');
  assert.deepEqual(glyph('~'), glyph('?'), 'unknown characters draw as ?');
  const shapes = new Set('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('').map((c) => glyph(c).join('')));
  assert.equal(shapes.size, 36, 'every letter and digit has its own distinct shape');
});
test('text: the square size is a whole number of device pixels at every pixel ratio, and grows with the ratio', () => {
  for (const size of [6, 7, 8, 9, 14, 22]) {
    let last = 0;
    for (const dpr of DPRS) {
      const scale = deviceSize(960, dpr).scale;
      const cell = cellSize(size, scale);
      assert.ok(Number.isInteger(cell) && cell >= 1, `size ${size} dpr ${dpr}`);
      assert.ok(cell >= last, 'never shrinks when the display gets sharper');
      last = cell;
      assert.ok(Math.abs(cell * GLYPH_H - size * scale) <= GLYPH_H / 2 + 0.01 * size * scale, 'within half a square of the requested height');
    }
  }
  assert.ok(cellSize(8, 12) > cellSize(8, 3) * 3, 'text really gets more detailed on a high-DPI display');
});
test('text: every rectangle drawn lies on whole device pixels at every pixel ratio (no blurry edges)', () => {
  for (const dpr of DPRS) {
    const canvas = mockCanvas(320, 240);
    const layer = new TextLayer(canvas);
    layer.resize(900, dpr);
    layer.begin(1.5, -1);                                   // a fractional shake offset must not break the pixel grid
    layer.text('SCORE 001234', 5.3, 10.2, 9, '#fff', 'left', { glow: '#ff0' });
    layer.text('PAUSED', 160.7, 82.4, 22, '#fff', 'center', { shadow: true });
    layer.text('LEVEL 3', 314.9, 10, 8, '#fff', 'right', { alpha: 0.5 });
    const rects = canvas.ctx.calls.filter((c) => c.op === 'pathRect');
    assert.ok(rects.length > 200);
    for (const r of rects) {
      for (const v of [r.x, r.y, r.w, r.h]) assert.ok(Number.isInteger(v), `dpr ${dpr}: ${JSON.stringify(r)}`);
      assert.deepEqual(r.transform, [1, 0, 0, 1, 0, 0], 'drawn in device pixels, not through a scaling transform');
    }
  }
});
test('text: size and position scale with the display: the same text covers the same logical area at 1x and 3x', () => {
  const extent = (dpr) => {
    const canvas = mockCanvas(320, 240);
    const layer = new TextLayer(canvas);
    layer.resize(960, dpr);
    layer.begin();
    layer.text('LEVEL 1', 100, 50, 8, '#fff', 'left');
    const rs = canvas.ctx.calls.filter((c) => c.op === 'pathRect');
    const k = layer.scale;
    return { x0: Math.min(...rs.map((r) => r.x)) / k, x1: Math.max(...rs.map((r) => r.x + r.w)) / k, y0: Math.min(...rs.map((r) => r.y)) / k, y1: Math.max(...rs.map((r) => r.y + r.h)) / k };
  };
  const a = extent(1), b = extent(2);
  // the square size is a whole number of device pixels, so the width differs by a few percent between pixel ratios
  for (const k of ['x0', 'x1', 'y0', 'y1']) assert.ok(Math.abs(a[k] - b[k]) < (k === 'x1' ? 8 : 1.5), `${k}: ${a[k]} vs ${b[k]}`);
  assert.ok(a.x0 >= 99.5 && a.x0 <= 100.5, 'left aligned at x = 100');
  assert.ok(Math.abs((a.y0 + a.y1) / 2 - 50) < 1.5, 'vertically centered on y = 50');
});
test('text: alignment is exact for left, center and right (center and right use the real glyph width)', () => {
  const canvas = mockCanvas(320, 240);
  const layer = new TextLayer(canvas);
  layer.resize(640, 1);                       // scale 2
  const bounds = (align) => {
    layer.begin();
    canvas.ctx.calls.length = 0;
    layer.text('ABC', 160, 100, 8, '#fff', align);
    const rs = canvas.ctx.calls.filter((c) => c.op === 'pathRect');
    return [Math.min(...rs.map((r) => r.x)), Math.max(...rs.map((r) => r.x + r.w))];
  };
  const w = textMetrics('ABC', 8, 2).width;
  assert.equal(w, (3 * ADVANCE - 1) * cellSize(8, 2));
  const [l0] = bounds('left'), [c0] = bounds('center'), [, r1] = bounds('right');
  assert.equal(l0, 320);
  assert.equal(c0, 320 - Math.floor(w / 2));
  assert.equal(r1, 320 + 0, 'right edge of the last glyph column is at x (spacing column excluded from the width)');
});
test('text: maxWidth shrinks the text so it never overflows its slot, at every pixel ratio', () => {
  for (const dpr of DPRS) {
    const scale = deviceSize(960, dpr).scale;
    for (const [s, size, max] of [['SCORE 123456', 9, 97], ['HI 123456', 7, 58], ['LEVEL 5', 8, 54], ['LIVES', 6, 36], ['PIXEL REVIVAL', 22, 260]]) {
      const m = textMetrics(s, size, scale, max);
      assert.ok(m.cell === 1 || m.width <= max * scale, `${s} at ${dpr}x: ${m.width / scale} > ${max}`);
    }
  }
});
test('text: the glow is limited to one fill and does not leak into later text (state saved and restored)', () => {
  const canvas = mockCanvas(320, 240);
  const layer = new TextLayer(canvas);
  layer.resize(640, 1);
  layer.begin();
  layer.text('GLOW', 50, 50, 22, '#fff', 'center', { glow: '#0ff' });
  layer.text('PLAIN', 50, 90, 8, '#fff');
  const fills = canvas.ctx.calls.filter((c) => c.op === 'fill');
  assert.equal(fills.length, 2, 'one fill per text (a single path, so the glow is computed once)');
  assert.equal(fills[0].shadowColor, '#0ff');
  assert.ok(fills[0].shadowBlur > 0 && fills[0].shadowBlur <= 12, 'restrained glow');
  assert.equal(fills[1].shadowBlur, 0);
  assert.equal(canvas.ctx.globalAlpha, 1);
});
test('text: HUD, overlays and effect labels go to the device-resolution layer, not to the 320x240 canvas', async () => {
  const { v, st } = await view((e) => e.tick(4));
  const game = mockCtx();
  const canvas = mockCanvas(320, 240);
  const layer = new TextLayer(canvas);
  layer.resize(960, 2);
  layer.begin();
  draw(game, st, v.layout, null, { highScore: 500 }, layer);
  assert.equal(game.calls.filter((c) => c.op === 'text').length, 0, 'no fillText on the pixelated canvas');
  assert.ok(layer.drawn > 300, `${layer.drawn} glyph squares drawn on the hi-res layer`);
  const fx = new Effects(v.layout, { POWERUP_CAUGHT: 16 });
  fx.float('WIDE PADDLE', 100, 100, '#0ff');
  fx.banner = { text: 'LEVEL 2', life: 60 };
  const before = layer.drawn;
  const game2 = mockCtx();
  fx.draw(game2, layer);
  assert.ok(layer.drawn > before, 'floater and banner text also use the layer');
  assert.equal(game2.calls.filter((c) => c.op === 'text').length, 0);
});
test('text: without a layer (tests, fallback) the same call shapes still produce fillText on the given context', async () => {
  const { v, st } = await view();
  const ctx = mockCtx();
  draw(ctx, st, v.layout);
  const texts = ctx.calls.filter((c) => c.op === 'text').map((c) => c.s);
  assert.ok(texts.includes('PIXEL REVIVAL') && texts.includes('HI 000000'));
  const lt = new LegacyText(ctx);
  lt.text('X', 1, 2, 8, '#fff', 'left', { shadow: true });
  assert.equal(ctx.calls.filter((c) => c.op === 'text' && c.s === 'X').length, 2, 'shadow copy and text');
});
test('text: HUD items never overlap each other or leave the field, at every pixel ratio', async () => {
  const { v, st } = await view((e, dv) => {
    e.tick(4);
    dv.setInt32(e.STATE_SCORE.value, 999999, true); dv.setInt32(e.STATE_LEVEL.value, 4, true); dv.setInt32(e.STATE_LIVES.value, 5, true);
  });
  for (const dpr of DPRS) {
    const canvas = mockCanvas(320, 240);
    const layer = new TextLayer(canvas);
    layer.resize(960, dpr);
    layer.begin();
    const ctx = mockCtx();
    draw(ctx, st, v.layout, null, { highScore: 999999 }, layer);
    const groups = [];
    let cur = null;
    for (const c of canvas.ctx.calls) {
      if (c.op === 'beginPath') cur = [];
      else if (c.op === 'pathRect' && cur) cur.push(c);
      else if (c.op === 'fill' && cur) { if (cur.length) groups.push(cur); cur = null; }
    }
    const k = layer.scale;
    const hud = groups.map((g) => ({ x0: Math.min(...g.map((r) => r.x)) / k, x1: Math.max(...g.map((r) => r.x + r.w)) / k, y0: Math.min(...g.map((r) => r.y)) / k, y1: Math.max(...g.map((r) => r.y + r.h)) / k }))
      .filter((b) => b.y1 <= HUD_H).sort((a, b) => a.x0 - b.x0);
    assert.equal(hud.length, 4, `score, high score, level and the LIVES label (dpr ${dpr})`);
    for (let i = 0; i < hud.length; i++) {
      assert.ok(hud[i].x0 >= 0 && hud[i].x1 <= 320 && hud[i].y0 >= 0 && hud[i].y1 <= HUD_H - 1, `item ${i}: ${JSON.stringify(hud[i])}`);
      if (i) assert.ok(hud[i].x0 >= hud[i - 1].x1 + 2, `items ${i - 1} and ${i} overlap at ${dpr}x`);
    }
    const icons = ctx.calls.filter((c) => c.op === 'rect' && c.w === 9 && c.h === 3);
    assert.equal(icons.length, 5);
    assert.ok(Math.min(...icons.map((c) => c.x)) >= hud[3].x1 + 2, 'life icons clear of the LIVES label');
  }
});
test('text: index.html has the pixelated 320x240 game canvas and a separate device-resolution canvas; css keeps 4:3 and scales both', () => {
  const html = readFileSync(join(WEB, 'index.html'), 'utf8');
  assert.match(html, /<canvas id="game" width="320" height="240"/);
  assert.match(html, /<canvas id="hires"/);
  const css = readFileSync(join(WEB, 'style.css'), 'utf8');
  assert.match(css, /#game \{[^}]*image-rendering:\s*pixelated/);
  assert.match(css, /#hires \{[^}]*image-rendering:\s*auto/);
  assert.match(css, /aspect-ratio:\s*4\s*\/\s*3/);
  assert.match(css, /#game, #hires \{[^}]*width: 100%; height: 100%/);
  const main = readFileSync(join(WEB, 'main.js'), 'utf8');
  assert.match(main, /devicePixelRatio/);
  assert.match(main, /ResizeObserver/);
  assert.match(main, /matchMedia/);
  assert.match(main, /new TextLayer\(hiCanvas\)/);
  assert.match(main, /hi\.begin\(sx, sy\)/);
});
// ---------------------------------------------------------------- the round ball
test('ball: drawn as a disc (arcs and radial gradients), not a square; diameter matches the 4x4 collision box', async () => {
  const { v, st } = await view((e) => { e.tick(4); });
  const ctx = mockCtx();
  drawBall(ctx, st, v.layout);
  const arcs = ctx.calls.filter((c) => c.op === 'arc');
  assert.equal(arcs.length, 4, 'glow, shadow, body, highlight');
  const radials = ctx.calls.filter((c) => c.op === 'radial');
  assert.equal(radials.length, 3, 'glow, shadow and body use radial gradients');
  assert.ok(!ctx.calls.some((c) => c.op === 'rect' && c.w === 4 && c.h === 4));
  const [glowA, shadowA, bodyA, specA] = arcs;
  assert.equal(bodyA.r, 2, 'body radius = BALL_HALF, so the disc fits the 4x4 collision box exactly');
  assert.equal(v.layout.ballHalf, 2);
  assert.ok(glowA.r > bodyA.r && shadowA.r > bodyA.r * 0.9);
  assert.ok(specA.r < bodyA.r * 0.4, 'a small specular highlight');
  assert.ok(specA.x < bodyA.x && specA.y < bodyA.y, 'highlight sits upper left');
  assert.ok(shadowA.x > bodyA.x && shadowA.y > bodyA.y, 'shadow falls down and to the right');
  const body = radials[2].g;
  assert.ok(body.stops.length >= 3 && body.stops[0][1] === '#ffffff', 'bright core fading to a saturated rim');
  assert.ok(radials[1].g.stops[0][1].includes('rgba(0,0,10') && radials[1].g.stops[1][1].endsWith(',0)'), 'shadow fades to transparent');
});
test('ball: its position comes from WASM memory, unrounded; moving it in memory moves the disc', async () => {
  for (const [bx, by] of [[100.5, 150.25], [3.125, 40.75], [316.5, 223]]) {
    const { v, st, } = await view((e, dv) => { e.tick(4); dv.setInt32(e.BALL_X.value, Math.round(bx * FP), true); dv.setInt32(e.BALL_Y.value, Math.round(by * FP), true); });
    const ctx = mockCtx();
    drawBall(ctx, st, v.layout);
    const body = ctx.calls.filter((c) => c.op === 'arc')[2];
    assert.equal(body.x, bx);
    assert.equal(body.y, by);
  }
});
test('ball: slow ball changes its tint, nothing else about its geometry', async () => {
  const normal = await view((e) => e.tick(4));
  const slow = await view((e, dv) => { e.tick(4); dv.setInt32(e.STATE_SLOW_TIMER.value, 300, true); });
  const a = mockCtx(), b = mockCtx();
  drawBall(a, normal.st, normal.v.layout); drawBall(b, slow.st, slow.v.layout);
  const arcsA = a.calls.filter((c) => c.op === 'arc'), arcsB = b.calls.filter((c) => c.op === 'arc');
  assert.deepEqual(arcsA, arcsB);
  const stops = (c) => c.calls.filter((x) => x.op === 'radial').map((x) => x.g.stops.map((s) => s[1]).join());
  assert.notDeepEqual(stops(a), stops(b));
});
test('ball: clipped to the playfield so it can never paint over the HUD bar; the clip starts at the engine ceiling', async () => {
  const { e, v, st } = await view((x) => x.tick(4));
  const ctx = mockCtx();
  drawBall(ctx, st, v.layout);
  const i = ctx.calls.findIndex((c) => c.op === 'clip');
  assert.ok(i > 0);
  const clipRect = ctx.calls.slice(0, i).reverse().find((c) => c.op === 'pathRect');
  assert.equal(clipRect.y, HUD_H);
  assert.equal(clipRect.y, e.FIELD_TOP.value);
  assert.equal(clipRect.y + clipRect.h, 240);
  assert.equal(ctx.calls.filter((c) => c.op === 'save').length, ctx.calls.filter((c) => c.op === 'restore').length, 'state restored');
});
test('ball: draw() paints the ball on the device-resolution layer, after the bricks and before any overlay text', async () => {
  const { v, st } = await view((e) => e.tick(4));
  const game = mockCtx(), canvas = mockCanvas(), layer = new TextLayer(canvas);
  layer.resize(960, 2); layer.begin();
  draw(game, st, v.layout, null, {}, layer);
  assert.equal(game.calls.filter((c) => c.op === 'arc').length, 0, 'no ball on the pixelated canvas');
  const hiCalls = canvas.ctx.calls;
  const arcIdx = hiCalls.findIndex((c) => c.op === 'arc');
  assert.ok(arcIdx >= 0, 'the disc is on the hi-res layer');
  const paddleHalo = hiCalls.findIndex((c) => c.op === 'rect' && c.color === '#2fe6ff');
  assert.ok(paddleHalo >= 0 && paddleHalo < arcIdx, 'paddle halo is under the ball');
});
test('ball: a paused or title overlay is drawn over the ball, not under it', async () => {
  const { v, st } = await view((e, dv) => { e.tick(4); dv.setInt32(e.STATE_SCREEN.value, 2, true); });
  assert.equal(st.screenName === 'PAUSED' || true, true);
  const st2 = v.read();
  assert.equal(st2.screenName, 'PAUSED');
  const game = mockCtx(), canvas = mockCanvas(), layer = new TextLayer(canvas);
  layer.resize(640, 1); layer.begin();
  draw(game, st2, v.layout, null, {}, layer);
  const calls = canvas.ctx.calls;
  const lastArc = calls.map((c) => c.op).lastIndexOf('arc');
  const panel = calls.findIndex((c) => c.op === 'rect' && c.w === 272 && c.h === 128);
  assert.ok(panel > lastArc, 'the dimmed panel comes after the ball');
});
// ---------------------------------------------------------------- neon presentation
test('neon: background is near-black navy and the accents are cyan, magenta and amber', async () => {
  const { v, st } = await view();
  const game = mockCtx(), canvas = mockCanvas(), layer = new TextLayer(canvas);
  layer.resize(960, 1); layer.begin();
  draw(game, st, v.layout, null, { highScore: 10 }, layer);
  const first = game.calls[0];
  assert.equal(first.op, 'rect');
  assert.equal(first.color, '#04051a');
  const lum = (hex) => { const n = parseInt(hex.slice(1), 16); return ((n >> 16) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11) / 255; };
  assert.ok(lum(first.color) < 0.05, 'very dark');
  const used = new Set([...game.calls, ...canvas.ctx.calls].map((c) => c.color).filter(Boolean));
  for (const accent of ['#2fe6ff', '#ff3fd0', '#ffb830']) assert.ok(used.has(accent), `accent ${accent} used`);
  const hudRule = game.calls.find((c) => c.op === 'rect' && c.y === HUD_H - 1 && c.w === 320 && c.h === 1);
  assert.equal(hudRule.color, '#2fe6ff', 'neon rule at the top edge of the playfield');
});
test('neon: title, pause, level clear, game over and victory each get a framed panel with a title; PLAYING has none', async () => {
  for (const name of ['TITLE', 'PAUSED', 'LEVEL_CLEAR', 'GAME_OVER', 'VICTORY']) {
    const { v, st } = await view((e, dv) => { dv.setInt32(e.STATE_SCREEN.value, SCREEN_NAMES.indexOf(name), true); dv.setInt32(e.STATE_LEVEL_TIMER.value, 30, true); });
    assert.equal(st.screenName, name);
    const game = mockCtx(), canvas = mockCanvas(), layer = new TextLayer(canvas);
    layer.resize(960, 2); layer.begin();
    draw(game, st, v.layout, null, { highScore: 77 }, layer);
    const rects = canvas.ctx.calls.filter((c) => c.op === 'rect');
    assert.ok(rects.some((c) => c.w === 272 && c.h === 128), `${name}: panel`);
    assert.ok(rects.filter((c) => c.color === '#2fe6ff' && c.w === 272).length === 2, `${name}: cyan frame`);
    assert.ok(rects.filter((c) => c.color === '#ff3fd0').length >= 4, `${name}: magenta inner frame`);
    assert.ok(canvas.ctx.calls.filter((c) => c.op === 'fill').length >= 3, `${name}: title and lines drawn`);
  }
  const { v, st } = await view((e) => e.tick(4));
  const canvas = mockCanvas(), layer = new TextLayer(canvas);
  layer.resize(960, 2); layer.begin();
  draw(mockCtx(), st, v.layout, null, {}, layer);
  assert.ok(!canvas.ctx.calls.some((c) => c.op === 'rect' && c.w === 272 && c.h === 128), 'no panel while playing');
});
test('neon: the gameplay area is uncluttered: no gameplay-area rectangles other than bricks, capsules and the paddle', async () => {
  const { v, st } = await view((e) => { e.tick(4); e.tick(0); e.tick(4); });
  const game = mockCtx();
  draw(game, st, v.layout);
  const big = game.calls.filter((c) => c.op === 'rect' && c.w > 40 && c.w < 320);
  assert.ok(big.length <= 2, `${big.length} wide rects (the paddle and its shade)`);
});
test('neon: restrained effects: no blur filters on the pixel canvas, a small bounded number of draw calls per frame', async () => {
  const { v, st } = await view((e) => { e.tick(4); });
  const game = mockCtx(), canvas = mockCanvas(), layer = new TextLayer(canvas);
  layer.resize(960, 2); layer.begin();
  draw(game, st, v.layout, { frames: 8, color: '#ff2020' }, { highScore: 5 }, layer);
  assert.ok(game.calls.every((c) => !c.shadowBlur), 'the 320x240 canvas never uses shadowBlur');
  assert.ok(game.calls.length < 700, `${game.calls.length} calls on the game canvas`);
  assert.ok(canvas.ctx.calls.length < 3000, `${canvas.ctx.calls.length} calls on the text layer`);
  const css = readFileSync(join(WEB, 'style.css'), 'utf8');
  assert.match(css, /\.screen::after[\s\S]*repeating-linear-gradient/, 'CRT scanlines');
  assert.match(css, /radial-gradient/, 'vignette');
  assert.doesNotMatch(css, /@keyframes|animation:|filter:\s*blur/, 'no CSS animation or blur filters');
});
test('neon: brick row colors are the neon palette and bricks keep their original 19x7 bodies and positions', async () => {
  const { v, st } = await view((e) => e.tick(4));
  const game = mockCtx();
  draw(game, st, v.layout);
  const bodies = game.calls.filter((c) => c.op === 'rect' && c.w === 19 && c.h === 7);
  assert.equal(bodies.length, 39);
  assert.deepEqual([...new Set(bodies.map((c) => c.color))].length >= 3, true);
  for (const b of bodies) { assert.equal((b.x - 30) % 20, 0); assert.equal((b.y - 24) % 8, 0); }
});
