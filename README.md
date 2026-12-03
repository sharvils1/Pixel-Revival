# PIXEL REVIVAL

A browser brick-breaker in the style of DOS-era arcade games, whose entire gameplay engine is hand-written WebAssembly Text (WAT) assembled with WABT. JavaScript only loads the engine, forwards key presses, reads the engine's memory to draw it, and plays synthesized sound. No game engine, no framework, no runtime dependency, no image, font or audio files.

Built for the **Kiroween 2026 Resurrection** category. Licensed under the MIT License (see `LICENSE`).

## Resurrection concept
Two old things are revived together:
- **The genre.** Paddle, ball and bricks, as in the DOS-era arcade clones (Paranoid and its relatives): five levels, tough and indestructible bricks, three power-ups, lives, a high score. Presented in a "Neon Arcade Revival" style: near-black navy, neon cyan, magenta and amber, a pixel font and a faint CRT scanline treatment.
- **The way of working.** The game rules are written by hand in assembly-level code (WAT), the way arcade games were once written, then compiled to WebAssembly so the game runs in any modern browser, as a static site.

The page includes an **Assembly Proof** panel that shows live values read from the running engine (module size, 64 KiB memory, engine tick, screen, level, ticks sent by the shell).

## Technology stack
| Part | Technology |
|---|---|
| Gameplay engine | Hand-written WAT (`src/engine/*.wat`) |
| Assembler | WABT (`wabt` npm package, dev dependency only) |
| Browser shell | Plain JavaScript modules, Canvas 2D, Web Audio |
| Build / tests | Node.js scripts, `node:test`, no test framework |
| Browser verification | A script that drives a locally installed Edge or Chrome over the DevTools protocol (no extra packages) |
| Hosting | Static files (`public/`); `vercel.json` is included for a static Vercel deployment |

## Architecture: WAT to WASM
1. `scripts/build.mjs` concatenates `src/engine/*.wat` (sorted by file name) into one module, compiles it with WABT, and writes `public/engine.wasm`. It also copies `src/web/*` next to it, so `public/` is a complete static site.
2. The module exports `init(seed)`, `tick(inputBits)`, its `memory`, `rng_next` (used by tests only) and a set of constants (memory offsets, sizes, event ids).
3. The shell calls `init` once and `tick` once per 1/60 s step, and reads memory.

### Why the gameplay is in WAT
The project's point is to show that hand-written assembly is a practical way to build interactive software. Keeping every rule in WAT also gives a clean boundary: the engine decides, the page presents. This makes the engine easy to test without a browser and keeps it deterministic.

### Memory architecture
One fixed 64 KiB page, static layout, no allocator, no `memory.grow`:

| Region | Offset | Size | Content |
|---|---|---|---|
| STATE | 0 | 64 | screen, score, lives, level, tick, events, PRNG state, timers |
| PADDLE | 64 | 32 | position, width, timers |
| BALL | 96 | 32 | position, velocity, state, sub-step diagnostics |
| CAPS | 128 | 64 | 4 power-up capsule slots |
| BRICKS | 192 | 130 | 13 x 10 grid, one byte per cell |
| LEVELS | 324 | 680 | five level layouts (read-only data) |
| ANGLES | 1024 | 128 | 16 paddle-zone bounce angles (read-only data) |
| FREE | 1152 | 64384 | unused, always 0 |

### Deterministic simulation
- Positions and velocities are 16.16 fixed point integers. The engine has no floating-point instructions, no clock reads and no allocation.
- The PRNG is xorshift32, seeded by `init(seed)`. The same seed and inputs always give byte-identical memory.
- The ball moves in sub-steps of at most 2 px per axis and at most 6 px per tick, so it cannot tunnel through bricks.
- The playfield starts below the 20 px HUD bar (`FIELD_TOP`); the ball reflects off that line, so it is never hidden behind the HUD.

## Browser architecture (`src/web`)
- `main.js`: DOM wiring and the frame loop.
- `shell.js`, `clock.js`, `input.js`: a fixed-timestep 60 Hz loop that never runs catch-up bursts, and keyboard-to-input-bits translation.
- `view.js`: a read-only view of engine memory. The shell never writes gameplay memory and never calls `rng_next`.
- `render.js`, `text.js`, `effects.js`: drawing. The 320x240 canvas is scaled up pixelated at 4:3. Text, overlay panels and the round ball are drawn on a second canvas whose backing store is sized in device pixels, so they stay sharp on high-DPI displays. Text uses a built-in 5x7 pixel font drawn as squares.
- `highscore.js`: the best score in `localStorage` (or in memory if storage is blocked).

## Audio and soundtrack
All sound is generated with Web Audio oscillators and noise. Nothing is loaded from a file.
- **Sound effects** (`audio.js`): paddle, wall, brick, power-up, life lost, level clear, game over and victory sounds, triggered from the engine's per-tick event flags.
- **Soundtrack** (`music.js`): an original 16-bar loop in A minor at 132 BPM (about 29 s). Square-wave lead, triangle bass and arpeggio, sine kick, noise snare and hats. A look-ahead scheduler on the audio clock keeps only a few hundred milliseconds of notes alive, so the node count stays bounded.
- No `AudioContext` exists until the first key press or click. Hiding the page or losing focus stops the music and suspends the context; it resumes only after a new key press or click.
- Music and sound effects are independent: separate on/off controls, and a music volume slider. Neither affects the engine, its memory or its PRNG.
- `node scripts/audio-levels.mjs` and `node scripts/music-levels.mjs` print offline level estimates. They cannot say how the sound is perceived.

## Controls
| Key | Action |
|---|---|
| Left / Right arrows, A / D | Move the paddle |
| Space / Enter | Start, launch the ball, continue after game over or victory |
| P / Esc | Pause and resume |
| M | Sound effects on/off |
| N | Music on/off |
| Music volume slider | Music volume (arrow keys work while it has focus; Esc or Enter returns the keyboard to the game) |

`?seed=N` in the URL fixes the engine seed.

## Local development
Requires Node.js (developed and tested with v22.18.0) and, for browser verification, a Chromium-based browser (Edge or Chrome).
```
npm install              # installs WABT, the only dependency (dev only)
npm run dev              # builds, then serves http://localhost:8080/
npm run preview          # builds, then serves public/ with the headers from vercel.json
```

### Build and test
```
npm run build            # WAT -> public/engine.wasm, copies the shell into public/
npm test                 # builds, then runs all Node tests
npm run verify:browser   # builds, then drives a real browser through the game
HEADED=1 npm run verify:browser    # same, in a visible window (PowerShell: $env:HEADED='1')
```
Balance and measurement tools (read-only, not part of the build): `node scripts/playtest.mjs`, `node scripts/corner-check.mjs`, `node scripts/audio-levels.mjs`, `node scripts/music-levels.mjs`.

### What the tests cover
- Engine behavior per task (T1 to T10): toolchain, memory and PRNG, state machine and input edges, paddle, ball and walls, paddle bounce and lives, bricks and collisions, levels, power-ups, hardening.
- Shell and audio (T11, T12), deployment files (T13), polish (T14), and the refinement tests (T15: ceiling regression, text and ball rendering, music).
- **Seeded randomized and invariant-based testing**, not property-based testing with a generator library: reproducible LCG-driven inputs; long autoplay and random-input soaks that check invariants on every tick (up to 60,000 ticks); a determinism matrix over 14 seeds with two independent instances compared; the PRNG compared with an independent xorshift32; 1,500 random brick approaches compared with an exact swept-box oracle; repeated ceiling bounces with randomized paddle offsets. No test uses `Math.random` or the wall clock.
- Source-scanning tests that enforce the WASM boundary (the shell never writes memory or calls `rng_next`).

## Project structure
```
.kiro/
  specs/pixel-revival/   copies of requirements.md, design.md, tasks.md
  steering/              product.md, architecture.md, development-rules.md
specs/                   canonical requirements.md, design.md, tasks.md
src/engine/              the game, in WAT (00_memory ... 70_powerups)
src/web/                 the browser shell (HTML, CSS, JavaScript modules)
scripts/                 build, dev server, browser check, measurement tools
tests/                   Node tests (t1 ... t15) and test helpers
public/                  build output (generated, not committed)
vercel.json              static deployment settings and headers
LICENSE                  MIT
```

## Deploy (Vercel, static)
`vercel.json` sets the build (`npm run build`), the output folder (`public`) and the headers (`application/wasm`, revalidating cache). With the Vercel CLI installed and logged in, run `vercel` and then `vercel --prod` in this folder. Afterwards `TARGET_URL=https://<your-project>.vercel.app npm run verify:browser` checks the live site. No deployment has been done from this repository state.

## Kiro development workflow
The project was developed with **Kiro IDE** from task T1 through T14.

### What Kiro was used for
- **Requirements and design specifications.** `specs/requirements.md` (constraints, EARS-style requirements, acceptance criteria), `specs/design.md` (architecture, numeric model, memory map, and the decisions of every task) and `specs/tasks.md` (T1 to T14).
- **Task-based implementation.** The work followed the task list in order, one independently testable task at a time: toolchain, memory and PRNG, state machine, paddle, ball, paddle bounce and lives, bricks, levels, power-ups, determinism hardening, browser shell, audio, deployment files and polish.
- **WAT and WASM engine development.** The engine in `src/engine/` and the WABT build.
- **Deterministic testing and hardening.** The test suite and soak tests described above.
- **Browser shell and audio.** Rendering, input, the fixed-timestep loop, sound effects.
- **Gameplay refinement and regression testing.** Playtest-driven balance changes, and the final refinement: a ceiling collision defect (the engine ceiling was under the HUD bar, so the ball could be hidden) fixed in WAT with regression tests, device-resolution text, a round ball, the Neon Arcade UI, and the original soundtrack with independent music and effects controls.

### Existing practices versus final compliance additions
| Existing during T1 to T14 | Added during final compliance preparation |
|---|---|
| Requirements, design and task documents in `specs/` | `.kiro/specs/pixel-revival/`: identical copies of those three files |
| The architecture and rules written inside the design document and enforced by tests | `.kiro/steering/`: three steering documents summarizing them |
| The test suite and measurement scripts | `LICENSE` (MIT) and this README |

The steering documents were written at the end. They did not guide the earlier tasks.

### What was not used
Agent hooks, MCP servers, custom agents and Kiro Powers were **not** used in this project, and the repository contains none. The testing is seeded randomized and invariant-based testing with oracle comparisons, not property-based testing with a generator library such as fast-check.
