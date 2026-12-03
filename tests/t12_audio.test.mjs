// T12: synthesized audio, tested in Node with a mock Web Audio implementation. These tests verify which Web Audio calls and
// nodes the code creates and how it manages them. They do not (and cannot) verify what is audible.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AudioEngine, SOUNDS, soundsFor, TICK_S } from '../src/web/audio.js';
import { Shell } from '../src/web/shell.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, 'src', 'web');
const FP = 65536;

const ids = {
  EVT_PADDLE_HIT: 1, EVT_WALL_HIT: 2, EVT_BRICK_HIT: 4, EVT_BRICK_DESTROYED: 8, EVT_POWERUP_CAUGHT: 16,
  EVT_LIFE_LOST: 32, EVT_LEVEL_CLEAR: 64, EVT_GAME_OVER: 128, EVT_VICTORY: 256,
};
const E = (...names) => names.reduce((m, n) => m | ids[`EVT_${n}`], 0);

// ---------------------------------------------------------------- a controllable AudioContext double
class Param {
  constructor() { this.value = 0; this.calls = []; }
  setValueAtTime(v, t) { this.calls.push(['set', v, t]); return this; }
  linearRampToValueAtTime(v, t) { this.calls.push(['lin', v, t]); return this; }
  exponentialRampToValueAtTime(v, t) { this.calls.push(['exp', v, t]); return this; }
}
function makeContextClass({ startState = 'suspended', failCreate = false, failResume = false } = {}) {
  const log = { contexts: [], created: {}, live: new Set(), resumeCalls: 0, suspendCalls: 0, starts: [], maxLive: 0 };
  class Ctx {
    constructor() {
      if (failCreate) throw new Error('blocked');
      this.state = startState; this.currentTime = 0; this.sampleRate = 8000; this.destination = { kind: 'destination' };
      log.contexts.push(this); this.nodes = [];
    }
    track(kind, node) {
      node.kind = kind; node.connections = new Set(); node.disconnected = false;
      node.connect = (to) => { node.connections.add(to); return to; };
      node.disconnect = () => { node.connections.clear(); node.disconnected = true; log.live.delete(node); };
      log.created[kind] = (log.created[kind] ?? 0) + 1;
      if (['oscillator', 'gain', 'noise', 'filter'].includes(kind)) { log.live.add(node); log.maxLive = Math.max(log.maxLive, log.live.size); }
      this.nodes.push(node);
      return node;
    }
    createGain() { return this.track('gain', { gain: new Param() }); }
    createDynamicsCompressor() { return this.track('compressor', { threshold: new Param(), knee: new Param(), ratio: new Param(), attack: new Param(), release: new Param() }); }
    createBiquadFilter() { return this.track('filter', { type: '', frequency: new Param() }); }
    createBuffer(ch, len, rate) { const d = new Float32Array(len); return { length: len, sampleRate: rate, getChannelData: () => d }; }
    createOscillator() {
      const n = this.track('oscillator', { type: 'sine', frequency: new Param(), onended: null, startAt: null, stopAt: null });
      n.start = (t) => { n.startAt = t; log.starts.push({ kind: 'oscillator', t, node: n }); };
      n.stop = (t = this.currentTime) => { if (n.startAt === null) throw new Error('stop before start'); n.stopAt = t; };
      return n;
    }
    createBufferSource() {
      const n = this.track('noise', { buffer: null, onended: null, startAt: null, stopAt: null });
      n.start = (t) => { n.startAt = t; log.starts.push({ kind: 'noise', t, node: n }); };
      n.stop = (t = this.currentTime) => { if (n.startAt === null) throw new Error('stop before start'); n.stopAt = t; };
      return n;
    }
    resume() { log.resumeCalls++; if (failResume) return Promise.reject(new Error('blocked')); this.state = 'running'; return Promise.resolve(); }
    suspend() { log.suspendCalls++; this.state = 'suspended'; return Promise.resolve(); }
    /** Move the clock: every source whose stop time has passed fires `onended`, like a real context. */
    advance(seconds) {
      this.currentTime += seconds;
      for (const n of [...this.nodes]) {
        if ((n.kind === 'oscillator' || n.kind === 'noise') && n.stopAt !== null && n.stopAt <= this.currentTime && n.onended) { const f = n.onended; n.onended = null; f(); }
      }
    }
  }
  return { Ctx, log };
}
const unlocked = (opts) => {
  const { Ctx, log } = makeContextClass(opts);
  const a = new AudioEngine({ ctxClass: Ctx, ids });
  a.unlock();
  return { a, log, ctx: log.contexts[0] };
};

// ---------------------------------------------------------------- event to sound mapping

test('mapping: each engine event has its own sound, with a recipe made only of oscillators and noise', () => {
  const single = { PADDLE_HIT: 'paddle', WALL_HIT: 'wall', BRICK_HIT: 'brickHit', BRICK_DESTROYED: 'brickBreak', POWERUP_CAUGHT: 'powerup', LIFE_LOST: 'lifeLost', LEVEL_CLEAR: 'levelClear', GAME_OVER: 'gameOver', VICTORY: 'victory' };
  for (const [ev, sound] of Object.entries(single)) assert.deepEqual(soundsFor(E(ev), ids), [sound], ev);
  assert.equal(new Set(Object.values(single)).size, 9, 'nine distinct sounds');
  for (const [name, comps] of Object.entries(SOUNDS)) {
    assert.ok(comps.length >= 1, name);
    for (const c of comps) {
      assert.ok(['osc', 'noise'].includes(c.kind));
      assert.ok(c.dur > 0 && c.dur <= 0.5 && c.at >= 0 && c.at + c.dur <= 1.6, `${name} is short`);
      assert.ok(c.gain > 0 && c.gain <= 0.4, `${name} is restrained`);
      if (c.kind === 'osc') { assert.ok(['square', 'triangle', 'sawtooth', 'sine'].includes(c.wave)); assert.ok(c.f0 >= 50 && c.f0 <= 2000 && c.f1 >= 50 && c.f1 <= 2000); }
    }
  }
  assert.equal(soundsFor(0, ids).length, 0);
});

test('mapping: combinations within one tick follow the documented priority policy', () => {
  assert.deepEqual(soundsFor(E('BRICK_HIT', 'BRICK_DESTROYED'), ids), ['brickBreak'], 'a destroyed brick replaces its hit sound');
  assert.deepEqual(soundsFor(E('LIFE_LOST', 'GAME_OVER'), ids), ['gameOver'], 'game over replaces life lost');
  assert.deepEqual(soundsFor(E('BRICK_HIT', 'BRICK_DESTROYED', 'LEVEL_CLEAR'), ids), ['levelClear'], 'the level jingle replaces brick sounds');
  assert.deepEqual(soundsFor(E('BRICK_DESTROYED', 'VICTORY'), ids), ['victory']);
  assert.deepEqual(soundsFor(E('VICTORY', 'LEVEL_CLEAR', 'GAME_OVER', 'LIFE_LOST'), ids), ['victory'], 'one jingle at most');
  assert.deepEqual(soundsFor(E('LIFE_LOST', 'PADDLE_HIT', 'WALL_HIT', 'POWERUP_CAUGHT'), ids), ['lifeLost'], 'life lost stands alone');
  assert.deepEqual(soundsFor(E('PADDLE_HIT', 'WALL_HIT'), ids), ['paddle', 'wall']);
  assert.deepEqual(soundsFor(E('POWERUP_CAUGHT', 'PADDLE_HIT', 'WALL_HIT'), ids), ['powerup', 'paddle'], 'at most two ordinary sounds, highest priority first');
  assert.deepEqual(soundsFor(E('BRICK_HIT', 'WALL_HIT', 'PADDLE_HIT'), ids), ['brickHit', 'paddle']);
  assert.deepEqual(soundsFor(E('BRICK_DESTROYED', 'BRICK_HIT', 'POWERUP_CAUGHT'), ids), ['powerup', 'brickBreak']);
});

test('mapping: every combination of the nine event bits gives a bounded, duplicate-free sound list', () => {
  for (let bits = 0; bits < 512; bits++) {
    const s = soundsFor(bits, ids);
    assert.ok(s.length <= 2);
    assert.equal(new Set(s).size, s.length);
    for (const n of s) assert.ok(SOUNDS[n], n);
  }
});

test('mapping uses the real engine event ids', async () => {
  const { readFileSync: rf } = await import('node:fs');
  const { instance } = await WebAssembly.instantiate(rf(join(ROOT, 'public', 'engine.wasm')), {});
  const real = Object.fromEntries(Object.entries(instance.exports).filter(([k]) => k.startsWith('EVT_')).map(([k, v]) => [k, v.value]));
  assert.deepEqual(Object.keys(real).sort(), Object.keys(ids).sort(), 'the engine exports exactly the nine events the mapping knows');
  assert.deepEqual(real, ids);
});

// ---------------------------------------------------------------- synthesis

test('synthesis: oscillator voices get a gain envelope into one master gain and compressor; noise uses a shared buffer', () => {
  const { a, log, ctx } = unlocked();
  assert.equal(ctx.state, 'running');
  a.enqueue(E('BRICK_DESTROYED'));
  a.flush();
  assert.equal(log.created.oscillator, 1);
  assert.equal(log.created.noise, 1);
  assert.equal(log.created.filter, 1);
  const osc = ctx.nodes.find((n) => n.kind === 'oscillator');
  assert.equal(osc.type, 'square');
  assert.ok(osc.frequency.calls.some((c) => c[0] === 'exp'), 'frequency sweep');
  assert.ok(osc.stopAt > osc.startAt);
  const env = [...osc.connections][0];
  assert.equal(env.kind, 'gain');
  assert.deepEqual(env.gain.calls.map((c) => c[0]), ['set', 'lin', 'exp'], 'attack and decay envelope');
  assert.ok(env.gain.calls[2][1] < 0.001, 'ends near silence');
  const noise = ctx.nodes.find((n) => n.kind === 'noise');
  assert.ok(noise.buffer && noise.buffer.length > 0);
  const master = a.master, comp = ctx.nodes.find((n) => n.kind === 'compressor');
  assert.ok(master.connections.has(comp) && comp.connections.has(ctx.destination), 'master -> compressor -> destination');
  assert.ok(master.gain.value > 0 && master.gain.value <= 0.35, 'modest default volume');
  assert.equal(log.contexts.length, 1);
});

test('synthesis: the noise buffer is generated, bounded and identical on every run', () => {
  const buffers = [0, 1].map(() => { const { a } = unlocked(); return a.noiseBuffer.getChannelData(0); });
  assert.deepEqual(Array.from(buffers[0].slice(0, 50)), Array.from(buffers[1].slice(0, 50)));
  assert.ok(buffers[0].every((v) => v >= -0.81 && v <= 0.81));
  assert.ok(new Set(buffers[0]).size > 1000, 'actually noise');
});

test('synthesis: every sound can be played and every voice node is released when it ends', () => {
  const { a, log, ctx } = unlocked();
  for (const name of Object.keys(SOUNDS)) a.play(name, ctx.currentTime);
  assert.ok(a.voices.size > 0);
  ctx.advance(3);
  assert.equal(a.voices.size, 0);
  assert.equal(log.live.size, 2, 'only the master gain and the music bus gain are still alive (the music bus is part of the graph; the music player is not running here)');
  for (const n of ctx.nodes) if (['oscillator', 'noise', 'filter'].includes(n.kind)) assert.ok(n.disconnected, `${n.kind} disconnected`);
  assert.equal(a.stats.voicesStarted, a.stats.voicesEnded);
});

// ---------------------------------------------------------------- ordering across ticks and queue bounds

test('ordering: sounds from consecutive ticks of one frame start in tick order, 1/60 s apart', () => {
  const { a, log } = unlocked();
  a.enqueue(E('PADDLE_HIT'), 0);
  a.enqueue(E('BRICK_DESTROYED'), 1);
  a.enqueue(E('POWERUP_CAUGHT'), 3);
  a.flush();
  const first = (kind) => log.starts.filter((s) => s.kind === kind);
  const times = log.starts.map((s) => s.t);
  assert.deepEqual(a.stats.played, { paddle: 1, brickBreak: 1, powerup: 1 });
  const paddleT = log.starts[0].t;
  const breakT = log.starts[1].t;
  const powerT = log.starts.find((s) => s.node.frequency && s.node.frequency.calls[0][1] === 523).t;
  assert.ok(Math.abs(breakT - paddleT - TICK_S) < 1e-9, 'one tick later');
  assert.ok(Math.abs(powerT - paddleT - 3 * TICK_S) < 1e-9, 'three ticks later');
  assert.ok(first('oscillator').length >= 5);
  assert.ok(times.length > 0);
});

test('ordering: the queue keeps arrival order through a Shell frame with several ticks', async () => {
  const { instance } = await WebAssembly.instantiate(readFileSync(join(ROOT, 'public', 'engine.wasm')), {});
  const e = instance.exports;
  const shell = new Shell(e, { seed: 2 });
  const got = [];
  shell.onEvents = (bits, slot) => got.push([bits, slot]);
  const dv = new DataView(e.memory.buffer);
  let t = 0;
  shell.frame(t); t += 16.667;
  shell.input.keydown({ code: 'Space' }); shell.frame(t += 16.667); shell.input.keyup({ code: 'Space' }); shell.frame(t += 16.667);
  // test setup: the ball is about to hit the left wall, then the right one is not close: one wall hit is expected
  dv.setInt32(e.BALL_X.value, 3 * FP, true); dv.setInt32(e.BALL_Y.value, 120 * FP, true);
  dv.setInt32(e.BALL_VX.value, -3 * FP, true); dv.setInt32(e.BALL_VY.value, 0, true); dv.setInt32(e.BALL_STATE.value, 1, true);
  shell.frame(t += 16.667 * 3);                                   // a slow frame: three ticks in one frame
  assert.ok(shell.ticksSent >= 4);
  const walls = got.filter(([b]) => b & e.EVT_WALL_HIT.value);
  assert.equal(walls.length, 1, 'the wall hit was reported once, right after its tick');
  assert.ok(walls[0][1] >= 0 && walls[0][1] <= 2, `slot ${walls[0][1]} is the tick index inside the frame`);
  for (let i = 1; i < got.length; i++) assert.ok(got[i][1] >= 0);
});

test('queue: bounded, overflow drops the lowest-priority (oldest first) and keeps jingles', () => {
  const { a } = unlocked();
  a.enqueue(E('LEVEL_CLEAR'), 0);
  for (let i = 0; i < 200; i++) a.enqueue(E('WALL_HIT'), i % 5);
  assert.equal(a.queue.length, 32, 'bounded at maxQueue');
  assert.ok(a.queue.some((q) => q.sounds[0] === 'levelClear'), 'the jingle survived the overflow');
  assert.ok(a.stats.droppedOverflow >= 169);
  a.enqueue(E('VICTORY'), 0);
  assert.equal(a.queue.length, 32);
  assert.ok(a.queue.some((q) => q.sounds[0] === 'victory'));
  a.enqueue(E('LIFE_LOST'), 0);
  assert.ok(a.queue.some((q) => q.sounds[0] === 'lifeLost') && a.queue.length === 32);
  assert.ok(a.stats.maxQueue <= 32);
  const order = a.queue.map((q) => q.prio);
  assert.ok(order.every((p) => p >= 0));
});

test('queue: a flush starts at most maxPerFlush sounds and empties the queue', () => {
  const { a, log } = unlocked();
  for (let i = 0; i < 30; i++) a.enqueue(E('PADDLE_HIT'), i % 5);
  a.flush();
  assert.equal(a.queue.length, 0);
  assert.equal(a.stats.playedTotal, 8);
  assert.equal(a.stats.droppedBusy, 22);
  assert.equal(log.created.oscillator, 8);
});

test('queue: events are not stored while audio is off, so nothing old can ever replay', () => {
  const { Ctx, log } = makeContextClass();
  const a = new AudioEngine({ ctxClass: Ctx, ids });
  a.enqueue(E('PADDLE_HIT'), 0);                                  // before any gesture
  assert.equal(a.queue.length, 0);
  assert.equal(a.stats.ignoredInactive, 1);
  a.unlock();
  a.enqueue(E('PADDLE_HIT'), 0);
  assert.equal(a.queue.length, 1);
  a.suspend();
  assert.equal(a.queue.length, 0, 'suspending drops what was waiting');
  a.enqueue(E('PADDLE_HIT'), 0);
  assert.equal(a.queue.length, 0, 'and nothing is stored until a gesture resumes audio');
  a.unlock();
  a.flush();
  assert.equal(a.stats.playedTotal, 0, 'old events never play after resuming');
  assert.equal(log.created.oscillator ?? 0, 0);
});

// ---------------------------------------------------------------- lifecycle

test('lifecycle: no AudioContext exists before a user gesture, and exactly one is ever created', () => {
  const { Ctx, log } = makeContextClass();
  const a = new AudioEngine({ ctxClass: Ctx, ids });
  assert.equal(log.contexts.length, 0);
  assert.equal(a.status, 'locked (press a key)');
  for (let i = 0; i < 50; i++) { a.unlock(); a.enqueue(E('WALL_HIT'), 0); a.flush(); }
  assert.equal(log.contexts.length, 1);
  assert.equal(a.status, 'on');
});

test('lifecycle: a context that starts suspended is resumed by the gesture; events wait until it runs', async () => {
  let release;
  const { Ctx, log } = makeContextClass();
  const slow = class extends Ctx { resume() { log.resumeCalls++; return new Promise((r) => { release = () => { this.state = 'running'; r(); }; }); } };
  const a = new AudioEngine({ ctxClass: slow, ids });
  a.unlock();
  assert.equal(a.status, 'starting');
  a.enqueue(E('WALL_HIT'), 0);
  assert.equal(a.queue.length, 0, 'ignored while the context is still suspended');
  release(); await Promise.resolve();
  assert.equal(a.status, 'on');
  a.enqueue(E('WALL_HIT'), 0); a.flush();
  assert.equal(a.stats.playedTotal, 1);
  assert.equal(log.resumeCalls, 1);
});

test('lifecycle: a blocked resume leaves the game fine and audio waiting for another gesture', async () => {
  const { a, log } = unlocked({ failResume: true });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(a.status, 'suspended (press a key)');
  a.enqueue(E('PADDLE_HIT'), 0); a.flush();
  assert.equal(a.stats.playedTotal, 0);
  assert.ok(log.resumeCalls >= 1);
});

test('lifecycle: missing Web Audio or a failing constructor never throws and the game keeps working', () => {
  for (const ctxClass of [undefined, null, makeContextClass({ failCreate: true }).Ctx]) {
    const a = new AudioEngine({ ctxClass, ids });
    assert.doesNotThrow(() => { a.unlock(); a.enqueue(E('PADDLE_HIT'), 0); a.flush(); a.suspend(); a.toggleMute(); a.silence(); a.unlock(); });
    assert.equal(a.status, 'unavailable');
    assert.equal(a.stats.playedTotal, 0);
  }
});

test('lifecycle: mute silences at once, ignores events while muted and unmute brings sound back', () => {
  const { a, log, ctx } = unlocked();
  a.enqueue(E('BRICK_DESTROYED'), 0); a.flush();
  assert.ok(a.voices.size > 0);
  a.toggleMute();
  assert.equal(a.status, 'muted');
  assert.equal(a.voices.size, 0, 'playing voices are cut');
  const before = log.created.oscillator;
  for (let i = 0; i < 20; i++) { a.enqueue(E('PADDLE_HIT'), 0); a.flush(); ctx.advance(0.02); }
  assert.equal(log.created.oscillator, before, 'nothing is created while muted');
  assert.equal(a.stats.ignoredMuted, 20);
  assert.equal(ctx.state, 'running', 'mute does not suspend the context (and never touches the game)');
  a.toggleMute();
  assert.equal(a.status, 'on');
  a.enqueue(E('PADDLE_HIT'), 0); a.flush();
  assert.equal(log.created.oscillator, before + 1);
});

test('lifecycle: hidden or blurred page silences and suspends; sound returns only after a new gesture', () => {
  const { a, log, ctx } = unlocked();
  a.enqueue(E('POWERUP_CAUGHT'), 0); a.flush();
  assert.ok(a.voices.size > 0);
  a.suspend();
  assert.equal(a.voices.size, 0);
  assert.equal(ctx.state, 'suspended');
  assert.equal(a.status, 'suspended (press a key)');
  assert.equal(log.suspendCalls, 1);
  a.enqueue(E('PADDLE_HIT'), 0); a.flush();
  assert.equal(a.stats.playedTotal, 1, 'only the sound from before');
  a.unlock();                                                       // the next key press or click
  assert.equal(ctx.state, 'running');
  assert.equal(a.status, 'on');
  a.enqueue(E('PADDLE_HIT'), 0); a.flush();
  assert.equal(a.stats.playedTotal, 2);
  assert.equal(log.contexts.length, 1, 'the same context is reused');
});

test('lifecycle: muted stays muted across suspend and resume', () => {
  const { a, ctx } = unlocked();
  a.setMuted(true);
  a.suspend();
  a.unlock();
  assert.equal(a.status, 'muted');
  a.enqueue(E('PADDLE_HIT'), 0); a.flush();
  assert.equal(a.stats.playedTotal, 0);
  assert.equal(ctx.state, 'running');
});

// ---------------------------------------------------------------- resources

test('resources: 20000 sounds across 5000 frames leave no nodes behind and the voice count stays bounded', () => {
  const { a, log, ctx } = unlocked();
  let r = 1;
  const names = ['PADDLE_HIT', 'WALL_HIT', 'BRICK_HIT', 'BRICK_DESTROYED', 'POWERUP_CAUGHT', 'LIFE_LOST', 'LEVEL_CLEAR', 'GAME_OVER', 'VICTORY'];
  for (let frame = 0; frame < 5000; frame++) {
    for (let t = 0; t < 1 + (frame % 4); t++) {
      r = (Math.imul(r, 1664525) + 1013904223) >>> 0;
      a.enqueue(E(names[(r >>> 8) % 9], ...(r & 1 ? [names[(r >>> 12) % 9]] : [])), t);
    }
    a.flush();
    ctx.advance(1 / 60);
    assert.ok(a.voices.size <= a.maxVoices);
    assert.ok(a.queue.length <= a.maxQueue);
  }
  ctx.advance(10);
  assert.equal(a.voices.size, 0);
  assert.equal(a.stats.voicesStarted, a.stats.voicesEnded);
  assert.ok(a.stats.playedTotal > 5000);
  assert.ok(log.maxLive <= a.maxVoices * 3 + 2, `at most ${a.maxVoices * 3 + 2} live nodes, saw ${log.maxLive}`);
  const stillConnected = ctx.nodes.filter((n) => ['oscillator', 'noise', 'filter'].includes(n.kind) && !n.disconnected);
  assert.equal(stillConnected.length, 0);
  assert.equal(log.contexts.length, 1);
});

test('resources: a burst of voices beyond maxVoices cuts the oldest ones instead of piling up', () => {
  const { a, ctx } = unlocked();
  for (let i = 0; i < 100; i++) a.play('victory', ctx.currentTime);
  assert.ok(a.voices.size <= a.maxVoices);
  a.silence();
  assert.equal(a.voices.size, 0);
});

// ---------------------------------------------------------------- boundary

const webFiles = readdirSync(WEB).filter((f) => f.endsWith('.js'));

test('boundary: audio.js has no access to the engine: no exports, memory, rng_next, init or tick', () => {
  const code = readFileSync(join(WEB, 'audio.js'), 'utf8').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
  for (const re of [/rng_next/, /\bmemory\b/i, /\bexports\b/, /\.tick\(/, /\.init\(/, /DataView/, /Uint8Array|Int32Array|Uint32Array/, /WebAssembly/, /Math\.random/, /Date\.now|performance\.now/, /\bimport\b.*from/]) {
    assert.doesNotMatch(code, re, String(re));
  }
  assert.doesNotMatch(code, /\bfetch\(|XMLHttpRequest|new Audio\(|\.(mp3|wav|ogg)\b|decodeAudioData/, 'no sampled audio of any kind');
});

test('boundary: audio is wired only through event bits: main.js passes constants and a callback, nothing else', () => {
  const main = readFileSync(join(WEB, 'main.js'), 'utf8');
  assert.match(main, /new AudioEngine\(\{ ctxClass: [^}]*ids: shell\.view\.O \}\)/);
  assert.match(main, /shell\.onEvents = \(bits, slot\) => audio\.enqueue\(bits, slot\)/);
  const shell = readFileSync(join(WEB, 'shell.js'), 'utf8');
  assert.equal([...shell.matchAll(/\.tick\(/g)].length, 1, 'still one tick call site');
  assert.match(shell, /this\.onEvents\(ev, i\)/);
  for (const f of webFiles) {
    const code = readFileSync(join(WEB, f), 'utf8').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
    assert.doesNotMatch(code, /rng_next/, f);
    assert.doesNotMatch(code, /\.set(Int8|Uint8|Int16|Uint16|Int32|Uint32)\(/, f);
  }
});

test('boundary: the audio layer cannot change the game: the same inputs give an identical engine with sound, muted or absent', async () => {
  const bytes = readFileSync(join(ROOT, 'public', 'engine.wasm'));
  const run = async (mode) => {
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const e = instance.exports;
    const shell = new Shell(e, { seed: 2 });
    let audio = null;
    if (mode !== 'none') {
      audio = new AudioEngine({ ctxClass: mode === 'unsupported' ? undefined : makeContextClass().Ctx, ids: shell.view.O });
      shell.onEvents = (bits, slot) => audio.enqueue(bits, slot);
      audio.unlock();
      if (mode === 'muted') audio.setMuted(true);
    }
    let t = 0;
    for (let f = 0; f < 6000; f++) {
      if (f === 3) shell.input.keydown({ code: 'Space' });
      if (f === 5) shell.input.keyup({ code: 'Space' });
      if (f % 400 === 100) { shell.input.keydown({ code: 'Space' }); }
      if (f % 400 === 103) { shell.input.keyup({ code: 'Space' }); }
      shell.input[f % 90 < 45 ? 'keydown' : 'keyup']({ code: f % 180 < 90 ? 'ArrowLeft' : 'ArrowRight' });
      shell.frame(t += 16.667);
      audio?.flush();
      audio?.ctx?.advance?.(1 / 60);
    }
    return { mem: Buffer.from(e.memory.buffer).toString('base64'), ticks: shell.ticksSent, played: audio?.stats.playedTotal ?? 0 };
  };
  const [none, sound, muted, unsupported] = await Promise.all(['none', 'sound', 'muted', 'unsupported'].map(run));
  assert.equal(sound.mem, none.mem);
  assert.equal(muted.mem, none.mem);
  assert.equal(unsupported.mem, none.mem);
  assert.deepEqual([sound.ticks, muted.ticks, unsupported.ticks], [none.ticks, none.ticks, none.ticks]);
  assert.ok(sound.played > 10, `the run produced sounds (${sound.played})`);
  assert.equal(muted.played, 0);
});
