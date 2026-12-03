// Cosmetic effects: brick debris, floating power-up labels, screen shake, level banners and victory confetti.
// Everything is derived from CHANGES the engine reports between two snapshots (a brick cell that became empty, a timer that
// restarted, a life that was lost). Effects never feed back into the game and use only a fixed pseudo-random sequence of their own.
// They advance by engine ticks (not display frames), so they freeze while the game is paused and look the same at any refresh rate.
import { LegacyText } from './text.js';
const ROW_COLORS = ['#ff3b6b', '#ff8a2a', '#ffd23a', '#38f08c', '#2fd0ff', '#a766ff'];   // same neon palette as render.js
const MAX_PARTICLES = 160;

export class Effects {
  /** @param ev  { POWERUP_CAUGHT } the engine's event id, so a caught power-up can be labelled */
  constructor(layout, ev) {
    this.L = layout;
    this.ev = ev;
    this.prev = null;
    this.prevBricks = new Uint8Array(130);
    this.particles = [];     // { x, y, vx, vy, life, max, color }
    this.floaters = [];      // { text, x, y, life, color }
    this.shake = 0;          // ticks of screen shake left
    this.banner = null;      // { text, life }
    this.seed = 0x1234567;
    this.confetti = 0;
    this.counts = { bursts: 0, labels: 0, shakes: 0, banners: 0 };   // how many effects were started (for diagnostics)
  }

  rnd() { this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0; return (this.seed >>> 8) / 16777216; }

  /** Look at the newest snapshot (and the OR of the event flags of the frame) and start whatever effects it calls for. */
  observe(st, events) {
    const p = this.prev;
    this.prev = { screenName: st.screenName, level: st.level, lives: st.lives, score: st.score, wide: st.wideTimer, slow: st.slowTimer };
    if (!p) { this.prevBricks.set(st.bricks); return; }
    const L = this.L;

    // Bricks that disappeared or were cracked while the same board was on screen.
    if (p.level === st.level && st.screenName !== 'TITLE' && p.screenName !== 'TITLE') {
      for (let i = 0; i < st.bricks.length; i++) {
        const a = this.prevBricks[i], b = st.bricks[i];
        if (a === b) continue;
        const r = Math.floor(i / L.cols), c = i % L.cols;
        const x = L.originX + c * L.brickW + L.brickW / 2, y = L.originY + r * L.brickH + L.brickH / 2;
        if (b === 0 && a !== 0) this.burst(x, y, (a >> 4) === 2 ? '#e8a030' : ROW_COLORS[r % ROW_COLORS.length], 9);
        else if (a === 0x22 && b === 0x21) this.burst(x, y, '#f0d090', 3);
      }
    }

    // Power-up caught: say which one, from what changed (timer restarted, life gained, or the 50 point fallback).
    if (events & this.ev.POWERUP_CAUGHT) {
      const cx = st.paddle.x + st.paddle.w / 2, cy = st.paddle.y - 6;
      if (st.wideTimer > p.wide) this.float('WIDE PADDLE', cx, cy, '#60e0f0');
      else if (st.slowTimer > p.slow) this.float('SLOW BALL', cx, cy, '#ff80d8');
      else if (st.lives > p.lives) this.float('EXTRA LIFE', cx, cy, '#50e060');
      else if (st.score > p.score) this.float('+50', cx, cy, '#ffd040');
    }

    if (st.lives < p.lives) { this.counts.shakes++; this.shake = 14; this.burst(st.ball.x, Math.min(st.ball.y, L.fieldH - 4), '#ff4040', 12); }
    if (st.screenName === 'PLAYING' && (p.level !== st.level || p.screenName === 'TITLE')) { this.banner = { text: `LEVEL ${st.level}`, life: 100 }; this.counts.banners++; }
    if (st.screenName === 'VICTORY' && p.screenName !== 'VICTORY') this.confetti = 240;
    if (st.screenName === 'LEVEL_CLEAR' && p.screenName !== 'LEVEL_CLEAR') this.sparkle(30);
    this.prevBricks.set(st.bricks);
  }

  burst(x, y, color, n) {
    this.counts.bursts++;
    for (let i = 0; i < n && this.particles.length < MAX_PARTICLES; i++) {
      const a = this.rnd() * Math.PI * 2, s = 0.4 + this.rnd() * 1.4;
      this.particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 0.5, life: 22 + Math.floor(this.rnd() * 14), max: 36, color });
    }
  }
  sparkle(n) {
    const colors = ['#ffd040', '#ffffff', '#60e0f0', '#ff80d8'];
    for (let i = 0; i < n && this.particles.length < MAX_PARTICLES; i++) {
      this.particles.push({ x: 20 + this.rnd() * 280, y: 40 + this.rnd() * 120, vx: (this.rnd() - 0.5) * 0.6, vy: -0.2 - this.rnd() * 0.5, life: 30 + Math.floor(this.rnd() * 30), max: 60, color: colors[Math.floor(this.rnd() * 4)] });
    }
  }
  float(text, x, y, color) {
    this.counts.labels++; this.floaters.push({ text, x: Math.max(40, Math.min(280, x)), y, life: 60, color }); if (this.floaters.length > 4) this.floaters.shift(); }

  /** Advance by `ticks` engine ticks. */
  step(ticks) {
    for (let t = 0; t < ticks; t++) {
      for (const q of this.particles) { q.x += q.vx; q.y += q.vy; q.vy += 0.045; q.life--; }
      this.particles = this.particles.filter((q) => q.life > 0);
      for (const f of this.floaters) { f.y -= 0.35; f.life--; }
      this.floaters = this.floaters.filter((f) => f.life > 0);
      if (this.shake > 0) this.shake--;
      if (this.banner && --this.banner.life <= 0) this.banner = null;
      if (this.confetti > 0) {
        this.confetti--;
        if (this.confetti % 2 === 0 && this.particles.length < MAX_PARTICLES) {
          const colors = ['#e04040', '#d8c020', '#40c050', '#30a8d8', '#ffffff', '#ff80d8'];
          this.particles.push({ x: this.rnd() * 320, y: 22, vx: (this.rnd() - 0.5) * 0.8, vy: 0.5 + this.rnd() * 0.8, life: 90, max: 90, color: colors[Math.floor(this.rnd() * 6)] });
        }
      }
    }
  }

  /** Screen shake offset in logical pixels (0 when not shaking). Alternates each tick, fading out. */
  shakeOffset() {
    if (this.shake <= 0) return [0, 0];
    const a = Math.min(3, Math.ceil(this.shake / 4));
    return [this.shake % 2 ? a : -a, this.shake % 3 === 0 ? 1 : -1];
  }

  /** Draw particles on the game canvas ctx; labels and banners go through hi (device-resolution text layer) when given. */
  draw(ctx, hi = null) {
    const H = hi ?? new LegacyText(ctx);
    for (const q of this.particles) {
      ctx.globalAlpha = Math.max(0, Math.min(1, q.life / (q.max * 0.5)));
      ctx.fillStyle = q.color;
      ctx.fillRect(Math.round(q.x), Math.round(q.y), 2, 2);
    }
    ctx.globalAlpha = 1;
    for (const f of this.floaters) {
      const alpha = Math.min(1, f.life / 20);
      ctx.globalAlpha = alpha;
      H.text(f.text, Math.round(f.x), Math.round(f.y), 8, f.color, 'center', { alpha, shadow: true });
    }
    ctx.globalAlpha = 1;
    if (this.banner) {
      const b = this.banner, a = Math.max(0, Math.min(1, b.life / 25, (100 - b.life) / 8 + 0.2));
      ctx.globalAlpha = a * 0.85;
      ctx.fillStyle = '#04051a'; ctx.fillRect(0, 150, 320, 22);
      ctx.fillStyle = '#ff3fd0'; ctx.fillRect(0, 150, 320, 1); ctx.fillRect(0, 171, 320, 1);
      ctx.globalAlpha = a;
      H.text(b.text, 160, 161, 14, '#ffb830', 'center', { alpha: a, glow: '#ffb830' });
      ctx.globalAlpha = 1;
    }
  }
}