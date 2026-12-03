# Product: PIXEL REVIVAL

> Added during final Kiroween compliance preparation. This file records decisions the project already follows. It did not guide the earlier tasks T1 to T14.

PIXEL REVIVAL is a browser brick-breaker in the style of DOS-era arcade games such as Paranoid. It is the entry for the Kiroween 2026 Resurrection category: an old genre and an old way of working (hand-written low-level code) brought back with modern web technology.

## Goals
- Show that a complete interactive game can have its whole gameplay engine written by hand in WebAssembly Text (WAT).
- Keep the code small and understandable (requirement C8).
- Play well: five levels, three power-ups (Wide Paddle, Slow Ball, Extra Life), lives, score, a persistent high score.

## Scope
- In scope: paddle, ball, bricks (normal, tough, indestructible), five levels, power-ups, title / pause / level clear / game over / victory screens, synthesized sound effects and background music, Neon Arcade presentation.
- Out of scope: multi-ball, networking, accounts, external assets (images, fonts, audio files), game engines, frameworks.

## Audience and platform
- Players on a desktop browser with a keyboard. Static site, no backend.
- The 320x240 logical playfield scales to any window at 4:3.

## Source of truth
- Requirements, design and tasks live in `specs/` (canonical). `.kiro/specs/pixel-revival/` holds identical copies for judges and for Kiro.
