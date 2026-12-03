;; xorshift32 (shifts 13, 17, 5). State lives in STATE_RNG and is never 0.
;; Advances the state and returns the new value.
(func $rng_next (export "rng_next") (result i32)
  (local $x i32)
  (local.set $x (i32.load (global.get $STATE_RNG)))
  (local.set $x (i32.xor (local.get $x) (i32.shl   (local.get $x) (i32.const 13))))
  (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
  (local.set $x (i32.xor (local.get $x) (i32.shl   (local.get $x) (i32.const 5))))
  (i32.store (global.get $STATE_RNG) (local.get $x))
  (local.get $x))
