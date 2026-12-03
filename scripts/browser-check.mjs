// Real-browser verification (no dependencies): serves public/ with the vercel.json headers (or, with TARGET_URL=https://..., uses a
// deployed site), launches headless Edge/Chrome with the DevTools protocol, plays the game with real keyboard events and checks
// what the page does. Usage: npm run verify:browser   or   TARGET_URL=https://example.vercel.app node scripts/browser-check.mjs
// Needs a locally installed Chromium-based browser (set BROWSER=path to choose one). Screenshots go to the temp folder.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from './serve.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CANDIDATES = [process.env.BROWSER,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
const browserPath = CANDIDATES.find((p) => existsSync(p));
if (!browserPath) { console.error('No Chromium-based browser found. Set BROWSER=<path to msedge/chrome>.'); process.exit(2); }

const shots = join(tmpdir(), 'pixel-revival-shots');
mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`); };

// ---- server and browser ----
const TARGET = process.env.TARGET_URL ? process.env.TARGET_URL.replace(/\/+$/, '') : null;
const server = TARGET ? null : createServer(join(ROOT, 'public'), { config: JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8')) });
if (server) await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = TARGET ?? `http://127.0.0.1:${server.address().port}`;
console.log(`Testing ${TARGET ? 'DEPLOYED SITE' : 'local build served with vercel.json headers'}: ${base}`);
const profile = mkdtempSync(join(tmpdir(), 'pixel-revival-profile-'));
const debugPort = 9300 + Math.floor(Math.random() * 500);
const browser = spawn(browserPath, [...(process.env.HEADED ? [] : ['--headless=new']), `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`,
  '--window-size=1100,860', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio', 'about:blank'], { stdio: 'ignore' });
const cleanup = () => {
  try { server?.close(); } catch {}
  try { if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { stdio: 'ignore' }); else browser.kill('SIGKILL'); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
};
process.on('exit', cleanup);

async function connect() {
  for (let i = 0; i < 100; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(100);
  }
  throw new Error('browser did not start');
}
const ws = new WebSocket(await connect());
await new Promise((r) => { ws.onopen = r; });
let nextId = 1;
const pending = new Map();
const listeners = [];
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { const { res, rej } = pending.get(msg.id); pending.delete(msg.id); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); }
  else if (msg.method) for (const l of listeners) l(msg);
};
const send = (method, params = {}) => new Promise((res, rej) => { const id = nextId++; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
const problems = [];
const responses = [];
listeners.push((m) => {
  if (m.method === 'Network.responseReceived') responses.push({ url: m.params.response.url, status: m.params.response.status, mime: m.params.response.mimeType, headers: m.params.response.headers });
  if (m.method === 'Network.loadingFailed' && !m.params.canceled) problems.push(`request failed: ${m.params.errorText} ${m.params.requestId}`);
  if (m.method === 'Runtime.exceptionThrown') problems.push(`exception: ${m.params.exceptionDetails.text} ${m.params.exceptionDetails.exception?.description ?? ''}`);
  if (m.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(m.params.type)) problems.push(`console.${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description).join(' ')}`);
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') problems.push(`log: ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
});
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`page error: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
};
const snap = () => evaluate('window.pixelRevival ? window.pixelRevival.snapshot() : null');
const until = async (pred, ms, label) => {
  const end = Date.now() + ms;
  for (;;) { const s = await snap(); if (s && pred(s)) return s; if (Date.now() > end) throw new Error(`timeout waiting for ${label}`); await sleep(20); }
};
const screenshot = async (name) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  const file = join(shots, `${name}.png`);
  writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`      screenshot: ${file}`);
};
const KEYS = { ArrowLeft: [37, 'ArrowLeft'], ArrowRight: [39, 'ArrowRight'], Space: [32, ' '], KeyP: [80, 'p'], KeyM: [77, 'm'], KeyN: [78, 'n'], Enter: [13, 'Enter'] };
const keyDown = (code) => send('Input.dispatchKeyEvent', { type: 'keyDown', code, key: KEYS[code][1], windowsVirtualKeyCode: KEYS[code][0] });
const keyUp = (code) => send('Input.dispatchKeyEvent', { type: 'keyUp', code, key: KEYS[code][1], windowsVirtualKeyCode: KEYS[code][0] });
const tap = async (code) => { await keyDown(code); await sleep(40); await keyUp(code); };
const hold = async (code, ms) => { await keyDown(code); await sleep(ms); await keyUp(code); };

/** Plays like a person: keeps the paddle under the ball, taps SPACE when the ball waits on the paddle. */
async function play({ ms, until: done, away = false }) {
  const end = Date.now() + ms;
  let held = null;
  const set = async (code) => { if (held === code) return; if (held) await keyUp(held); held = code; if (code) await keyDown(code); };
  try {
    for (;;) {
      const s = await snap();
      if (done(s)) return s;
      if (Date.now() > end) throw new Error('play timeout');
      if (s.screenName === 'PLAYING') {
        if (s.ball.mode === 0) { await set(null); await tap('Space'); await sleep(30); continue; }
        const center = s.paddle.x + s.paddle.w / 2;
        const want = away ? (s.ball.x > 160 ? 'ArrowLeft' : 'ArrowRight') : s.ball.x < center - 4 ? 'ArrowLeft' : s.ball.x > center + 4 ? 'ArrowRight' : null;
        await set(want);
      } else await set(null);
      await sleep(12);
    }
  } finally { await set(null); }
}

const audioInfo = () => evaluate(`(() => ({ ...window.pixelRevival.audio(), probe: { osc: __audioProbe.osc, noise: __audioProbe.noise, gains: __audioProbe.gains, contexts: __audioProbe.contexts.length, ctxState: __audioProbe.contexts[0] ? __audioProbe.contexts[0].state : 'none' }, button: document.getElementById('mute').textContent, pressed: document.getElementById('mute').getAttribute('aria-pressed') }))()`);
const playFor = (ms) => { const end = Date.now() + ms; return play({ ms: ms + 20000, until: () => Date.now() > end }); };

try {
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable'); await send('Network.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 860, deviceScaleFactor: 1, mobile: false });
  // Records the real Web Audio calls the page makes (counts only; it changes nothing). `?noaudio` hides Web Audio entirely.
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    if (location.search.includes('noaudio')) { delete window.AudioContext; delete window.webkitAudioContext; }
    if (location.search.includes('nostorage')) Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('denied', 'SecurityError'); } });
    const P = window.__audioProbe = { contexts: [], osc: 0, noise: 0, gains: 0 };
    const AC = window.AudioContext; if (!AC) return;
    const B = window.BaseAudioContext.prototype;
    const wrap = (m, k) => { const o = B[m]; B[m] = function (...a) { P[k]++; return o.apply(this, a); }; };
    wrap('createOscillator', 'osc'); wrap('createBufferSource', 'noise'); wrap('createGain', 'gains');
    window.AudioContext = class extends AC { constructor(...a) { super(...a); P.contexts.push(this); } };
  })()` });
  await send('Page.navigate', { url: `${base}/?seed=2` });
  await until((s) => s.screenName === 'TITLE', 10000, 'engine to load');

  // ---- WASM loads, proof panel shows live engine values ----
  const wasmSize = statSync(join(ROOT, 'public', 'engine.wasm')).size;
  const panel = () => evaluate(`Object.fromEntries([...document.querySelectorAll('#proof-rows dt')].map((dt) => [dt.textContent, dt.nextElementSibling.textContent]))`);
  for (let i = 0; i < 100 && !(await panel())['Engine tick']; i++) await sleep(50);   // wait for the first panel update
  let p1 = await panel();
  check('WASM instantiated and the engine reports state (TITLE screen, level 1)', true);
  check('Assembly Proof shows the real module size and 64 KiB memory', p1['Loaded module'].includes(`${wasmSize} bytes`) && p1['WASM memory'].startsWith('65536 bytes'), `${p1['Loaded module']} | ${p1['WASM memory']}`);
  await sleep(400);
  const p2 = await panel();
  check('Assembly Proof engine tick advances live and screen/level come from memory', Number(p2['Engine tick']) > Number(p1['Engine tick']) && p2['Screen'] === 'TITLE' && p2['Level'].startsWith('1 of 5'), `${p1['Engine tick']} -> ${p2['Engine tick']}`);
  check('Assembly Proof ticks-sent matches the engine tick (the shell really drives the WASM clock)', Math.abs(Number(p2['Ticks sent by shell']) - Number(p2['Engine tick'])) <= 10, `${p2['Ticks sent by shell']} vs ${p2['Engine tick']}`);

  // ---- layout and rendering basics ----
  const lay = await evaluate(`(() => { const c = document.getElementById('game'); const r = c.getBoundingClientRect(); return { w: r.width, h: r.height, cw: c.width, ch: c.height, ir: getComputedStyle(c).imageRendering }; })()`);
  check('Canvas is 320x240 logical, shown at 4:3 and scaled up with pixelated rendering', lay.cw === 320 && lay.ch === 240 && Math.abs(lay.w / lay.h - 4 / 3) < 0.01 && lay.w > 640 && lay.ir === 'pixelated', JSON.stringify(lay));
  const painted = await evaluate(`(() => { const d = document.getElementById('game').getContext('2d').getImageData(0, 0, 320, 240).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 120) n++; return n; })()`);
  check('Title screen is drawn (bricks, HUD and text are on the canvas)', painted > 3000, `${painted} bright pixels`);
  await screenshot('1-title');

  // ---- what the server actually sent (real network responses seen by the browser) ----
  const origin = new URL(base).origin;
  const mine = responses.filter((r) => r.url.startsWith(origin));
  const byName = (n) => mine.find((r) => new URL(r.url).pathname === n);
  const wasm = byName('/engine.wasm');
  const pageRes = byName('/') ?? byName('/index.html');
  const cc = (r) => (r?.headers?.['Cache-Control'] ?? r?.headers?.['cache-control'] ?? '');
  check('The browser fetched engine.wasm with status 200 and Content-Type application/wasm', !!wasm && wasm.status === 200 && wasm.mime === 'application/wasm', JSON.stringify({ status: wasm?.status, mime: wasm?.mime }));
  check('Every file the page loaded came back 200 or 304 with the right type (html, css, js modules)', ['/engine.wasm', '/style.css', '/main.js', '/shell.js', '/audio.js', '/render.js', '/view.js', '/input.js', '/clock.js'].every((p) => { const r = byName(p); return r && (r.status === 200 || r.status === 304); }) && /html/.test(pageRes?.mime ?? '') && /css/.test(byName('/style.css')?.mime ?? '') && /javascript/.test(byName('/main.js')?.mime ?? ''), `${mine.length} responses`);
  check('Caching: the page and engine.wasm must revalidate and nothing is marked immutable', /must-revalidate|no-cache|max-age=0/.test(cc(pageRes)) && /must-revalidate|no-cache|max-age=0/.test(cc(wasm)) && !mine.some((r) => /immutable/.test(cc(r))), `page: "${cc(pageRes)}"; wasm: "${cc(wasm)}"`);
  const loc = await evaluate(`({ proto: location.protocol, secure: isSecureContext, search: location.search, seed: window.pixelRevival.seed })`);
  check('Seed in the URL (?seed=2) is accepted by the page' + (base.startsWith('https:') ? ' and the page is served over HTTPS' : ''), loc.seed === 2 && loc.search === '?seed=2' && (!base.startsWith('https:') || (loc.proto === 'https:' && loc.secure)), JSON.stringify(loc));

  // ---- audio is locked until a user gesture ----
  let au = await audioInfo();
  const soundRow = (await panel())['Sound'];
  check('Audio: no AudioContext exists before the first key press or click; the panel says so', au.probe.contexts === 0 && au.state === 'none' && soundRow.startsWith('locked') && au.button === 'SOUND: ON (M)', `${au.status} | ${soundRow}`);

  // ---- start, move, launch ----
  await tap('Space');
  let s = await until((x) => x.screenName === 'PLAYING', 2000, 'PLAYING after SPACE');
  check('SPACE starts the game; the engine puts the ball on the paddle with 3 lives', s.ball.mode === 0 && s.lives === 3 && s.score === 0 && s.level === 1, `lives ${s.lives}, level ${s.level}`);
  const bannerFx = await evaluate('window.pixelRevival.effects()');
  check('Effects: a LEVEL 1 banner is shown when the game starts', bannerFx.banner === 'LEVEL 1', JSON.stringify(bannerFx));
  au = await audioInfo();
  check('Audio: the first key press creates exactly one AudioContext and it is running', au.probe.contexts === 1 && au.probe.ctxState === 'running' && au.status === 'on', `${au.probe.contexts} context, ${au.probe.ctxState}, ${au.status}`);
  // ---- music: starts after the gesture, uses the same context, is bounded, and has its own switch ----
  await sleep(600);
  const mu = () => evaluate('window.pixelRevival.music()');
  let m = await mu();
  check('Music: after the first gesture the loop is playing on the same single AudioContext, with bounded live voices', m.running && m.status === 'playing' && m.steps > 0 && m.voices <= 24 && (await audioInfo()).probe.contexts === 1, JSON.stringify({ status: m.status, steps: m.steps, voices: m.voices }));
  const mtxt = await evaluate(`({ ...window.pixelRevival.text(), dprNow: window.devicePixelRatio })`);
  check('Text layer: its backing store is CSS width x devicePixelRatio (device-pixel text) and glyphs are drawn', mtxt.deviceWidth === Math.round(mtxt.cssWidth * mtxt.dprNow) && mtxt.glyphSquares > 100, JSON.stringify(mtxt));
  await tap('KeyN');
  m = await mu();
  const auN = await audioInfo();
  check('Music: N switches only the music off (sound effects stay on, context keeps running)', !m.enabled && !m.running && m.voices === 0 && auN.status === 'on' && auN.probe.ctxState === 'running' && auN.pressed === 'false', JSON.stringify({ enabled: m.enabled, running: m.running, sfx: auN.status }));
  const x0 = s.paddle.x;
  await hold('ArrowLeft', 350);
  s = await snap();
  const xl = s.paddle.x;
  await hold('ArrowRight', 350);
  s = await snap();
  check('LEFT then RIGHT move the paddle (and the waiting ball follows it)', xl < x0 - 40 && s.paddle.x > xl + 40 && Math.abs(s.ball.x - (s.paddle.x + s.paddle.w / 2)) < 0.01, `${x0} -> ${xl} -> ${s.paddle.x}`);
  await tap('Space');
  s = await until((x) => x.ball.mode === 1, 1000, 'launch');
  const y0 = s.ball.y;
  await sleep(250);
  s = await snap();
  check('SPACE launches the ball and it moves', s.ball.mode === 1 && s.ball.y < y0 - 10, `y ${y0} -> ${s.ball.y}`);
  await screenshot('2-playing');

  // ---- pause / resume ----
  await tap('KeyP');
  s = await until((x) => x.screenName === 'PAUSED', 1000, 'pause');
  const frozen = { tick: s.tick, bx: s.ball.x, by: s.ball.y, px: s.paddle.x };
  await hold('ArrowLeft', 300);
  await sleep(500);
  s = await snap();
  check('P pauses: ball and paddle freeze even with LEFT held, while the engine keeps ticking (the pause is inside WASM)', s.screenName === 'PAUSED' && s.tick > frozen.tick && s.ball.x === frozen.bx && s.ball.y === frozen.by && s.paddle.x === frozen.px, `tick ${frozen.tick} -> ${s.tick}, ball (${s.ball.x}, ${s.ball.y})`);
  await screenshot('3-paused');
  await tap('KeyP');
  s = await until((x) => x.screenName === 'PLAYING', 1000, 'resume');
  await sleep(300);
  const s2 = await snap();
  check('P again resumes: the engine tick advances', s2.tick > s.tick + 5, `tick ${s.tick} -> ${s2.tick}`);

  // ---- blur and visibility: the clock stops, held keys are dropped, no edge is invented ----
  await evaluate(`window.dispatchEvent(new Event('blur'))`);
  await sleep(100);
  let b0 = await snap();
  await sleep(500);
  let b1 = await snap();
  const statusText = await evaluate(`document.getElementById('status').textContent`);
  check('Window blur stops the engine clock and says so', b1.tick === b0.tick && statusText.length > 0, `tick ${b0.tick} -> ${b1.tick}; "${statusText}"`);
  await evaluate(`window.dispatchEvent(new Event('focus'))`);
  await sleep(300);
  b1 = await snap();
  check('Focus resumes the clock without a catch-up burst', b1.tick > b0.tick && b1.tick - b0.tick < 40, `ticks gained ${b1.tick - b0.tick}`);
  await evaluate(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange'))`);
  await sleep(100);
  b0 = await snap(); await sleep(400); b1 = await snap();
  check('Tab hidden stops the engine clock', b1.tick === b0.tick, `tick ${b0.tick} -> ${b1.tick}`);
  await sleep(1500);                                                       // a long "background" pause
  await evaluate(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange'))`);
  await sleep(250);
  b1 = await snap();
  check('Tab shown again after a long pause: no burst of catch-up ticks', b1.tick - b0.tick > 0 && b1.tick - b0.tick < 40, `ticks gained ${b1.tick - b0.tick}`);

  await keyDown('KeyP');                                                   // hold P: one PAUSE edge
  await until((x) => x.screenName === 'PAUSED', 1000, 'pause by held P');
  await evaluate(`window.dispatchEvent(new Event('blur'))`); await sleep(100);
  await evaluate(`window.dispatchEvent(new Event('focus'))`); await sleep(400);
  s = await snap();
  check('Blur/focus while P is still held does not create a second PAUSE edge (stays PAUSED)', s.screenName === 'PAUSED', s.screenName);
  await keyUp('KeyP'); await sleep(50);
  await tap('KeyP');
  await until((x) => x.screenName === 'PLAYING', 1000, 'resume after fresh press');
  check('A fresh press afterwards resumes', true);

  // ---- real play: bricks, score ----
  s = await play({ ms: 120000, until: (x) => x.score > 0 && x.bricksLeft < 39 });
  const board = (await snap()).bricks.filter((v) => v).length;
  check('Bricks are destroyed and the score rises from engine state', s.score > 0 && s.bricksLeft < 39, `score ${s.score}, bricks left ${s.bricksLeft}`);
  const fxs = await evaluate('window.pixelRevival.effects()');
  check('Effects: destroying a brick started a debris burst', fxs.bursts > 0, JSON.stringify(fxs));
  const hs1 = await evaluate(`({ ...window.pixelRevival.highScore(), stored: localStorage.getItem('pixelRevival.highScore') })`);
  check('High score: follows the score and is saved to localStorage at once', hs1.best >= s.score && hs1.best > 0 && hs1.stored === String(hs1.best) && hs1.persistent === true, JSON.stringify(hs1));
  await screenshot('4-score');
  const hud = await panel();
  check('Proof panel keeps tracking live state during play', hud['Screen'] === 'PLAYING', hud['Screen']);

  // ---- sound generation, mute, visibility ----
  await playFor(3000);                                             // a few more seconds of play so several kinds of event happen
  au = await audioInfo();
  const names = Object.keys(au.played);
  check('Audio: engine events produced real Web Audio oscillators/noise (counts of nodes the page created, not audible output)', au.playedTotal > 0 && au.probe.osc > 0 && au.voicesStarted > 0 && au.voices <= 24, `sounds ${JSON.stringify(au.played)}, oscillators ${au.probe.osc}, noise ${au.probe.noise}`);
  check('Audio: the sounds played are the ones the events call for (paddle/wall/brick sounds seen, nothing else invented)', names.length > 0 && names.every((n) => ['paddle', 'wall', 'brickHit', 'brickBreak', 'powerup', 'lifeLost'].includes(n)), names.join(','));
  check('Audio: finished voices are released (live voices stay bounded, started minus ended equals live)', au.voicesStarted - au.voicesEnded === au.voices, `${au.voicesStarted} started, ${au.voicesEnded} ended, ${au.voices} live`);

  await tap('KeyM');
  au = await audioInfo();
  check('Mute (M key): status muted, button shows it, context keeps running, game keeps running', au.status === 'muted' && au.button === 'SOUND: OFF (M)' && au.pressed === 'true' && au.probe.ctxState === 'running', `${au.status} | ${au.button}`);
  const m0 = au, tickM0 = (await snap()).tick;
  await playFor(2500);
  au = await audioInfo();
  const tickM1 = (await snap()).tick;
  check('While muted no oscillator or noise node is created, although the engine kept producing events and ticks', au.probe.osc === m0.probe.osc && au.probe.noise === m0.probe.noise && au.playedTotal === m0.playedTotal && au.ignoredMuted > m0.ignoredMuted && tickM1 > tickM0 + 100, `ignored ${m0.ignoredMuted} -> ${au.ignoredMuted}, ticks ${tickM0} -> ${tickM1}`);
  await evaluate(`document.getElementById('mute').click()`);
  au = await audioInfo();
  check('Unmute (button click): status on again', au.status === 'on' && au.button === 'SOUND: ON (M)' && au.pressed === 'false', `${au.status}`);
  const u0 = au;
  await playFor(3500);
  au = await audioInfo();
  check('After unmute, new engine events make new sounds again', au.playedTotal > u0.playedTotal && au.probe.osc > u0.probe.osc, `played ${u0.playedTotal} -> ${au.playedTotal}, oscillators ${u0.probe.osc} -> ${au.probe.osc}`);

  const h0 = au, tickH0 = (await snap()).tick;
  await evaluate(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange'))`);
  await sleep(700);
  au = await audioInfo();
  check('Tab hidden: sound is silenced and the AudioContext is suspended, no new nodes are created', au.probe.ctxState === 'suspended' && au.status.startsWith('suspended') && au.voices === 0 && au.queued === 0 && au.probe.osc === h0.probe.osc, `${au.probe.ctxState}, ${au.status}, voices ${au.voices}`);
  await evaluate(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange'))`);
  await sleep(400);
  au = await audioInfo();
  check('Tab visible again: audio stays suspended until a key press or click (no automatic resume)', au.probe.ctxState === 'suspended' && au.status.startsWith('suspended'), `${au.probe.ctxState}, ${au.status}`);
  await tap('ArrowLeft');
  await sleep(200);
  au = await audioInfo();
  check('A key press resumes the same AudioContext; old events are not replayed', au.probe.ctxState === 'running' && au.status === 'on' && au.probe.contexts === 1 && au.playedTotal - h0.playedTotal <= 4 && (await snap()).tick > tickH0, `${au.probe.ctxState}, played +${au.playedTotal - h0.playedTotal}`);

  // ---- music controls and lifecycle in the real browser ----
  await tap('KeyN');
  await sleep(500);
  let mm = await evaluate('window.pixelRevival.music()');
  check('Music: N switches it back on', mm.enabled && mm.running && mm.voices > 0, JSON.stringify({ status: mm.status, voices: mm.voices }));
  await tap('KeyM');                                                       // mute the sound effects only
  await sleep(500);
  mm = await evaluate('window.pixelRevival.music()');
  const stepsA = mm.steps;
  await sleep(600);
  const mm2 = await evaluate('window.pixelRevival.music()');
  check('Music keeps playing while the sound effects are muted', mm.running && mm2.steps > stepsA && (await audioInfo()).status === 'muted', `steps ${stepsA} -> ${mm2.steps}`);
  await tap('KeyM');
  await evaluate(`(() => { const v = document.getElementById('music-volume'); v.value = '0'; v.dispatchEvent(new Event('input')); })()`);
  mm = await evaluate('window.pixelRevival.music()');
  check('Music volume 0 stops the scheduler; the slider is its own control', !mm.running && mm.volume === 0 && (await audioInfo()).status === 'on', JSON.stringify({ running: mm.running, volume: mm.volume }));
  await evaluate(`(() => { const v = document.getElementById('music-volume'); v.value = '40'; v.dispatchEvent(new Event('input')); })()`);
  mm = await evaluate('window.pixelRevival.music()');
  check('Raising the volume restarts it, bus gain follows the slider', mm.running && Math.abs(mm.busGain - 0.4 * 0.3) < 1e-6, `bus ${mm.busGain}`);
  await evaluate(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange'))`);
  await sleep(500);
  mm = await evaluate('window.pixelRevival.music()');
  const hiddenOsc = (await audioInfo()).probe.osc;
  await sleep(500);
  check('Tab hidden: music stops, its voices are gone and no new oscillators are created', !mm.running && mm.voices === 0 && (await audioInfo()).probe.osc === hiddenOsc && mm.status.startsWith('suspended'), JSON.stringify({ status: mm.status, voices: mm.voices }));
  await evaluate(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange'))`);
  await sleep(400);
  mm = await evaluate('window.pixelRevival.music()');
  check('Tab visible again: music stays stopped until a key press', !mm.running, mm.status);
  await tap('ArrowLeft');
  await sleep(500);
  mm = await evaluate('window.pixelRevival.music()');
  check('A key press resumes the music on the same context', mm.running && (await audioInfo()).probe.contexts === 1, mm.status);
  // ---- lives and game over ----
  let lastLives = 3, steps = 0;
  s = await play({ ms: 180000, away: true, until: (x) => { if (x.lives < lastLives) { lastLives = x.lives; steps++; } return x.screenName === 'GAME_OVER'; } });
  check('Losing the ball costs lives one at a time until GAME_OVER', s.lives === 0 && steps >= 1, `lives seen dropping ${steps} time(s) in view of the poller`);
  await sleep(300);
  await screenshot('5-gameover');
  await tap('Space');
  await until((x) => x.screenName === 'TITLE', 1000, 'title after game over');
  await tap('Space');
  s = await until((x) => x.screenName === 'PLAYING', 1000, 'new game');
  check('ACTION after GAME_OVER returns to the title and starts a clean new game (score 0, 3 lives, level 1)', s.score === 0 && s.lives === 3 && s.level === 1);

  // ---- level change, power-ups, victory: a SECOND engine instance inside the page, set up like the unit tests do ----
  const scene = await evaluate(`(async () => {
    const { Shell } = await import('./shell.js');
    const { draw } = await import('./render.js');
    const bytes = await (await fetch('engine.wasm')).arrayBuffer();
    const make = async (seed) => { const { instance } = await WebAssembly.instantiate(bytes, {}); const sh = new Shell(instance.exports, { seed }); return { sh, dv: new DataView(instance.exports.memory.buffer), u8: new Uint8Array(instance.exports.memory.buffer), O: sh.view.O, e: instance.exports }; };
    const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 240; canvas.id = 'scene'; canvas.style.cssText = 'position:fixed;left:0;top:0;width:640px;height:480px;image-rendering:pixelated;z-index:9;background:#000';
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    const t = await make(5);
    const tick = (n, bits = 0) => { for (let i = 0; i < n; i++) t.e.tick(bits); };
    const set = (name, v) => t.dv.setInt32(t.O[name], v, true);
    const render = () => { const st = t.sh.view.read(); draw(ctx, st, t.sh.view.layout, t.sh.fx); return st; };
    const out = {};
    // level clear: last brick of level 1 broken by the ball
    tick(1, 4); tick(1, 0);
    t.u8.fill(0, t.O.BRICKS_OFFSET, t.O.BRICKS_OFFSET + 130); t.u8[t.O.BRICKS_OFFSET + 5 * 13 + 6] = 0x11; set('STATE_BRICKS_LEFT', 1);
    set('BALL_X', 160 * 65536); set('BALL_Y', 80 * 65536); set('BALL_VX', 0); set('BALL_VY', -3 * 65536); set('BALL_STATE', 1);
    for (let i = 0; i < 20 && t.sh.view.read().screenName !== 'LEVEL_CLEAR'; i++) tick(1);
    out.clear = render(); out.clearShot = canvas.toDataURL('image/png').length;
    window.__shotA = canvas.toDataURL('image/png');
    tick(61);
    out.level2 = render();
    out.level2Bricks = Array.from(out.level2.bricks).filter((v) => v).length;
    // power-ups: wide + slow capsules caught on the paddle
    const px = t.dv.getInt32(t.O.PADDLE_X, true), pw = t.dv.getInt32(t.O.PADDLE_W, true);
    const cap = (slot, type, x, y) => { const a = t.O.CAPS_OFFSET + slot * 16; t.dv.setInt32(a, 1, true); t.dv.setInt32(a + 4, type, true); t.dv.setInt32(a + 8, x * 65536, true); t.dv.setInt32(a + 12, y * 65536, true); };
    tick(1, 4);                                                // launch on level 2
    cap(0, 2, 40, 150); cap(1, 1, 200, 120); cap(2, 0, 250, 60);
    out.capsulesShown = render().caps.length;
    window.__shotB = canvas.toDataURL('image/png');
    cap(3, 0, (px + pw / 2) / 65536 - 6, 218); tick(1);
    cap(0, 1, (t.dv.getInt32(t.O.PADDLE_X, true) + t.dv.getInt32(t.O.PADDLE_W, true) / 2) / 65536 - 6, 218); tick(1);
    out.effects = render();
    window.__shotC = canvas.toDataURL('image/png');
    // victory
    t.dv.setInt32(t.O.STATE_LEVEL, 4, true);
    t.u8.fill(0, t.O.BRICKS_OFFSET, t.O.BRICKS_OFFSET + 130); t.u8[t.O.BRICKS_OFFSET + 4 * 13 + 1] = 0x11; set('STATE_BRICKS_LEFT', 1);
    set('BALL_X', 60 * 65536); set('BALL_Y', 80 * 65536); set('BALL_VX', 0); set('BALL_VY', -327680); set('BALL_STATE', 1);
    for (let i = 0; i < 30 && t.sh.view.read().screenName !== 'VICTORY'; i++) tick(1);
    out.victory = render();
    window.__shotD = canvas.toDataURL('image/png');
    const px2 = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3));
    out.pixels = { paddle: px2(Math.round(out.effects.paddle.x) + 2, Math.round(out.effects.paddle.y) + 2) };
    const strip = (st) => ({ screen: st.screenName, level: st.level, score: st.score, lives: st.lives, wide: st.wideTimer, slow: st.slowTimer, caps: st.caps.map((c) => c.type), paddleW: st.paddle.w, levelTimer: st.levelTimer });
    return { clear: strip(out.clear), level2: strip(out.level2), level2Bricks: out.level2Bricks, capsulesShown: out.capsulesShown, effects: strip(out.effects), victory: strip(out.victory), pixels: out.pixels };
  })()`);
  check('LEVEL_CLEAR screen is shown from engine state, then level 2 loads with its own board (49 bricks)', scene.clear.screen === 'LEVEL_CLEAR' && scene.clear.levelTimer > 0 && scene.level2.screen === 'PLAYING' && scene.level2.level === 2 && scene.level2Bricks === 49 + 0, JSON.stringify({ clear: scene.clear.screen, level2: scene.level2.level, bricks: scene.level2Bricks }));
  check('Capsule slots of all three types are read from memory and drawn', scene.capsulesShown === 3, `${scene.capsulesShown} capsules`);
  check('Wide Paddle and Slow Ball catches show in the HUD state (timers 600 ticks, paddle 64 px wide)', scene.effects.wide > 0 && scene.effects.slow > 0 && scene.effects.paddleW === 64, JSON.stringify({ wide: scene.effects.wide, slow: scene.effects.slow, w: scene.effects.paddleW }));
  check('VICTORY is reached by the engine on level 5 and presented', scene.victory.screen === 'VICTORY' && scene.victory.level === 5, `${scene.victory.screen}, level ${scene.victory.level}`);
  for (const [k, name] of [['A', '6-levelclear'], ['B', '7-capsules'], ['C', '8-effects'], ['D', '9-victory']]) {
    const url = await evaluate(`window.__shot${k}`);
    writeFileSync(join(shots, `${name}.png`), Buffer.from(url.split(',')[1], 'base64'));
  }
  console.log(`      scene screenshots: ${shots}`);

  // ---- refresh ----
  await send('Page.reload', { ignoreCache: false });
  await until((x) => x.screenName === 'TITLE', 10000, 'page after reload');
  const rl = await evaluate(`({ seed: window.pixelRevival.seed, audio: window.pixelRevival.audio().status })`);
  await tap('Space');
  s = await until((x) => x.screenName === 'PLAYING', 2000, 'game start after reload');
  check('Refreshing the page works: the engine starts again from the title with the same seed, and plays', rl.seed === 2 && rl.audio.startsWith('locked') && s.lives === 3 && s.score === 0, JSON.stringify(rl));

  // ---- high score: persistence, junk in storage, blocked storage ----
  const bestNow = (await evaluate('window.pixelRevival.highScore()')).best;
  await send('Page.reload', { ignoreCache: false });
  await until((x) => x.screenName === 'TITLE', 10000, 'page after second reload');
  await sleep(250);
  const kept = await evaluate(`({ ...window.pixelRevival.highScore() })`);
  const row = (await panel())['High score'];
  check('High score survives a page reload and is shown in the proof panel', kept.best === bestNow && bestNow > 0 && row === String(bestNow), `${bestNow} -> ${kept.best}, panel "${row}"`);
  await evaluate(`localStorage.setItem('pixelRevival.highScore', 'garbage')`);
  await send('Page.reload', { ignoreCache: false });
  await until((x) => x.screenName === 'TITLE', 10000, 'page with junk in storage');
  const junk = await evaluate(`window.pixelRevival.highScore()`);
  await evaluate(`localStorage.setItem('pixelRevival.highScore', '777')`);
  await send('Page.reload', { ignoreCache: false });
  await until((x) => x.screenName === 'TITLE', 10000, 'page with a stored score');
  const seven = await evaluate(`window.pixelRevival.highScore()`);
  check('High score: junk in storage is ignored (starts at 0); a valid stored value is loaded', junk.best === 0 && junk.persistent === true && seven.best === 777, `junk -> ${junk.best}, "777" -> ${seven.best}`);
  await send('Page.navigate', { url: `${base}/?seed=4&nostorage` });
  await until((x) => x.screenName === 'TITLE', 10000, 'page with blocked storage');
  await sleep(250);
  const blocked = await evaluate(`({ ...window.pixelRevival.highScore(), row: [...document.querySelectorAll('#proof-rows dt')].map((dt) => [dt.textContent, dt.nextElementSibling.textContent]).find(([k]) => k === 'High score')[1] })`);
  await tap('Space');
  s = await until((x) => x.screenName === 'PLAYING', 2000, 'game start with blocked storage');
  check('High score with blocked localStorage: the page reports "not saved", keeps the score for the session, and the game plays', blocked.persistent === false && blocked.best === 0 && /not saved/.test(blocked.row) && s.lives === 3, JSON.stringify(blocked));

  // ---- Web Audio unavailable: the game must still start and play ----
  await send('Page.navigate', { url: `${base}/?seed=3&noaudio` });
  await until((x) => x.screenName === 'TITLE', 10000, 'page without Web Audio');
  const none = await audioInfo().catch(() => null);
  const noneInfo = await evaluate(`({ audio: window.pixelRevival.audio(), hasAC: typeof window.AudioContext, button: document.getElementById('mute').textContent, disabled: document.getElementById('mute').disabled })`);
  await tap('Space');
  await until((x) => x.screenName === 'PLAYING', 2000, 'game start without audio');
  await tap('Space');
  await until((x) => x.ball.mode === 1, 2000, 'launch without audio');
  await sleep(500);
  const after = await snap();
  check('Without Web Audio the page reports it, disables the button, and the game still starts and runs', noneInfo.hasAC === 'undefined' && noneInfo.audio.status === 'unavailable' && noneInfo.disabled && after.screenName === 'PLAYING' && after.ball.y < 215, `${noneInfo.audio.status}, ${noneInfo.button}, ball y ${after.ball.y}`);
  check('No console errors or exceptions during the whole session', problems.length === 0, problems.slice(0, 3).join(' | '));
} catch (err) {
  check(`script aborted: ${err.message}`, false);
} finally {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} browser checks passed in ${browserPath}`);
  cleanup();
  process.exitCode = failed ? 1 : 0;
  setTimeout(() => process.exit(process.exitCode), 200);
}
