// Measures which axis the engine reflects when the ball hits a brick, against an exact swept-box oracle (floating point is fine here:
// this is a measuring tool, not engine code). Usage: node scripts/corner-check.mjs [trials=20000]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FP = 65536;
const N = Number(process.argv[2] ?? 20000);
const bytes = readFileSync(join(ROOT, 'public', 'engine.wasm'));
const lcg = (s) => () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) >>> 8) / 16777216;
const rnd = lcg(12345);

// Brick (row 5, col 6): x 150..170, y 64..72. Ball box half-size 2.
const BX0 = 150, BX1 = 170, BY0 = 64, BY1 = 72, H = 2;

/** First-contact axis from an exact sweep of the 4x4 box against the brick: 'x', 'y' or 'xy' (exact corner). */
function oracle(px, py, vx, vy) {
  const xmin = BX0 - H, xmax = BX1 + H, ymin = BY0 - H, ymax = BY1 + H;
  const ent = (p, v, lo, hi) => (v > 0 ? (lo - p) / v : v < 0 ? (hi - p) / v : -Infinity);
  const ext = (p, v, lo, hi) => (v > 0 ? (hi - p) / v : v < 0 ? (lo - p) / v : Infinity);
  const tx0 = ent(px, vx, xmin, xmax), ty0 = ent(py, vy, ymin, ymax);
  const t0 = Math.max(tx0, ty0), t1 = Math.min(ext(px, vx, xmin, xmax), ext(py, vy, ymin, ymax));
  if (!(t0 < t1) || t0 < 0) return null;                             // misses, or already inside
  if (Math.abs(tx0 - ty0) < 1e-6) return 'xy';
  return tx0 > ty0 ? 'x' : 'y';
}

async function trial(px, py, vx, vy) {
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const e = instance.exports, dv = new DataView(e.memory.buffer), u8 = new Uint8Array(e.memory.buffer);
  e.init(1); e.tick(4); e.tick(0);
  u8.fill(0, e.BRICKS_OFFSET.value, e.BRICKS_OFFSET.value + 130);
  u8[e.BRICKS_OFFSET.value + 5 * 13 + 6] = 0x22;                         // tough: survives the hit
  u8[e.BRICKS_OFFSET.value + 9 * 13 + 12] = 0x3f;                        // far indestructible brick keeps the level alive
  dv.setInt32(e.STATE_BRICKS_LEFT.value, 2, true);
  const set = (n, v) => dv.setInt32(e[n].value, Math.round(v * FP), true);
  set('BALL_X', px); set('BALL_Y', py); set('BALL_VX', vx); set('BALL_VY', vy); dv.setInt32(e.BALL_STATE.value, 1, true);
  for (let k = 0; k < 40; k++) {
    e.tick(0);
    if (dv.getInt32(e.STATE_EVENTS.value, true) & e.EVT_BRICK_HIT.value) {
      const nvx = dv.getInt32(e.BALL_VX.value, true) / FP, nvy = dv.getInt32(e.BALL_VY.value, true) / FP;
      return (Math.sign(nvx) !== Math.sign(vx) ? 'x' : '') + (Math.sign(nvy) !== Math.sign(vy) ? 'y' : '');
    }
  }
  return null;
}

const stats = { n: 0, ok: 0, wrong: 0, cornerBand: { n: 0, wrong: 0 }, examples: [] };
for (let i = 0; i < N; i++) {
  const speed = 3 + Math.floor(rnd() * 5) * 0.5;                       // the five level speeds
  const ang = (rnd() * 2 - 1) * 70 * Math.PI / 180;                    // angle from the vertical
  const fromAbove = rnd() < 0.5;
  const vx = speed * Math.sin(ang) * (rnd() < 0.5 ? 1 : -1), vy = speed * Math.cos(ang) * (fromAbove ? 1 : -1);
  // start 12..30 px before the brick along the reverse direction, aimed at a random point of the brick's faces
  const tx = BX0 - 3 + rnd() * (BX1 - BX0 + 6), ty = (fromAbove ? BY0 : BY1) + (rnd() * 2 - 1) * 3;
  const d = 12 + rnd() * 18, len = Math.hypot(vx, vy);
  const px = tx - vx / len * d, py = ty - vy / len * d;
  const truth = oracle(px, py, vx, vy);
  if (!truth) continue;
  const got = await trial(px, py, vx, vy);
  if (got === null) continue;
  stats.n++;
  const ok = got === truth || (truth === 'xy' && got.length >= 1);
  const nearCorner = Math.min(Math.abs(tx - BX0), Math.abs(tx - BX1)) < 4;
  if (nearCorner) stats.cornerBand.n++;
  if (ok) stats.ok++; else { stats.wrong++; if (nearCorner) stats.cornerBand.wrong++; if (stats.examples.length < 4) stats.examples.push({ px: px.toFixed(2), py: py.toFixed(2), vx: vx.toFixed(2), vy: vy.toFixed(2), truth, got }); }
}
console.log(`trials with a brick hit: ${stats.n}`);
console.log(`reflected the axis of first contact: ${stats.ok} (${(100 * stats.ok / stats.n).toFixed(2)}%), other axis: ${stats.wrong} (${(100 * stats.wrong / stats.n).toFixed(2)}%)`);
console.log(`within 4 px of a brick corner: ${stats.cornerBand.n} trials, ${stats.cornerBand.wrong} wrong (${(100 * stats.cornerBand.wrong / Math.max(1, stats.cornerBand.n)).toFixed(1)}%)`);
for (const x of stats.examples) console.log('  example', JSON.stringify(x));
