# PIXEL REVIVAL: Design

## 1. Architecture

```
 keyboard ──► main.js ──► engine.wasm (WAT) ──► linear memory ──► render.js ──► <canvas>
                     │  input bits, dt accumulator       │ state + events        └► audio.js
                     └──────── calls tick(input) ◄───────┘
```

- **engine.wat** is the whole game: state machine, physics, collision, scoring, levels, power-ups, RNG.
- **JS** is a thin shell. It never writes engine memory; its only calls into the engine are `init(seed)` and `tick(input_bits)`. It calls `tick(input_bits)` zero or more times per animation frame (fixed 60 Hz accumulator), then draws from memory.
- **Build:** `scripts/build.mjs` uses the `wabt` npm package (WABT compiled to JS) to turn `src/engine.wat` into `public/engine.wasm`. Same WABT toolchain, no native install, works on Vercel.

## 2. Repository layout

```
# Final layout. The original plan named three WAT parts differently (20_input_state, 60_powerups, 70_levels).
specs/                requirements.md design.md tasks.md (canonical)
.kiro/specs/pixel-revival/   identical copies of the three spec files; .kiro/steering/ holds three steering documents (added at the end)
src/engine/           WAT source, split by concern, joined at build time
  00_memory.wat       layout constants, globals, data segments
  10_math.wat         PRNG (xorshift32)
  20_tick.wat         init, tick dispatcher, screen state machine
  25_game.wat         events, lives, new-game reset
  30_paddle.wat
  40_ball.wat         movement, walls, paddle bounce
  50_bricks.wat       brick collision, scoring
  60_levels.wat       level table, level load, clear detection
  70_powerups.wat
src/web/              index.html style.css main.js shell.js input.js clock.js view.js render.js text.js effects.js highscore.js audio.js music.js
scripts/              build.mjs serve.mjs browser-check.mjs playtest.mjs corner-check.mjs audio-levels.mjs music-levels.mjs
tests/                node:test files t1 to t15 + helpers (load wasm, step N ticks, canvas and audio mocks)
public/               build output (engine.wasm + copied web files), generated
vercel.json           buildCommand, outputDirectory, headers
```

WAT has no `include`, so `build.mjs` concatenates the part files inside a single `(module ...)` wrapper. Each part contains only module fields. This keeps files small while the output remains one hand-written module.

## 3. Numeric model

- Fixed-point **16.16** in `i32`. Playfield 320x240 logical pixels (scaled by CSS/canvas, `image-rendering: pixelated`). The 320x240 logical field is unchanged; since T14b the text and the round ball are drawn on a second canvas sized in device pixels (section 14.2).
- Positions and velocities are fixed-point. Rendering reads `x >> 16`.
- Ball velocity is stored as (vx, vy) and set from an angle table (a 16-entry `data` segment of precomputed vectors at unit speed, multiplied by level speed). No trig at runtime.
- PRNG: xorshift32 (shifts 13, 17, 5), seeded by `init(seed)`. xorshift32 is stuck forever at state 0, so `init` maps seed 0 to the constant `0x9E3779B9`. The state is therefore never 0.

## 4. Memory layout (static, no allocator)

One 64 KiB page, never grown. All offsets are constants in `00_memory.wat` and exported as globals so JS and tests read them rather than hardcoding.

| Region | Contents |
|--------|----------|
| `STATE` | `screen`, `level`, `score`, `lives`, `tick`, `rng`, `events` bitmask, `bricks_left`, `ball_stuck`, timers |
| `PADDLE` | x, y, w, target width, wide timer |
| `BALL` | x, y, vx, vy, radius |
| `CAPS` | up to 4 falling capsules: active, type, x, y |
| `BRICKS` | 13 cols x 10 rows grid, 1 byte per cell: high nibble type, low nibble hits left. 130 bytes |
| `LEVELS` | 5 records x 136 bytes: 130 layout + 2 pad + i32 speed (data segments, read only) |
| `ANGLES` | 16 paddle zones x (sin, cos), 128 bytes at 1024 (data segment, read only), added in T6 |

Leak safety follows from the layout: fixed arrays, indices bounded by constants, no allocation. A test asserts `memory.buffer.byteLength` is unchanged after a long run.

### Paddle fields and constants (T4)

All 16.16 fixed point unless noted. Offsets are absolute and exported as globals.

| Name | Offset | Meaning |
|------|--------|---------|
| `PADDLE_X` | 64 | left edge |
| `PADDLE_Y` | 68 | top edge (constant 224 px) |
| `PADDLE_W` | 72 | current width (base 40 px) |
| `PADDLE_TARGET_W` | 76 | reserved for Wide Paddle (T9) |
| `PADDLE_WIDE_TIMER` | 80 | ticks, plain integer, reserved (T9) |

Constants: `FIELD_W` 320, `FIELD_H` 240 (integer pixels), `FIELD_TOP` 20 (T14b: top of the playfield, the bottom of the HUD bar), `PADDLE_BASE_W` 40 px, `PADDLE_H` 6 px, `PADDLE_START_Y` 224 px, `PADDLE_SPEED` 4 px/tick (240 px/s). Start x = (320 - 40) / 2 = 140 px.

Movement: `tick` passes the raw masked input (held bits) to `paddle_update`; the pressed-edge value is used only by the screen state machine. direction = RIGHT - LEFT (both held cancel). x is clamped to [0, FIELD_W - width]. Movement runs only when the screen, after that tick's transitions, is PLAYING. `init` resets the paddle; a new-game reset on TITLE to PLAYING arrives with the full game reset in T6.
### Ball fields and behavior (T5)

All 16.16 fixed point unless noted. `x`/`y` are the ball **center**; the collision box is a 4 x 4 px square (`BALL_HALF` = 2 px). Since T14b the ball is drawn as a round disc of the same 4 px diameter; only the picture changed, the collision box is still the square.

| Name | Offset | Meaning |
|------|--------|---------|
| `BALL_X`, `BALL_Y` | 96, 100 | center |
| `BALL_VX`, `BALL_VY` | 104, 108 | velocity, px per tick |
| `BALL_STATE` | 112 | integer: `BALL_STUCK` 0, `BALL_FLYING` 1, `BALL_EXITED` 2 |
| `BALL_SUBSTEPS` | 116 | diagnostic: sub-steps used by the last move |
| `BALL_MAX_SUBSTEP` | 120 | diagnostic: largest per-axis sub-step displacement since init |

Constants: `BALL_SPEED_L1` 3 px/tick (replaced by the level table in T8), `BALL_MAX_SPEED` 6 px/tick, `BALL_MAX_STEP` 2 px. Launch vector (30 degrees from vertical, up and right): vx = +98304 (1.5 px), vy = -170268 (-2.598 px), magnitude 3 px within 1 LSB.

**Attachment.** A stuck ball sits centered on the paddle's top edge (x = paddle center, y = paddle top - 2 px). It is re-attached every PLAYING tick after the paddle moves, so they stay synchronized. Nothing moves outside PLAYING.

**Launch.** Needs an ACTION press edge on a tick where the screen was already PLAYING before the tick. The ACTION press that starts the game therefore never also launches the ball. The launch tick also performs the first move.

**Sub-steps and rounding.** The velocity vector is first limited to a magnitude of 6 px/tick (N2): vx^2 + vy^2 must not exceed (6 px)^2. Each axis is first clamped to +-6 px (this keeps the squares inside i64 even for corrupted state). If the magnitude is still above the limit, both components are multiplied by MAX / ceil(sqrt(vx^2 + vy^2)) using an integer square root (bitwise, i64, no floats) and truncating division. Rounding the root up and truncating toward zero guarantees the result never exceeds the limit; direction is preserved to within 1 LSB. Normal speeds (at most 5 px/tick) are untouched. Then n = ceil(max(|vx|, |vy|) / 2 px), minimum 1, so n is 1 to 3. For each axis, sub-step i moves by trunc(v / n), and the first |v mod n| sub-steps get one extra LSB in the direction of v. The n sub-steps therefore sum exactly to v (no drift), and each is at most ceil(|v| / n), which is at most 2 px. Velocity is re-read each sub-step because a wall hit flips its sign.

**Walls.** After each sub-step: if x < 2 px, clamp x to 2 px and set vx = +abs(vx); if x > 318 px, clamp to 318 px and set vx = -abs(vx); if y < 22 px (`FIELD_TOP` 20 px + `BALL_HALF` 2 px), clamp to 22 px and set vy = +abs(vy). (Original T5 rule: the ceiling was y = 0, so the clamp was at 2 px. T14b moved it below the HUD bar, see 14.1.) Clamping instead of mirroring the overshoot is exact enough because overshoot is at most 2 px. A corner hit flips both axes.

**Bottom.** The bottom is an exit: when the ball's top edge (y - 2 px) reaches 240 px, `BALL_STATE` becomes `BALL_EXITED` and the ball freezes there. Freezing also prevents the i32 position from overflowing. Life loss and reset are T6.
### Paddle bounce, lives, events and new game (T6)

**New region.** `ANGLES` at 1024, 128 bytes, read-only: 16 zones x (sin, cos) as i32 16.16. Zone i sends the ball (i - 7.5) x 8 degrees from vertical: -60, -52, ..., -4, +4, ..., +52, +60. cos is always positive (at least cos 60 = 0.5), so a bounce is never horizontal, and a center hit is 4 degrees off vertical (never exactly straight up, which avoids endless vertical loops).

**Bounce.** Checked after each sub-step's wall tests, only when vy > 0. It hits when the ball box overlaps the paddle rectangle and the ball center is above the paddle's vertical middle (so a ball already beside or below the paddle falls past). Because a downward sub-step is at most 2 px, a ball arriving from above always has its center above that line on first contact. On a hit: y = paddle top - 2 px (the ball cannot overlap again), zone = clamp(floor((ball_x - paddle_x) x 16 / paddle_w), 0, 15), vx = speed x sin, vy = -speed x cos, and `EVT_PADDLE_HIT` is emitted. `speed` comes from `ball_speed`, the active level's canonical speed (T8). Table values have 1 LSB rounding, so the speed is canonical within about 4 LSB.

**Sub-step count change.** n is now ceil(|v| / 2 px) from the vector magnitude (integer sqrt, rounded up), not from the larger axis. A bounce changes the axes but not the magnitude, so n stays valid for the rest of the tick and each axis of every sub-step is still at most 2 px. For axis-aligned and 3 px vectors the counts are unchanged.

**Life loss.** When the ball becomes EXITED, `lose_life` runs once in that same call: lives - 1, `EVT_LIFE_LOST`, temporary effects cleared (paddle width and wide timer; Slow Ball is added in T9). If lives remain, the ball is reset to STUCK above the paddle at its current position (the paddle is not moved), and a new ACTION edge launches. If lives reach 0, the screen becomes GAME_OVER, `EVT_GAME_OVER` is emitted and the ball stays EXITED. EXITED is never processed again (`ball_update` runs only for FLYING, and only on PLAYING), so there is no second loss.

**State fields.** `STATE_EVENTS` 16 (cleared at the start of each tick), `STATE_SCORE` 20, `STATE_LIVES` 24. `LIVES_START` 3, `LIVES_MAX` 5.

**Events.** Ids are fixed in `00_memory.wat`: PADDLE_HIT 1, WALL_HIT 2, BRICK_HIT 4, BRICK_DESTROYED 8, POWERUP_CAUGHT 16, LIFE_LOST 32, LEVEL_CLEAR 64, GAME_OVER 128, VICTORY 256. Emitted in T6: PADDLE_HIT, LIFE_LOST, GAME_OVER. WALL_HIT, BRICK_HIT and BRICK_DESTROYED are emitted from T7. LEVEL_CLEAR, VICTORY and POWERUP_CAUGHT arrive with their features (T8, T9).

**init vs new game.** `init(seed)` zeroes mutable memory, seeds the PRNG and runs `game_reset`. A new game is `game_reset` run on TITLE + ACTION. It resets score, lives, paddle (position and width), effects, ball and events. It deliberately does not reset the PRNG (the stream continues from the init seed, so a seed plus an input script is still fully deterministic), `STATE_PREV_INPUT` (an ACTION held from the press that started the game must not count as a new edge and launch the ball), `STATE_TICK` (ticks since init) or the screen.
### Bricks and collision (T7)

**Grid.** 13 columns x 10 rows at ``BRICKS_OFFSET`` (192), row-major: cell address = 192 + row x 13 + col. Cell byte = (type << 4) | hits_left. Types: EMPTY 0, NORMAL 1, TOUGH 2, INDESTRUCTIBLE 3. Bytes: empty 0x00, normal 0x11, tough 0x22 (0x21 after one hit), indestructible 0x3F (low nibble is a fixed marker, never decremented). Bricks are 20 x 8 px with no gaps; the grid origin is (30, 24) px, so it spans x 30..290 and y 24..104, which is 30 px from the side walls and 22 px from the top wall. This margin means a brick push-out can never move the ball outside the walls.

**State.** ``STATE_BRICKS_LEFT`` (offset 28) counts destructible bricks still on the board; indestructible bricks are excluded.

**Boards.** T7 used a placeholder board; since T8 ``level_load`` fills the grid from the level table (see the T8 section). When ``STATE_BRICKS_LEFT`` reaches 0 the level ends (T8).

**Algorithm (``brick_collide``, once per sub-step, after the wall tests and before the paddle test).**
1. The cells under the 4 x 4 px ball box are found with integer division (last covered LSB = edge - 1), clamped to the grid: at most 2 x 2 cells.
2. Each non-empty cell with dx > 0 and dy > 0 (strict interior overlap) is scored by area dx x dy in i64. Cells are visited in row-major order and only a strictly larger area replaces the best, so ties go to the first cell in row-major order.
3. Only that brick is resolved. Per axis, the penetration is measured from the side the ball center is on (pen_x = ball_right - brick_left if the center is left of the brick's center, else brick_right - ball_left; likewise pen_y). Which axis is the impact axis was changed in T14 (see the T14 section): an axis only counts if the ball is moving INTO the brick on it, and if both do, the axis whose overlap began most recently (smaller penetration / |velocity|) wins; equal times (an exact corner) use both axes; if neither counts (ball started inside the brick) the smaller raw penetration decides.
4. On each impact axis the ball is moved to touch the brick face and its velocity on that axis is forced to point away from the brick (sign set, not blindly negated). The ball therefore never remains inside a brick, even if it started there or was already moving away, and the same brick cannot be damaged again by the same contact.
5. Damage: indestructible bricks are unchanged. Others lose one hit; at zero the cell becomes 0, ``STATE_BRICKS_LEFT`` decreases and the score rises. Because at most one brick is damaged per sub-step and a tick has at most 3 sub-steps, at most 3 bricks can be damaged per tick.

**No tunnelling.** A sub-step moves at most 2 px per axis while a brick is 8 px tall, 20 px wide and the ball box is 4 px, so the ball always overlaps a brick it approaches before it could cross it.

**Scoring.** 10 points when a normal brick is destroyed, 20 when a tough brick is destroyed. A hit that does not destroy a brick, and any hit on an indestructible brick, scores nothing.

**Events emitted.** ``EVT_WALL_HIT`` when a sub-step clamps the ball against the left, right or top wall (once per tick even if several sub-steps hit), ``EVT_BRICK_HIT`` on every brick hit including indestructible ones, ``EVT_BRICK_DESTROYED`` when a brick is removed. ``EVT_PADDLE_HIT``, ``EVT_LIFE_LOST`` and ``EVT_GAME_OVER`` are unchanged. All are cleared at the start of each tick.
### Levels and progression (T8)

**Level records.** ``LEVELS`` (324..1004) holds five 136-byte records in data segments, written once by the module and never modified: bytes 0..129 are the grid in the same encoding as the live ``BRICKS`` region, bytes 130..131 are zero padding, bytes 132..135 are the canonical speed as an i32 16.16. Record i starts at ``LEVELS_OFFSET + i x 136``. The layouts are drawn as ASCII art in comments in ``src/engine/60_levels.wat`` (legend: ``.`` empty, ``n`` normal, ``t`` tough, ``X`` indestructible).

| Level | Name | Normal | Tough | Destructible | Indestructible | Speed px/tick (16.16) |
|-------|------|-------:|------:|-------------:|---------------:|------------------------|
| 1 | Opening wall: three rows of normal bricks | 39 | 0 | 39 | 0 | 3.0 (196608) |
| 2 | Pyramid: normal bricks narrowing to a tip | 49 | 0 | 49 | 0 | 3.5 (229376) |
| 3 | Lattice and pillars: checkerboard gaps between two indestructible pillars, tough rows below | 12 | 27 | 39 | 14 | 4.0 (262144) |
| 4 | Fortress: tough shell around normal bricks and an indestructible bar | 20 | 32 | 52 | 7 | 4.5 (294912) |
| 5 | Gauntlet: normal top row, tough rows, indestructible blocks and a three-block comb | 31 | 38 | 69 | 10 | 5.0 (327680) |

Difficulty rises through speed, hits needed (level 5 needs the most), and indestructible blockers that deflect the ball. No destructible brick is sealed in by indestructible bricks (a test flood-fills each layout), and no layout reaches below row 7, well above the paddle.

**State.** ``STATE_LEVEL`` (offset 32) is the active level index 0..4 and ``STATE_LEVEL_TIMER`` (offset 36) is the LEVEL_CLEAR countdown (0 outside LEVEL_CLEAR). Offsets 32..63 of STATE were free, so no existing field moved.

**Loading.** ``level_load(i)`` copies record i's grid into ``BRICKS`` with ``memory.copy`` (a bulk copy inside the existing page, not an allocation), counts cells whose type is NORMAL or TOUGH into ``STATE_BRICKS_LEFT`` and stores i in ``STATE_LEVEL``. ``game_reset`` (init and every new game) clears the timer and loads level 0. The T7 placeholder board is gone.

**Speed.** ``level_speed`` reads the speed from the active record each time it is needed. Launch computes vx = speed x 0.5 and vy = -speed x 0.8660 (30 degrees from vertical, ``BALL_LAUNCH_SIN``/``BALL_LAUNCH_COS``); for level 1 this equals the old constants ``BALL_LAUNCH_VX``/``BALL_LAUNCH_VY`` exactly. Paddle bounce multiplies the zone's sin/cos by the same value. Neither uses the current velocity, so repeated bounces cannot drift. The 6 px/tick vector limit and the n = ceil(|v| / 2 px) sub-step rule are unchanged: at 5 px/tick n is 3 and each axis moves at most 1.67 px per sub-step.

**Progression.** At the end of every tick, ``check_level_clear`` runs only when the screen is PLAYING and ``STATE_BRICKS_LEFT`` is 0:
- levels 1 to 4: screen becomes LEVEL_CLEAR, the timer is set to 60 and ``EVT_LEVEL_CLEAR`` is emitted;
- level 5: screen becomes VICTORY and ``EVT_VICTORY`` is emitted (no LEVEL_CLEAR event). ``STATE_LEVEL`` stays 4 and nothing is loaded.

Because it only fires on PLAYING, it cannot fire again during LEVEL_CLEAR. While the screen is LEVEL_CLEAR the paddle and ball do not update (they only run on PLAYING), input edges are still tracked but cannot act, and PAUSE does nothing. Each tick that starts on LEVEL_CLEAR decrements the timer; on the 60th such tick (the clearing tick is not counted) the engine loads the next level, runs ``effects_reset`` and ``ball_reset`` (ball stuck above the paddle, which keeps its position) and sets the screen to PLAYING. The ball launch flag is computed from the screen at the start of the tick, so no launch can happen on the transition tick, and an ACTION held through the transition is not a new edge. A timer of 0 on LEVEL_CLEAR (only possible by writing the screen id directly) does nothing.

**Preserved across levels.** Score, lives, paddle position, PRNG state, tick counter. **Reset by a new game.** Level index (back to 0), timer, board, score, lives, paddle, ball.
### Power-ups (T9)

**Memory.** ``CAPS`` (128..192) is four 16-byte slots, each four i32: ``+0 active`` (0/1), ``+4 type``, ``+8 x`` (left edge, 16.16), ``+12 y`` (top edge, 16.16). Types: ``POWERUP_WIDE`` 0, ``POWERUP_SLOW`` 1, ``POWERUP_LIFE`` 2. New STATE field ``STATE_SLOW_TIMER`` at offset 40 (ticks left, free space in STATE). The Wide Paddle timer is the existing ``PADDLE_WIDE_TIMER`` (80), and ``PADDLE_TARGET_W`` (76) now records the current target width. No existing field moved. Code is in ``src/engine/70_powerups.wat``.

**Drop rules (spec decisions).** The spec fixed only "12.5%" and "rng % 3" (section 8). Everything else below is a T9 choice:
- When a destructible brick is destroyed, ``roll = rng_next()``; a capsule drops when ``roll & 7 == 0`` (1 in 8). Only then ``type = rng_next() % 3`` (unsigned), so each type has the same chance (1 in 24 per brick). The PRNG is called from nowhere else, so outcomes depend only on the seed and the order of brick destructions.
- Merely hitting a brick (tough first hit, indestructible) never drops and never draws.
- The capsule is centered on the destroyed brick and uses the first free slot. If all 4 slots are busy the drop is lost, but the draws were still made, so the random stream does not depend on how many capsules are on screen.
- Capsule box: 12 x 6 px. Fall speed: 1.5 px/tick (a capsule from the top brick row reaches the paddle in about 100 ticks). It is below the paddle height plus capsule height (12 px), so a capsule cannot skip over the paddle.
- Collection: strict AABB overlap of the capsule box with the paddle rectangle (touching edges do not count), tested after the capsule moves. A capsule whose top passes y = 240 px disappears with no effect.
- Capsules fall, are collected and drive effect timers only on the PLAYING screen. On PAUSED, LEVEL_CLEAR, GAME_OVER, VICTORY and TITLE nothing moves and nothing is collected.
- Tick order: paddle move, ``powerups_update`` (timers, then capsules), ball update (which may drop a new capsule), level-clear check. A capsule dropped this tick starts falling next tick, and a timer that would end this tick is restarted by a catch on the same tick.

**Effects (locked behavior).**
- *Wide Paddle:* on a catch the width becomes 64 px (WIDE_PADDLE_W) keeping the paddle center (clamped into the field) and ``PADDLE_WIDE_TIMER`` = 600. Catching it again sets the timer to 600 and does not widen further. Each PLAYING tick the timer drops by one; when it reaches 0 the width returns to 40 px around the same center. The effect is visible at the end of the catch tick and the 599 ticks after it (600 ticks); the 600th tick after the catch ends it. The stuck ball and the bounce zones use the current width.
- *Slow Ball:* on a catch ``STATE_SLOW_TIMER`` = 600. ``ball_speed`` (used by launch, paddle bounce and rescale) returns the active level's canonical speed from the level table, or ``canonical x 70 / 100`` (integer division, i64) while the timer is above 0. A ball already in flight is rescaled at once: v x speed / ceil(|v|), which keeps its direction and takes its magnitude from the table, never from the old velocity. When the timer reaches 0 the same rescale restores the canonical speed. The timing convention is the same as Wide Paddle. Because every rescale starts from the table value, re-catching or restoring cannot compound (no 49% or drift); the result is within a few LSB of the table speed (direction rounding only). A stuck ball has no velocity; the next launch simply uses ``ball_speed``. Slowed speed is never above the canonical speed, so the 6 px/tick cap and the 2 px sub-step rule still hold.
- *Extra Life:* lives + 1 if lives < 5 (``LIVES_MAX``). At 5 lives the capsule gives ``LIFE_FALLBACK_SCORE`` = 50 points instead (a T9 choice; the spec only said "award score"). ``EVT_POWERUP_CAUGHT`` is emitted for every catch including the fallback.
- The effects are independent: two timers, no shared state; re-catching one never touches the other, and Extra Life changes neither.

**Cleanup.** ``effects_reset`` (life loss, game over, level transition, new game and ``init``) zeroes both timers, restores the base paddle width around the current center and clears all capsules. The ball is reset separately, so the next launch uses the canonical speed.

**Event.** ``EVT_POWERUP_CAUGHT`` (16) is now emitted.
### Final memory map and verification (T10)

The complete page, in address order. This table is the same list as the comment block at the top of ``src/engine/00_memory.wat``; ``tests/t10_hardening.test.mjs`` parses that comment, checks it against the exported ``*_OFFSET`` / ``*_SIZE`` globals, and requires the rows to tile all 65536 bytes with no gap or overlap.

| Region | Offset | Size | End | Written by | Contents |
|--------|-------:|-----:|----:|------------|----------|
| STATE | 0 | 64 | 64 | tick, init | tick 0, rng 4, screen 8, prev input 12, events 16, score 20, lives 24, bricks left 28, level 32, level timer 36, slow timer 40; 44..63 reserved (always 0) |
| PADDLE | 64 | 32 | 96 | tick, init | x 64, y 68, w 72, target w 76, wide timer 80; 84..95 reserved (always 0) |
| BALL | 96 | 32 | 128 | tick, init | x 96, y 100, vx 104, vy 108, state 112, sub-steps 116, max sub-step 120; 124..127 reserved (always 0) |
| CAPS | 128 | 64 | 192 | tick, init | 4 slots x (active, type, x, y) |
| BRICKS | 192 | 130 | 322 | tick, init | 13 x 10 cells |
| GAP_A | 322 | 2 | 324 | init clears | alignment padding, always 0 |
| LEVELS | 324 | 680 | 1004 | data segments only | 5 records x 136 bytes (read-only) |
| GAP_B | 1004 | 20 | 1024 | nothing | always 0 |
| ANGLES | 1024 | 128 | 1152 | data segment only | 16 x (sin, cos) (read-only) |
| FREE | 1152 | 64384 | 65536 | nothing | always 0 |

**What T10 verifies.**
- *Structure of the module:* it has no imports (so no clock or host call is possible), no mutable globals (every bit of state is in linear memory), one memory declared as 1 page minimum and 1 page maximum, no tables, no ``call_indirect``, no ``memory.grow``, no floating-point instructions, and exactly six data segments (five level records and the angle table). It exports only ``init``, ``tick``, ``rng_next``, ``memory`` and immutable constants. This is checked on the compiled binary (decompiled with WABT) and on the WAT sources.
- *Writes stay in their regions:* sentinel bytes (0xA5) in both gaps, the free area and every reserved field byte survive 30000 ticks of play; an invariant run checks on every tick that LEVELS, both gaps and ANGLES are byte-identical to their initial contents; ``init`` rewrites exactly bytes 0..323; the free area is zero after every soak.
- *Determinism:* 14 seeds x 5 input patterns x 5000 ticks on two independent instances, compared by hash at checkpoints and as full 64 KiB images at the end; a reused instance after ``init(seed)`` is bit-identical to a fresh one; the result does not depend on the tick counter (including its 32-bit wrap); two instances agree over 50000-tick scripted games for seeds 2 and 31; high input bits are ignored.
- *PRNG:* every draw matches an independent xorshift32 for 14 seeds x 20000 draws, the state equals the last output, published vectors (seed 1 and Marsaglia's 2463534242) match, seed 0 equals seed 0x9E3779B9, different seeds give different sequences. On every tick of every soak run the harness replays the documented drop rule from the previous state for each destroyed brick and requires the engine's PRNG state and any new capsule types to match exactly, and requires zero draws on ticks with no destroyed brick, at init, at level loads and at new games. A deliberate stray draw is shown to be detected.
- *Soak runs, invariants checked after every tick* (``tests/harness.mjs``): memory size; tick counter +1; screen transition legality and the input edge that caused it; events only defined bits and consistent with the state change; level index and timer; lives 0..5 and exactly one life lost per LIFE_LOST; score changes equal brick points plus 50-point fallbacks; every board byte valid and derived from the active level record; BRICKS_LEFT equals the board; indestructible bricks permanent; capsule slots, types and positions; paddle width, bounds and speed; both effect timers (restart only on a catch, otherwise count down by one per running tick, frozen otherwise, cleared by every reset); ball state, bounds, speed against the level's canonical or slowed value, sub-step count and displacement; stuck ball attached; all gameplay memory frozen on screens where the logic does not run; reserved bytes zero.
- *Runs:* autoplay seeds 2, 3, 5, 77 x 60000 ticks (with pauses and "chaos" phases that lose lives), random inputs including ACTION/PAUSE edges for seeds 0, 1, 9, 0xC0FFEE x 30000 ticks, real play to VICTORY (about 46k and 49k ticks) and on into a new game for seeds 4 and 31, and 25000-tick idle runs on TITLE, PAUSED, GAME_OVER and VICTORY. A typical run of the soak tests covers about 470,000 checked ticks: 2400 destroyed bricks, all three capsule types dropped (about 100 each) and caught (about 25 each), 29 level clears, 2 victories, 130 game overs, 142 new games, 15000 pauses and three 50-point fallbacks. The whole `npm test` takes about 25 s on the development machine (up to about 2 minutes under heavy load).

**Behavior documented by T10 (not a defect).** Resuming from PAUSED runs that tick's gameplay (the screen is PLAYING after the input transition), so the PAUSED to GAME_OVER, LEVEL_CLEAR and VICTORY transitions are possible in one tick, for example when the ball is already past the paddle. This follows from the rule "gameplay runs when the screen after the input transition is PLAYING", which T4 to T9 use consistently.
### Browser shell (T11)

Files in ``src/web/`` (copied to ``public/`` by ``npm run build``, together with ``engine.wasm``). No framework, no runtime dependency, no external asset.

| File | Role |
|------|------|
| ``index.html``, ``style.css`` | one 320 x 240 canvas (since T14b a second, device-resolution canvas ``#hires`` is stacked on it, plus the audio controls and CSS scanlines), the Assembly Proof panel, 4:3 layout (``aspect-ratio``, ``image-rendering: pixelated``) |
| ``main.js`` | the only DOM code: fetch and instantiate ``engine.wasm``, key/blur/visibility listeners, ``requestAnimationFrame`` loop, proof panel text |
| ``shell.js`` | DOM-free frame loop: ``Shell.frame(now)`` runs the stepper, sends ``tick(bits)`` to the engine and collects event flags (testable in Node) |
| ``input.js`` | key to bit mapping and per-tick input delivery |
| ``clock.js`` | fixed-timestep accumulator |
| ``view.js`` | read-only snapshot of engine memory (``EngineView``) and the proof panel rows |
| ``render.js`` | Canvas 2D drawing of a snapshot and the text of each screen |
| ``text.js`` (T14b) | device-resolution text layer, 5x7 pixel font (section 14.2) |
| ``music.js`` (T14b) | background music (section 14.5). ``audio.js`` (T12), ``effects.js`` and ``highscore.js`` (T14) are described in their own sections below |

**The WASM boundary.** The shell calls exactly ``init(seed)`` (once, at page load: the seed is ``?seed=N`` or a random 32-bit value from ``crypto.getRandomValues``) and ``tick(bits)`` (once per fixed 60 Hz step), and reads ``memory`` plus the exported constants (offsets, sizes, ids) through a ``DataView`` and a ``Uint8Array`` over the brick grid. It never writes memory, never calls ``rng_next`` and contains no collision, scoring, life, power-up, level or win/lose logic: the screen shown is the engine's ``STATE_SCREEN``, the "stuck ball" hint is ``BALL_STATE``, the level-clear countdown is ``STATE_LEVEL_TIMER``. A Node test scans the shell source for writes, ``rng_next``, other export uses and rule-like identifiers, and spies on the real engine to prove only ``init`` and ``tick`` are called. A new game is started by the engine itself on ACTION from TITLE; ``init`` is not called again.

**Controls.** Left: arrow left or A. Right: arrow right or D. ACTION (start, launch, continue after game over or victory): Space or Enter. PAUSE and resume: P or Esc. Keys with Ctrl, Alt or Meta are ignored, and arrows, Space, Enter and Esc call ``preventDefault`` so the page does not scroll.

**Input delivery.** The engine makes ACTION and PAUSE edges by comparing consecutive ticks, so every physical press and release must reach it on some tick. ``InputState`` therefore keeps a short FIFO (at most 8) of every distinct held-state seen since the last tick and hands out one per tick; when it is empty the current held bits are sent. A tap shorter than a frame gives ``[ACTION, 0]`` (one edge), and release-then-press inside one frame gives ``[ACTION, 0, ACTION]`` (two edges). Key auto-repeat adds nothing. On window blur or tab hide the held bits and the queue are cleared, and nothing is replayed on return, so no edge is ever invented; a late key-up changes nothing.

**Timing.** ``FixedStepper`` converts ``requestAnimationFrame`` time into whole 60 Hz ticks. A frame time is clamped to 100 ms and a frame runs at most 5 ticks; any surplus time is dropped, so a slow device or a long stall cannot cause a catch-up spiral. The first frame after start or after becoming active again runs no tick. Verified for 30, 50, 60, 75, 120, 144 and 240 Hz displays (600 ticks in 10 s, within 2) and for irregular frame times. While the page is hidden or the window is blurred the shell stops calling ``tick`` and shows "Paused by the browser" (the engine's own PAUSE is never pressed on the player's behalf). Gameplay speed is a property of the engine's tick, not of the display.

**Rendering.** 320 x 240 logical pixels; positions from memory are converted from 16.16 to pixels and rounded for drawing only. Brick looks: normal (row color), tough (orange), damaged tough (lighter with cracks, ``0x21``), indestructible (grey with rivets). Capsules (12 x 6 px) are drawn from their slots: cyan W (wide), pink S (slow), green + (life). The paddle turns cyan while ``PADDLE_WIDE_TIMER`` > 0 and the ball pink while ``STATE_SLOW_TIMER`` > 0. The HUD shows score, level, lives and "WIDE n S" / "SLOW n S" (seconds left = ceil(timer / 60)). Overlays for TITLE, PAUSED, LEVEL_CLEAR, GAME_OVER and VICTORY come from ``screenLines``. Event flags are OR-ed across the ticks of a frame (they last one tick) and cause only a ~14 frame translucent flash (life lost, game over: red; power-up: cyan; level clear, victory: gold); no sound yet (T12). **Final presentation (T14b), which supersedes the colors and some details above:** neon palette (near-black navy background; cyan, magenta, amber accents); bricks keep their positions and 19 x 7 px bodies and get a faint 1 px halo; indestructible bricks are steel grey with cyan rivets; the HUD bar is 20 px high (y = 0..19) with a cyan rule at y = 19 and shows the same strings (SCORE, HI, LEVEL, LIVES label and paddle icons); the playfield starts at y = 20; text and overlay panels are drawn on the device-resolution layer with the built-in 5x7 pixel font; the ball is a round disc (section 14.3); capsule colors and the event flash colors are unchanged. Event flashes and their colors are as described above.

**Assembly Proof panel.** Rows: engine (hand-written WAT), assembled with WABT, loaded module size (bytes of the fetched ``engine.wasm``), WASM memory (``memory.buffer.byteLength``: 65536 bytes, 1 page), engine tick (``STATE_TICK`` from memory), screen and level (from memory), "shell calls: init, tick", "shell memory access: read only", and ticks sent by the shell (its own counter, which equals the engine tick). Everything shown is read live; nothing is fabricated and nothing claims JavaScript runs gameplay.

**Build and serving.** ``npm run build`` writes ``public/engine.wasm`` and copies ``src/web/*`` to ``public/``. ``npm run dev`` builds and serves ``public/`` on http://localhost:8080/ with ``scripts/serve.mjs`` (Node only, sends ``application/wasm`` for ``.wasm`` and blocks path escapes). ``public/`` is generated and is git-ignored. Vercel hosting config (``vercel.json``) is T13; Vercel already serves ``.wasm`` as ``application/wasm``.

**Verification.** Node (``tests/t11_shell.test.mjs``, 31 tests) covers input mapping and delivery, the timestep, memory reading, the shell loop against the real engine, rendering and screen text through a recording canvas context, the boundary audit, build output and the dev server's MIME types. ``npm run verify:browser`` (``scripts/browser-check.mjs``, no dependency) launches a locally installed Edge or Chrome headless through the DevTools protocol, plays with real key events and checks 26 behaviors (T11 figure; later tasks raised it, see 14.6) including blur and visibility handling and the absence of console errors. Level 2, capsules, active effects and VICTORY are shown by a second engine instance created inside the page (set up with the same test-only memory writes the unit tests use), because reaching them in real time takes minutes; the shipped shell code is not involved in those writes.
### Synthesized audio (T12)

``src/web/audio.js`` adds sound effects with the Web Audio API. Everything is generated at runtime from oscillators, gain envelopes, a biquad filter and one generated noise buffer. There are no audio files, samples or libraries. (T12 had no music; the background music added in T14b is a separate module, ``music.js``, see 14.5.) The module has no access to the engine: it receives only event bit masks and the engine's exported ``EVT_*`` constants, and a test checks that its source contains no engine, memory, ``rng_next``, ``init``/``tick``, ``fetch`` or sampled-audio references. The WAT engine was not changed: all nine events needed already exist. (There is no event for starting a game, launching, pausing or resuming, so those are silent by design.)

**Event to sound.** Flags are read from ``STATE_EVENTS`` immediately after every ``tick()`` by ``Shell`` and passed to ``onEvents(bits, tickIndexInFrame)``.

| Event | Sound |
|-------|-------|
| PADDLE_HIT | square blip, 440 to 300 Hz, 70 ms |
| WALL_HIT | duller triangle thud, 200 to 150 Hz, 50 ms |
| BRICK_HIT | short square tick, 560 Hz, 40 ms |
| BRICK_DESTROYED | band-passed noise burst plus a falling square sweep, 800 to 400 Hz, about 100 ms |
| POWERUP_CAUGHT | rising three-note square arpeggio (C5, E5, G5) |
| LIFE_LOST | falling sawtooth sweep 420 to 60 Hz with low-passed noise, 450 ms |
| LEVEL_CLEAR | rising four-note triangle arpeggio (C5, E5, G5, C6) |
| GAME_OVER | falling four-note sawtooth phrase and a low noise rumble, about 1 s |
| VICTORY | eight-note square fanfare, under 1 s |

**Several events in one tick (policy, tested for all 512 bit combinations).** (1) VICTORY, GAME_OVER or LEVEL_CLEAR (that priority): only that jingle, all other events of the tick are dropped; (2) otherwise LIFE_LOST alone; (3) otherwise at most two of power-up, brick (BRICK_DESTROYED replaces BRICK_HIT, which always accompanies it), paddle, wall, in that order.

**Delivery and queue.** Because the engine clears the flags each tick and a frame can run up to 5 ticks, the shell calls ``onEvents`` right after each tick, never relying on the last memory snapshot. ``AudioEngine.enqueue`` stores an entry per tick in arrival order with its tick index within the frame; ``flush()`` (once per animation frame) starts the sounds at ``currentTime + 10 ms + index / 60 s``, so the 1/60 s spacing of simulated ticks is kept. The queue holds at most 32 entries; on overflow the lowest-priority entry (oldest among equals) is dropped, so jingles and life-lost survive. A flush starts at most 8 sounds (the rest are counted as dropped), and at most 24 oscillator/noise voices exist at once (the oldest is cut). Events are not stored at all while audio is locked, muted, suspended or unavailable, and suspending or muting empties the queue, so old events can never be replayed later.

**Audio graph and levels.** One shared ``AudioContext`` (created once, on the first gesture) with ``voice gain -> master gain (0.35 since T14) -> DynamicsCompressor -> destination``. Each voice has an attack of 4 ms and an exponential decay to near silence, so there are no clicks. Peak voice gains are 0.25 to 0.4 before the master and the compressor limits overlaps. Every voice's nodes are disconnected when its source ends (``onended``); a stress test with 20000 sounds ends with zero live voice nodes and a bounded peak.

**Lifecycle.** Status values: ``locked (press a key)`` (no context yet), ``on``, ``muted``, ``suspended (press a key)``, ``starting``, ``unavailable``. The context is created or resumed only inside a key press or pointer handler (``unlock()``), so autoplay policies are respected; if ``resume()`` is rejected the game continues and audio waits for another gesture. Mute (the visible button, or the M key) cuts all sound-effect voices and ignores events, but never suspends the context or touches the game or its timing; it survives suspend and resume. When the shell becomes inactive (tab hidden or window blurred) the audio layer silences everything, empties the queue, suspends the context and requires a new key press or click before resuming. Without Web Audio (or if constructing the context throws) the button reads "SOUND: UNAVAILABLE" and the game is unaffected. The proof panel shows a "Sound" row with the status. **T14b additions:** the music plays through a second path, ``note gain -> musicBus gain -> DynamicsCompressor``, so it has its own level and is unaffected by the effects mute; the M key and the SOUND button control only sound effects, while the N key, the MUSIC button and the volume slider control only the music; ``suspend()`` (page hidden or window blurred) also stops the music scheduler and the next key press or click resumes it; the proof panel also shows a "Music" row.

**What is verified, and what is not.** Node tests use a mock AudioContext and check the nodes, parameters, ordering, queue limits, lifecycle and cleanup, and that the engine's final memory is byte-identical with sound, muted, unsupported or absent. The browser run (``npm run verify:browser``) hooks the real ``BaseAudioContext`` methods in Edge and Chrome and checks that the page creates the AudioContext only after the first key press, creates oscillator and noise nodes for engine events, creates none while muted, and suspends on hidden and resumes only after a key press. This shows the Web Audio graph is built and driven correctly; it does not prove how the sounds sound, since the browser run is started with ``--mute-audio`` (headless by default; ``HEADED=1`` shows a normal window).
### Vercel deployment (T13)

**Configuration (``vercel.json``, the whole file).** A static site with no framework: ``buildCommand`` ``npm run build``, ``outputDirectory`` ``public``, ``framework`` ``null``. No rewrites, redirects, routes, functions, ``installCommand`` or environment variables: ``/`` and ``/?seed=N`` are served by the static ``index.html``, and an unknown path is a real 404 (a SPA rewrite would hide a missing asset). Vercel installs the dev dependency (WABT) with its default ``npm install``, so the build runs there exactly as it does locally and ``public/`` (git-ignored, generated) is created on Vercel. Two header rules: every path gets ``Cache-Control: public, max-age=0, must-revalidate``, and ``/engine.wasm`` gets ``Content-Type: application/wasm`` (Vercel derives the same type from the extension; it is stated explicitly because streaming instantiation requires it).

**Caching decision.** No file name contains a content hash, so nothing may be cached for a long time or marked ``immutable``: every file revalidates (a cheap 304 when unchanged), which means a new deployment is visible on the next load, including a new ``engine.wasm``. Fingerprinted file names with ``immutable`` caching would need a build step that rewrites the ES module imports; it is not needed for a 50 KB site and was left out. Tests fail if ``immutable`` or a positive ``max-age`` appears.

**Local production preview.** ``npm run preview`` builds and serves ``public/`` with the headers from ``vercel.json`` (``scripts/serve.mjs --prod``; the server understands only the two source forms used here), so the production headers can be exercised without Vercel. ``npm run dev`` keeps ``no-store``. ``PIXEL_OUT=<dir> node scripts/build.mjs`` builds into another folder (used by the tests for a clean build; Vercel uses the default ``public``).

**Published files** (``public/``, 10 files, about 40 KB): ``index.html``, ``style.css``, ``main.js``, ``shell.js``, ``input.js``, ``clock.js``, ``view.js``, ``render.js``, ``audio.js``, ``engine.wasm``. No source maps, WAT, tests, specs or configuration are in the output. The files contain only relative URLs, no absolute URLs and no development hosts.

**Deploying (not done by this task).** The Vercel CLI was not installed and no session existed, and the task forbids installing tools or logging in on the user's behalf, so nothing was deployed. To deploy from this folder without Git: ``npm install -g vercel``, ``vercel login``, then ``vercel`` in the project root (accept the detected settings: they come from ``vercel.json``; answer "no" to linking a Git repository) and ``vercel --prod`` for the production alias. The CLI uploads the project folder minus ``.gitignore`` entries and builds on Vercel. Afterwards ``TARGET_URL=https://<project>.vercel.app npm run verify:browser`` runs the same 44 browser checks against the live site in Edge and Chrome. Production URL: none yet.

**Verification done.** ``tests/t13_deploy.test.mjs`` (11 tests): configuration content, a clean build into a temporary folder (exact file list, no maps or development files, no absolute or local URLs, valid current WASM identical to ``public/`` and reproducible across builds, relative references that resolve), and that folder served with the ``vercel.json`` headers (content types, ``application/wasm`` with streaming instantiation, revalidating cache headers, ``?seed=N`` and ``/index.html`` URLs, real 404s for unknown paths and for files that must not exist). ``npm run verify:browser`` now also reads the browser's own network responses (status and MIME of every file, cache headers, no failed requests), the ``?seed=2`` parameter, and a page refresh. Local runs use the ``vercel.json`` headers; they are not a test of Vercel's servers.
### Playtesting and polish (T14)

**Measuring tools (not shipped, not part of ``npm test``).** ``scripts/playtest.mjs`` plays each level against the real engine with three scripted players (a sloppy follower with 8 ticks of lag, a follower with 3 ticks of lag, and a "good" player that predicts where the ball will land) over several seeds and prints clear rate, time, balls lost and power-ups caught. ``scripts/corner-check.mjs`` fires thousands of random approaches at a brick and compares the engine's reflected axis with an exact swept-box oracle. ``scripts/audio-levels.mjs`` renders every sound offline and prints its peak and RMS level. All three only read the engine (``playtest`` uses the same test-only memory writes as the unit tests to start on a given level).

**Engine change 1: brick impact axis (a real defect, fixed).** The T7 rule chose the axis with the smaller penetration. ``corner-check`` showed it reflected the wrong axis in 3.6% of all brick hits and 6.5% of hits within 4 px of a corner. Worse, in some cases it reflected neither (the ball was already moving away on the chosen axis), so the ball was pushed sideways out of the brick with its velocity unchanged. New rule in ``brick_collide``: an axis only counts if the ball moves into the brick on it; if both count, the axis whose overlap began most recently (penetration / |velocity|, compared by cross-multiplying in i64, no division, no floats) is the face that was hit; equal times are an exact corner and flip both axes; if neither counts (the ball started inside), the smaller penetration decides as before. Result: 99.97% of 5859 hits match the oracle (the remaining 2 are 1-LSB rounding ties), and every brick hit now reflects at least one axis. Still at most one brick per sub-step, still deterministic, no new state.

**Engine change 2: level layouts (balance).** Measured before the change (good player, 10 seeds): every level was cleared except level 5 (4 of 10 within 11 minutes; the indestructible bar in row 6 left bricks reachable only through single-cell gaps, and the ball looped for minutes). The difficulty curve was also not monotone in hits needed: 65, 58, 50, 84, 114. Changes, all keeping the five distinct shapes, the 13 x 10 grid and full reachability:
- Level 1: the tough row was removed (39 normal bricks): a gentler first level, and tough bricks are introduced on level 2.
- Level 2: the pyramid tip is normal bricks (49 normal): the pyramid shape stays, the level stays a step up through speed and brick count.
- Level 3: two normal rows became tough (12 normal, 27 tough): hits 50 to 66, so level 3 is now harder than level 2.
- Level 4: unchanged.
- Level 5: the top row is normal, the second indestructible comb (row 3) has 3 blocks instead of 6 and the bottom bar (row 6) has 3 blocks instead of 7 (31 normal, 38 tough, 10 indestructible).

| Level | Hits needed (before -> after) | Good player clears (10 seeds) | Mean time (s) |
|------:|------------------------------:|------------------------------:|--------------:|
| 1 | 65 -> 39 | 10/10 | 117 |
| 2 | 58 -> 49 | 10/10 | 132 |
| 3 | 50 -> 66 | 10/10 | 109 to 117 |
| 4 | 84 -> 84 | 10/10 | 148 to 217 |
| 5 | 114 -> 107 | 4/10 -> 10/10 | 189 |

The 3-tick-lag follower clears level 1 in 7 of 10 runs and level 5 in none, and the sloppy one clears nothing, so the curve still separates skill. A test (``t14_polish``) requires hits to rise level by level and the good player to clear every level (3 seeds) with at most one lost ball on average. Speeds, the angle table and paddle speed are unchanged (a faster 5 px paddle was tried and measured: it did not fix level 5, so it was reverted).

**Kept as is, with the evidence.** Power-ups: the locked rules (600 ticks, 70%, cap 5, no multi-ball) were not touched. The good player catches about one power-up per level at the 1-in-8 drop rate; a capsule falls from the brick rows to the paddle in about 100 ticks (1.7 s), which a player can react to, so drop rate, fall speed (1.5 px/tick) and the 64 px wide paddle stay. The 50-point fallback at 5 lives equals five normal bricks and is shown with a "+50" label, so it stays. Physics limits (6 px/tick vector cap, 2 px per-axis sub-step) are unchanged and still tested.

**Audio.** ``audio-levels`` showed the frequent sounds (paddle, wall, brick hit) were as loud or louder than the important ones (life lost was 5 dB quieter than the paddle blip; game over 7 dB). Gains were rebalanced: paddle 0.35 to 0.22, brick hit 0.25 to 0.18, brick break 0.27/0.2, wall 0.3, power-up 0.3, life lost, level clear, game over and victory 0.4, master 0.3 to 0.35. Now the frequent sounds sit at about -32 dB RMS and the rare ones at -27 to -31 dB, the loudest peak is -14.7 dBFS (headroom for overlaps, plus the compressor), and the RMS spread is 6 dB. The wall thud is a little longer and lower. Pitches and timings were otherwise kept. This was measured offline, not listened to.

**Visual feedback (``src/web/effects.js``).** All derived from changes between two engine snapshots and driven by the number of engine ticks the frame ran (so they freeze when the game is paused and look the same at any refresh rate). Brick destroyed: 9 debris pixels in the brick's color; tough brick cracked: 3 sparks. Power-up caught: a floating label "WIDE PADDLE", "SLOW BALL", "EXTRA LIFE" or "+50", chosen from what changed in memory. Life lost: a short screen shake (at most 3 px) and a red burst. A "LEVEL n" banner at the start of each level; sparkles on LEVEL_CLEAR; confetti on VICTORY. At most 160 particles and 4 labels; a fixed generator (no ``Math.random``), so effects are reproducible. The existing event flash stays. T14b: debris uses the neon row palette, and the floating labels and the LEVEL banner are drawn through the device-resolution text layer (the banner is a dark band with magenta rules and amber text); particles stay on the 320 x 240 canvas. Behaviors and limits are unchanged.

**High score (``src/web/highscore.js``).** The best score the engine has reported is kept under the localStorage key ``pixelRevival.highScore``. It is read once at load; only a plain integer string of up to 10 digits within the 32-bit score range is accepted, anything else counts as 0. It is written immediately whenever the engine's score passes it (so a record survives closing the tab mid-game), and only then. If localStorage is missing, throws on access (privacy modes) or on write (quota), the high score still works for the page session and the page says so: the title shows "(THIS SESSION)", the proof panel "(not saved)". It is shown in the HUD ("HI nnnnnn", gold while a new record is being set), on the title screen, and on the game-over and victory screens ("NEW HIGH SCORE!" or "HIGH SCORE n"). It never touches the engine.

**Tests.** ``tests/t14_polish.test.mjs`` (22 tests): the measured corner cases and a 1500-approach accuracy check (at least 99.5%, 99% near corners), the level hit curve and the good-player clear test, all high-score cases (junk values, throwing storage on read, write and access, persistence, record flag, weird snapshot values, no engine access, presentation), every effect (debris position, no false debris on a new board, labels, shake, banner, confetti, bounds over 20000 ticks, determinism), and the audio level ordering. Existing tests were updated only where they spelled out the level data that changed (layout art and counts in t7, t8, t10's harness, t11, t13, and the browser check), plus the file list of the build; one assertion was added to t8 (hits rise level by level).
## 5. Engine API (exports)

| Export | Purpose |
|--------|---------|
| `init(seed)` | Reset everything, go to Title |
| `tick(input)` | Advance one 1/60 s step. `input` bits: LEFT=1, RIGHT=2, ACTION=4 (start/launch), PAUSE=8 |
| `memory` | Linear memory for reading state |
| layout globals | Offsets for JS/test readers |

Everything else (`get_score` etc.) is optional; JS can read memory through offsets. `tick` clears `events` at the start, so `events` always describes the last tick only.

## 6. State machine (inside the engine)

```
TITLE --ACTION--> PLAYING --all bricks--> LEVEL_CLEAR(60 ticks) --> PLAYING (next level)
PLAYING --PAUSE--> PAUSED --PAUSE--> PLAYING
PLAYING --lives=0--> GAME_OVER --ACTION--> TITLE
LEVEL_CLEAR on level 5 --> VICTORY --ACTION--> TITLE
```

PAUSE and ACTION are edge-triggered inside the engine (it remembers the previous input bits) so held keys do not repeat.

## 7. Physics and collision

**Speed limits.** Maximum ball speed is 6 px/tick (vector magnitude). Canonical level speeds are 3.0, 3.5, 4.0, 4.5, 5.0 px/tick for levels 1 to 5. Slow Ball only lowers speed (70% of canonical). Nothing raises speed above the canonical value.

**Sub-steps.** Per tick, N = ceil(|v| / 2 px) from the vector magnitude (integer square root, rounded up; the original T5 rule used the larger axis and T6 changed it, see above), so the per-axis displacement of every sub-step is at most 2 px (N is at most 3 at 6 px/tick). This is below the paddle height (6 px) and brick height (8 px), and the ball box is 4 px wide, so a sub-step can overlap at most 2 bricks per axis and at most 4 bricks in total.

**Slow Ball restoration.** The level table stores canonical speed. On catch, the engine sets `slow_timer = 600` and rescales the velocity vector to 70% of canonical speed, keeping direction. On expiry, life loss, or level change, it rescales to canonical speed. Speed is always computed from the table, never by multiplying a previously slowed value, so repeated catches cannot drift.

Per sub-step:
1. Move ball by (vx/N, vy/N).
2. Walls: clamp and flip vx or vy (the top wall is at `FIELD_TOP` = 20 px since T14b, not y = 0).
3. Paddle: if moving down and AABB overlaps, set y on top of the paddle and compute the new vector from the hit offset (`offset = (ball.x - paddle.cx) / (paddle.w/2)`, mapped to an angle table index). This gives player control and prevents horizontal-only trajectories.
4. Bricks: compute grid cells under the ball's bounding box (at most 4). Among overlapped bricks, choose the one with the greatest overlap area; ties go to the first in row-major order. Choose the impact axis (the original smaller-penetration rule was replaced in T14, see "Engine change 1"): an axis counts only if the ball moves into the brick on it; if both count, the axis entered most recently (penetration / |velocity|) is the face hit; an exact tie flips both axes. Push the ball out along that axis. Decrement hits, award score, maybe spawn a capsule. At most one brick is damaged per sub-step, so overlapping two bricks never double-counts; the other brick is hit on a later sub-step if the ball still touches it.
5. Bottom: when the ball's top edge (y - 2 px) reaches 240 px the ball is EXITED and costs a life (see "Bottom" above).

Ball is treated as a square of side 2*radius for collision (cheap, classic feel, fully integer). T14b changed only the picture: the ball is drawn as a round disc of 4 px diameter inside that box.

## 8. Power-ups

Capsule spawn: on brick destruction, `rng() & 7 == 0` (12.5%) picks one of three types by `rng() % 3`. Capsules fall at a fixed speed, are caught by AABB overlap with the paddle. Effects live in `PADDLE`/`STATE` timers decremented per tick. Leveling or losing a life clears active effects and capsules. Types: Wide Paddle, Slow Ball, Extra Life (cap 5 lives). Timers are 600 ticks each; see section 7 for Slow Ball restoration.

## 9. JavaScript shell

- `main.js`: load wasm with `WebAssembly.instantiateStreaming`, key listeners build an input bitmask, `requestAnimationFrame` loop with accumulator capped at 5 ticks to avoid spiral of death. Calls `init(seed)` with `crypto.getRandomValues` (the seed is the only nondeterminism, and it is passed in).
- `render.js`: draws a snapshot read through `view.js` (a `DataView` plus a `Uint8Array` over the brick grid, refreshed if the memory buffer changes) as rects; since T14b text and the ball go to a device-resolution canvas through `text.js`. Screens (Title, Pause, etc.) are drawn from `screen` state value: text and overlays only.
- `audio.js`: on each tick's `events` bits, play a short oscillator beep. Unlocks AudioContext on first key press. (Final: sound effects use a queue, voice limits and a compressor, see T12; `music.js` adds the background music, see 14.5.)
- HUD (score, lives, level) is drawn on the canvas from memory. No DOM game state. (Final: the HUD bar covers y = 0..19; its text is drawn on the device-resolution layer.)

**Boundary rule, enforceable by review:** JS files contain no arithmetic on game positions other than scaling for drawing, and no `if` on game outcomes beyond reading `screen` to choose what to draw.

## 10. Testing

`tests/helpers.mjs` loads `public/engine.wasm`, exposes `step(input, n)` and typed readers. Tests (`node --test`):

- Determinism: two instances, same seed and input script, identical memory hash after 5000 ticks.
- Paddle: bounds clamp, speed.
- Ball: wall reflection, paddle bounce angle by offset, no escape over 10000 ticks with an auto-paddle script, life loss and reset.
- Bricks: hit from each side reflects the right axis; diagonal approach at several angles; exact corner hits; ball overlapping two bricks at once damages only one per sub-step and still resolves deterministically; tough brick takes 2 hits, indestructible never clears; no tunneling at 6 px/tick (sweep tests); per-axis sub-step displacement never exceeds 2 px.
- Slow Ball: speed is 70% of canonical while active, returns exactly to canonical on expiry, life loss and level change; repeated catches do not drift.
- PRNG: seed 0 yields a nonzero state and a non-constant sequence.
- Score/lives: scoring per type, game over at 0 lives.
- Levels: each of the 5 layouts loads, brick counts match, clear advances, level 5 clear gives Victory.
- Power-ups: spawn determinism for a fixed seed, catch applies effect, expiry restores state.
- State machine: transitions and edge-triggered pause.
- Memory: `byteLength` constant after long run; all writes remain in the declared regions (checked by comparing untouched regions' hashes).

Tests that need a specific board state set memory directly through helper writes (test-only, not used by the game).

## 11. Deployment

`vercel.json`: `{ "buildCommand": "npm run build", "outputDirectory": "public" }`. Headers for `.wasm` content type. `package.json` scripts: `build`, `test` (runs `npm run build` first, then `node --test`, so tests never run against a stale binary),  `dev` (build, then `scripts/serve.mjs`, a small Node static server, see T11). Only dev dependency: `wabt`.

## 12. Risks

| Risk | Mitigation |
|------|-----------|
| Hand-written WAT is hard to debug | Small functions, tests per task, `wasm2wat`/names section kept in dev builds |
| Collision edge cases | Substepping plus dedicated sweep tests before adding power-ups |
| Concatenated parts hide module structure | Parts are plain module fields; build prints the combined line count |
| JS gets gameplay logic by creep | Boundary rule in review checklist, grep check in tasks |

## 13. Decision log

- Fixed-point integers over `f32`: guarantees cross-machine determinism and shows off integer assembly.
- Square ball collider: simpler and exact in integers; circle precision is not visible at 320x240. Still true after T14b: collision is the 4 x 4 square; only the picture became a disc of 4 px diameter.
- Engine owns the screen state machine, so JS has no game decisions.
- `wabt` npm over native binary: reproducible on Vercel with no install step.

## 14. T14 refinement: Neon Arcade Revival
Presentation and audio work after manual playtesting. One engine change (the ceiling); everything else is shell-only.

### 14.1 Ceiling defect (engine, WAT)
- **Symptom:** the ball sometimes left the visible playfield through the top, vanished and reappeared.
- **Root cause:** the engine's ceiling was y = 0, but the top 20 logical pixels of the canvas are the HUD bar, which is drawn after (over) the ball. A ball whose center was between y = 2 and y = 22 was hidden under the HUD. The collision, clamping, sub-step order and fixed-point comparisons were correct for the y = 0 ceiling (verified by a 700-case sweep); the engine and the picture disagreed about where the playfield starts.
- **Fix:** new exported constant `FIELD_TOP` = 20 (px, integer). In `ball_update` the ceiling for the ball center is `FIELD_TOP + BALL_HALF` (22 px); the clamp and the downward reflection are unchanged in form. Ball size (4x4 box), speeds, sub-steps (max 2 px per axis), brick collision and level layouts are unchanged. The 4 px corridor between the ceiling (y = 20) and the top brick row (y = 24) fits the ball exactly and registers no brick hit. `render.js` exports `HUD_H` = 20 and a test requires `HUD_H === FIELD_TOP`. Rendering is not clamped: the ball is also clipped to the playfield, but only as a second line of defense.
- **Tests (t15_ceiling):** reproduces the failure (against the old engine the top edge reached y = 0), straight-up shots at 5 speeds x 5 columns, exact contact values, one WALL_HIT per contact, 40 repeated ceiling bounces for 3 seeds with a perfect paddle, corners and near-corners, a sweep of more than 700 cases at speeds up to 6 px/tick, a corrupted ball above the ceiling, the corridor, bricks next to the ceiling, determinism. t5 expectations moved from y = 2 to y = 22.

### 14.2 Text at device resolution (`text.js`)
- Logical coordinates stay 320x240; the pixelated `#game` canvas keeps its 320x240 backing store. A second canvas `#hires` is stacked on it, with backing store = CSS width x `devicePixelRatio` (kept up to date by `ResizeObserver`, window `resize` and a `matchMedia(resolution)` listener).
- All text and the ball are drawn on `#hires`. Text uses a built-in 5x7 pixel font drawn as filled squares (no font files). The square is a whole number of device pixels (`cellSize`), so edges are sharp at 1x to 4x and fractional ratios. Each string is one path (one fill), so a glow is computed once. `maxWidth` shrinks the square so HUD items cannot overlap at any ratio.
- `draw(ctx, st, layout, fx, meta, hi)`: with `hi` text, the ball, the paddle halo and overlay panels go to the hi-res layer; without it everything goes to `ctx` (`LegacyText` uses `fillText`), which keeps the pure-function tests simple.
- Physics resolution is untouched.

### 14.3 Round ball
Radial-gradient disc: glow, shadow (down-right), lit body (radius = `BALL_HALF`, so it fits the 4x4 collision box exactly), small specular highlight. Center is read unrounded from `BALL_X/BALL_Y` in WASM memory. Slow Ball tints it magenta. Clipped to the playfield.

### 14.4 Neon Arcade look
Background `#04051a`; accents cyan `#2fe6ff`, magenta `#ff3fd0`, amber `#ffb830`. HUD bar (score, high score, level, lives) with a neon rule at y = 19. Bricks keep position and size with a neon palette and a faint 1 px halo (plain rect, no blur). Overlay panels (title, pause, level clear, game over, victory) have a cyan/magenta double frame and amber corners. CSS: neon frame glow, static scanlines and vignette (`.screen::after`). No animation, no blur filters, `shadowBlur` only on a few text strings on the hi-res layer.

### 14.5 Music (`music.js`)
- Original 16-bar loop "Neon Run", A minor, 132 BPM, about 29 s. Square lead, triangle bass and arpeggio (second half), sine kick, noise snare and hats. All data is in code.
- A look-ahead scheduler (timer every 80 ms, 0.35 s ahead) uses `AudioContext.currentTime`; notes are created just in time and released on `ended`; at most 24 live music voices. A stalled clock skips instead of bursting. It does not use the 60 Hz tick, the engine, its memory or the PRNG.
- Own gain `musicBus` into the shared compressor; SFX use `master`. Bus gain = volume x 0.3 (default volume 0.5). Estimated by `scripts/music-levels.mjs`: music peak -27.9 dBFS and RMS -40.6 dBFS against effect peaks of -24 to -14 dBFS.
- Lifecycle: no context until `AudioEngine.unlock()` (key or click). `audio.suspend()` (page hidden or window blur) stops the scheduler and music voices; `unlock()` resumes it. Setting changes while suspended do not restart it. `AudioEngine.onChange` notifies the player.
- Controls: `M` / button = sound effects (existing), `N` / button = music on/off, slider = music volume (0 stops the scheduler). Music mute does not touch effects and effects mute does not touch music. The slider keeps arrow keys while focused; Escape or Enter returns focus to the game.

### 14.6 Verification
`npm test` (453 tests), `npm run verify:browser` (60 checks, headless and with `HEADED=1` in a normal Edge window). New test files: t15_ceiling, t15_render, t15_music (with `canvas_mock.mjs`, `audio_mock.mjs`). Not verifiable by machine: how the music and effects sound, and visual taste. See tasks.md for the manual-listening status.

### 14.7 Consistency pass on this document
After T14b the older sections were checked against the final code and tests. Original text is kept for history; where it was superseded a note says so. Corrected: repository layout (WAT part names, web files, scripts, tests, `.kiro`), `FIELD_TOP` and the ceiling (sections 3, 4, 7), the drawn ball versus the 4 x 4 collision box, sub-step count, impact axis and bottom exit in the section 7 summary, the shell file table, rendering, audio (music, mute scope, graph, lifecycle), effects, the `npm run dev` server and the decision log. Not changed: the ball's 4 x 4 collision box, speeds, level layouts and power-up rules.
