;; Static memory: one 64 KiB page, never grown. No allocator.
;;
;; Region map: the complete 65536-byte page, in address order. Every byte belongs to exactly one line below
;; (offset, size). tests/t10_hardening.test.mjs parses these lines and checks them against the exported
;; *_OFFSET / *_SIZE globals, that they tile the page without gaps or overlap, and that the engine never writes
;; to gap, LEVELS, ANGLES or free bytes. Format of each line: ";;   NAME  offset  size".
;;
;;   STATE    0     64      scalar game state, i32 fields (field offsets are listed below); 44..63 reserved, stays 0
;;   PADDLE   64    32      paddle fields; 84..95 reserved, stays 0
;;   BALL     96    32      ball fields; 124..127 reserved, stays 0
;;   CAPS     128   64      4 capsules x 16 bytes
;;   BRICKS   192   130     13 cols x 10 rows, 1 byte per cell
;;   GAP_A    322   2       alignment padding, always 0
;;   LEVELS   324   680     5 records x 136 bytes (130 layout + 2 pad + i32 speed), read-only data segments
;;   GAP_B    1004  20      unused, always 0
;;   ANGLES   1024  128     16 paddle zones x (sin, cos) i32, read-only data segment
;;   FREE     1152  64384   unused, always 0
;;
;; init() clears 0..323 (STATE..BRICKS and GAP_A) and rebuilds them. LEVELS and ANGLES are written once by the
;; module's data segments and never again. The module has no imports, no mutable globals, no memory.grow and
;; no floating-point instructions: all mutable state lives in the regions above.
(memory (export "memory") 1 1)

(global $MEM_SIZE (export "MEM_SIZE") i32 (i32.const 65536))

(global $STATE_OFFSET  (export "STATE_OFFSET")  i32 (i32.const 0))
(global $STATE_SIZE    (export "STATE_SIZE")    i32 (i32.const 64))
(global $PADDLE_OFFSET (export "PADDLE_OFFSET") i32 (i32.const 64))
(global $PADDLE_SIZE   (export "PADDLE_SIZE")   i32 (i32.const 32))
(global $BALL_OFFSET   (export "BALL_OFFSET")   i32 (i32.const 96))
(global $BALL_SIZE     (export "BALL_SIZE")     i32 (i32.const 32))
(global $CAPS_OFFSET   (export "CAPS_OFFSET")   i32 (i32.const 128))
(global $CAPS_SIZE     (export "CAPS_SIZE")     i32 (i32.const 64))
(global $BRICKS_OFFSET (export "BRICKS_OFFSET") i32 (i32.const 192))
(global $BRICKS_SIZE   (export "BRICKS_SIZE")   i32 (i32.const 130))
(global $LEVELS_OFFSET (export "LEVELS_OFFSET") i32 (i32.const 324))
(global $LEVELS_SIZE   (export "LEVELS_SIZE")   i32 (i32.const 680))

;; First byte that init() does not clear (start of LEVELS).
(global $CLEAR_END i32 (i32.const 324))

;; STATE fields (absolute offsets, all u32/i32, little-endian).
(global $STATE_TICK (export "STATE_TICK") i32 (i32.const 0))   ;; tick counter
(global $STATE_RNG  (export "STATE_RNG")  i32 (i32.const 4))   ;; xorshift32 state, never 0
(global $STATE_SCREEN     (export "STATE_SCREEN")     i32 (i32.const 8))   ;; screen id, see SCREEN_* below
(global $STATE_PREV_INPUT (export "STATE_PREV_INPUT") i32 (i32.const 12))  ;; input bits of the previous tick

;; Screen ids. TITLE = 0 so that a zeroed STATE is the title screen.
(global $SCREEN_TITLE       (export "SCREEN_TITLE")       i32 (i32.const 0))
(global $SCREEN_PLAYING     (export "SCREEN_PLAYING")     i32 (i32.const 1))
(global $SCREEN_PAUSED      (export "SCREEN_PAUSED")      i32 (i32.const 2))
(global $SCREEN_LEVEL_CLEAR (export "SCREEN_LEVEL_CLEAR") i32 (i32.const 3))  ;; reserved; behavior arrives in T8
(global $SCREEN_GAME_OVER   (export "SCREEN_GAME_OVER")   i32 (i32.const 4))
(global $SCREEN_VICTORY     (export "SCREEN_VICTORY")     i32 (i32.const 5))

;; Input bits.
(global $IN_LEFT   (export "IN_LEFT")   i32 (i32.const 1))
(global $IN_RIGHT  (export "IN_RIGHT")  i32 (i32.const 2))
(global $IN_ACTION (export "IN_ACTION") i32 (i32.const 4))
(global $IN_PAUSE  (export "IN_PAUSE")  i32 (i32.const 8))

;; Playfield (logical pixels) and fixed-point format.
;; All positions, velocities and sizes in the engine are 16.16 fixed point: value = pixels * 65536.
(global $FIELD_W (export "FIELD_W") i32 (i32.const 320))   ;; pixels, integer
(global $FIELD_H (export "FIELD_H") i32 (i32.const 240))   ;; pixels, integer
;; Top of the playfield (ball ceiling), pixels, integer. The HUD bar occupies y = 0..FIELD_TOP and is drawn over the canvas, so the ball
;; must never go above this line or it would be hidden under the HUD (T14 refinement). Ball center y is clamped to FIELD_TOP + BALL_HALF.
(global $FIELD_TOP (export "FIELD_TOP") i32 (i32.const 20))
(global $FP_SHIFT (export "FP_SHIFT") i32 (i32.const 16))

;; PADDLE fields (absolute offsets inside the PADDLE region, i32, 16.16 unless noted).
;; x is the LEFT edge, y is the TOP edge.
(global $PADDLE_X        (export "PADDLE_X")        i32 (i32.const 64))
(global $PADDLE_Y        (export "PADDLE_Y")        i32 (i32.const 68))
(global $PADDLE_W        (export "PADDLE_W")        i32 (i32.const 72))   ;; current width
(global $PADDLE_TARGET_W (export "PADDLE_TARGET_W") i32 (i32.const 76))   ;; reserved for Wide Paddle (T9)
(global $PADDLE_WIDE_TIMER (export "PADDLE_WIDE_TIMER") i32 (i32.const 80)) ;; ticks, plain integer; reserved (T9)

;; Paddle constants (16.16).
(global $PADDLE_BASE_W (export "PADDLE_BASE_W") i32 (i32.const 2621440))  ;; 40 px
(global $PADDLE_H      (export "PADDLE_H")      i32 (i32.const 393216))   ;; 6 px
(global $PADDLE_START_Y (export "PADDLE_START_Y") i32 (i32.const 14680064)) ;; 224 px (top edge)
(global $PADDLE_SPEED  (export "PADDLE_SPEED")  i32 (i32.const 262144))   ;; 4 px per tick

;; BALL fields (absolute offsets inside the BALL region, 96..128). 16.16 unless noted.
;; x, y are the CENTER of the ball. The ball collides as a square of side 2*BALL_HALF.
(global $BALL_X     (export "BALL_X")     i32 (i32.const 96))
(global $BALL_Y     (export "BALL_Y")     i32 (i32.const 100))
(global $BALL_VX    (export "BALL_VX")    i32 (i32.const 104))   ;; px per tick
(global $BALL_VY    (export "BALL_VY")    i32 (i32.const 108))   ;; px per tick
(global $BALL_STATE (export "BALL_STATE") i32 (i32.const 112))   ;; plain integer, BALL_* ids below
;; Diagnostics (plain integers), written by the engine, read by tests and debug overlays:
(global $BALL_SUBSTEPS     (export "BALL_SUBSTEPS")     i32 (i32.const 116))  ;; sub-steps used by the last move
(global $BALL_MAX_SUBSTEP  (export "BALL_MAX_SUBSTEP")  i32 (i32.const 120))  ;; largest per-axis sub-step displacement seen since init (16.16)

;; Ball states.
(global $BALL_STUCK  (export "BALL_STUCK")  i32 (i32.const 0))   ;; attached to the paddle (0 so zeroed memory = stuck)
(global $BALL_FLYING (export "BALL_FLYING") i32 (i32.const 1))
(global $BALL_EXITED (export "BALL_EXITED") i32 (i32.const 2))   ;; left through the bottom; frozen until T6 handles it

;; Ball constants (16.16).
(global $BALL_HALF      (export "BALL_HALF")      i32 (i32.const 131072))   ;; 2 px (ball is 4x4 px)
(global $BALL_SPEED_L1  (export "BALL_SPEED_L1")  i32 (i32.const 196608))   ;; 3 px/tick, canonical level 1 speed
(global $BALL_MAX_SPEED (export "BALL_MAX_SPEED") i32 (i32.const 393216))   ;; 6 px/tick hard limit
(global $BALL_MAX_STEP  (export "BALL_MAX_STEP")  i32 (i32.const 131072))   ;; 2 px max per-axis displacement per sub-step
;; Launch velocity: 30 degrees from vertical, up and to the right, magnitude 3 px/tick (within 1 LSB).
(global $BALL_LAUNCH_VX (export "BALL_LAUNCH_VX") i32 (i32.const 98304))    ;; +1.5 px
(global $BALL_LAUNCH_VY (export "BALL_LAUNCH_VY") i32 (i32.const -170268))   ;; -2.598 px

;; ANGLES region (read-only data, 1024..1152): 16 paddle zones x (sin, cos) as i32 16.16.
;; Zone i covers paddle width i/16..(i+1)/16 and sends the ball (i - 7.5) * 8 degrees from vertical:
;; -60, -52 ... -4, +4 ... +52, +60. Negative sin = leftward. cos is always positive, so a bounce is never horizontal.
(global $ANGLES_OFFSET (export "ANGLES_OFFSET") i32 (i32.const 1024))
(global $ANGLES_SIZE   (export "ANGLES_SIZE")   i32 (i32.const 128))
(global $ANGLE_ZONES   (export "ANGLE_ZONES")   i32 (i32.const 16))
(data (i32.const 1024) "\4c\22\ff\ff\00\80\00\00\45\36\ff\ff\9c\9d\00\00\2b\4e\ff\ff\27\b8\00\00\87\69\ff\ff\1c\cf\00\00\d1\87\ff\ff\09\e2\00\00\71\a8\ff\ff\90\f0\00\00\c6\ca\ff\ff\68\fa\00\00\24\ee\ff\ff\60\ff\00\00\dc\11\00\00\60\ff\00\00\3a\35\00\00\68\fa\00\00\8f\57\00\00\90\f0\00\00\2f\78\00\00\09\e2\00\00\79\96\00\00\1c\cf\00\00\d5\b1\00\00\27\b8\00\00\bb\c9\00\00\9c\9d\00\00\b4\dd\00\00\00\80\00\00")

;; More STATE fields (u32 unless noted).
(global $STATE_EVENTS (export "STATE_EVENTS") i32 (i32.const 16))   ;; EVT_* bitmask of the current tick only
(global $STATE_SCORE  (export "STATE_SCORE")  i32 (i32.const 20))
(global $STATE_LIVES  (export "STATE_LIVES")  i32 (i32.const 24))
(global $LIVES_START  (export "LIVES_START")  i32 (i32.const 3))
(global $LIVES_MAX    (export "LIVES_MAX")    i32 (i32.const 5))   ;; cap used by Extra Life (T9)

;; Event flags (R9). Cleared at the start of every tick. Ids are fixed now; each is emitted by the task that adds its feature.
(global $EVT_PADDLE_HIT      (export "EVT_PADDLE_HIT")      i32 (i32.const 1))     ;; T6
(global $EVT_WALL_HIT        (export "EVT_WALL_HIT")        i32 (i32.const 2))     ;; reserved
(global $EVT_BRICK_HIT       (export "EVT_BRICK_HIT")       i32 (i32.const 4))     ;; T7
(global $EVT_BRICK_DESTROYED (export "EVT_BRICK_DESTROYED") i32 (i32.const 8))     ;; T7
(global $EVT_POWERUP_CAUGHT  (export "EVT_POWERUP_CAUGHT")  i32 (i32.const 16))    ;; T9
(global $EVT_LIFE_LOST       (export "EVT_LIFE_LOST")       i32 (i32.const 32))    ;; T6
(global $EVT_LEVEL_CLEAR     (export "EVT_LEVEL_CLEAR")     i32 (i32.const 64))    ;; T8
(global $EVT_GAME_OVER       (export "EVT_GAME_OVER")       i32 (i32.const 128))   ;; T6
(global $EVT_VICTORY         (export "EVT_VICTORY")         i32 (i32.const 256))   ;; T8

;; ---- Bricks (T7) ----
;; Grid: 13 columns x 10 rows, row-major, 1 byte per cell at BRICKS_OFFSET + row * 13 + col.
;; Cell byte = (type << 4) | hits_left.
;;   EMPTY 0 (byte 0x00)       NORMAL 1: 0x11 (1 hit)       TOUGH 2: 0x22, then 0x21 after one hit
;;   INDESTRUCTIBLE 3: 0x3F (hits nibble is a fixed marker, never decremented)
;; Geometry (16.16 px): bricks are 20 x 8 px with no gaps. Grid origin (top-left) is (30, 24), so the grid
;; spans x 30..290 and y 24..104, at least 30 px from the side walls and 22 px from the top wall.
(global $BRICK_COLS (export "BRICK_COLS") i32 (i32.const 13))
(global $BRICK_ROWS (export "BRICK_ROWS") i32 (i32.const 10))
(global $BRICK_W (export "BRICK_W") i32 (i32.const 1310720))        ;; 20 px
(global $BRICK_H (export "BRICK_H") i32 (i32.const 524288))         ;; 8 px
(global $BRICK_ORIGIN_X (export "BRICK_ORIGIN_X") i32 (i32.const 1966080))  ;; 30 px
(global $BRICK_ORIGIN_Y (export "BRICK_ORIGIN_Y") i32 (i32.const 1572864))  ;; 24 px

(global $BRICK_EMPTY          (export "BRICK_EMPTY")          i32 (i32.const 0))
(global $BRICK_NORMAL         (export "BRICK_NORMAL")         i32 (i32.const 1))
(global $BRICK_TOUGH          (export "BRICK_TOUGH")          i32 (i32.const 2))
(global $BRICK_INDESTRUCTIBLE (export "BRICK_INDESTRUCTIBLE") i32 (i32.const 3))
(global $BRICK_INDESTRUCTIBLE_HITS (export "BRICK_INDESTRUCTIBLE_HITS") i32 (i32.const 15))

(global $SCORE_NORMAL (export "SCORE_NORMAL") i32 (i32.const 10))   ;; awarded when a brick is destroyed, not on every hit
(global $SCORE_TOUGH  (export "SCORE_TOUGH")  i32 (i32.const 20))

;; STATE field: destructible bricks still on the board (indestructible bricks are not counted).
(global $STATE_BRICKS_LEFT (export "STATE_BRICKS_LEFT") i32 (i32.const 28))

;; ---- Levels (T8) ----
;; LEVELS record i (0-based) starts at LEVELS_OFFSET + i * 136: grid bytes 0..129, padding 130..131, i32 speed at 132.
(global $LEVEL_COUNT         (export "LEVEL_COUNT")         i32 (i32.const 5))
(global $LEVEL_RECORD_SIZE   (export "LEVEL_RECORD_SIZE")   i32 (i32.const 136))
(global $LEVEL_SPEED_OFFSET  (export "LEVEL_SPEED_OFFSET")  i32 (i32.const 132))
(global $LEVEL_CLEAR_TICKS   (export "LEVEL_CLEAR_TICKS")   i32 (i32.const 60))
(global $STATE_LEVEL         (export "STATE_LEVEL")         i32 (i32.const 32))   ;; active level index 0..4
(global $STATE_LEVEL_TIMER   (export "STATE_LEVEL_TIMER")   i32 (i32.const 36))   ;; LEVEL_CLEAR ticks left (0 outside LEVEL_CLEAR)

;; Launch direction: 30 degrees from vertical. vx = speed * LAUNCH_SIN, vy = -speed * LAUNCH_COS (16.16).
(global $BALL_LAUNCH_SIN (export "BALL_LAUNCH_SIN") i32 (i32.const 32768))   ;; 0.5
(global $BALL_LAUNCH_COS (export "BALL_LAUNCH_COS") i32 (i32.const 56756))   ;; 0.8660 (cos 30)

;; ---- Power-ups (T9) ----
;; CAPS region (128..192): 4 capsule slots x 16 bytes, i32 fields. Slot i is at CAPS_OFFSET + i * CAP_SIZE.
;;   +0 active (0/1)   +4 type (POWERUP_*)   +8 x, left edge (16.16)   +12 y, top edge (16.16)
(global $CAPS_COUNT (export "CAPS_COUNT") i32 (i32.const 4))
(global $CAP_SIZE   (export "CAP_SIZE")   i32 (i32.const 16))
(global $CAP_ACTIVE (export "CAP_ACTIVE") i32 (i32.const 0))
(global $CAP_TYPE   (export "CAP_TYPE")   i32 (i32.const 4))
(global $CAP_X      (export "CAP_X")      i32 (i32.const 8))
(global $CAP_Y      (export "CAP_Y")      i32 (i32.const 12))

(global $POWERUP_WIDE (export "POWERUP_WIDE") i32 (i32.const 0))
(global $POWERUP_SLOW (export "POWERUP_SLOW") i32 (i32.const 1))
(global $POWERUP_LIFE (export "POWERUP_LIFE") i32 (i32.const 2))
(global $POWERUP_TYPES (export "POWERUP_TYPES") i32 (i32.const 3))

;; Capsule geometry and fall speed (16.16). Chosen in T9 where the spec only said "fixed speed".
(global $CAP_W     (export "CAP_W")     i32 (i32.const 786432))    ;; 12 px
(global $CAP_H     (export "CAP_H")     i32 (i32.const 393216))    ;; 6 px
(global $CAP_SPEED (export "CAP_SPEED") i32 (i32.const 98304))     ;; 1.5 px per tick (slower than any ball speed, far below paddle height + capsule height = 12 px, so no tunnelling)

;; Effects. Durations are in ticks and count only PLAYING ticks.
(global $POWERUP_TICKS (export "POWERUP_TICKS") i32 (i32.const 600))             ;; Wide Paddle and Slow Ball
(global $WIDE_PADDLE_W (export "WIDE_PADDLE_W") i32 (i32.const 4194304))         ;; 64 px
(global $SLOW_PERCENT  (export "SLOW_PERCENT")  i32 (i32.const 70))              ;; of the active level's canonical speed
(global $LIFE_FALLBACK_SCORE (export "LIFE_FALLBACK_SCORE") i32 (i32.const 50))  ;; Extra Life caught at LIVES_MAX
(global $STATE_SLOW_TIMER (export "STATE_SLOW_TIMER") i32 (i32.const 40))        ;; Slow Ball ticks left (Wide Paddle uses PADDLE_WIDE_TIMER)
