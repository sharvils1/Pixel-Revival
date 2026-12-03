// Synthesized sound effects with the Web Audio API: oscillators, gain envelopes and a generated noise buffer.
// Nothing is loaded from files. This module is presentation only: it receives engine event bits (the engine's
// EVT_* flags, captured after every tick) and turns them into short sounds. It never touches the engine, its memory
// or its timing, and it decides nothing about the game.

export const TICK_S = 1 / 60;

// Highest priority first. Used for the per-tick combination policy and for dropping events when the queue is full.
const ORDER = ['victory', 'gameOver', 'levelClear', 'lifeLost', 'powerup', 'brickBreak', 'brickHit', 'paddle', 'wall'];
const PRIORITY = Object.fromEntries(ORDER.map((n, i) => [n, i]));

/**
 * Which sounds one tick's event bits make (a pure function, see the policy below).
 *  1. VICTORY, GAME_OVER or LEVEL_CLEAR: only that jingle (the highest of them); every other event of the tick is dropped
 *     (the last brick's hit and the fatal LIFE_LOST would only muddy it).
 *  2. Otherwise LIFE_LOST: only that sound.
 *  3. Otherwise at most two of: power-up, brick (BRICK_DESTROYED replaces BRICK_HIT, which always comes with it),
 *     paddle, wall, in that priority order.
 */
export function soundsFor(bits, ids) {
  const has = (n) => (bits & ids[`EVT_${n}`]) !== 0;
  if (has('VICTORY')) return ['victory'];
  if (has('GAME_OVER')) return ['gameOver'];
  if (has('LEVEL_CLEAR')) return ['levelClear'];
  if (has('LIFE_LOST')) return ['lifeLost'];
  const out = [];
  if (has('POWERUP_CAUGHT')) out.push('powerup');
  if (has('BRICK_DESTROYED')) out.push('brickBreak'); else if (has('BRICK_HIT')) out.push('brickHit');
  if (has('PADDLE_HIT')) out.push('paddle');
  if (has('WALL_HIT')) out.push('wall');
  return out.slice(0, 2);
}

// Sound definitions: oscillator notes with an optional frequency sweep (f0 -> f1 over dur) and noise bursts.
// `at` is the start offset in seconds, `gain` the peak level before the master volume.
const osc = (wave, f0, f1, at, dur, gain) => ({ kind: 'osc', wave, f0, f1, at, dur, gain });
const noise = (filter, freq, at, dur, gain) => ({ kind: 'noise', filter, freq, at, dur, gain });
const notes = (wave, freqs, step, dur, gain, at = 0) => freqs.map((f, i) => osc(wave, f, f, at + i * step, dur, gain));

export const SOUNDS = {
  paddle: [osc('square', 440, 300, 0, 0.07, 0.22)],
  wall: [osc('triangle', 200, 140, 0, 0.06, 0.3)],
  brickHit: [osc('square', 560, 520, 0, 0.04, 0.18)],
  brickBreak: [noise('bandpass', 1800, 0, 0.09, 0.27), osc('square', 800, 400, 0, 0.1, 0.2)],
  powerup: notes('square', [523, 659, 784], 0.055, 0.07, 0.3),
  lifeLost: [osc('sawtooth', 420, 60, 0, 0.45, 0.4), noise('lowpass', 500, 0, 0.35, 0.4)],
  levelClear: notes('triangle', [523, 659, 784, 1047], 0.09, 0.12, 0.4),
  gameOver: notes('sawtooth', [392, 311, 262, 196], 0.2, 0.22, 0.4).concat([noise('lowpass', 400, 0.6, 0.4, 0.35)]),
  victory: [...notes('square', [523, 523, 523, 659, 784, 659, 784, 1047], 0.11, 0.1, 0.4)],
};
const LONGEST = Math.max(...Object.values(SOUNDS).map((s) => Math.max(...s.map((c) => c.at + c.dur))));

export class AudioEngine {
  /**
   * @param ctxClass  the AudioContext constructor (or undefined when Web Audio is not available)
   * @param ids       the engine's exported EVT_* constants, e.g. { EVT_PADDLE_HIT: 1, ... }
   */
  constructor({ ctxClass, ids, volume = 0.35, maxQueue = 32, maxVoices = 24, maxPerFlush = 8 }) {
    this.ctxClass = ctxClass; this.ids = ids; this.volume = volume;
    this.maxQueue = maxQueue; this.maxVoices = maxVoices; this.maxPerFlush = maxPerFlush;
    this.ctx = null; this.master = null; this.noiseBuffer = null;
    this.unsupported = !ctxClass;
    this.muted = false;
    this.needsGesture = false;          // set when audio was suspended: resume only after the next key press or click
    this.queue = [];
    this.voices = new Set();
    this.comp = null; this.musicBus = null;     // the music player (music.js) plays through musicBus, a separate gain into the same compressor
    this.listeners = [];                         // called after unlock() and suspend() so the music can follow the audio lifecycle
    this.stats = { played: {}, playedTotal: 0, droppedOverflow: 0, droppedBusy: 0, ignoredMuted: 0, ignoredInactive: 0, maxQueue: 0, voicesStarted: 0, voicesEnded: 0 };
  }

  get status() {
    if (this.unsupported) return 'unavailable';
    if (!this.ctx) return 'locked (press a key)';
    if (this.muted) return 'muted';
    if (this.needsGesture) return 'suspended (press a key)';
    return this.ctx.state === 'running' ? 'on' : 'starting';
  }

  get enabled() { return !!this.ctx && this.ctx.state === 'running' && !this.muted && !this.needsGesture; }

  /** Call from a key or pointer event handler (a user gesture). Creates the one AudioContext on first use and resumes it. */
  unlock() {
    if (this.unsupported) return;
    if (!this.ctx) {
      try { this.ctx = new this.ctxClass({ latencyHint: 'interactive' }); this.buildGraph(); } catch { this.ctx = null; this.unsupported = true; return; }
    }
    this.needsGesture = false;
    if (this.ctx.state !== 'running') {
      try { const p = this.ctx.resume(); if (p && p.catch) p.catch(() => { this.needsGesture = true; this.notify(); }); } catch { this.needsGesture = true; }
    }
    this.notify();
  }
  /** Register a function to call whenever the audio lifecycle changes (context created, resumed or suspended). */
  onChange(fn) { this.listeners.push(fn); }
  notify() { for (const fn of this.listeners) { try { fn(); } catch { /* a listener must never break the audio layer */ } } }

  buildGraph() {
    const c = this.ctx;
    this.master = c.createGain();
    this.master.gain.value = this.volume;
    const comp = c.createDynamicsCompressor();          // keeps overlapping sounds from clipping
    comp.threshold.value = -18; comp.knee.value = 12; comp.ratio.value = 8; comp.attack.value = 0.003; comp.release.value = 0.12;
    this.master.connect(comp);
    this.comp = comp;
    this.musicBus = c.createGain();                     // music has its own level and is never affected by the sound-effect mute
    this.musicBus.gain.value = 0;
    this.musicBus.connect(comp);
    comp.connect(c.destination);
    // One shared white-noise buffer from a tiny fixed generator (so it is the same every run).
    const len = Math.floor(c.sampleRate * 0.5);
    this.noiseBuffer = c.createBuffer(1, len, c.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    let s = 0x2545f491;
    for (let i = 0; i < len; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; data[i] = (s / 0x80000000 - 1) * 0.8; }
  }

  setMuted(m) {
    this.muted = !!m;
    if (this.muted) this.silence();
  }
  toggleMute() { this.setMuted(!this.muted); return this.muted; }

  /** Page hidden or window blurred: stop every sound, forget queued events and wait for a new gesture before resuming. */
  suspend() {
    this.silence();
    if (!this.ctx) return;
    this.needsGesture = true;
    try { if (this.ctx.state === 'running') { const p = this.ctx.suspend(); if (p && p.catch) p.catch(() => {}); } } catch { /* ignore */ }
    this.notify();
  }

  /** Stop everything that is playing and discard everything that is waiting. */
  silence() {
    this.queue.length = 0;
    for (const v of [...this.voices]) this.kill(v);
  }

  /**
   * Queue one tick's event bits (called right after each engine tick). `slot` is the tick's index within the current
   * animation frame, so sounds from consecutive ticks keep their 1/60 s spacing. Events are ignored (not stored) while
   * audio is off, muted or suspended, so old events can never be replayed later.
   */
  enqueue(bits, slot = 0) {
    if (!bits) return;
    if (!this.enabled) { if (this.muted) this.stats.ignoredMuted++; else this.stats.ignoredInactive++; return; }
    const sounds = soundsFor(bits, this.ids);
    if (!sounds.length) return;
    this.queue.push({ sounds, slot, prio: Math.min(...sounds.map((n) => PRIORITY[n])) });
    if (this.queue.length > this.maxQueue) {            // overflow: drop the lowest-priority entry, the oldest among equals
      let worst = 0;
      for (let i = 1; i < this.queue.length; i++) if (this.queue[i].prio > this.queue[worst].prio) worst = i;
      this.queue.splice(worst, 1);
      this.stats.droppedOverflow++;
    }
    this.stats.maxQueue = Math.max(this.stats.maxQueue, this.queue.length);
  }

  /** Start the queued sounds, in order (call once per animation frame). */
  flush() {
    if (!this.enabled) { this.queue.length = 0; return; }
    const base = this.ctx.currentTime + 0.01;
    let started = 0;
    for (const entry of this.queue) {
      for (const name of entry.sounds) {
        if (started >= this.maxPerFlush) { this.stats.droppedBusy++; continue; }
        this.play(name, base + entry.slot * TICK_S);
        started++;
      }
    }
    this.queue.length = 0;
  }

  play(name, when) {
    this.stats.played[name] = (this.stats.played[name] ?? 0) + 1;
    this.stats.playedTotal++;
    for (const c of SOUNDS[name]) this.voice(c, when + c.at);
  }

  voice(c, t) {
    const ctx = this.ctx;
    while (this.voices.size >= this.maxVoices) this.kill(this.voices.values().next().value);   // never more than maxVoices alive
    const src = c.kind === 'osc' ? ctx.createOscillator() : ctx.createBufferSource();
    const gain = ctx.createGain();
    const nodes = [src, gain];
    if (c.kind === 'osc') {
      src.type = c.wave;
      src.frequency.setValueAtTime(c.f0, t);
      if (c.f1 !== c.f0) src.frequency.exponentialRampToValueAtTime(c.f1, t + c.dur);
      src.connect(gain);
    } else {
      src.buffer = this.noiseBuffer;
      const f = ctx.createBiquadFilter();
      f.type = c.filter; f.frequency.value = c.freq;
      src.connect(f); f.connect(gain);
      nodes.push(f);
    }
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(c.gain, t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + c.dur);
    gain.connect(this.master);
    const v = { src, nodes };
    src.onended = () => this.release(v);
    this.voices.add(v);
    this.stats.voicesStarted++;
    src.start(t);
    src.stop(t + c.dur + 0.03);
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

export { LONGEST as LONGEST_SOUND_S };
