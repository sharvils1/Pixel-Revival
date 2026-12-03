import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEngine } from './helpers.mjs';

const NONE = 0, ACTION = 4, PAUSE = 8;

async function engine() {
  const e = await loadEngine();
  e.init(1);
  const S = {
    TITLE: e.SCREEN_TITLE.value, PLAYING: e.SCREEN_PLAYING.value, PAUSED: e.SCREEN_PAUSED.value,
    LEVEL_CLEAR: e.SCREEN_LEVEL_CLEAR.value, GAME_OVER: e.SCREEN_GAME_OVER.value,
    VICTORY: e.SCREEN_VICTORY.value,
  };
  const screen = () => e.u32(e.STATE_SCREEN.value);
  // Test-only: place the engine on a screen (later tasks reach these by playing).
  const force = (s) => new DataView(e.memory.buffer).setUint32(e.STATE_SCREEN.value, s, true);
  // Press then release: one clean edge.
  const press = (bits) => { e.tick(bits); e.tick(NONE); };
  return { e, S, screen, force, press };
}

test('screen ids are distinct and TITLE is 0', async () => {
  const { S } = await engine();
  assert.equal(S.TITLE, 0);
  assert.equal(new Set(Object.values(S)).size, 6);
});

test('init starts on TITLE', async () => {
  const { screen, S } = await engine();
  assert.equal(screen(), S.TITLE);
});

// ---- listed transitions ----

test('TITLE + ACTION -> PLAYING', async () => {
  const { e, screen, S } = await engine();
  e.tick(ACTION);
  assert.equal(screen(), S.PLAYING);
});

test('PLAYING + PAUSE -> PAUSED', async () => {
  const { e, screen, S, press } = await engine();
  press(ACTION);
  e.tick(PAUSE);
  assert.equal(screen(), S.PAUSED);
});

test('PAUSED + PAUSE -> PLAYING', async () => {
  const { e, screen, S, press } = await engine();
  press(ACTION);
  press(PAUSE);
  assert.equal(screen(), S.PAUSED);
  e.tick(PAUSE);
  assert.equal(screen(), S.PLAYING);
});

test('GAME_OVER + ACTION -> TITLE', async () => {
  const { e, screen, S, force } = await engine();
  force(S.GAME_OVER);
  e.tick(ACTION);
  assert.equal(screen(), S.TITLE);
});

test('VICTORY + ACTION -> TITLE', async () => {
  const { e, screen, S, force } = await engine();
  force(S.VICTORY);
  e.tick(ACTION);
  assert.equal(screen(), S.TITLE);
});

// ---- invalid transitions ----

test('invalid (screen, input) pairs are ignored', async () => {
  const valid = new Set(['TITLE:4', 'PLAYING:8', 'PAUSED:8', 'GAME_OVER:4', 'VICTORY:4']);
  const { e, S, screen, force } = await engine();
  for (const name of ['TITLE', 'PLAYING', 'PAUSED', 'GAME_OVER', 'VICTORY', 'LEVEL_CLEAR']) {
    for (const bits of [1, 2, 3, 4, 8, 12, 15]) {
      const edges = bits & 12;
      const transitions = [...valid].some((v) => {
        const [n, b] = v.split(':');
        return n === name && edges & Number(b);
      });
      if (transitions) continue;
      force(S[name]);
      e.tick(NONE); // clear edge memory
      e.tick(bits);
      assert.equal(screen(), S[name], `${name} with input ${bits}`);
    }
  }
});

test('LEVEL_CLEAR is reserved: no transitions yet', async () => {
  const { e, S, screen, force } = await engine();
  force(S.LEVEL_CLEAR);
  for (const bits of [ACTION, PAUSE, ACTION | PAUSE, 0]) {
    e.tick(NONE);
    e.tick(bits);
  }
  assert.equal(screen(), S.LEVEL_CLEAR);
});

test('PAUSE on TITLE does nothing, ACTION on PLAYING does nothing', async () => {
  const { e, S, screen, press } = await engine();
  press(PAUSE);
  assert.equal(screen(), S.TITLE);
  press(ACTION);
  assert.equal(screen(), S.PLAYING);
  press(ACTION);
  assert.equal(screen(), S.PLAYING);
});

test('movement bits alone never change the screen', async () => {
  const { e, S, screen } = await engine();
  e.step(20, 1);
  e.step(20, 2);
  e.step(20, 3);
  assert.equal(screen(), S.TITLE);
});

// ---- edge triggering ----

test('holding ACTION does not retrigger', async () => {
  const { e, S, screen, force } = await engine();
  e.step(30, ACTION); // TITLE -> PLAYING on the first tick only
  assert.equal(screen(), S.PLAYING);
  // Held through a later GAME_OVER: must not skip to TITLE or loop.
  force(S.GAME_OVER);
  e.step(30, ACTION);
  assert.equal(screen(), S.GAME_OVER);
});

test('holding ACTION after GAME_OVER -> TITLE does not start a new game', async () => {
  const { e, S, screen, force, press } = await engine();
  press(ACTION);
  force(S.GAME_OVER);
  e.tick(ACTION);
  assert.equal(screen(), S.TITLE);
  e.step(30, ACTION);
  assert.equal(screen(), S.TITLE);
  e.tick(NONE);
  e.tick(ACTION);
  assert.equal(screen(), S.PLAYING);
});

test('holding PAUSE toggles only once', async () => {
  const { e, S, screen, press } = await engine();
  press(ACTION);
  e.step(30, PAUSE);
  assert.equal(screen(), S.PAUSED);
  e.step(30, PAUSE);
  assert.equal(screen(), S.PAUSED);
});

test('release and press again gives a new edge', async () => {
  const { e, S, screen, press } = await engine();
  press(ACTION);
  e.step(10, PAUSE);
  assert.equal(screen(), S.PAUSED);
  e.tick(NONE);
  e.step(10, PAUSE);
  assert.equal(screen(), S.PLAYING);
  e.tick(NONE);
  e.tick(PAUSE);
  assert.equal(screen(), S.PAUSED);
});

test('a bit still held while the other bit is pressed gives no extra edge', async () => {
  const { e, S, screen } = await engine();
  e.tick(ACTION);                // TITLE -> PLAYING
  e.tick(ACTION | PAUSE);        // PAUSE edge, ACTION held
  assert.equal(screen(), S.PAUSED);
  e.tick(PAUSE);                 // ACTION released, PAUSE held
  assert.equal(screen(), S.PAUSED);
  e.tick(PAUSE | ACTION);        // ACTION pressed again: ignored on PAUSED
  assert.equal(screen(), S.PAUSED);
});

test('simultaneous ACTION and PAUSE on TITLE only acts on ACTION', async () => {
  const { e, S, screen } = await engine();
  e.tick(ACTION | PAUSE);
  assert.equal(screen(), S.PLAYING);
});

test('only the low four input bits are read', async () => {
  const { e, S, screen } = await engine();
  e.tick(0xfffffff0);
  assert.equal(screen(), S.TITLE);
});

// ---- init ----

test('init always resets to TITLE and clears edge memory', async () => {
  const { e, S, screen, force, press } = await engine();
  for (const name of ['PLAYING', 'PAUSED', 'LEVEL_CLEAR', 'GAME_OVER', 'VICTORY']) {
    force(S[name]);
    e.tick(ACTION | PAUSE);
    e.init(2);
    assert.equal(screen(), S.TITLE, name);
    assert.equal(e.u32(e.STATE_PREV_INPUT.value), 0, name);
  }
  press(ACTION);
  assert.equal(screen(), S.PLAYING);
});

test('after init, a still-held ACTION acts as a fresh press', async () => {
  const { e, S, screen } = await engine();
  e.tick(ACTION);
  e.init(1);
  e.tick(ACTION);
  assert.equal(screen(), S.PLAYING);
});

test('state machine is deterministic across instances', async () => {
  const a = await engine();
  const b = await engine();
  let x = 12345;
  for (let i = 0; i < 5000; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0; // scripted input, test only
    const bits = (x >>> 16) & 15;
    a.e.tick(bits);
    b.e.tick(bits);
    assert.equal(a.screen(), b.screen());
  }
});

test('state machine leaves memory size and PRNG untouched', async () => {
  const { e } = await engine();
  e.init(77);
  const rng = e.u32(e.STATE_RNG.value);
  for (let i = 0; i < 1000; i++) e.tick((i & 15) & ~4);   // no ACTION: no game starts, so nothing may draw random numbers (T9 draws one per destroyed brick)
  assert.equal(e.u32(e.STATE_RNG.value), rng);
  assert.equal(e.memory.buffer.byteLength, 65536);
});
