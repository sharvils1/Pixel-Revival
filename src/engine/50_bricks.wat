;; Bricks: ball-brick collision (level loading is in 60_levels.wat). See 00_memory.wat for the cell encoding and geometry.

(func $min (param $a i32) (param $b i32) (result i32)
  (select (local.get $a) (local.get $b) (i32.lt_s (local.get $a) (local.get $b))))
(func $max (param $a i32) (param $b i32) (result i32)
  (select (local.get $a) (local.get $b) (i32.gt_s (local.get $a) (local.get $b))))

;; floor(a / b) for b > 0; any negative a maps to -1 (callers clamp it out of range).
(func $cell_index (param $a i32) (param $b i32) (result i32)
  (if (i32.lt_s (local.get $a) (i32.const 0)) (then (return (i32.const -1))))
  (i32.div_u (local.get $a) (local.get $b)))

;; Ball-brick collision for one sub-step. Reads and writes BALL_X, BALL_Y, BALL_VX, BALL_VY.
;;  1. Find the grid cells under the ball box (at most 2 x 2 because the box is 4 px and a cell is 20 x 8 px).
;;  2. Among non-empty cells that really overlap (dx > 0 and dy > 0), pick the greatest overlap area dx * dy (i64).
;;     Cells are visited in row-major order and only a strictly larger area replaces the best, so ties go to the
;;     first cell in row-major order.
;;  3. Resolve on one brick only. For each axis, the penetration is measured from the side the ball CENTER is on:
;;     pen_x = (center left of brick) ? ball_right - brick_left : brick_right - ball_left, likewise pen_y.
;;     The axis with the smaller penetration is the impact axis; equal penetration (exact corner) uses both.
;;     An axis on which the ball has no velocity is never chosen.
;;  4. On each impact axis the ball is moved out of the brick to touch its face, and the velocity on that axis is
;;     forced to point away from the brick (not blindly negated). A ball that starts inside a brick therefore leaves
;;     it and cannot be hit again by the same brick, which prevents repeated damage.
;;  5. Damage: INDESTRUCTIBLE unchanged. Others lose one hit; at zero the cell is emptied, BRICKS_LEFT drops and
;;     the score rises by SCORE_NORMAL / SCORE_TOUGH. BRICK_HIT is emitted on every hit, BRICK_DESTROYED on removal.
(func $brick_collide
  (local $x i32) (local $y i32) (local $h i32) (local $vx i32) (local $vy i32)
  (local $bx0 i32) (local $bx1 i32) (local $by0 i32) (local $by1 i32)
  (local $c0 i32) (local $c1 i32) (local $r0 i32) (local $r1 i32) (local $r i32) (local $c i32)
  (local $cell i32) (local $cx0 i32) (local $cx1 i32) (local $cy0 i32) (local $cy1 i32)
  (local $dx i32) (local $dy i32) (local $area i64) (local $best i64) (local $br i32) (local $bc i32)
  (local $addr i32) (local $type i32) (local $hits i32)
  (local $fromLeft i32) (local $above i32) (local $penx i32) (local $peny i32) (local $flipx i32) (local $flipy i32)
  (local $inx i32) (local $iny i32) (local $lhs i64) (local $rhs i64)

  (local.set $x (i32.load (global.get $BALL_X)))
  (local.set $y (i32.load (global.get $BALL_Y)))
  (local.set $h (global.get $BALL_HALF))
  (local.set $bx0 (i32.sub (local.get $x) (local.get $h)))
  (local.set $bx1 (i32.add (local.get $x) (local.get $h)))
  (local.set $by0 (i32.sub (local.get $y) (local.get $h)))
  (local.set $by1 (i32.add (local.get $y) (local.get $h)))

  ;; Cell range under the box (the last covered LSB is edge - 1), clamped to the grid.
  (local.set $c0 (call $max (i32.const 0)
    (call $cell_index (i32.sub (local.get $bx0) (global.get $BRICK_ORIGIN_X)) (global.get $BRICK_W))))
  (local.set $c1 (call $min (i32.sub (global.get $BRICK_COLS) (i32.const 1))
    (call $cell_index (i32.sub (i32.sub (local.get $bx1) (i32.const 1)) (global.get $BRICK_ORIGIN_X)) (global.get $BRICK_W))))
  (local.set $r0 (call $max (i32.const 0)
    (call $cell_index (i32.sub (local.get $by0) (global.get $BRICK_ORIGIN_Y)) (global.get $BRICK_H))))
  (local.set $r1 (call $min (i32.sub (global.get $BRICK_ROWS) (i32.const 1))
    (call $cell_index (i32.sub (i32.sub (local.get $by1) (i32.const 1)) (global.get $BRICK_ORIGIN_Y)) (global.get $BRICK_H))))

  (local.set $r (local.get $r0))
  (block $rd (loop $rl
    (br_if $rd (i32.gt_s (local.get $r) (local.get $r1)))
    (local.set $c (local.get $c0))
    (block $cd (loop $cl
      (br_if $cd (i32.gt_s (local.get $c) (local.get $c1)))
      (local.set $cell (i32.load8_u (i32.add (global.get $BRICKS_OFFSET)
        (i32.add (i32.mul (local.get $r) (global.get $BRICK_COLS)) (local.get $c)))))
      (if (local.get $cell)
        (then
          (local.set $cx0 (i32.add (global.get $BRICK_ORIGIN_X) (i32.mul (local.get $c) (global.get $BRICK_W))))
          (local.set $cy0 (i32.add (global.get $BRICK_ORIGIN_Y) (i32.mul (local.get $r) (global.get $BRICK_H))))
          (local.set $dx (i32.sub (call $min (local.get $bx1) (i32.add (local.get $cx0) (global.get $BRICK_W)))
                                  (call $max (local.get $bx0) (local.get $cx0))))
          (local.set $dy (i32.sub (call $min (local.get $by1) (i32.add (local.get $cy0) (global.get $BRICK_H)))
                                  (call $max (local.get $by0) (local.get $cy0))))
          (if (i32.and (i32.gt_s (local.get $dx) (i32.const 0)) (i32.gt_s (local.get $dy) (i32.const 0)))
            (then
              (local.set $area (i64.mul (i64.extend_i32_s (local.get $dx)) (i64.extend_i32_s (local.get $dy))))
              (if (i64.gt_s (local.get $area) (local.get $best))
                (then (local.set $best (local.get $area))
                      (local.set $br (local.get $r))
                      (local.set $bc (local.get $c))))))))
      (local.set $c (i32.add (local.get $c) (i32.const 1)))
      (br $cl)))
    (local.set $r (i32.add (local.get $r) (i32.const 1)))
    (br $rl)))

  (if (i64.eqz (local.get $best)) (then (return)))

  ;; ---- resolve on the chosen brick ----
  (local.set $cx0 (i32.add (global.get $BRICK_ORIGIN_X) (i32.mul (local.get $bc) (global.get $BRICK_W))))
  (local.set $cx1 (i32.add (local.get $cx0) (global.get $BRICK_W)))
  (local.set $cy0 (i32.add (global.get $BRICK_ORIGIN_Y) (i32.mul (local.get $br) (global.get $BRICK_H))))
  (local.set $cy1 (i32.add (local.get $cy0) (global.get $BRICK_H)))
  (local.set $vx (i32.load (global.get $BALL_VX)))
  (local.set $vy (i32.load (global.get $BALL_VY)))
  (local.set $fromLeft (i32.lt_s (local.get $x) (i32.add (local.get $cx0) (i32.shr_u (global.get $BRICK_W) (i32.const 1)))))
  (local.set $above    (i32.lt_s (local.get $y) (i32.add (local.get $cy0) (i32.shr_u (global.get $BRICK_H) (i32.const 1)))))
  (local.set $penx (select (i32.sub (local.get $bx1) (local.get $cx0)) (i32.sub (local.get $cx1) (local.get $bx0)) (local.get $fromLeft)))
  (local.set $peny (select (i32.sub (local.get $by1) (local.get $cy0)) (i32.sub (local.get $cy1) (local.get $by0)) (local.get $above)))
  (if (i32.eqz (local.get $vx)) (then (local.set $penx (i32.const 0x7fffffff))))
  (if (i32.eqz (local.get $vy)) (then (local.set $peny (i32.const 0x7fffffff))))
  ;; Which axis was the ball's first contact? An axis only counts if the ball is moving INTO the brick on it (a ball already
  ;; moving away on an axis cannot have hit the brick on that axis). If both axes qualify, compare how long ago each overlap began:
  ;; time = penetration / |velocity|, and the axis with the smaller time is the one entered last, i.e. the face that was hit.
  ;; Cross-multiplied in i64 (no division): penx / |vx| <= peny / |vy|  <=>  penx * |vy| <= peny * |vx|. Equal times: an exact
  ;; corner, both axes. If neither qualifies (ball started inside the brick, moving away) the smaller raw penetration decides.
  (local.set $inx (i32.and (i32.ne (local.get $vx) (i32.const 0))
    (select (i32.gt_s (local.get $vx) (i32.const 0)) (i32.lt_s (local.get $vx) (i32.const 0)) (local.get $fromLeft))))
  (local.set $iny (i32.and (i32.ne (local.get $vy) (i32.const 0))
    (select (i32.gt_s (local.get $vy) (i32.const 0)) (i32.lt_s (local.get $vy) (i32.const 0)) (local.get $above))))
  (if (i32.and (local.get $inx) (local.get $iny))
    (then
      (local.set $lhs (i64.mul (i64.extend_i32_s (local.get $penx)) (i64.extend_i32_s (call $abs (local.get $vy)))))
      (local.set $rhs (i64.mul (i64.extend_i32_s (local.get $peny)) (i64.extend_i32_s (call $abs (local.get $vx)))))
      (local.set $flipx (i64.le_s (local.get $lhs) (local.get $rhs)))
      (local.set $flipy (i64.le_s (local.get $rhs) (local.get $lhs))))
    (else
      (if (i32.or (local.get $inx) (local.get $iny))
        (then (local.set $flipx (local.get $inx)) (local.set $flipy (local.get $iny)))
        (else
          (local.set $flipx (i32.le_s (local.get $penx) (local.get $peny)))
          (local.set $flipy (i32.le_s (local.get $peny) (local.get $penx)))))))

  (if (local.get $flipx)
    (then
      (if (local.get $fromLeft)
        (then (local.set $x (i32.sub (local.get $cx0) (local.get $h)))
              (local.set $vx (i32.sub (i32.const 0) (call $abs (local.get $vx)))))
        (else (local.set $x (i32.add (local.get $cx1) (local.get $h)))
              (local.set $vx (call $abs (local.get $vx)))))))
  (if (local.get $flipy)
    (then
      (if (local.get $above)
        (then (local.set $y (i32.sub (local.get $cy0) (local.get $h)))
              (local.set $vy (i32.sub (i32.const 0) (call $abs (local.get $vy)))))
        (else (local.set $y (i32.add (local.get $cy1) (local.get $h)))
              (local.set $vy (call $abs (local.get $vy)))))))
  (i32.store (global.get $BALL_X) (local.get $x))
  (i32.store (global.get $BALL_Y) (local.get $y))
  (i32.store (global.get $BALL_VX) (local.get $vx))
  (i32.store (global.get $BALL_VY) (local.get $vy))

  ;; ---- damage ----
  (local.set $addr (i32.add (global.get $BRICKS_OFFSET)
    (i32.add (i32.mul (local.get $br) (global.get $BRICK_COLS)) (local.get $bc))))
  (local.set $cell (i32.load8_u (local.get $addr)))
  (local.set $type (i32.shr_u (local.get $cell) (i32.const 4)))
  (call $emit (global.get $EVT_BRICK_HIT))
  (if (i32.eq (local.get $type) (global.get $BRICK_INDESTRUCTIBLE)) (then (return)))
  (local.set $hits (i32.sub (i32.and (local.get $cell) (i32.const 15)) (i32.const 1)))
  (if (local.get $hits)
    (then (i32.store8 (local.get $addr) (i32.or (i32.shl (local.get $type) (i32.const 4)) (local.get $hits))))
    (else
      (i32.store8 (local.get $addr) (i32.const 0))
      (i32.store (global.get $STATE_BRICKS_LEFT) (i32.sub (i32.load (global.get $STATE_BRICKS_LEFT)) (i32.const 1)))
      (i32.store (global.get $STATE_SCORE)
        (i32.add (i32.load (global.get $STATE_SCORE))
                 (select (global.get $SCORE_TOUGH) (global.get $SCORE_NORMAL)
                         (i32.eq (local.get $type) (global.get $BRICK_TOUGH)))))
      (call $emit (global.get $EVT_BRICK_DESTROYED))
      (call $maybe_drop (i32.add (local.get $cx0) (i32.shr_u (global.get $BRICK_W) (i32.const 1)))
                         (i32.add (local.get $cy0) (i32.shr_u (global.get $BRICK_H) (i32.const 1)))))))
