// Canvas 2D drawing of one engine snapshot (see view.js). Pure presentation: it draws what the engine reports and
// never decides anything. Colors, glows, flashes and text are cosmetic.
//
// Neon Arcade Revival look: near-black navy, neon cyan / magenta / amber accents, a pixel font for all text.
// Two surfaces are used when a device-resolution layer is passed as `hi` (see text.js):
//   ctx  the 320x240 pixelated canvas: background, bricks, capsules, paddle, HUD bar
//   hi   a canvas at device resolution on top of it: the round ball, overlay panels and ALL text
// Without `hi` everything is drawn on `ctx` (used by tests and as a fallback).
import { LegacyText } from './text.js';
export const HUD_H = 20;                  // the HUD bar covers y = 0..19; the engine's FIELD_TOP is the same line
const BG_TOP = '#0b0e36', BG_BOTTOM = '#04051a';
const CYAN = '#2fe6ff', MAGENTA = '#ff3fd0', AMBER = '#ffb830';
const ROW_COLORS = ['#ff3b6b', '#ff8a2a', '#ffd23a', '#38f08c', '#2fd0ff', '#a766ff'];
const CAP_STYLE = [{ fill: '#30d0e0', label: 'W' }, { fill: '#e060c0', label: 'S' }, { fill: '#50e060', label: '+' }];   // wide, slow, life
/**
 * What each screen says. Exported so tests can check the presentation for every engine screen.
 * @param meta  { highScore, newRecord, persistent } from the high-score store (not engine state)
 */
export function screenLines(st, meta = {}) {
  const hs = meta.highScore ?? 0;
  const best = meta.newRecord ? 'NEW HIGH SCORE!' : `HIGH SCORE ${hs}`;
  switch (st.screenName) {
    case 'TITLE': return { title: 'PIXEL REVIVAL', lines: ['BRICK BREAKER IN HAND-WRITTEN ASSEMBLY', `HIGH SCORE ${hs}${meta.persistent === false ? ' (THIS SESSION)' : ''}`, '', 'SPACE / ENTER  START', 'ARROWS / A D   MOVE', 'P / ESC        PAUSE'] };
    case 'PAUSED': return { title: 'PAUSED', lines: ['P / ESC TO RESUME'] };
    case 'LEVEL_CLEAR': return { title: `LEVEL ${st.level} CLEAR`, lines: [`NEXT LEVEL IN ${Math.ceil(st.levelTimer / 60)}`] };
    case 'GAME_OVER': return { title: 'GAME OVER', lines: [`SCORE ${st.score}`, best, '', 'SPACE / ENTER TO CONTINUE'] };
    case 'VICTORY': return { title: 'VICTORY', lines: [`FINAL SCORE ${st.score}`, best, '', 'SPACE / ENTER TO CONTINUE'] };
    default: return null;
  }
}
const isPrompt = (l) => /^(SPACE \/ ENTER|P \/ ESC TO)/.test(l);
export function draw(ctx, st, layout, fx = null, meta = {}, hi = null) {
  const { fieldW, fieldH } = layout;
  const H = hi ?? new LegacyText(ctx);
  const top = layout.fieldTop ?? HUD_H;
  const bg = ctx.createLinearGradient(0, top, 0, fieldH);
  bg.addColorStop(0, BG_TOP); bg.addColorStop(1, BG_BOTTOM);
  ctx.fillStyle = BG_BOTTOM;
  ctx.fillRect(0, 0, fieldW, fieldH);
  ctx.fillStyle = bg;
  ctx.fillRect(0, top, fieldW, fieldH - top);
  drawBricks(ctx, st, layout);
  drawCapsules(ctx, st, layout, H);
  drawPaddle(ctx, st, H.ctx);
  drawBall(H.ctx, st, layout);
  drawHud(ctx, st, layout, meta, H);
  if (fx && fx.frames > 0) {              // short colored flash after an engine event (cosmetic)
    ctx.globalAlpha = Math.min(0.35, fx.frames / 30);
    ctx.fillStyle = fx.color;
    ctx.fillRect(0, 0, fieldW, fieldH);
    ctx.globalAlpha = 1;
  }
  const screen = screenLines(st, meta);
  if (screen) drawOverlay(H, screen, fieldW);
  else if (st.ball.mode === 0) H.text('SPACE TO LAUNCH', fieldW / 2, 192, 8, AMBER, 'center', { shadow: true });   // BALL_STUCK: waiting on the paddle
}
function drawOverlay(H, screen, fieldW) {
  const c = H.ctx;
  const x0 = 24, y0 = 58, w = fieldW - 48, h = 128;
  c.globalAlpha = 0.88;
  c.fillStyle = '#04051a';
  c.fillRect(x0, y0, w, h);
  c.globalAlpha = 1;
  c.fillStyle = CYAN;                                         // neon frame: cyan outer line, magenta inner line
  c.fillRect(x0, y0, w, 1); c.fillRect(x0, y0 + h - 1, w, 1); c.fillRect(x0, y0, 1, h); c.fillRect(x0 + w - 1, y0, 1, h);
  c.fillStyle = MAGENTA;
  c.fillRect(x0 + 3, y0 + 3, w - 6, 1); c.fillRect(x0 + 3, y0 + h - 4, w - 6, 1); c.fillRect(x0 + 3, y0 + 3, 1, h - 6); c.fillRect(x0 + w - 4, y0 + 3, 1, h - 6);
  c.fillStyle = AMBER;
  for (const [cx, cy] of [[x0 - 1, y0 - 1], [x0 + w - 2, y0 - 1], [x0 - 1, y0 + h - 2], [x0 + w - 2, y0 + h - 2]]) c.fillRect(cx, cy, 3, 3);
  H.text(screen.title, fieldW / 2 + 1, 83, 20, MAGENTA, 'center', { maxWidth: 250 });                       // offset copy behind: a cheap "chromatic" edge
  H.text(screen.title, fieldW / 2, 82, 20, '#eaffff', 'center', { glow: CYAN, maxWidth: 250 });
  screen.lines.forEach((l, i) => {
    const color = l.startsWith('NEW HIGH') ? AMBER : isPrompt(l) ? AMBER : '#b8c4ff';
    H.text(l, fieldW / 2, 110 + i * 12, 7, color, 'center', { maxWidth: 256 });
  });
}
function drawBricks(ctx, st, L) {
  for (let r = 0; r < L.rows; r++) {
    for (let c = 0; c < L.cols; c++) {
      const v = st.bricks[r * L.cols + c];
      if (!v) continue;
      const x = L.originX + c * L.brickW, y = L.originY + r * L.brickH, w = L.brickW - 1, h = L.brickH - 1;
      const type = v >> 4;
      if (type === 3) {                                              // indestructible: steel with a cyan rivet pair
        ctx.fillStyle = '#8890a8'; ctx.fillRect(x, y, w, h);
        ctx.fillStyle = '#4a5270'; ctx.fillRect(x, y + h - 1, w, 1);
        ctx.fillStyle = CYAN; ctx.fillRect(x + 2, y + 2, 2, 2); ctx.fillRect(x + w - 4, y + 2, 2, 2);
      } else if (type === 2) {                                       // tough: lighter once damaged (one hit left)
        const damaged = (v & 15) === 1;
        glow(ctx, x, y, w, h, '#ffb830');
        ctx.fillStyle = damaged ? '#ffd88a' : '#d07a18'; ctx.fillRect(x, y, w, h);
        ctx.fillStyle = damaged ? '#a06820' : '#704010'; ctx.fillRect(x, y + h - 1, w, 1);
        if (damaged) { ctx.fillStyle = '#704010'; ctx.fillRect(x + 6, y + 1, 1, h - 2); ctx.fillRect(x + 11, y + 2, 1, h - 3); }
      } else {                                                       // normal
        const color = ROW_COLORS[r % ROW_COLORS.length];
        glow(ctx, x, y, w, h, color);
        ctx.fillStyle = color; ctx.fillRect(x, y, w, h);
        ctx.fillStyle = 'rgba(255,255,255,0.4)'; ctx.fillRect(x, y, w, 1);
        ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(x, y + h - 1, w, 1);
      }
    }
  }
}
/** Restrained neon: a faint 1 px halo of the brick's own color in the gap around it (a plain rect, no blur filter). */
function glow(ctx, x, y, w, h, color) {
  ctx.globalAlpha = 0.16;
  ctx.fillStyle = color;
  ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
  ctx.globalAlpha = 1;
}
function drawCapsules(ctx, st, L, H) {
  for (const c of st.caps) {
    const s = CAP_STYLE[c.type] ?? CAP_STYLE[0];
    glow(ctx, Math.round(c.x), Math.round(c.y), L.capW, L.capH, s.fill);
    ctx.fillStyle = s.fill;
    ctx.fillRect(Math.round(c.x), Math.round(c.y), L.capW, L.capH);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(Math.round(c.x), Math.round(c.y + L.capH - 1), L.capW, 1);
    H.text(s.label, Math.round(c.x + L.capW / 2), Math.round(c.y + L.capH / 2), 6, '#001018');
  }
}
function drawPaddle(ctx, st, hiCtx) {
  const p = st.paddle;
  const x = Math.round(p.x), y = Math.round(p.y), w = Math.round(p.w), h = Math.round(p.h);
  const wide = st.wideTimer > 0;
  ctx.fillStyle = wide ? '#7cf0ff' : '#c4f2ff';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = wide ? '#2090b0' : '#3a74a8';
  ctx.fillRect(x, y + h - 2, w, 2);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x + 1, y, w - 2, 1);
  hiCtx.fillStyle = CYAN;                                      // two translucent halos (smooth edges on the device-resolution layer)
  hiCtx.globalAlpha = 0.1; hiCtx.fillRect(x - 2, y - 2, w + 4, h + 4);
  hiCtx.globalAlpha = 0.07; hiCtx.fillRect(x - 4, y - 4, w + 8, h + 8);
  hiCtx.globalAlpha = 1;
}
/**
 * The round ball. Its center comes from the engine (BALL_X / BALL_Y in WASM memory); its collision box stays the engine's
 * 4x4 square, so the disc has the same 4 px diameter and never extends beyond the box. Drawn with radial gradients: a soft
 * glow, a drop shadow offset down-right (like the brick and paddle shades), a lit sphere and a small specular highlight.
 */
export function drawBall(ctx, st, L) {
  const b = st.ball, r = L.ballHalf, x = b.x, y = b.y;
  const slow = st.slowTimer > 0;
  const lit = slow ? ['#ffffff', '#ffc2f0', '#e03cb8'] : ['#ffffff', '#c4f4ff', '#2f9cff'];
  const halo = slow ? '255,80,216' : '47,230,255';
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, L.fieldTop ?? HUD_H, L.fieldW, L.fieldH - (L.fieldTop ?? HUD_H));   // belt and braces: never paint into the HUD
  ctx.clip();
  const g = ctx.createRadialGradient(x, y, r * 0.5, x, y, r * 2.6);              // glow
  g.addColorStop(0, `rgba(${halo},0.30)`); g.addColorStop(1, `rgba(${halo},0)`);
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(x, y, r * 2.6, 0, Math.PI * 2); ctx.fill();
  const sx = x + r * 0.45, sy = y + r * 0.6;                                      // shadow
  const sh = ctx.createRadialGradient(sx, sy, 0, sx, sy, r * 1.15);
  sh.addColorStop(0, 'rgba(0,0,10,0.55)'); sh.addColorStop(1, 'rgba(0,0,10,0)');
  ctx.fillStyle = sh;
  ctx.beginPath(); ctx.arc(sx, sy, r * 1.15, 0, Math.PI * 2); ctx.fill();
  const fx = x - r * 0.35, fy = y - r * 0.4;                                      // body, lit from the upper left
  const body = ctx.createRadialGradient(fx, fy, r * 0.1, x, y, r);
  body.addColorStop(0, lit[0]); body.addColorStop(0.45, lit[1]); body.addColorStop(1, lit[2]);
  ctx.fillStyle = body;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.95)';                                       // specular highlight
  ctx.beginPath(); ctx.arc(x - r * 0.38, y - r * 0.42, r * 0.22, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}
function drawHud(ctx, st, L, meta, H) {
  ctx.fillStyle = '#080b2a';
  ctx.fillRect(0, 0, L.fieldW, HUD_H - 1);
  ctx.fillStyle = CYAN;                                        // neon rule under the HUD: the top edge of the playfield
  ctx.fillRect(0, HUD_H - 1, L.fieldW, 1);
  ctx.fillStyle = 'rgba(255,63,208,0.5)';
  ctx.fillRect(0, HUD_H - 2, L.fieldW, 1);
  H.text(`SCORE ${String(st.score).padStart(6, '0')}`, 5, 10, 9, '#ffd878', 'left', { glow: AMBER, maxWidth: 97 });
  H.text(`HI ${String(meta.highScore ?? 0).padStart(6, '0')}`, 104, 10, 7, meta.newRecord ? AMBER : '#ff7fe0', 'left', { maxWidth: 58 });
  H.text(`LEVEL ${st.level}`, 166, 10, 8, '#7ff2ff', 'left', { glow: CYAN, maxWidth: 54 });
  H.text('LIVES', 224, 10, 6, '#8a93d8', 'left', { maxWidth: 36 });
  for (let i = 0; i < st.lives; i++) {
    const x = L.fieldW - 5 - (i + 1) * 11 + 2;
    ctx.fillStyle = '#c4f2ff'; ctx.fillRect(x, 8, 9, 3);
    ctx.fillStyle = '#3a74a8'; ctx.fillRect(x, 10, 9, 1);
  }
  // Active effects, with the seconds left (the engine counts 60 ticks per second).
  let ex = 4;
  const bar = (label, ticks, color) => {
    const secs = Math.ceil(ticks / 60);
    H.text(`${label} ${secs}S`, ex, L.fieldH - 6, 7, color, 'left', { shadow: true });
    ex += 56;
  };
  if (st.wideTimer > 0) bar('WIDE', st.wideTimer, '#7cf0ff');
  if (st.slowTimer > 0) bar('SLOW', st.slowTimer, '#ff80d8');
}
