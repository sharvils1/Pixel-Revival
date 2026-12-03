;; Ball: attachment, launch, sub-stepped movement, wall reflection. 16.16 fixed point.
;; T5 scope: no paddle bounce, no bricks, no life loss.

;; Stuck, centered above the paddle, at rest.
(func $ball_reset
  (i32.store (global.get $BALL_STATE) (global.get $BALL_STUCK))
  (i32.store (global.get $BALL_VX) (i32.const 0))
  (i32.store (global.get $BALL_VY) (i32.const 0))
  (call $ball_attach))

;; Sit centered on the paddle's top edge.
(func $ball_attach
  (i32.store (global.get $BALL_X)
    (i32.add (i32.load (global.get $PADDLE_X))
             (i32.shr_u (i32.load (global.get $PADDLE_W)) (i32.const 1))))
  (i32.store (global.get $BALL_Y)
    (i32.sub (i32.load (global.get $PADDLE_Y)) (global.get $BALL_HALF))))

(func $abs (param $v i32) (result i32)
  (select (i32.sub (i32.const 0) (local.get $v)) (local.get $v)
          (i32.lt_s (local.get $v) (i32.const 0))))

(func $clamp_speed (param $v i32) (result i32)
  (if (i32.gt_s (local.get $v) (global.get $BALL_MAX_SPEED))
    (then (return (global.get $BALL_MAX_SPEED))))
  (if (i32.lt_s (local.get $v) (i32.sub (i32.const 0) (global.get $BALL_MAX_SPEED)))
    (then (return (i32.sub (i32.const 0) (global.get $BALL_MAX_SPEED)))))
  (local.get $v))

;; Integer square root, rounded UP: the smallest r with r*r >= n. Bitwise method, i64, no floats.
(func $isqrt_ceil (param $n i64) (result i64)
  (local $res i64) (local $bit i64) (local $rem i64)
  (local.set $rem (local.get $n))
  (local.set $bit (i64.const 0x10000000000))          ;; 4^20, above any n used here (< 2^39)
  (block $d1 (loop $l1
    (br_if $d1 (i64.le_u (local.get $bit) (local.get $rem)))
    (br_if $d1 (i64.eqz (local.get $bit)))
    (local.set $bit (i64.shr_u (local.get $bit) (i64.const 2)))
    (br $l1)))
  (block $d2 (loop $l2
    (br_if $d2 (i64.eqz (local.get $bit)))
    (if (i64.ge_u (local.get $rem) (i64.add (local.get $res) (local.get $bit)))
      (then
        (local.set $rem (i64.sub (local.get $rem) (i64.add (local.get $res) (local.get $bit))))
        (local.set $res (i64.add (i64.shr_u (local.get $res) (i64.const 1)) (local.get $bit))))
      (else
        (local.set $res (i64.shr_u (local.get $res) (i64.const 1)))))
    (local.set $bit (i64.shr_u (local.get $bit) (i64.const 2)))
    (br $l2)))
  (if (i64.lt_u (i64.mul (local.get $res) (local.get $res)) (local.get $n))
    (then (local.set $res (i64.add (local.get $res) (i64.const 1)))))
  (local.get $res))

;; Enforce the vector speed limit |v| <= BALL_MAX_SPEED (N2): vx^2 + vy^2 <= (6 px)^2.
;; Step 1 limits each axis to +-6 px, which keeps the squares inside i64 even for corrupted state.
;; Step 2, if the magnitude is still too large, scales both components by MAX / ceil(|v|).
;; Because the divisor is rounded up and division truncates toward zero, the result never exceeds MAX.
;; The direction is preserved to within 1 LSB. Normal speeds (at most 5 px/tick) are untouched.
(func $limit_vector
  (local $vx i32) (local $vy i32) (local $m2 i64) (local $max i64) (local $mag i64)
  (local.set $vx (call $clamp_speed (i32.load (global.get $BALL_VX))))
  (local.set $vy (call $clamp_speed (i32.load (global.get $BALL_VY))))
  (local.set $max (i64.extend_i32_s (global.get $BALL_MAX_SPEED)))
  (local.set $m2
    (i64.add (i64.mul (i64.extend_i32_s (local.get $vx)) (i64.extend_i32_s (local.get $vx)))
             (i64.mul (i64.extend_i32_s (local.get $vy)) (i64.extend_i32_s (local.get $vy)))))
  (if (i64.gt_u (local.get $m2) (i64.mul (local.get $max) (local.get $max)))
    (then
      (local.set $mag (call $isqrt_ceil (local.get $m2)))
      (local.set $vx (i32.wrap_i64 (i64.div_s (i64.mul (i64.extend_i32_s (local.get $vx)) (local.get $max)) (local.get $mag))))
      (local.set $vy (i32.wrap_i64 (i64.div_s (i64.mul (i64.extend_i32_s (local.get $vy)) (local.get $max)) (local.get $mag))))))
  (i32.store (global.get $BALL_VX) (local.get $vx))
  (i32.store (global.get $BALL_VY) (local.get $vy)))
;; One sub-step displacement of `v` split over `n` sub-steps. Truncated quotient, with the
;; remainder LSBs handed one each to the first |v % n| sub-steps, so the n sub-steps sum to exactly v.
;; Result magnitude is at most ceil(|v| / n).
(func $part (param $v i32) (param $i i32) (param $n i32) (result i32)
  (local $q i32) (local $r i32)
  (local.set $q (i32.div_s (local.get $v) (local.get $n)))
  (local.set $r (i32.rem_s (local.get $v) (local.get $n)))
  (if (i32.lt_s (local.get $i) (call $abs (local.get $r)))
    (then (local.set $q
      (i32.add (local.get $q)
               (select (i32.const -1) (i32.const 1) (i32.lt_s (local.get $v) (i32.const 0)))))))
  (local.get $q))

(func $note_step (param $d i32)
  (local.set $d (call $abs (local.get $d)))
  (if (i32.gt_u (local.get $d) (i32.load (global.get $BALL_MAX_SUBSTEP)))
    (then (i32.store (global.get $BALL_MAX_SUBSTEP) (local.get $d)))))

;; (ball_speed is in 70_powerups.wat: the level's canonical speed, or 70% of it while Slow Ball runs.)

;; Paddle collision for one sub-step. The ball (a 4x4 px square centered on x, y) bounces when it is moving down,
;; overlaps the paddle rectangle, and its center is still above the paddle's vertical middle (so a ball that is
;; already beside or below the paddle falls past it). On a bounce the ball is placed just above the paddle
;; (so it cannot collide again next sub-step), and a new vector is built from the hit zone:
;;   zone = clamp(floor((x - paddle_x) * 16 / paddle_w), 0, 15)
;;   vx = speed * sin(zone angle), vy = -speed * cos(zone angle)   (table in ANGLES, 16.16)
;; Returns the (possibly corrected) y.
(func $paddle_bounce (param $x i32) (param $y i32) (result i32)
  (local $px i32) (local $pw i32) (local $py i32) (local $half i32) (local $zone i32) (local $speed i64) (local $e i32)
  (if (i32.le_s (i32.load (global.get $BALL_VY)) (i32.const 0)) (then (return (local.get $y))))
  (local.set $px (i32.load (global.get $PADDLE_X)))
  (local.set $pw (i32.load (global.get $PADDLE_W)))
  (local.set $py (i32.load (global.get $PADDLE_Y)))
  (local.set $half (global.get $BALL_HALF))
  (if (i32.le_s (i32.add (local.get $x) (local.get $half)) (local.get $px)) (then (return (local.get $y))))
  (if (i32.ge_s (i32.sub (local.get $x) (local.get $half)) (i32.add (local.get $px) (local.get $pw))) (then (return (local.get $y))))
  (if (i32.le_s (i32.add (local.get $y) (local.get $half)) (local.get $py)) (then (return (local.get $y))))
  (if (i32.ge_s (local.get $y) (i32.add (local.get $py) (i32.shr_u (global.get $PADDLE_H) (i32.const 1))))
    (then (return (local.get $y))))

  (local.set $zone
    (i32.div_s (i32.mul (i32.sub (local.get $x) (local.get $px)) (global.get $ANGLE_ZONES)) (local.get $pw)))
  (if (i32.lt_s (local.get $zone) (i32.const 0)) (then (local.set $zone (i32.const 0))))
  (if (i32.gt_s (local.get $zone) (i32.sub (global.get $ANGLE_ZONES) (i32.const 1)))
    (then (local.set $zone (i32.sub (global.get $ANGLE_ZONES) (i32.const 1)))))
  (local.set $e (i32.add (global.get $ANGLES_OFFSET) (i32.shl (local.get $zone) (i32.const 3))))
  (local.set $speed (i64.extend_i32_s (call $ball_speed)))
  (i32.store (global.get $BALL_VX)
    (i32.wrap_i64 (i64.shr_s (i64.mul (local.get $speed) (i64.extend_i32_s (i32.load (local.get $e)))) (i64.const 16))))
  (i32.store (global.get $BALL_VY)
    (i32.sub (i32.const 0)
      (i32.wrap_i64 (i64.shr_s (i64.mul (local.get $speed) (i64.extend_i32_s (i32.load offset=4 (local.get $e)))) (i64.const 16)))))
  (call $emit (global.get $EVT_PADDLE_HIT))
  (i32.sub (local.get $py) (local.get $half)))
;; Called once per tick after the paddle has moved and only when the screen is PLAYING.
;; `launch` is nonzero when ACTION was pressed (edge) while the screen was already PLAYING
;; before this tick, so the ACTION that starts the game never also launches the ball.
(func $ball_update (param $launch i32)
  (local $vx i32) (local $vy i32) (local $m i32) (local $n i32) (local $i i32)
  (local $x i32) (local $y i32) (local $half i32) (local $w i32) (local $h i32) (local $ceil i32)

  (if (i32.eq (i32.load (global.get $BALL_STATE)) (global.get $BALL_STUCK))
    (then
      (call $ball_attach)
      (if (i32.eqz (local.get $launch)) (then (return)))
      (i32.store (global.get $BALL_VX)
        (i32.wrap_i64 (i64.shr_s (i64.mul (i64.extend_i32_s (call $ball_speed)) (i64.extend_i32_s (global.get $BALL_LAUNCH_SIN))) (i64.const 16))))
      (i32.store (global.get $BALL_VY)
        (i32.sub (i32.const 0)
          (i32.wrap_i64 (i64.shr_s (i64.mul (i64.extend_i32_s (call $ball_speed)) (i64.extend_i32_s (global.get $BALL_LAUNCH_COS))) (i64.const 16)))))
      (i32.store (global.get $BALL_STATE) (global.get $BALL_FLYING))))
  (if (i32.ne (i32.load (global.get $BALL_STATE)) (global.get $BALL_FLYING))
    (then (return)))

  ;; Safety guard: vector speed limited to 6 px/tick (N2).
  (call $limit_vector)
  (local.set $vx (i32.load (global.get $BALL_VX)))
  (local.set $vy (i32.load (global.get $BALL_VY)))

  ;; n = ceil(|v| / 2 px), at least 1, at most 3 after the limit. Using the vector magnitude (not the larger axis)
  ;; keeps n valid after a paddle bounce, which changes the axes but not the magnitude.
  (local.set $n
    (i32.wrap_i64
      (i64.div_u
        (i64.add (call $isqrt_ceil
                   (i64.add (i64.mul (i64.extend_i32_s (local.get $vx)) (i64.extend_i32_s (local.get $vx)))
                            (i64.mul (i64.extend_i32_s (local.get $vy)) (i64.extend_i32_s (local.get $vy)))))
                 (i64.extend_i32_u (i32.sub (global.get $BALL_MAX_STEP) (i32.const 1))))
        (i64.extend_i32_u (global.get $BALL_MAX_STEP)))))
  (if (i32.eqz (local.get $n)) (then (local.set $n (i32.const 1))))  (i32.store (global.get $BALL_SUBSTEPS) (local.get $n))

  (local.set $half (global.get $BALL_HALF))
  (local.set $w (i32.shl (global.get $FIELD_W) (global.get $FP_SHIFT)))
  (local.set $h (i32.shl (global.get $FIELD_H) (global.get $FP_SHIFT)))
  ;; Ceiling: the ball box's top edge may not go above FIELD_TOP (the bottom of the HUD bar).
  (local.set $ceil (i32.add (i32.shl (global.get $FIELD_TOP) (global.get $FP_SHIFT)) (local.get $half)))
  (local.set $x (i32.load (global.get $BALL_X)))
  (local.set $y (i32.load (global.get $BALL_Y)))

  (block $done
    (loop $sub
      (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
      ;; Velocity is re-read each sub-step because a wall hit changes its sign.
      (local.set $vx (i32.load (global.get $BALL_VX)))
      (local.set $vy (i32.load (global.get $BALL_VY)))
      (call $note_step (call $part (local.get $vx) (local.get $i) (local.get $n)))
      (call $note_step (call $part (local.get $vy) (local.get $i) (local.get $n)))
      (local.set $x (i32.add (local.get $x) (call $part (local.get $vx) (local.get $i) (local.get $n))))
      (local.set $y (i32.add (local.get $y) (call $part (local.get $vy) (local.get $i) (local.get $n))))

      ;; Walls: clamp inside and force the velocity away from the wall.
      (if (i32.lt_s (local.get $x) (local.get $half))
        (then (local.set $x (local.get $half))
              (call $emit (global.get $EVT_WALL_HIT))
              (i32.store (global.get $BALL_VX) (call $abs (local.get $vx)))))
      (if (i32.gt_s (local.get $x) (i32.sub (local.get $w) (local.get $half)))
        (then (local.set $x (i32.sub (local.get $w) (local.get $half)))
              (call $emit (global.get $EVT_WALL_HIT))
              (i32.store (global.get $BALL_VX) (i32.sub (i32.const 0) (call $abs (local.get $vx))))))
      (if (i32.lt_s (local.get $y) (local.get $ceil))
        (then (local.set $y (local.get $ceil))
              (call $emit (global.get $EVT_WALL_HIT))
              (i32.store (global.get $BALL_VY) (call $abs (local.get $vy)))))

      ;; Bricks (writes BALL_X/Y/VX/VY itself, so pass the position through memory).
      (i32.store (global.get $BALL_X) (local.get $x))
      (i32.store (global.get $BALL_Y) (local.get $y))
      (call $brick_collide)
      (local.set $x (i32.load (global.get $BALL_X)))
      (local.set $y (i32.load (global.get $BALL_Y)))

      (local.set $y (call $paddle_bounce (local.get $x) (local.get $y)))

      ;; Bottom is an exit: once the ball is entirely below the field it freezes.
      (if (i32.ge_s (i32.sub (local.get $y) (local.get $half)) (local.get $h))
        (then (i32.store (global.get $BALL_STATE) (global.get $BALL_EXITED))
              (br $done)))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $sub)))

  (i32.store (global.get $BALL_X) (local.get $x))
  (i32.store (global.get $BALL_Y) (local.get $y))
  ;; EXITED is only ever entered inside the loop above and ball_update returns early unless FLYING,
  ;; so this runs once per lost ball.
  (if (i32.eq (i32.load (global.get $BALL_STATE)) (global.get $BALL_EXITED))
    (then (call $lose_life))))
