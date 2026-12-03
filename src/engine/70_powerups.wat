;; Power-ups: drop, fall, collect, timed effects. All durations are PLAYING ticks.

(func $caps_clear
  (memory.fill (global.get $CAPS_OFFSET) (i32.const 0) (global.get $CAPS_SIZE)))

;; Change the paddle width keeping its center, clamped inside the field. Also records it as the target width.
(func $paddle_set_width (param $w i32)
  (local $x i32) (local $max i32)
  (local.set $x
    (i32.sub (i32.add (i32.load (global.get $PADDLE_X)) (i32.shr_u (i32.load (global.get $PADDLE_W)) (i32.const 1)))
             (i32.shr_u (local.get $w) (i32.const 1))))
  (local.set $max (i32.sub (i32.shl (global.get $FIELD_W) (global.get $FP_SHIFT)) (local.get $w)))
  (if (i32.lt_s (local.get $x) (i32.const 0)) (then (local.set $x (i32.const 0))))
  (if (i32.gt_s (local.get $x) (local.get $max)) (then (local.set $x (local.get $max))))
  (i32.store (global.get $PADDLE_X) (local.get $x))
  (i32.store (global.get $PADDLE_W) (local.get $w))
  (i32.store (global.get $PADDLE_TARGET_W) (local.get $w)))

;; Active ball speed: the level's canonical speed (read from the level table), or SLOW_PERCENT of it while Slow Ball runs.
;; It never looks at the ball's current velocity.
(func $ball_speed (result i32)
  (local $s i32)
  (local.set $s (call $level_speed))
  (if (i32.gt_s (i32.load (global.get $STATE_SLOW_TIMER)) (i32.const 0))
    (then (return (i32.wrap_i64
      (i64.div_u (i64.mul (i64.extend_i32_u (local.get $s)) (i64.extend_i32_u (global.get $SLOW_PERCENT))) (i64.const 100))))))
  (local.get $s))

;; Give a flying ball the current active speed while keeping its direction: v * speed / ceil(|v|).
;; The magnitude comes from the table via ball_speed, the direction from the old velocity, so the result is within
;; a few LSB of the target whatever the old magnitude was and repeated rescaling cannot accumulate a speed error.
(func $ball_rescale
  (local $vx i64) (local $vy i64) (local $mag i64) (local $target i64)
  (if (i32.ne (i32.load (global.get $BALL_STATE)) (global.get $BALL_FLYING)) (then (return)))
  (local.set $vx (i64.extend_i32_s (i32.load (global.get $BALL_VX))))
  (local.set $vy (i64.extend_i32_s (i32.load (global.get $BALL_VY))))
  (local.set $mag (call $isqrt_ceil (i64.add (i64.mul (local.get $vx) (local.get $vx)) (i64.mul (local.get $vy) (local.get $vy)))))
  (if (i64.eqz (local.get $mag)) (then (return)))
  (local.set $target (i64.extend_i32_s (call $ball_speed)))
  (i32.store (global.get $BALL_VX) (i32.wrap_i64 (i64.div_s (i64.mul (local.get $vx) (local.get $target)) (local.get $mag))))
  (i32.store (global.get $BALL_VY) (i32.wrap_i64 (i64.div_s (i64.mul (local.get $vy) (local.get $target)) (local.get $mag)))))

;; A destructible brick was destroyed; (cx, cy) is its center. Draw from the PRNG (the only randomness in the game):
;;   roll = rng_next(); a capsule drops when (roll & 7) == 0, i.e. 1 in 8.
;;   type = rng_next() % 3  (Wide Paddle, Slow Ball, Extra Life, equally likely) - drawn only when a capsule drops.
;; The capsule is centered on the brick. If all 4 slots are busy the drop is lost (the draws were still made, so the
;; random stream does not depend on how many capsules are on screen).
(func $maybe_drop (param $cx i32) (param $cy i32)
  (local $type i32) (local $i i32) (local $a i32)
  (if (i32.and (call $rng_next) (i32.const 7)) (then (return)))
  (local.set $type (i32.rem_u (call $rng_next) (global.get $POWERUP_TYPES)))
  (block $done (loop $l
    (br_if $done (i32.ge_u (local.get $i) (global.get $CAPS_COUNT)))
    (local.set $a (i32.add (global.get $CAPS_OFFSET) (i32.mul (local.get $i) (global.get $CAP_SIZE))))
    (if (i32.eqz (i32.load offset=0 (local.get $a)))
      (then
        (i32.store offset=0  (local.get $a) (i32.const 1))
        (i32.store offset=4  (local.get $a) (local.get $type))
        (i32.store offset=8  (local.get $a) (i32.sub (local.get $cx) (i32.shr_u (global.get $CAP_W) (i32.const 1))))
        (i32.store offset=12 (local.get $a) (i32.sub (local.get $cy) (i32.shr_u (global.get $CAP_H) (i32.const 1))))
        (br $done)))
    (local.set $i (i32.add (local.get $i) (i32.const 1)))
    (br $l))))

;; Apply a caught capsule. Timed effects restart from POWERUP_TICKS when caught again.
(func $collect (param $type i32)
  (local $lives i32)
  (call $emit (global.get $EVT_POWERUP_CAUGHT))
  (if (i32.eq (local.get $type) (global.get $POWERUP_WIDE))
    (then
      (i32.store (global.get $PADDLE_WIDE_TIMER) (global.get $POWERUP_TICKS))
      (call $paddle_set_width (global.get $WIDE_PADDLE_W))))
  (if (i32.eq (local.get $type) (global.get $POWERUP_SLOW))
    (then
      (i32.store (global.get $STATE_SLOW_TIMER) (global.get $POWERUP_TICKS))
      (call $ball_rescale)))
  (if (i32.eq (local.get $type) (global.get $POWERUP_LIFE))
    (then
      (local.set $lives (i32.load (global.get $STATE_LIVES)))
      (if (i32.lt_s (local.get $lives) (global.get $LIVES_MAX))
        (then (i32.store (global.get $STATE_LIVES) (i32.add (local.get $lives) (i32.const 1))))
        (else (i32.store (global.get $STATE_SCORE)
                (i32.add (i32.load (global.get $STATE_SCORE)) (global.get $LIFE_FALLBACK_SCORE))))))))

;; One PLAYING tick of power-up logic (does nothing on any other screen, so nothing is collected or timed while
;; paused, in LEVEL_CLEAR, GAME_OVER or VICTORY). Runs after the paddle moved and before the ball, so a capsule
;; dropped this tick starts falling next tick.
;;  1. Timers: each running timer loses one tick. At 0 the effect ends: Wide Paddle restores the base width (center
;;     kept), Slow Ball rescales the ball to the level's canonical speed.
;;  2. Capsules: each active capsule falls CAP_SPEED. If its box overlaps the paddle it is collected; if its top
;;     passes the bottom of the field it disappears.
;; Collecting after the timers means a catch on the tick a timer would end restarts it cleanly at POWERUP_TICKS.
(func $powerups_update
  (local $i i32) (local $a i32) (local $y i32) (local $x i32) (local $px i32) (local $py i32) (local $pw i32) (local $t i32)
  (if (i32.ne (i32.load (global.get $STATE_SCREEN)) (global.get $SCREEN_PLAYING)) (then (return)))

  (local.set $t (i32.load (global.get $PADDLE_WIDE_TIMER)))
  (if (i32.gt_s (local.get $t) (i32.const 0))
    (then
      (local.set $t (i32.sub (local.get $t) (i32.const 1)))
      (i32.store (global.get $PADDLE_WIDE_TIMER) (local.get $t))
      (if (i32.eqz (local.get $t)) (then (call $paddle_set_width (global.get $PADDLE_BASE_W))))))
  (local.set $t (i32.load (global.get $STATE_SLOW_TIMER)))
  (if (i32.gt_s (local.get $t) (i32.const 0))
    (then
      (local.set $t (i32.sub (local.get $t) (i32.const 1)))
      (i32.store (global.get $STATE_SLOW_TIMER) (local.get $t))
      (if (i32.eqz (local.get $t)) (then (call $ball_rescale)))))

  (local.set $px (i32.load (global.get $PADDLE_X)))
  (local.set $pw (i32.load (global.get $PADDLE_W)))
  (local.set $py (i32.load (global.get $PADDLE_Y)))
  (block $done (loop $l
    (br_if $done (i32.ge_u (local.get $i) (global.get $CAPS_COUNT)))
    (local.set $a (i32.add (global.get $CAPS_OFFSET) (i32.mul (local.get $i) (global.get $CAP_SIZE))))
    (if (i32.load offset=0 (local.get $a))
      (then
        (local.set $x (i32.load offset=8 (local.get $a)))
        (local.set $y (i32.add (i32.load offset=12 (local.get $a)) (global.get $CAP_SPEED)))
        (i32.store offset=12 (local.get $a) (local.get $y))
        (if (i32.and
              (i32.and (i32.lt_s (local.get $x) (i32.add (local.get $px) (local.get $pw)))
                       (i32.gt_s (i32.add (local.get $x) (global.get $CAP_W)) (local.get $px)))
              (i32.and (i32.lt_s (local.get $y) (i32.add (local.get $py) (global.get $PADDLE_H)))
                       (i32.gt_s (i32.add (local.get $y) (global.get $CAP_H)) (local.get $py))))
          (then
            (i32.store offset=0 (local.get $a) (i32.const 0))
            (call $collect (i32.load offset=4 (local.get $a))))
          (else
            (if (i32.ge_s (local.get $y) (i32.shl (global.get $FIELD_H) (global.get $FP_SHIFT)))
              (then (i32.store offset=0 (local.get $a) (i32.const 0))))))))
    (local.set $i (i32.add (local.get $i) (i32.const 1)))
    (br $l))))
