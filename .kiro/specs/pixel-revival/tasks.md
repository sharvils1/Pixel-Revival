# PIXEL REVIVAL: Tasks

Each task is independently testable: it ends with passing tests (or a manual check for browser tasks) and leaves the repo in a working state. Do not start a task until the previous one passes. Implementation starts only after approval of requirements.md and design.md.

- [x] **T1 Toolchain skeleton.** `package.json`, `scripts/build.mjs` (concatenate `src/engine/*.wat`, compile with `wabt`), a minimal engine exporting `init`, `tick`, `memory`, and a test helper that loads it. Test: build succeeds, `init`/`tick` callable, tick counter increments. Covers C2, N7.
- [x] **T2 Memory layout and PRNG.** Layout constants exported, xorshift PRNG, `init(seed)`. Test: same seed gives same sequence, different seeds differ, seed 0 maps to a nonzero state, memory size fixed. Covers N1, N3.
- [x] **T3 State machine and input edges.** Title, Playing, Paused, Game Over, Victory transitions with edge-triggered ACTION and PAUSE. Test: transition table, held key does not retrigger. Covers R8.
- [x] **T4 Paddle.** Movement, bounds clamp, fixed speed. Test: clamps both sides, speed per tick, no movement when paused. Covers R1.
- [x] **T5 Ball, walls, launch.** Stuck-to-paddle, launch, sub-stepping, wall reflection, fixed speed. Test: reflections on three walls, speed magnitude constant, vector speed limit of 6 px/tick (integer sqrt), determinism. Covers R2, R3.
- [x] **T6 Paddle bounce and life loss.** Offset-based angle table, bottom loss, lives, reset, Game Over. Test: angle by offset, never horizontal, life decrements, game over at 0. Covers R2, R5.
- [x] **T7 Bricks and collision.** Grid, brick types, axis-correct reflection, tough and indestructible bricks, scoring, event flags. Test: side, top, bottom, corner hits; tough takes 2 hits; sweep test at 6 px/tick shows no tunneling; diagonal, exact-corner and two-brick-overlap cases. Covers R4, R5, N2.
- [x] **T8 Levels and progression.** Five layouts in data segments, per-level speed, clear detection, Level Clear screen, Victory. Test: all layouts load with expected counts, clearing advances, level 5 gives Victory. Covers R6.
- [x] **T9 Power-ups.** Capsule spawn and fall, catch, three effects, expiry, reset on life loss and level change. Test: seeded spawn, each effect applies and expires, Slow Ball restores canonical speed without drift, extra life capped at 5, missed capsule vanishes. Covers R7.
- [x] **T10 Determinism and memory soak.** Whole-game replay hash test, long autoplay run with scripted paddle, memory size unchanged, no writes outside regions. Covers N1, N3.
- [x] **T11 Browser shell.** `index.html`, `main.js` (loop, input, wasm loading), `render.js` (canvas drawing of state and screens). Check: playable locally from title to game over; boundary grep shows no gameplay logic in JS. Covers C3, C4, C6, N4.
- [x] **T12 Audio.** WebAudio synthesized sounds from the event bitmask, mute key. Check: each event produces a sound. Covers R9. (Final state: the M key mutes sound effects only; background music and its own controls came in T14b.)
- [~] **T13 Deploy.** DONE: `vercel.json`, wasm content type and caching, clean-build and header tests, README, local browser checks with the production headers. PENDING (needs the user): install and log in to the Vercel CLI, deploy, then run `TARGET_URL=<url> npm run verify:browser`. Check: live site plays through a level. Covers C7, N5, N6.
- [x] **T14 Polish pass.** Tune speeds and layouts, line-count audit against N6, playthrough of all five levels. Check: acceptance section of requirements.md.

## Order and dependencies

T1 → T2 → T3 → T4 → T5 → T6 → T7 → T8 → T9 → T10 (engine complete, tested without a browser). T11 needs T3 minimum but is best after T8. T12 after T11. T13 after T11. T14 last.

## Review checklist per task

- Gameplay change lives in WAT, not JS.
- New logic has a test that fails without it.
- No allocation, no float instructions, no clock reads in the engine.
- `npm test` passes.

## T14b refinement: Neon Arcade Revival
- [x] **Ceiling defect.** Root cause: engine ceiling y = 0 under a 20 px HUD. `FIELD_TOP` = 20 in WAT (ball center ceiling y = 22 px), regression tests in `t15_ceiling`.
- [x] **Device-resolution text.** `text.js`, `#hires` canvas, pixel font, DPR tests.
- [x] **Round ball.** Radial-gradient disc of 4 px diameter; the 4x4 collision box is unchanged.
- [x] **Neon Arcade UI.** Palette, HUD, overlays, scanlines, vignette.
- [x] **Music.** `music.js` look-ahead scheduler, separate music and effects controls (M = effects, N = music, volume slider), gesture-only start, hidden-page stop.
- [x] **Verification.** `npm test` 453 pass, `npm run verify:browser` 60/60 (headless and headed). Listening by a person: PENDING (the author could not hear audio); `node scripts/music-levels.mjs` gives the offline level estimate.
- [x] **Compliance preparation (documentation only, after T14b).** `.kiro/specs/pixel-revival/` (identical copies of these three files), `.kiro/steering/` (three steering documents, written at the end, not used during T1 to T14), `LICENSE` (MIT), `README.md`, and a consistency pass over these specs.
