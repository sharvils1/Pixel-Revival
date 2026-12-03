// Offline playtesting harness: plays each level with scripted players of different skill against the real engine and prints
// the numbers used to judge balance (clear time, lives lost, power-up flow). It reads state like a player reads the screen and
// only presses keys; to start on a given level it uses the same test-only memory writes as the unit tests.
// Usage: node scripts/playtest.mjs [seeds=12] [levels=1,2,3,4,5] [skills=all|good]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAIN = process.argv[1] === fileURLToPath(import.meta.url);   // false when imported by the tests

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FP = 65536;
const mk = () => WebAssembly.instantiate(readFileSync(join(ROOT, 'public', 'engine.wasm')), {}).then((r) => r.instance.exports);
const SEEDS = MAIN ? Number(process.argv[2] ?? 12) : 0;
const LEVELS = (process.argv[3] ?? '1,2,3,4,5').split(',').map((n) => Number(n) - 1);
const ONLY_GOOD = process.argv[4] === 'good';
const lcg = (s) => () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) >>> 8) / 16777216;

/** A scripted player. `lag`: ticks of delay in what it sees; `err`: aim error in px; `spread`: how far from the paddle centre it steers hits. */
function bot(e, { lag, err, spread, predict }, rnd) {
  const dv = new DataView(e.memory.buffer);
  const g = (n) => dv.getInt32(e[n].value, true);
  const hist = [];
  let aim = 0, prevHit = false;
  return () => {
    const ev = g('STATE_EVENTS');
    if (ev & e.EVT_PADDLE_HIT.value) aim = (rnd() * 2 - 1) * spread + (rnd() * 2 - 1) * err;
    const screen = g('STATE_SCREEN');
    if (screen !== e.SCREEN_PLAYING.value) return 4 & (rnd() < 0.5 ? 4 : 0);
    if (g('BALL_STATE') === e.BALL_STUCK.value) return rnd() < 0.5 ? 4 : 0;
    hist.push([g('BALL_X') / FP, g('BALL_Y') / FP, g('BALL_VX') / FP, g('BALL_VY') / FP]);
    if (hist.length > lag + 1) hist.shift();
    let [bx, by, vx, vy] = hist[0];
    let target = bx;
    if (predict && vy > 0) {                                 // where the ball will be when it reaches the paddle (walls only)
      const t = (222 - by) / vy;
      let x = bx + vx * t;
      const w = 316;
      x = ((x - 2) % (2 * w) + 2 * w) % (2 * w);
      target = 2 + (x > w ? 2 * w - x : x);
    }
    const c = g('PADDLE_X') / FP + g('PADDLE_W') / FP / 2;
    const want = target - aim;
    return want < c - 2 ? 1 : want > c + 2 ? 2 : 0;
  };
}

export const SKILLS = {
  'follows ball (lag 8, sloppy)': { lag: 8, err: 8, spread: 12, predict: false },
  'follows ball (lag 3)': { lag: 3, err: 4, spread: 16, predict: false },
  'predicts landing (good)': { lag: 3, err: 2, spread: 16, predict: true },
};

export async function playLevel(level, seed, skill) {
  const e = await mk();
  e.init(seed);
  const dv = new DataView(e.memory.buffer), u8 = new Uint8Array(e.memory.buffer);
  const rnd = lcg(seed * 7919 + level);
  const play = bot(e, skill, rnd);
  e.tick(4); e.tick(0);                                              // start the game
  dv.setInt32(e.STATE_LEVEL.value, level, true);                      // test-only: jump to the level and load its board
  u8.copyWithin(e.BRICKS_OFFSET.value, e.LEVELS_OFFSET.value + level * 136, e.LEVELS_OFFSET.value + level * 136 + 130);
  let left = 0; for (let i = 0; i < 130; i++) { const t = u8[e.BRICKS_OFFSET.value + i] >> 4; if (t === 1 || t === 2) left++; }
  dv.setInt32(e.STATE_BRICKS_LEFT.value, left, true);
  const m = { ticks: 0, cleared: false, lives: 0, drops: 0, caught: 0, paddle: 0, wide: 0, slow: 0, life: 0, over: false };
  const startLives = dv.getInt32(e.STATE_LIVES.value, true);
  for (let k = 0; k < 40000; k++) {
    e.tick(play());
    m.ticks++;
    const ev = dv.getInt32(e.STATE_EVENTS.value, true);
    if (ev & e.EVT_LIFE_LOST.value) m.lives++;
    if (ev & e.EVT_PADDLE_HIT.value) m.paddle++;
    if (ev & e.EVT_POWERUP_CAUGHT.value) m.caught++;
    if (ev & (e.EVT_LEVEL_CLEAR.value | e.EVT_VICTORY.value)) { m.cleared = true; break; }
    if (ev & e.EVT_GAME_OVER.value) { m.over = true; break; }
    if (k % 600 === 599) dv.setInt32(e.STATE_LIVES.value, Math.max(dv.getInt32(e.STATE_LIVES.value, true), 1), true);   // keep the run going: lives lost are counted, not enforced
  }
  return m;
}

if (MAIN) {
function table(title, rows) {
  console.log(`\n${title}`);
  for (const r of rows) console.log(r);
}

const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const levelInfo = [];
const { instance } = await WebAssembly.instantiate(readFileSync(join(ROOT, 'public', 'engine.wasm')), {});
for (let l = 0; l < 5; l++) {
  const u8 = new Uint8Array(instance.exports.memory.buffer);
  const cells = Array.from(u8.slice(instance.exports.LEVELS_OFFSET.value + l * 136, instance.exports.LEVELS_OFFSET.value + l * 136 + 130));
  levelInfo.push({ bricks: cells.filter((v) => v === 0x11 || v === 0x22).length, hits: cells.reduce((n, v) => n + (v === 0x11 ? 1 : v === 0x22 ? 2 : 0), 0), x: cells.filter((v) => v === 0x3f).length });
}
table('Level data', levelInfo.map((i, l) => `  L${l + 1}: ${i.bricks} bricks, ${i.hits} hits needed, ${i.x} indestructible, speed ${(l * 0.5 + 3).toFixed(1)} px/tick`));

for (const [name, skill] of Object.entries(SKILLS)) {
  if (ONLY_GOOD && !name.includes('good')) continue;
  const rows = [];
  for (const l of LEVELS) {
    const runs = [];
    for (let s = 1; s <= SEEDS; s++) runs.push(await playLevel(l, s, skill));
    const done = runs.filter((r) => r.cleared);
    rows.push(`  L${l + 1}: cleared ${done.length}/${runs.length}; ticks to clear ${done.length ? Math.round(avg(done.map((r) => r.ticks)) / 60) + ' s' : '-'} (avg of cleared); balls lost per level ${avg(runs.map((r) => r.lives)).toFixed(2)}; paddle hits ${Math.round(avg(runs.map((r) => r.paddle)))}; power-ups caught ${avg(runs.map((r) => r.caught)).toFixed(1)}`);
  }
  table(`Player: ${name}  (${SEEDS} seeds per level, 40000 tick cap)`, rows);
}
}
