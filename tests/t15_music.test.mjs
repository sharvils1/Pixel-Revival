// T14 refinement: background music. Node tests with a Web Audio double: they check which nodes are created, when, how many stay
// alive, and how the music reacts to the page lifecycle and to the separate music / sound-effect controls.
// They cannot verify what is audible; that is covered by the offline level measurement in scripts/music-levels.mjs and manual listening.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { AudioEngine, SOUNDS } from '../src/web/audio.js';
import { MusicPlayer, composition, noteFreq, TEMPO, STEP_S, LOOP_STEPS, BARS, LOOP_SECONDS, MUSIC_MAX_GAIN, DEFAULT_VOLUME } from '../src/web/music.js';
import { Shell } from '../src/web/shell.js';
import { makeContextClass } from './audio_mock.mjs';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, 'src', 'web');
const ids = { EVT_PADDLE_HIT: 1, EVT_WALL_HIT: 2, EVT_BRICK_HIT: 4, EVT_BRICK_DESTROYED: 8, EVT_POWERUP_CAUGHT: 16, EVT_LIFE_LOST: 32, EVT_LEVEL_CLEAR: 64, EVT_GAME_OVER: 128, EVT_VICTORY: 256 };
/** A manual timer so the tests drive the scheduler like the browser's setInterval would. */
function fakeTimers() {
  const t = { active: new Map(), next: 1, created: 0, cleared: 0 };
  t.set = (fn, ms) => { const id = t.next++; t.active.set(id, { fn, ms }); t.created++; return id; };
  t.clear = (id) => { if (t.active.delete(id)) t.cleared++; };
  t.fire = () => { for (const { fn } of [...t.active.values()]) fn(); };
  return t;
}
function rig(opts = {}, ctxOpts) {
  const { Ctx, log } = makeContextClass(ctxOpts);
  const audio = new AudioEngine({ ctxClass: opts.noCtx ? undefined : Ctx, ids });
  const timers = fakeTimers();
  const music = new MusicPlayer({ audio, setTimer: timers.set, clearTimer: timers.clear, ...opts.music });
  return { audio, music, timers, log, get ctx() { return log.contexts[0]; } };
}
/** Advance audio time in small slices, firing the scheduler timer each time, like a real page would. */
function run(r, seconds, slice = 0.05) {
  for (let t = 0; t < seconds; t += slice) { r.ctx.advance(slice); r.timers.fire(); }
}
// ---------------------------------------------------------------- composition
test('noteFreq: equal temperament with A4 = 440 Hz', () => {
  assert.equal(noteFreq('A4'), 440);
  assert.ok(Math.abs(noteFreq('A5') - 880) < 1e-9);
  assert.ok(Math.abs(noteFreq('C4') - 261.6256) < 0.001);
  assert.ok(Math.abs(noteFreq('G#3') - 207.652) < 0.001);
  assert.throws(() => noteFreq('H9'));
});
test('composition: a 16-bar loop at a musical tempo, generated from data in code (no audio files)', () => {
  const song = composition();
  assert.equal(BARS, 16);
  assert.equal(song.length, LOOP_STEPS);
  assert.equal(LOOP_STEPS, 256);
  assert.equal(TEMPO, 132);
  assert.ok(Math.abs(STEP_S - 60 / 132 / 4) < 1e-12);
  assert.ok(LOOP_SECONDS > 25 && LOOP_SECONDS < 35, `${LOOP_SECONDS}`);
  assert.equal(composition(), song, 'built once, then reused');
});
test('composition: square lead, triangle bass and arpeggio, sine kick, noise snare and hats; every bar has melody, bass and drums', () => {
  const song = composition();
  const events = song.flat();
  const byVoice = (v) => events.filter((e) => e.voice === v);
  assert.deepEqual([...new Set(byVoice('lead').map((e) => e.wave))], ['square']);
  assert.deepEqual([...new Set(byVoice('bass').map((e) => e.wave))], ['triangle']);
  assert.deepEqual([...new Set(byVoice('arp').map((e) => e.wave))], ['triangle']);
  assert.deepEqual([...new Set(byVoice('kick').map((e) => e.wave))], ['sine']);
  assert.deepEqual([...new Set(byVoice('snare').map((e) => e.noise))], ['bandpass']);
  assert.deepEqual([...new Set(byVoice('hat').map((e) => e.noise))], ['highpass']);
  for (let bar = 0; bar < BARS; bar++) {
    const slice = song.slice(bar * 16, bar * 16 + 16).flat();
    for (const v of ['lead', 'bass', 'kick', 'hat']) assert.ok(slice.some((e) => e.voice === v), `bar ${bar} has ${v}`);
  }
  assert.ok(song.slice(0, 128).flat().every((e) => e.voice !== 'arp'), 'the arpeggio only enters in the second half');
  assert.ok(song.slice(128).flat().some((e) => e.voice === 'arp'));
});
test('composition: pitches are in a sensible range, envelopes are finite and short, nothing overlaps into a wall of sound', () => {
  const song = composition();
  for (const [i, step] of song.entries()) {
    for (const e of step) {
      if (e.noise) assert.ok(e.freq >= 1000 && e.freq <= 12000);
      else { assert.ok(e.f0 >= 40 && e.f0 <= 2000, `step ${i} ${e.voice} ${e.f0}`); if (e.f1) assert.ok(e.f1 >= 20 && e.f1 < e.f0); }
      assert.ok(e.dur > 0.02 && e.dur <= 0.5, `step ${i} ${e.voice} dur ${e.dur}`);
      assert.ok(e.gain > 0 && e.gain <= 0.15);
    }
    assert.ok(step.length <= 5, `step ${i}: ${step.length} simultaneous notes`);
  }
  const lead = song.flatMap((s, i) => s.filter((e) => e.voice === 'lead').map((e) => ({ i, ...e })));
  assert.ok(lead.length >= 70, `${lead.length} melody notes`);
  assert.ok(new Set(lead.map((e) => Math.round(e.f0))).size >= 9, 'the melody uses many different pitches');
});
test('composition: it is a loop with variety, not one repeated bar (distinct melody bars)', () => {
  const song = composition();
  const bars = [];
  for (let b = 0; b < BARS; b++) bars.push(JSON.stringify(song.slice(b * 16, b * 16 + 16).map((s) => s.filter((e) => e.voice === 'lead').map((e) => Math.round(e.f0)))));
  assert.ok(new Set(bars).size >= 12, `${new Set(bars).size} distinct melody bars of 16`);
});
test('composition: worst-case simultaneous level at the default volume stays below the quietest sound effect', () => {
  const worst = Math.max(...composition().map((s) => s.reduce((a, e) => a + e.gain, 0)));
  const music = worst * MUSIC_MAX_GAIN * DEFAULT_VOLUME;            // before the shared compressor
  const quietestSfx = Math.min(...Object.values(SOUNDS).map((s) => Math.max(...s.map((c) => c.gain)))) * 0.35;   // master 0.35
  assert.ok(music < 0.9 * quietestSfx, `music peak ${music.toFixed(4)} vs quietest effect peak ${quietestSfx.toFixed(4)}`);
  assert.ok(worst * MUSIC_MAX_GAIN < 0.2, 'even at full volume the music alone cannot reach clipping');
});
// ---------------------------------------------------------------- AudioContext lifecycle
test('lifecycle: constructing the player creates no AudioContext, no timer and no nodes; enabling music alone does not either', () => {
  const r = rig();
  assert.equal(r.log.contexts.length, 0);
  assert.equal(r.timers.created, 0);
  r.music.setEnabled(false); r.music.setEnabled(true); r.music.setVolume(0.8);
  assert.equal(r.log.contexts.length, 0, 'still no context: only a gesture (audio.unlock) may create it');
  assert.equal(r.timers.created, 0);
  assert.equal(r.music.status, 'locked (press a key)');
  assert.equal(Object.keys(r.log.created).length, 0);
});
test('lifecycle: the first gesture creates exactly one context, and the music starts on that same context', () => {
  const r = rig();
  r.audio.unlock();
  assert.equal(r.log.contexts.length, 1);
  assert.equal(r.music.running, true);
  assert.equal(r.timers.active.size, 1);
  assert.ok(r.log.created.oscillator > 0, 'first notes scheduled at once');
  r.audio.unlock(); r.audio.unlock();
  assert.equal(r.log.contexts.length, 1, 'more gestures never create more contexts');
  assert.equal(r.timers.active.size, 1, 'and never more timers');
  assert.equal(r.music.stats.starts, 1);
});
test('lifecycle: music plays through its own bus into the shared compressor; the bus gain follows the volume', () => {
  const r = rig({ music: { volume: 0.5 } });
  r.audio.unlock();
  const bus = r.audio.musicBus;
  assert.ok(bus && bus !== r.audio.master);
  assert.ok(bus.connections.has(r.audio.comp));
  assert.ok(r.audio.master.connections.has(r.audio.comp));
  assert.ok(Math.abs(bus.gain.value - 0.5 * MUSIC_MAX_GAIN) < 1e-12);
  r.music.setVolume(1);
  assert.ok(Math.abs(bus.gain.value - MUSIC_MAX_GAIN) < 1e-12);
  assert.equal(r.audio.master.gain.value, 0.35, 'the sound-effect master volume is untouched');
  for (const n of r.ctx.nodes.filter((x) => x.kind === 'gain' && x !== bus && x !== r.audio.master)) assert.ok(n.connections.has(bus), 'every note gain feeds the music bus, never the effects master');
});
test('lifecycle: Web Audio unavailable: the player reports it, creates nothing, throws nothing', () => {
  const r = rig({ noCtx: true });
  r.audio.unlock();
  r.music.setEnabled(true); r.music.setVolume(0.9); r.music.toggle(); r.music.toggle();
  assert.equal(r.music.status, 'unavailable');
  assert.equal(r.timers.created, 0);
});
test('lifecycle: a context that cannot be created (blocked) leaves the game and the player alone', () => {
  const r = rig({}, { failCreate: true });
  assert.doesNotThrow(() => r.audio.unlock());
  assert.equal(r.music.running, false);
  assert.equal(r.music.status, 'unavailable');
});
// ---------------------------------------------------------------- scheduling
test('scheduling: notes are created only a short look-ahead before they play and the live node count stays bounded for ten minutes', () => {
  const r = rig();
  r.audio.unlock();
  let maxLive = 0, maxAhead = 0;
  for (let t = 0; t < 600; t += 0.05) {
    r.ctx.advance(0.05); r.timers.fire();
    maxLive = Math.max(maxLive, r.log.live.size);
    for (const s of r.log.starts) maxAhead = Math.max(maxAhead, s.t - r.ctx.currentTime);
    r.log.starts.length = 0;
  }
  assert.ok(maxAhead <= 0.35 + STEP_S + 0.01, `furthest scheduled start ${maxAhead.toFixed(3)} s ahead`);
  assert.ok(maxLive <= 24 * 3 + 2, `${maxLive} live nodes at most`);
  assert.ok(r.music.stats.maxLive <= 24);
  assert.ok(r.music.stats.loops >= 20, `${r.music.stats.loops} loops in 10 minutes`);
  assert.ok(Math.abs(r.music.stats.steps - 600 / STEP_S) < 6, `${r.music.stats.steps} steps for ${600 / STEP_S}`);
  assert.equal(r.music.stats.voicesStarted - r.music.stats.voicesEnded, r.music.voices.size, 'every ended voice is released');
  assert.ok(r.music.voices.size <= 24);
});
test('scheduling: steps follow the audio clock exactly: consecutive steps are STEP_S apart and the loop wraps to step 0', () => {
  const r = rig({ music: { lookahead: 0.35 } });
  r.audio.unlock();
  const times = [];
  const orig = r.music.note.bind(r.music);
  r.music.note = (ev, t) => { if (ev.voice === 'kick') times.push(t); orig(ev, t); };
  run(r, LOOP_SECONDS + 1);
  assert.ok(times.length > 3 * (BARS - 1));
  const gaps = new Set();
  for (let i = 1; i < times.length; i++) gaps.add(Math.round((times[i] - times[i - 1]) / STEP_S));
  assert.ok([...gaps].every((g) => [2, 6, 8, 10].includes(g)), `kick spacing in steps: ${[...gaps]}`);   // pattern 0, 8, 10 then next bar
  assert.ok(r.music.stats.loops >= 1);
  assert.ok(r.music.step < LOOP_STEPS);
});
test('scheduling: a stalled clock (long jump) never causes a burst of catch-up notes', () => {
  const r = rig();
  r.audio.unlock();
  run(r, 1);
  const before = r.music.stats.steps;
  r.ctx.currentTime += 120;                       // e.g. the tab was frozen
  r.timers.fire();
  assert.ok(r.music.stats.steps - before <= 16, `${r.music.stats.steps - before} steps scheduled after a 120 s jump`);
  assert.ok(r.log.live.size < 80);
});
test('scheduling: voice cap: with a tiny cap the oldest notes are cut instead of piling up', () => {
  const r = rig({ music: { maxVoices: 4 } });
  r.audio.unlock();
  run(r, 5);
  assert.ok(r.music.stats.maxLive <= 4);
});
test('scheduling: the music never uses the 60 Hz engine tick or any game clock', () => {
  const code = readFileSync(join(WEB, 'music.js'), 'utf8').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
  for (const re of [/rng_next/, /\bmemory\b/i, /\bexports\b/, /\.tick\(/, /\.init\(/, /DataView/, /Uint8Array|Int32Array|Uint32Array|Float32Array/, /WebAssembly/, /Math\.random/, /Date\.now|new Date|performance/, /\bimport\b.*from/, /requestAnimationFrame/, /TICK_S/]) assert.doesNotMatch(code, re, String(re));
  assert.doesNotMatch(code, /\bfetch\(|XMLHttpRequest|new Audio\(|\.(mp3|wav|ogg)\b|decodeAudioData/, 'no sampled audio of any kind');
});
// ---------------------------------------------------------------- separate controls
test('controls: music off stops only the music; sound effects keep playing; music back on restarts it', () => {
  const r = rig();
  r.audio.unlock();
  run(r, 1);
  r.music.setEnabled(false);
  assert.equal(r.music.running, false);
  assert.equal(r.music.voices.size, 0);
  assert.equal(r.timers.active.size, 0);
  assert.equal(r.audio.status, 'on', 'sound effects are still enabled');
  assert.equal(r.audio.muted, false);
  const osc = r.log.created.oscillator;
  r.audio.enqueue(ids.EVT_PADDLE_HIT, 0); r.audio.flush();
  assert.ok(r.log.created.oscillator > osc, 'a paddle sound is created while the music is off');
  assert.equal(r.audio.stats.played.paddle, 1);
  run(r, 1);
  const oscAfter = r.log.created.oscillator;
  run(r, 1);
  assert.equal(r.log.created.oscillator, oscAfter, 'no music notes while music is off');
  r.music.setEnabled(true);
  assert.equal(r.music.running, true);
  run(r, 1);
  assert.ok(r.log.created.oscillator > oscAfter);
});
test('controls: sound-effect mute silences only effects; the music keeps playing and keeps its voices', () => {
  const r = rig();
  r.audio.unlock();
  run(r, 1);
  const live = r.music.voices.size;
  assert.ok(live > 0);
  r.audio.setMuted(true);
  assert.equal(r.music.running, true);
  assert.equal(r.music.voices.size, live, 'mute does not kill music voices');
  assert.equal(r.ctx.state, 'running');
  const steps = r.music.stats.steps;
  run(r, 1);
  assert.ok(r.music.stats.steps > steps, 'music still advances while effects are muted');
  const played = r.audio.stats.playedTotal;
  r.audio.enqueue(ids.EVT_BRICK_DESTROYED, 0); r.audio.flush();
  assert.equal(r.audio.stats.playedTotal, played, 'no effect plays while muted');
  r.audio.setMuted(false);
  r.audio.enqueue(ids.EVT_BRICK_DESTROYED, 0); r.audio.flush();
  assert.equal(r.audio.stats.playedTotal, played + 1);
  assert.equal(r.music.running, true);
});
test('controls: music toggling does not change the effects mute state, and the other way round (all four combinations)', () => {
  for (const musicOn of [true, false]) {
    for (const sfxOn of [true, false]) {
      const r = rig({ music: { enabled: musicOn } });
      r.audio.unlock();
      r.audio.setMuted(!sfxOn);
      run(r, 1);
      assert.equal(r.music.running, musicOn, `music ${musicOn} sfx ${sfxOn}`);
      assert.equal(r.audio.muted, !sfxOn);
      const before = r.audio.stats.playedTotal;
      r.audio.enqueue(ids.EVT_PADDLE_HIT, 0); r.audio.flush();
      assert.equal(r.audio.stats.playedTotal - before, sfxOn ? 1 : 0);
    }
  }
});
test('controls: music volume is independent of effects volume, is clamped, and volume 0 stops the scheduler', () => {
  const r = rig();
  r.audio.unlock();
  const master = r.audio.master.gain.value;
  r.music.setVolume(0.2);
  assert.equal(r.music.volume, 0.2);
  assert.equal(r.audio.master.gain.value, master);
  r.music.setVolume(7); assert.equal(r.music.volume, 1);
  r.music.setVolume(-3); assert.equal(r.music.volume, 0);
  assert.equal(r.music.running, false, 'volume 0 stops the scheduler instead of scheduling silent notes');
  assert.equal(r.music.status, 'silent (volume 0)');
  r.music.setVolume(NaN); assert.equal(r.music.volume, 0);
  r.music.setVolume(0.4);
  assert.equal(r.music.running, true);
  assert.equal(r.audio.master.gain.value, master);
});
test('controls: toggle returns the new state', () => {
  const r = rig();
  r.audio.unlock();
  assert.equal(r.music.toggle(), false);
  assert.equal(r.music.toggle(), true);
});
// ---------------------------------------------------------------- visibility and resume
test('visibility: hiding the page stops the scheduler, cuts every music voice, suspends the context and creates nothing new', () => {
  const r = rig();
  r.audio.unlock();
  run(r, 1);
  assert.ok(r.music.voices.size > 0);
  r.audio.suspend();                                   // what main.js does when the page is hidden or the window loses focus
  assert.equal(r.music.running, false);
  assert.equal(r.music.voices.size, 0);
  assert.equal(r.timers.active.size, 0, 'no timer keeps running in a hidden page');
  assert.equal(r.ctx.state, 'suspended');
  assert.equal(r.music.status, 'suspended (press a key)');
  const created = JSON.stringify(r.log.created);
  r.timers.fire(); r.ctx.advance(5); r.timers.fire();
  assert.equal(JSON.stringify(r.log.created), created, 'no nodes are created while hidden');
});
test('visibility: changing the music settings while hidden does not restart it; only a gesture does', () => {
  const r = rig();
  r.audio.unlock();
  r.audio.suspend();
  r.music.setEnabled(false); r.music.setEnabled(true); r.music.setVolume(0.9);
  assert.equal(r.music.running, false);
  assert.equal(r.timers.active.size, 0);
  assert.equal(r.ctx.state, 'suspended');
  r.audio.unlock();                                    // a key press or click
  assert.equal(r.ctx.state, 'running');
  assert.equal(r.music.running, true);
  assert.equal(r.log.contexts.length, 1, 'the same context is resumed');
  assert.equal(r.timers.active.size, 1);
});
test('visibility: after resume the music continues the loop where it stopped (no restart burst, no stale notes)', () => {
  const r = rig();
  r.audio.unlock();
  run(r, 3);
  const step = r.music.step;
  r.audio.suspend();
  r.ctx.advance(30);
  r.audio.unlock();
  assert.ok(Math.abs(r.music.step - step) <= 16, `resumed near step ${step}, now at ${r.music.step}`);
  assert.ok(r.log.live.size < 80);
  const stepsBefore = r.music.stats.steps;
  run(r, 1);
  assert.ok(r.music.stats.steps - stepsBefore < 1 / STEP_S + 8);
});
test('visibility: a failed resume (autoplay blocked) leaves the music stopped, not half-running', async () => {
  const r = rig({}, { failResume: true });
  r.audio.unlock();
  await Promise.resolve(); await Promise.resolve();
  assert.equal(r.audio.needsGesture, true);
  assert.equal(r.music.running, false);
  assert.equal(r.timers.active.size, 0);
});
test('visibility: repeated hide / show cycles never leak timers or nodes', () => {
  const r = rig();
  r.audio.unlock();
  for (let i = 0; i < 25; i++) { run(r, 0.5); r.audio.suspend(); r.audio.unlock(); }
  assert.equal(r.timers.active.size, 1);
  assert.equal(r.timers.created - r.timers.cleared, 1);
  assert.equal(r.log.contexts.length, 1);
  assert.ok(r.log.live.size < 80);
  assert.equal(r.music.stats.starts - r.music.stats.stops, 1);
});
test('main.js wiring: gesture-only start, music has its own button, key and slider, and the page lifecycle uses audio.suspend()', () => {
  const main = readFileSync(join(WEB, 'main.js'), 'utf8');
  assert.match(main, /new MusicPlayer\(\{ audio \}\)/);
  assert.match(main, /getElementById\('music'\)/);
  assert.match(main, /getElementById\('music-volume'\)/);
  assert.match(main, /e\.code === 'KeyN'/);
  assert.match(main, /if \(!shell\.active\) audio\.suspend\(\)/);
  assert.doesNotMatch(main, /new (webkit)?AudioContext/, 'main.js never creates the context itself');
  const html = readFileSync(join(WEB, 'index.html'), 'utf8');
  for (const id of ['mute', 'music', 'music-volume']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /<input id="music-volume" type="range" min="0" max="100"/);
});
// ---------------------------------------------------------------- no effect on the game
test('the music cannot change the game: same inputs give byte-identical WASM memory with music playing, off, or absent', async () => {
  const bytes = readFileSync(join(ROOT, 'public', 'engine.wasm'));
  const run1 = async (mode) => {
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const e = instance.exports;
    const shell = new Shell(e, { seed: 3 });
    let r = null;
    if (mode !== 'none') {
      r = rig({ music: { enabled: mode !== 'off' } });
      shell.onEvents = (bits, slot) => r.audio.enqueue(bits, slot);
      r.audio.unlock();
    }
    let now = 0;
    for (let f = 0; f < 900; f++) {
      now += 1000 / 60;
      const held = f < 30 ? 0 : f % 200 < 100 ? 1 : 2;               // LEFT / RIGHT
      shell.input.held = (f === 5 || f === 40) ? 4 : held;           // ACTION twice: start, launch
      shell.frame(now);
      if (r) { r.audio.flush(); r.ctx.advance(1 / 60); r.timers.fire(); }
    }
    if (r && mode === 'music') assert.ok(r.music.stats.steps > 50, 'the music really ran during the game');
    return createHash('sha256').update(new Uint8Array(e.memory.buffer)).digest('hex');
  };
  const [none, music, off] = await Promise.all(['none', 'music', 'off'].map(run1));
  assert.equal(music, none, 'memory identical with music playing');
  assert.equal(off, none, 'memory identical with music switched off');
});
test('boundary: no web source file other than the engine view touches engine memory, and none of them writes to it', () => {
  for (const f of readdirSync(WEB).filter((x) => x.endsWith('.js'))) {
    const code = readFileSync(join(WEB, f), 'utf8').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
    if (!['view.js', 'shell.js', 'main.js'].includes(f)) assert.doesNotMatch(code, /\.memory\b|memory\.buffer/, `${f} must not reach the WASM memory`);
    assert.doesNotMatch(code, /\.set(Int8|Uint8|Int16|Uint16|Int32|Uint32|Float32|Float64)\(/, f);
  }
});
test('the shared mock context and the music agree on the node kinds: every created note node is released on end', () => {
  const r = rig();
  r.audio.unlock();
  run(r, 20);
  r.music.stop();
  assert.equal(r.music.voices.size, 0);
  assert.equal(r.music.stats.voicesStarted, r.music.stats.voicesEnded);
  assert.equal(r.log.live.size, 2, 'only the effects master and the music bus remain');
});
