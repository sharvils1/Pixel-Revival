// DOM wiring: load the WASM engine, listen to the keyboard, run the frame loop, draw, play sounds, update the proof panel.
import { Shell } from './shell.js';
import { draw } from './render.js';
import { proofRows } from './view.js';
import { AudioEngine } from './audio.js';
import { HighScore, browserStorage } from './highscore.js';
import { Effects } from './effects.js';
import { TextLayer } from './text.js';
import { MusicPlayer } from './music.js';

const WASM_URL = 'engine.wasm';

async function start() {
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const status = document.getElementById('status');
  const proof = document.getElementById('proof-rows');
  const muteButton = document.getElementById('mute');
  const musicButton = document.getElementById('music');
  const volumeInput = document.getElementById('music-volume');
  const volumeText = document.getElementById('music-volume-text');
  const hiCanvas = document.getElementById('hires');

  const bytes = await (await fetch(WASM_URL)).arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const params = new URLSearchParams(location.search);
  const seed = params.has('seed') ? Number(params.get('seed')) | 0 : crypto.getRandomValues(new Int32Array(1))[0];
  const shell = new Shell(instance.exports, { seed });

  // Sound: created on the first key press or click (browsers require a user gesture), driven only by engine event flags.
  const audio = new AudioEngine({ ctxClass: window.AudioContext || window.webkitAudioContext, ids: shell.view.O });
  shell.onEvents = (bits, slot) => audio.enqueue(bits, slot);
  const showMute = () => {
    muteButton.textContent = audio.muted ? 'SOUND: OFF (M)' : 'SOUND: ON (M)';
    muteButton.setAttribute('aria-pressed', String(audio.muted));
    if (audio.unsupported) muteButton.textContent = 'SOUND: UNAVAILABLE';
    muteButton.disabled = audio.unsupported;
  };
  const toggleMute = () => { audio.toggleMute(); showMute(); };
  // Music: separate on/off and volume. It shares the AudioContext but has its own gain, so it never touches the sound effects.
  const music = new MusicPlayer({ audio });
  const showMusic = () => {
    musicButton.textContent = audio.unsupported ? 'MUSIC: UNAVAILABLE' : music.enabled ? 'MUSIC: ON (N)' : 'MUSIC: OFF (N)';
    musicButton.setAttribute('aria-pressed', String(!music.enabled));
    musicButton.disabled = audio.unsupported;
    volumeInput.disabled = audio.unsupported;
    const pct = Math.round(music.volume * 100);
    volumeInput.value = String(pct);
    volumeInput.setAttribute('aria-valuetext', `${pct} percent`);
    volumeText.textContent = `${pct}%`;
  };
  const toggleMusic = () => { music.toggle(); showMusic(); };
  musicButton.addEventListener('click', () => { audio.unlock(); toggleMusic(); musicButton.blur(); });
  volumeInput.addEventListener('input', () => { const v = Number(volumeInput.value) / 100; audio.unlock(); music.setVolume(v); showMusic(); });   // read first: unlock() refreshes the slider
  volumeInput.addEventListener('pointerup', () => volumeInput.blur());       // give the keyboard back to the game after a mouse drag
  volumeInput.addEventListener('keydown', (e) => { if (e.code === 'Escape' || e.code === 'Enter') volumeInput.blur(); });
  audio.onChange(showMusic);
  showMusic();
  // Device-resolution layer for text and the ball: its backing store follows the displayed size times devicePixelRatio.
  const hi = new TextLayer(hiCanvas);
  const fit = () => hi.resize(canvas.getBoundingClientRect().width, window.devicePixelRatio || 1);
  fit();
  if (window.ResizeObserver) new ResizeObserver(fit).observe(canvas);
  window.addEventListener('resize', fit);
  const watchDpr = () => {                                  // zooming or moving to another monitor changes devicePixelRatio
    if (!window.matchMedia) return;
    const q = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    q.addEventListener('change', () => { fit(); watchDpr(); }, { once: true });
  };
  watchDpr();
  muteButton.addEventListener('click', () => { audio.unlock(); toggleMute(); muteButton.blur(); });
  showMute();

  // High score: the engine's score is only observed; the best value is kept in localStorage (or in memory if that is unavailable).
  const highScore = new HighScore(browserStorage());
  const meta = { highScore: 0, newRecord: false, persistent: true };
  const effects = new Effects(shell.view.layout, { POWERUP_CAUGHT: shell.view.O.EVT_POWERUP_CAUGHT });

  const info = {
    wasmBytes: bytes.byteLength, url: WASM_URL,
    get ticksSent() { return shell.ticksSent; }, get audioStatus() { return audio.status; },
    get musicStatus() { return music.status; },
    get highScoreText() { return `${highScore.best}${highScore.persistent ? '' : ' (not saved)'}`; },
  };

  // Keyboard. The shell only records which keys are down; the engine decides what that means. M is the mute key.
  window.addEventListener('keydown', (e) => {
    audio.unlock();
    if (e.target instanceof HTMLInputElement) return;         // the volume slider keeps its own arrow keys while it has focus
    if (e.code === 'KeyN' && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) { toggleMusic(); return; }
    if (e.code === 'KeyM' && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) { toggleMute(); return; }
    if (shell.input.keydown(e)) e.preventDefault();
  });
  window.addEventListener('keyup', (e) => { if (e.target instanceof HTMLInputElement) return; if (shell.input.keyup(e)) e.preventDefault(); });

  // Stop the clock (and forget held keys) while the page is not being looked at or has no keyboard focus.
  // Sound is silenced at the same time and only comes back after the next key press or click.
  let focused = true;
  const sync = () => {
    shell.setActive(focused && !document.hidden);
    if (!shell.active) audio.suspend();
    status.textContent = shell.active ? '' : 'Paused by the browser: click the page to continue';
    showMute();
    showMusic();
  };
  window.addEventListener('blur', () => { focused = false; sync(); });
  window.addEventListener('focus', () => { focused = true; sync(); });
  document.addEventListener('visibilitychange', sync);
  canvas.addEventListener('pointerdown', () => { window.focus(); audio.unlock(); showMute(); });

  // Read-only debugging handle: a fresh snapshot of the engine state (same data the renderer uses) and audio counters.
  window.pixelRevival = {
    snapshot: () => ({ ...shell.view.read(), bricks: Array.from(shell.view.bricks) }),
    highScore: () => ({ best: highScore.best, record: highScore.record, persistent: highScore.persistent }),
    effects: () => ({ particles: effects.particles.length, floaters: effects.floaters.map((f) => f.text), shake: effects.shake, banner: effects.banner ? effects.banner.text : null, confetti: effects.confetti, ...effects.counts }),
    audio: () => ({ status: audio.status, state: audio.ctx ? audio.ctx.state : 'none', queued: audio.queue.length, voices: audio.voices.size, ...audio.stats, played: { ...audio.stats.played } }),
    music: () => ({ status: music.status, enabled: music.enabled, volume: music.volume, running: music.running, voices: music.voices.size, step: music.step, busGain: audio.musicBus ? audio.musicBus.gain.value : null, ...music.stats }),
    text: () => ({ dpr: hi.dpr, scale: hi.scale, cssWidth: canvas.getBoundingClientRect().width, deviceWidth: hiCanvas.width, deviceHeight: hiCanvas.height, glyphSquares: hi.drawn }),
    seed, wasmBytes: bytes.byteLength,
  };

  let lastPanel = 0;
  function loop(now) {
    const st = shell.frame(now);
    audio.flush();                       // (the music has its own timer and clock; the frame loop never touches it)
    highScore.observe(st);
    meta.highScore = highScore.best; meta.newRecord = highScore.record; meta.persistent = highScore.persistent;
    effects.observe(st, st.events);
    effects.step(shell.lastSteps);
    const [sx, sy] = effects.shakeOffset();
    ctx.fillStyle = '#03040f';
    ctx.fillRect(0, 0, 320, 240);
    ctx.save();
    ctx.translate(sx, sy);
    hi.begin(sx, sy);
    draw(ctx, st, shell.view.layout, shell.fx, meta, hi);
    effects.draw(ctx, hi);
    ctx.restore();
    if (now - lastPanel > 100) {
      lastPanel = now;
      proof.replaceChildren(...proofRows(shell.view, st, info).flatMap(([k, v]) => {
        const dt = document.createElement('dt'); dt.textContent = k;
        const dd = document.createElement('dd'); dd.textContent = v;
        return [dt, dd];
      }));
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}

start().catch((err) => {
  document.getElementById('status').textContent = `Could not start: ${err.message}`;
  throw err;
});
