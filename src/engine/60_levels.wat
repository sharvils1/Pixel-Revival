;; Level table (T8, retuned in T14). 5 records x 136 bytes at LEVELS_OFFSET (324): 130 grid bytes, 2 padding bytes, i32 speed (16.16).
;; Legend: . empty 0x00   n normal 0x11   t tough 0x22   X indestructible 0x3F.  Speeds: 3.0 3.5 4.0 4.5 5.0 px/tick.
;; Every destructible brick can be reached: no destructible brick is enclosed by indestructible bricks (checked by tests).

;; Level 1: Opening wall: 39 normal + 0 tough = 39 destructible (39 hits), 0 indestructible, speed 3 px/tick
;;   r0 .............
;;   r1 nnnnnnnnnnnnn
;;   r2 nnnnnnnnnnnnn
;;   r3 nnnnnnnnnnnnn
;;   r4 .............
;;   r5 .............
;;   r6 .............
;;   r7 .............
;;   r8 .............
;;   r9 .............
(data (i32.const 324) "\00\00\00\00\00\00\00\00\00\00\00\00\00\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\11\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\03\00")

;; Level 2: Pyramid: 49 normal + 0 tough = 49 destructible (49 hits), 0 indestructible, speed 3.5 px/tick
;;   r0 .............
;;   r1 nnnnnnnnnnnnn
;;   r2 .nnnnnnnnnnn.
;;   r3 ..nnnnnnnnn..
;;   r4 ...nnnnnnn...
;;   r5 ....nnnnn....
;;   r6 .....nnn.....
;;   r7 ......n......
;;   r8 .............
;;   r9 .............
(data (i32.const 460) "\00\00\00\00\00\00\00\00\00\00\00\00\00\11\11\11\11\11\11\11\11\11\11\11\11\11\00\11\11\11\11\11\11\11\11\11\11\11\00\00\00\11\11\11\11\11\11\11\11\11\00\00\00\00\00\11\11\11\11\11\11\11\00\00\00\00\00\00\00\11\11\11\11\11\00\00\00\00\00\00\00\00\00\11\11\11\00\00\00\00\00\00\00\00\00\00\00\11\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\80\03\00")

;; Level 3: Lattice and pillars: 12 normal + 27 tough = 39 destructible (66 hits), 14 indestructible, speed 4 px/tick
;;   r0 .............
;;   r1 Xn.n.n.n.n.nX
;;   r2 X.t.t.t.t.t.X
;;   r3 Xn.n.n.n.n.nX
;;   r4 X.t.t.t.t.t.X
;;   r5 Xt.t.t.t.t.tX
;;   r6 X.t.t.t.t.t.X
;;   r7 Xt.t.t.t.t.tX
;;   r8 .............
;;   r9 .............
(data (i32.const 596) "\00\00\00\00\00\00\00\00\00\00\00\00\00\3f\11\00\11\00\11\00\11\00\11\00\11\3f\3f\00\22\00\22\00\22\00\22\00\22\00\3f\3f\11\00\11\00\11\00\11\00\11\00\11\3f\3f\00\22\00\22\00\22\00\22\00\22\00\3f\3f\22\00\22\00\22\00\22\00\22\00\22\3f\3f\00\22\00\22\00\22\00\22\00\22\00\3f\3f\22\00\22\00\22\00\22\00\22\00\22\3f\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\04\00")

;; Level 4: Fortress: 20 normal + 32 tough = 52 destructible (84 hits), 7 indestructible, speed 4.5 px/tick
;;   r0 .............
;;   r1 ttttttttttttt
;;   r2 t.nnnnnnnnn.t
;;   r3 t.nXXXXXXXn.t
;;   r4 t.nnnnnnnnn.t
;;   r5 ttttttttttttt
;;   r6 .............
;;   r7 .............
;;   r8 .............
;;   r9 .............
(data (i32.const 732) "\00\00\00\00\00\00\00\00\00\00\00\00\00\22\22\22\22\22\22\22\22\22\22\22\22\22\22\00\11\11\11\11\11\11\11\11\11\00\22\22\00\11\3f\3f\3f\3f\3f\3f\3f\11\00\22\22\00\11\11\11\11\11\11\11\11\11\00\22\22\22\22\22\22\22\22\22\22\22\22\22\22\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\80\04\00")

;; Level 5: Gauntlet: 31 normal + 38 tough = 69 destructible (107 hits), 10 indestructible, speed 5 px/tick
;;   r0 .............
;;   r1 nnnnnnnnnnnnn
;;   r2 XnnnXtttXnnnX
;;   r3 ttXtttXtttXtt
;;   r4 nnnnnn.nnnnnn
;;   r5 tttttt.tttttt
;;   r6 ..X...X...X..
;;   r7 ttttttttttttt
;;   r8 .............
;;   r9 .............
(data (i32.const 868) "\00\00\00\00\00\00\00\00\00\00\00\00\00\11\11\11\11\11\11\11\11\11\11\11\11\11\3f\11\11\11\3f\22\22\22\3f\11\11\11\3f\22\22\3f\22\22\22\3f\22\22\22\3f\22\22\11\11\11\11\11\11\00\11\11\11\11\11\11\22\22\22\22\22\22\00\22\22\22\22\22\22\00\00\3f\00\00\00\3f\00\00\00\3f\00\00\22\22\22\22\22\22\22\22\22\22\22\22\22\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\05\00")

;; Copy level `idx` (0..4) into the live BRICKS grid, count its destructible bricks, remember it as the active level.
;; Destructible = type NORMAL or TOUGH. Indestructible and empty cells are not counted.
(func $level_load (param $idx i32)
  (local $i i32) (local $type i32) (local $left i32)
  (memory.copy (global.get $BRICKS_OFFSET) (call $level_record (local.get $idx)) (global.get $BRICKS_SIZE))
  (block $d (loop $l
    (br_if $d (i32.ge_u (local.get $i) (global.get $BRICKS_SIZE)))
    (local.set $type (i32.shr_u (i32.load8_u (i32.add (global.get $BRICKS_OFFSET) (local.get $i))) (i32.const 4)))
    (if (i32.or (i32.eq (local.get $type) (global.get $BRICK_NORMAL)) (i32.eq (local.get $type) (global.get $BRICK_TOUGH)))
      (then (local.set $left (i32.add (local.get $left) (i32.const 1)))))
    (local.set $i (i32.add (local.get $i) (i32.const 1)))
    (br $l)))
  (i32.store (global.get $STATE_BRICKS_LEFT) (local.get $left))
  (i32.store (global.get $STATE_LEVEL) (local.get $idx)))

;; Address of record `idx` in the LEVELS region.
(func $level_record (param $idx i32) (result i32)
  (i32.add (global.get $LEVELS_OFFSET) (i32.mul (local.get $idx) (global.get $LEVEL_RECORD_SIZE))))

;; Canonical ball speed (16.16 px/tick) of the active level, read from its record every time.
(func $level_speed (result i32)
  (i32.load (i32.add (call $level_record (i32.load (global.get $STATE_LEVEL))) (global.get $LEVEL_SPEED_OFFSET))))

;; Called at the end of every tick. When the last destructible brick of a PLAYING game is gone:
;; level 1-4 -> LEVEL_CLEAR with a 60 tick timer and EVT_LEVEL_CLEAR; level 5 -> VICTORY and EVT_VICTORY (no LEVEL_CLEAR event).
;; It only fires on PLAYING, so it cannot repeat during LEVEL_CLEAR.
(func $check_level_clear
  (if (i32.ne (i32.load (global.get $STATE_SCREEN)) (global.get $SCREEN_PLAYING)) (then (return)))
  (if (i32.ne (i32.load (global.get $STATE_BRICKS_LEFT)) (i32.const 0)) (then (return)))
  (if (i32.ge_u (i32.load (global.get $STATE_LEVEL)) (i32.sub (global.get $LEVEL_COUNT) (i32.const 1)))
    (then
      (i32.store (global.get $STATE_SCREEN) (global.get $SCREEN_VICTORY))
      (call $emit (global.get $EVT_VICTORY)))
    (else
      (i32.store (global.get $STATE_SCREEN) (global.get $SCREEN_LEVEL_CLEAR))
      (i32.store (global.get $STATE_LEVEL_TIMER) (global.get $LEVEL_CLEAR_TICKS))
      (call $emit (global.get $EVT_LEVEL_CLEAR)))))

;; One tick of LEVEL_CLEAR. The timer counts down from 60; on the tick it reaches 0 the next level is loaded,
;; the ball is stuck above the paddle again, effects are cleared and the screen returns to PLAYING.
;; Score, lives, paddle position and the PRNG are untouched. A timer of 0 here (only possible by writing the
;; screen id directly) does nothing.
(func $level_clear_tick
  (local $t i32)
  (local.set $t (i32.load (global.get $STATE_LEVEL_TIMER)))
  (if (i32.eqz (local.get $t)) (then (return)))
  (local.set $t (i32.sub (local.get $t) (i32.const 1)))
  (i32.store (global.get $STATE_LEVEL_TIMER) (local.get $t))
  (if (i32.eqz (local.get $t))
    (then
      (call $level_load (i32.add (i32.load (global.get $STATE_LEVEL)) (i32.const 1)))
      (call $effects_reset)
      (call $ball_reset)
      (i32.store (global.get $STATE_SCREEN) (global.get $SCREEN_PLAYING)))))
