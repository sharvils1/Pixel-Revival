# PIXEL REVIVAL: Requirements

Mission: show that hand-written assembly (WebAssembly Text Format) is a practical way to build modern interactive software. Product: a browser brick-breaker in the style of DOS arcade games such as Paranoid.

## Constraints (from the brief)

| ID | Constraint |
|----|-----------|
| C1 | The whole gameplay engine is hand-written WAT. It is the primary implementation. |
| C2 | WAT is compiled to a `.wasm` binary with WABT. |
| C3 | JavaScript only does browser integration: input, canvas rendering, audio, UI/DOM. |
| C4 | No gameplay logic in JavaScript. |
| C5 | No game engines or frameworks. |
| C6 | Rendering uses HTML Canvas 2D. |
| C7 | Deployed as a static site on Vercel. |
| C8 | Small, understandable code. |

"Gameplay logic" means anything that changes game state or decides an outcome: movement, collision, scoring, lives, level progression, power-up effects, screen/state transitions, RNG. JavaScript may read state and translate it to pixels, sounds, and text.

## Functional requirements (MVP)

Each requirement uses EARS style and has a testable outcome.

**R1 Paddle.** While left or right input is held, the paddle moves at a fixed speed and stays inside the playfield.
**R2 Ball physics.** The ball moves at a speed set by the level. It starts stuck to the paddle; on a launch input it leaves at a fixed upward angle. Paddle hits change the ball's angle by the hit offset from paddle center, and speed stays constant (except by power-up).
**R3 Walls.** The ball reflects off the left, right, and top walls. It never leaves the playfield except through the bottom. (Refinement T14b: the top wall is the line just below the 20 px HUD bar, `FIELD_TOP` = 20 px, so the ball's collision box can never be hidden behind the HUD. In the original design the top wall was y = 0.)
**R4 Bricks.** When the ball hits a brick, the ball reflects on the correct axis, the brick takes one hit, and a destroyed brick is removed. Hitting two bricks in one step is handled without tunneling. Brick types: normal (1 hit), tough (2 hits), indestructible (not counted for level clear).
**R5 Score and lives.** Destroying a brick adds points by type. The player starts with 3 lives. A ball falling past the paddle costs one life and resets the ball to the paddle. Zero lives ends the game.
**R6 Levels.** Five levels with distinct brick layouts and increasing ball speed. Clearing all destructible bricks advances to the next level. Clearing level 5 shows victory.
**R7 Power-ups.** Destroyed bricks may drop a capsule (chance decided by the engine RNG). The paddle catches it to activate the effect; missed capsules vanish at the bottom. Three power-ups (multi-ball is not in the MVP):
  - **Wide paddle:** paddle width grows for 600 ticks (10 s). Catching another one resets the timer to 600.
  - **Slow ball:** ball speed becomes 70% of the current level's canonical speed for 600 ticks. Catching another resets the timer to 600. On expiry, on life loss, and on level change, speed returns to the level's canonical speed (stored in the level table, never derived from the slowed value).
  - **Extra life:** +1 life, capped at 5. Catching it at 5 lives gives score only (no life).
**R8 Screens.** States: Title, Playing, Paused, Level Transition, Game Over, Victory. Engine owns the state machine. Start, pause/resume, and restart are inputs to the engine.
**R9 Audio/visual feedback.** The engine emits event flags per tick (paddle hit, wall hit, brick hit, brick destroyed, power-up caught, life lost, level clear, game over, victory). JavaScript maps these to sounds and cosmetic effects. (Later addition, T14b: an original background music loop generated with Web Audio, independent of the engine tick, with its own on/off and volume controls. It is presentation only and never reads or writes the engine.)

## Non-functional requirements

**N1 Determinism.** The same seed and the same input sequence always produce the same state, on any machine. The engine uses integer/fixed-point math only (no floats) and its own seeded PRNG. It never reads the clock.
**N2 Correct collision.** Maximum ball speed is 6 px/tick (canonical level speeds 3.0 to 5.0 px/tick; no effect raises speed). The ball moves in sub-steps so that the displacement on each axis is at most 2 px per sub-step, below the 6 px paddle height and 8 px brick height. Diagonal, corner, and multi-brick-overlap hits resolve deterministically (see design section 7).
**N3 No memory leaks.** The engine uses a static memory layout: no allocator, no `memory.grow`, no per-frame allocation. JavaScript allocates nothing per frame beyond what the browser needs (reuse typed-array views).
**N4 Responsive controls.** Fixed 60 Hz simulation tick driven by an accumulator. Input is sampled at the start of each tick. Target input-to-screen latency of at most 2 frames.
**N5 Deployment.** `npm run build` produces a static `public/` (or `dist/`) folder. Vercel builds it from the repo and serves it. WASM is served as `application/wasm`.
**N6 Small.** Target budget: engine under about 1500 lines of WAT, JavaScript under about 400 lines, no runtime dependencies. Dev dependency: `wabt` only. Final measurement (T14b): the engine is 987 lines of WAT in nine part files (1,008 lines in the concatenated module), within the budget. The JavaScript shell (`src/web/*.js`) is 1,339 lines in eleven files, which is above the original target of about 400 lines: the shell grew with sound effects, visual effects, the high score, device-resolution text and music. There are still no runtime dependencies.
**N7 Tests.** Core gameplay logic is tested by loading the compiled WASM in Node (`node:test`) and driving it through its exports. Tests run in CI-friendly `npm test`.

## Out of scope

Mobile touch controls (may follow), online scores, level editor, sprites loaded from image files, multiplayer.

## Decisions

Decisions (resolved): power-ups are Wide Paddle, Slow Ball, Extra Life. High score via `localStorage` (JS stores a number the engine reports) after MVP. Audio is synthesized WebAudio, no assets. Multiple WAT part files concatenated into one module are allowed.

## Acceptance

MVP is done when R1 to R9 and N1 to N7 are met, the engine tests pass, and the Vercel URL is playable from the title screen to victory and game over.
## Post-MVP refinements (T14b)
Added after the MVP acceptance above and recorded in design section 14. They do not change R1 to R9 except where noted in R3 and R9.
- **Ceiling.** The ball's top boundary is `FIELD_TOP` = 20 px (ball center y = 22 px on contact), found necessary because the ball could be hidden under the HUD bar. The ball's collision box stays 4 x 4 px.
- **Text.** The logical playfield stays 320 x 240. Text is drawn on a second canvas at device-pixel resolution so it stays sharp on high-DPI displays.
- **Ball picture.** The ball is drawn as a round disc (4 px diameter). Collision is unchanged.
- **Look.** Neon Arcade Revival palette, HUD bar, framed overlay screens, static scanlines and vignette.
- **Music.** Original synthesized soundtrack. M (or the SOUND button) mutes only sound effects. N (or the MUSIC button) and the volume slider control only the music.
