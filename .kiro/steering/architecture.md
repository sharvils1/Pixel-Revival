# Architecture

> Added during final Kiroween compliance preparation. It documents the architecture the project already has. It did not guide the earlier tasks T1 to T14.

## Layers
1. **Engine: `src/engine/*.wat`.** Hand-written WebAssembly Text. This is the gameplay authority: state machine, paddle, ball physics, collisions, scoring, lives, levels, power-ups and the PRNG.
2. **Build: `scripts/build.mjs`.** Concatenates the `.wat` parts (sorted by file name) into one module and compiles it with WABT to `public/engine.wasm`. It also copies `src/web/*` into `public/`.
3. **Shell: `src/web/*.js`.** Browser integration only: loading the module, keyboard input, the 60 Hz fixed-timestep loop, Canvas 2D drawing, Web Audio, the Assembly Proof panel, the high-score store.

## The WASM boundary
- JavaScript calls exactly `init(seed)` once and `tick(inputBits)` once per 1/60 s step.
- JavaScript reads engine memory (through `EngineView`) and exported constants. It never writes gameplay memory, never calls `rng_next`, and contains no collision, scoring, lives, power-up or level logic.
- Tests scan the shell source for violations of these rules.

## Memory
- One fixed 64 KiB page, static layout, no allocator: STATE, PADDLE, BALL, CAPS, BRICKS, then constant data. Offsets and sizes are exported constants; the shell never hard-codes them.
- Positions and velocities are 16.16 fixed point integers. There are no floating-point instructions in the engine.

## Determinism
- Fixed 60 Hz step, integer maths, an in-engine xorshift32 PRNG seeded by `init(seed)`.
- The same seed and the same input sequence give byte-identical memory. The shell's seed is `?seed=N` or `crypto.getRandomValues`.

## Presentation and audio
- Presentation (`render.js`, `text.js`, `effects.js`) and audio (`audio.js`, `music.js`) are derived from engine state and event flags. They never feed back into the game.
- The 320x240 canvas is pixelated; text and the ball are drawn on a second canvas at device-pixel resolution.
- Music has its own scheduler on the audio clock and its own gain; it is independent of the engine tick and of the sound effects.
