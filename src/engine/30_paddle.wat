;; Paddle: initialization and movement. All values are 16.16 fixed point.

;; Centered at the start position, base width, no effects.
(func $paddle_reset
  (i32.store (global.get $PADDLE_W) (global.get $PADDLE_BASE_W))
  (i32.store (global.get $PADDLE_TARGET_W) (global.get $PADDLE_BASE_W))
  (i32.store (global.get $PADDLE_Y) (global.get $PADDLE_START_Y))
  ;; x = (FIELD_W - w) / 2, computed in fixed point
  (i32.store (global.get $PADDLE_X)
    (i32.shr_u
      (i32.sub (i32.shl (global.get $FIELD_W) (global.get $FP_SHIFT))
               (i32.load (global.get $PADDLE_W)))
      (i32.const 1))))

;; Move by PADDLE_SPEED toward the held direction, then clamp so the whole paddle
;; stays inside [0, FIELD_W]. `held` is the raw masked input (NOT the pressed edges).
;; LEFT and RIGHT together cancel. Does nothing unless the screen is PLAYING.
(func $paddle_update (param $held i32)
  (local $x i32)
  (local $max i32)
  (local $dir i32)
  (if (i32.ne (i32.load (global.get $STATE_SCREEN)) (global.get $SCREEN_PLAYING))
    (then (return)))
  (local.set $dir
    (i32.sub (i32.ne (i32.and (local.get $held) (global.get $IN_RIGHT)) (i32.const 0))
             (i32.ne (i32.and (local.get $held) (global.get $IN_LEFT))  (i32.const 0))))
  (local.set $max
    (i32.sub (i32.shl (global.get $FIELD_W) (global.get $FP_SHIFT))
             (i32.load (global.get $PADDLE_W))))
  (local.set $x
    (i32.add (i32.load (global.get $PADDLE_X))
             (i32.mul (local.get $dir) (global.get $PADDLE_SPEED))))
  (if (i32.lt_s (local.get $x) (i32.const 0)) (then (local.set $x (i32.const 0))))
  (if (i32.gt_s (local.get $x) (local.get $max)) (then (local.set $x (local.get $max))))
  (i32.store (global.get $PADDLE_X) (local.get $x)))
