// Original chiptune background music, generated with Web Audio oscillators and noise. No audio files, no samples.
//
// "Neon Run": 16 bars in A minor at 132 BPM (about 29 s per loop), written for this game.
//   lead   square wave, 8th-note melody (a rising A-minor hook; bars 9-16 answer it with a higher second phrase)
//   bass   triangle wave, driving root / octave / fifth figure
//   arp    triangle wave, 16th-note chord arpeggio, second half only
//   drums  sine kick, band-passed noise snare, high-passed noise hats, a snare roll in the last bar
//
// Timing: musical time comes from the AudioContext clock through a short look-ahead scheduler. Notes are created only
// about 0.35 s ahead, so the number of live audio nodes stays small (see maxVoices) however long the page stays open.
// The music has nothing to do with the 60 Hz engine tick: it never reads the engine, its memory, or its PRNG.
//
// Lifecycle: nothing exists until AudioEngine.unlock() (a key press or click) has created the AudioContext. The scheduler
// runs only while music is enabled, the volume is above zero, the context exists and the page is not waiting for a new
// gesture (AudioEngine sets that when the page is hidden or the window loses focus).
export const TEMPO = 132;
export const STEP_S = 60 / TEMPO / 4;            // one 16th note
export const BARS = 16;
export const STEPS_PER_BAR = 16;
export const LOOP_STEPS = BARS * STEPS_PER_BAR;
export const LOOP_SECONDS = LOOP_STEPS * STEP_S;
export const MUSIC_MAX_GAIN = 0.3;               // bus gain at volume 1.0 (the sound effects' master is 0.35 with louder voices)
export const DEFAULT_VOLUME = 0.5;
const SEMI = { C: 0, 'C#': 1, D: 2, 'D#': 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, A: 9, 'A#': 10, B: 11 };
/** Frequency in Hz of a note name such as 'A4' or 'G#5' (equal temperament, A4 = 440). */
export function noteFreq(name) {
  const m = /^([A-G]#?)(\d)$/.exec(name);
  if (!m) throw new Error(`bad note ${name}`);
  return 440 * Math.pow(2, (SEMI[m[1]] + (Number(m[2]) + 1) * 12 - 69) / 12);
}
// Chords per bar: root (bass), triad (arpeggio).
const CHORDS = [
  ['A', ['A3', 'C4', 'E4']], ['F', ['F3', 'A3', 'C4']], ['C', ['C3', 'E3', 'G3']], ['G', ['G3', 'B3', 'D4']],
  ['A', ['A3', 'C4', 'E4']], ['F', ['F3', 'A3', 'C4']], ['G', ['G3', 'B3', 'D4']], ['E', ['E3', 'G3', 'B3']],
  ['D', ['D3', 'F3', 'A3']], ['A', ['A3', 'C4', 'E4']], ['F', ['F3', 'A3', 'C4']], ['G', ['G3', 'B3', 'D4']],
  ['D', ['D3', 'F3', 'A3']], ['A', ['A3', 'C4', 'E4']], ['E', ['E3', 'G#3', 'B3']], ['A', ['A3', 'C4', 'E4']],
];
// Melody: 8 tokens per bar, each one 8th note. 'X5' = new note, '-' = hold the previous note, '.' = rest.
const MELODY = [
  'E5 . E5 A5 . C6 B5 A5', 'A5 . F5 A5 . C6 A5 F5', 'G5 . E5 G5 . C6 E6 D6', 'B5 . G5 B5 - D6 B5 G5',
  'E5 . E5 A5 . C6 B5 A5', 'C6 . A5 F5 . A5 C6 -', 'D6 . B5 G5 . B5 D6 B5', 'E6 - D6 B5 G5 B5 E5 -',
  'F5 . A5 D6 . C6 A5 F5', 'E5 . A5 C6 . E6 C6 A5', 'F5 . A5 C6 . F6 E6 C6', 'D6 - B5 G5 - B5 D6 -',
  'D6 . F6 E6 . D6 C6 A5', 'C6 . E6 D6 . C6 B5 A5', 'G#5 . B5 E6 . D6 B5 G#5', 'A5 - A5 - C6 B5 A5 .',
];
// Bass figure inside one bar: [step, which note (0 root, 1 octave, 2 fifth)]
const BASS_FIGURE = [[0, 0], [2, 0], [4, 1], [6, 0], [8, 0], [10, 0], [12, 2], [14, 1]];
const KICK_STEPS = [0, 8, 10];
const SNARE_STEPS = [4, 12];
const ROLL_STEPS = [12, 13, 14, 15];            // last bar: snare roll
const HAT_STEPS = [0, 2, 4, 6, 8, 10, 12, 14];
const GAINS = { lead: 0.07, bass: 0.1, arp: 0.03, kick: 0.12, snare: 0.055, hat: 0.018 };
function shift(name, octaves) { return name.replace(/\d$/, (d) => String(Number(d) + octaves)); }
let cache = null;
/**
 * The whole loop as plain data: an array of LOOP_STEPS entries, each a list of note events
 * { voice, wave, f0, f1?, dur (s), gain } or noise events { voice, noise: filter, freq, dur, gain }.
 */
export function composition() {
  if (cache) return cache;
  const steps = Array.from({ length: LOOP_STEPS }, () => []);
  const add = (step, ev) => steps[step].push(ev);
  for (let bar = 0; bar < BARS; bar++) {
    const base = bar * STEPS_PER_BAR;
    const [root, triad] = CHORDS[bar];
    // lead
    const tokens = MELODY[bar].split(' ');
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i] === '.' || tokens[i] === '-') continue;
      let len = 1;
      while (tokens[i + len] === '-') len++;
      add(base + i * 2, { voice: 'lead', wave: 'square', hold: true, f0: noteFreq(tokens[i]), dur: len * 2 * STEP_S * 0.9, gain: GAINS.lead });
    }
    // bass
    for (const [s, which] of BASS_FIGURE) {
      const name = `${root}2`;
      const f = which === 0 ? noteFreq(name) : which === 1 ? noteFreq(shift(name, 1)) : noteFreq(triad[2].replace(/\d$/, '2'));
      add(base + s, { voice: 'bass', wave: 'triangle', hold: true, f0: f, dur: 2 * STEP_S * 0.85, gain: GAINS.bass });
    }
    // arpeggio in the second half of the loop: triad tones one octave up, 16th notes
    if (bar >= 8) {
      const order = [0, 1, 2, 1];
      for (let s = 0; s < 16; s++) add(base + s, { voice: 'arp', wave: 'triangle', hold: true, f0: noteFreq(shift(triad[order[s % 4]], 1)), dur: STEP_S * 0.8, gain: GAINS.arp });
    }
    // drums
    for (const s of KICK_STEPS) add(base + s, { voice: 'kick', wave: 'sine', f0: 150, f1: 45, dur: 0.13, gain: GAINS.kick });
    for (const s of bar === BARS - 1 ? [...SNARE_STEPS.slice(0, 1), ...ROLL_STEPS] : SNARE_STEPS) add(base + s, { voice: 'snare', noise: 'bandpass', freq: 1800, dur: 0.09, gain: GAINS.snare });
    for (const s of HAT_STEPS) add(base + s, { voice: 'hat', noise: 'highpass', freq: 7000, dur: 0.03, gain: GAINS.hat });
  }
  cache = steps;
  return steps;
}
export class MusicPlayer {
  /**
   * @param audio     the AudioEngine (provides ctx, musicBus, noiseBuffer, needsGesture, onChange)
   * @param setTimer  setInterval-compatible function (injectable for tests)
   * @param lookahead seconds of music kept scheduled ahead of the audio clock
   */
  constructor({ audio, setTimer = (...a) => setInterval(...a), clearTimer = (...a) => clearInterval(...a), lookahead = 0.35, interval = 80, maxVoices = 24, volume = DEFAULT_VOLUME, enabled = true }) {
    this.audio = audio; this.setTimer = setTimer; this.clearTimer = clearTimer;
    this.lookahead = lookahead; this.interval = interval; this.maxVoices = maxVoices;
    this.enabled = !!enabled;
    this.volume = Math.min(1, Math.max(0, volume));
    this.running = false;
    this.timer = null;
    this.step = 0;                 // next step of the loop to schedule
    this.nextTime = 0;             // AudioContext time of that step
    this.voices = new Set();
    this.stats = { scheduledNotes: 0, steps: 0, starts: 0, stops: 0, voicesStarted: 0, voicesEnded: 0, maxLive: 0, loops: 0 };
    audio.onChange(() => this.sync());
  }
  get active() { return this.enabled && this.volume > 0; }
  get status() {
    if (this.audio.unsupported) return 'unavailable';
    if (!this.enabled) return 'off';
    if (this.volume <= 0) return 'silent (volume 0)';
    if (!this.audio.ctx) return 'locked (press a key)';
    if (this.audio.needsGesture) return 'suspended (press a key)';
    return this.running ? 'playing' : 'ready';
  }
  setEnabled(on) { this.enabled = !!on; this.sync(); }
  toggle() { this.setEnabled(!this.enabled); return this.enabled; }
  setVolume(v) {
    this.volume = Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
    this.applyVolume();
    this.sync();
  }
  applyVolume() {
    const bus = this.audio.musicBus;
    if (bus) bus.gain.value = this.volume * MUSIC_MAX_GAIN;
  }
  /** Start or stop the scheduler so that it matches the current settings and audio lifecycle. Safe to call at any time. */
  sync() {
    const a = this.audio;
    const want = this.active && !!a.ctx && !!a.musicBus && !a.needsGesture && !a.unsupported;
    if (want && !this.running) this.start();
    else if (!want && this.running) this.stop();
    else if (want) this.applyVolume();
  }
  start() {
    const ctx = this.audio.ctx;
    this.applyVolume();
    this.running = true;
    this.nextTime = ctx.currentTime + 0.06;
    this.stats.starts++;
    this.timer = this.setTimer(() => this.pump(), this.interval);
    this.pump();
  }
  /** Stop scheduling and silence the music's own voices (sound effects are not touched). The loop position is kept. */
  stop() {
    if (this.timer !== null) { this.clearTimer(this.timer); this.timer = null; }
    for (const v of [...this.voices]) this.kill(v);
    if (this.running) this.stats.stops++;
    this.running = false;
  }
  /** Schedule every step that falls inside the look-ahead window. Called by the timer; exposed for tests. */
  pump() {
    if (!this.running) return;
    const ctx = this.audio.ctx;
    const now = ctx.currentTime;
    if (this.nextTime < now) this.nextTime = now + 0.02;       // fell behind (suspended, busy tab): skip, never burst
    const song = composition();
    let guard = 0;
    while (this.nextTime < now + this.lookahead && guard++ < 16) {
      for (const ev of song[this.step]) this.note(ev, this.nextTime);
      this.stats.steps++;
      this.nextTime += STEP_S;
      this.step = (this.step + 1) % LOOP_STEPS;
      if (this.step === 0) this.stats.loops++;
    }
  }
  note(ev, t) {
    const ctx = this.audio.ctx;
    while (this.voices.size >= this.maxVoices) this.kill(this.voices.values().next().value);
    const gain = ctx.createGain();
    const nodes = [gain];
    let src;
    if (ev.noise) {
      if (!this.audio.noiseBuffer) return;
      src = ctx.createBufferSource();
      src.buffer = this.audio.noiseBuffer;
      const f = ctx.createBiquadFilter();
      f.type = ev.noise; f.frequency.value = ev.freq;
      src.connect(f); f.connect(gain);
      nodes.push(f);
    } else {
      src = ctx.createOscillator();
      src.type = ev.wave;
      src.frequency.setValueAtTime(ev.f0, t);
      if (ev.f1) src.frequency.exponentialRampToValueAtTime(ev.f1, t + ev.dur);
      src.connect(gain);
    }
    nodes.push(src);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(ev.gain, t + 0.006);
    if (ev.hold) gain.gain.setValueAtTime(ev.gain * 0.85, t + ev.dur * 0.6);       // melodic notes sustain, then release; drums just decay
    gain.gain.exponentialRampToValueAtTime(0.0001, t + ev.dur);
    gain.connect(this.audio.musicBus);
    const v = { src, nodes };
    src.onended = () => this.release(v);
    this.voices.add(v);
    this.stats.scheduledNotes++; this.stats.voicesStarted++;
    this.stats.maxLive = Math.max(this.stats.maxLive, this.voices.size);
    src.start(t);
    src.stop(t + ev.dur + 0.03);
  }
  release(v) {
    if (!this.voices.delete(v)) return;
    for (const n of v.nodes) { try { n.disconnect(); } catch { /* already disconnected */ } }
    v.src.onended = null;
    this.stats.voicesEnded++;
  }
  kill(v) {
    try { v.src.stop(); } catch { /* not started or already stopped */ }
    this.release(v);
  }
}
