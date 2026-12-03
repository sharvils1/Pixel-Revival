;; Reset all mutable state (STATE..BRICKS) and seed the PRNG.
;; Seed 0 would lock xorshift32 at 0 forever, so it is replaced by 0x9E3779B9.
;; Zeroed state means screen = TITLE and no previous input.
(func (export "init") (param $seed i32)
  (memory.fill (i32.const 0) (i32.const 0) (global.get $CLEAR_END))
  (if (i32.eqz (local.get $seed))
    (then (local.set $seed (i32.const 0x9E3779B9))))
  (i32.store (global.get $STATE_RNG) (local.get $seed))
  (call $game_reset))

;; Advance one 1/60 s step. `input` is a bitmask (LEFT=1 RIGHT=2 ACTION=4 PAUSE=8).
;; ACTION and PAUSE are edge-triggered: they act only on the tick where the bit
;; goes from 0 to 1 (pressed = input & ~previous input).
(func (export "tick") (param $input i32)
  (local $pressed i32)
  (local $screen i32)
  (local.set $input (i32.and (local.get $input) (i32.const 15)))
  (local.set $pressed
    (i32.and (local.get $input)
             (i32.xor (i32.load (global.get $STATE_PREV_INPUT)) (i32.const -1))))
  (i32.store (global.get $STATE_PREV_INPUT) (local.get $input))
  (i32.store (global.get $STATE_EVENTS) (i32.const 0))
  (i32.store (global.get $STATE_TICK)
    (i32.add (i32.load (global.get $STATE_TICK)) (i32.const 1)))

  (local.set $screen (i32.load (global.get $STATE_SCREEN)))
  (call $step_screen (local.get $screen) (local.get $pressed))
  (if (i32.eq (local.get $screen) (global.get $SCREEN_LEVEL_CLEAR)) (then (call $level_clear_tick)))
  ;; Movement uses the raw held bits, not $pressed, and the screen after any transition.
  (call $paddle_update (local.get $input))
  (call $powerups_update)
  ;; Launch needs a fresh ACTION press while the screen was PLAYING before this tick.
  (if (i32.eq (i32.load (global.get $STATE_SCREEN)) (global.get $SCREEN_PLAYING))
    (then (call $ball_update
      (i32.and (i32.eq (local.get $screen) (global.get $SCREEN_PLAYING))
               (i32.ne (i32.and (local.get $pressed) (global.get $IN_ACTION)) (i32.const 0))))))
  (call $check_level_clear))

;; Screen transitions. Any (screen, edge) pair not listed here is ignored.
;;   TITLE     + ACTION -> PLAYING
;;   PLAYING   + PAUSE  -> PAUSED
;;   PAUSED    + PAUSE  -> PLAYING
;;   GAME_OVER + ACTION -> TITLE
;;   VICTORY   + ACTION -> TITLE
;;   LEVEL_CLEAR: no input transitions; after 60 ticks it loads the next level and returns to PLAYING (60_levels.wat)
;;   PLAYING -> LEVEL_CLEAR / VICTORY when the last destructible brick is destroyed (60_levels.wat)
(func $step_screen (param $screen i32) (param $pressed i32)
  (local $action i32)
  (local $pause i32)
  (local.set $action (i32.ne (i32.and (local.get $pressed) (global.get $IN_ACTION)) (i32.const 0)))
  (local.set $pause  (i32.ne (i32.and (local.get $pressed) (global.get $IN_PAUSE))  (i32.const 0)))

  (if (i32.eq (local.get $screen) (global.get $SCREEN_TITLE))
    (then (if (local.get $action)
      (then (call $game_reset)
            (i32.store (global.get $STATE_SCREEN) (global.get $SCREEN_PLAYING))))))
  (if (i32.eq (local.get $screen) (global.get $SCREEN_PLAYING))
    (then (if (local.get $pause)
      (then (i32.store (global.get $STATE_SCREEN) (global.get $SCREEN_PAUSED))))))
  (if (i32.eq (local.get $screen) (global.get $SCREEN_PAUSED))
    (then (if (local.get $pause)
      (then (i32.store (global.get $STATE_SCREEN) (global.get $SCREEN_PLAYING))))))
  (if (i32.or (i32.eq (local.get $screen) (global.get $SCREEN_GAME_OVER))
              (i32.eq (local.get $screen) (global.get $SCREEN_VICTORY)))
    (then (if (local.get $action)
      (then (i32.store (global.get $STATE_SCREEN) (global.get $SCREEN_TITLE)))))))
