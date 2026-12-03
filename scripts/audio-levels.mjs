// Offline loudness estimate of every synthesized sound (no audio hardware needed): renders the sound definitions from
// src/web/audio.js with ideal oscillators and the same envelope, applies the master gain, and prints peak and RMS levels
// in dBFS. Used to keep the sounds consistent and clear of clipping. Usage: node scripts/audio-levels.mjs
import { SOUNDS } from '../src/web/audio.js';

const RATE = 22050, MASTER = 0.35;
const wave = { square: (p) => (p % 1 < 0.5 ? 1 : -1), sawtooth: (p) => 2 * (p % 1) - 1, triangle: (p) => 1 - 4 * Math.abs((p % 1) - 0.5), sine: (p) => Math.sin(2 * Math.PI * p) };
let seed = 7;
const noise = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed / 0x80000000 - 1) * 0.8; };
const db = (x) => 20 * Math.log10(Math.max(x, 1e-9));

function render(comps) {
  const total = Math.max(...comps.map((c) => c.at + c.dur)) + 0.03;
  const buf = new Float64Array(Math.ceil(total * RATE));
  for (const c of comps) {
    const n0 = Math.round(c.at * RATE), n = Math.round(c.dur * RATE);
    let phase = 0, lp = 0, bp1 = 0, bp2 = 0;
    for (let i = 0; i < n; i++) {
      const t = i / RATE, u = t / c.dur;
      const env = t < 0.004 ? c.gain * (t / 0.004) : c.gain * Math.pow(0.0001 / c.gain, (t - 0.004) / Math.max(c.dur - 0.004, 1e-6));
      let s;
      if (c.kind === 'osc') { const f = c.f0 * Math.pow(c.f1 / c.f0, u); phase += f / RATE; s = wave[c.wave](phase); }
      else {                                                  // crude one-pole filters: enough for a level estimate
        const x = noise();
        if (c.filter === 'lowpass') { const a = Math.min(1, 2 * Math.PI * c.freq / RATE); lp += a * (x - lp); s = lp * 2; }
        else { const a = Math.min(1, 2 * Math.PI * c.freq / RATE); bp1 += a * (x - bp1); bp2 += a * (bp1 - bp2); s = (x - bp1) * 0.6; }
      }
      buf[n0 + i] += s * env * MASTER;
    }
  }
  return buf;
}

console.log('sound        length   peak dBFS   rms dBFS (over the sound)');
const rows = [];
for (const [name, comps] of Object.entries(SOUNDS)) {
  const b = render(comps);
  let peak = 0, sum = 0, active = 0;
  for (const v of b) { peak = Math.max(peak, Math.abs(v)); if (Math.abs(v) > 0.0005) { sum += v * v; active++; } }
  const rms = Math.sqrt(sum / Math.max(active, 1));
  rows.push({ name, len: b.length / RATE, peak: db(peak), rms: db(rms) });
}
for (const r of rows) console.log(`${r.name.padEnd(12)} ${r.len.toFixed(2).padStart(5)} s   ${r.peak.toFixed(1).padStart(7)}     ${r.rms.toFixed(1).padStart(7)}`);
// Target loudness (rms dBFS) by role: constant background events are quieter than rare, meaningful ones.
const TARGET = { paddle: -30, wall: -31, brickHit: -31, brickBreak: -28, powerup: -27, lifeLost: -26, levelClear: -26, gameOver: -27, victory: -26 };
console.log('\nscale needed to reach the target rms (multiply every gain of the sound):');
for (const r of rows) console.log(`  ${r.name.padEnd(12)} x${(10 ** ((TARGET[r.name] - r.rms) / 20)).toFixed(2)}  (now ${r.rms.toFixed(1)}, target ${TARGET[r.name]})`);
const rmsVals = rows.map((r) => r.rms);
console.log(`\nrms spread: ${(Math.max(...rmsVals) - Math.min(...rmsVals)).toFixed(1)} dB; loudest peak ${Math.max(...rows.map((r) => r.peak)).toFixed(1)} dBFS`);
