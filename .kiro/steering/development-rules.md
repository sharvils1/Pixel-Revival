# Development rules

> Added during final Kiroween compliance preparation. These rules describe how the project has been developed and how it should be maintained. They did not guide the earlier tasks T1 to T14 as a Kiro steering file.

## Gameplay
- Gameplay changes go in WAT (`src/engine/`), never in JavaScript.
- JavaScript must not write WASM memory or call `rng_next`.
- Keep the engine deterministic: fixed-point integers, no floats, no clock reads, no allocation.
- Do not change established rules, level layouts or power-up behavior unless fixing a verified defect, and then add a regression test that fails without the fix.

## Dependencies and assets
- No game engine or framework.
- No runtime dependencies. The only dependency is the dev-only `wabt` package.
- No external images, fonts or audio files. Graphics, text and sound are generated in code.

## Tests
- Preserve the existing tests (T1 to T15 files in `tests/`). If a presentation or ceiling change makes an old expectation wrong, update that test deliberately and say why.
- `npm test` builds first and must pass. `npm run verify:browser` drives a real Chromium-based browser and must pass before release.
- Randomized tests must be seeded and reproducible (no `Math.random`, no wall-clock input).

## Specs
- `specs/` is canonical. `.kiro/specs/pixel-revival/` must stay an identical copy. Update `specs/` first, then copy.

## Safety
- Do not commit, push or deploy without an explicit request.
