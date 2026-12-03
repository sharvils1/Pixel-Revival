// Offline loudness estimate of the music loop next to the sound effects (no audio hardware needed): renders ideal
// oscillators with the same envelopes and bus gain as src/web/music.js and src/web/audio.js and prints peak / RMS in dBFS.
// It cannot tell how the music SOUNDS; it checks that the effects stay louder. Usage: node scripts/music-levels.mjs
import { composition, STEP_S, LOOP_STEPS, MUSIC_MAX_GAIN, DEFAULT_VOLUME } from '../src/web/music.js';
import { SOUNDS } from '../src/web/audio.js';
const RATE = 22050, SFX_MASTER = 0.35;
const wave = { square: (p) => (p % 1 < 0.5 ? 1 : -1), sawtooth: (p) => 2 * (p % 1) - 1, triangle: (p) => 1 - 4 * Math.abs((p % 1) - 0.5), sine: (p) => Math.sin(2 * Math.PI * p) };
let seed = 7; const noise = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed / 0x80000000 - 1) * 0.8; };
const db = (x) => 20 * Math.log10(Math.max(x, 1e-9));
function add(buf, c, at, master) {
  const n0 = Math.round(at * RATE), n = Math.round(c.dur * RATE); let ph = 0, lp = 0;
  for (let i = 0; i < n && n0 + i < buf.length; i++) {
    const t = i / RATE, env = c.hold && t < c.dur * 0.6 && t >= 0.005 ? c.gain : t < 0.005 ? c.gain * (t / 0.005) : c.gain * Math.pow(0.0001 / c.gain, (t - 0.005) / Math.max(c.dur - 0.005, 1e-6));
    let s;
    if (c.kind === 'noise' || c.noise) { const x = noise(); const f = c.freq ?? 1000, a = Math.min(1, 2 * Math.PI * f / RATE); lp += a * (x - lp); s = (c.noise ?? c.filter) === 'highpass' ? x - lp : (c.noise ?? c.filter) === 'lowpass' ? lp * 2 : (x - lp) * 0.6; }
    else { const f0 = c.f0, f1 = c.f1 ?? c.f0; ph += f0 * Math.pow(f1 / f0, i / n) / RATE; s = wave[c.wave](ph); }
    buf[n0 + i] += s * env * master;
  }
}
const stats = (buf) => { let pk = 0, sq = 0; for (const v of buf) { pk = Math.max(pk, Math.abs(v)); sq += v * v; } return { peak: db(pk), rms: db(Math.sqrt(sq / buf.length)) }; };
const song = composition(), dur = LOOP_STEPS * STEP_S;
const buf = new Float64Array(Math.ceil((dur + 1) * RATE));
song.forEach((evs, i) => evs.forEach((e) => add(buf, e, i * STEP_S, MUSIC_MAX_GAIN * DEFAULT_VOLUME)));
const m = stats(buf.subarray(0, Math.round(dur * RATE)));
console.log(`music loop (${dur.toFixed(1)} s, default volume): peak ${m.peak.toFixed(1)} dBFS, RMS ${m.rms.toFixed(1)} dBFS`);
console.log('sound effects (master 0.35):');
for (const [name, comps] of Object.entries(SOUNDS)) {
  const total = Math.max(...comps.map((c) => c.at + c.dur)) + 0.03, b = new Float64Array(Math.ceil(total * RATE));
  for (const c of comps) add(b, c, c.at, SFX_MASTER);
  const s = stats(b);
  console.log(`  ${name.padEnd(11)} peak ${s.peak.toFixed(1)} dBFS, RMS ${s.rms.toFixed(1)} dBFS, ${(s.peak - m.peak).toFixed(1)} dB above the music peak`);
}
