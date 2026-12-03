;; Game-level state: events, lives, new-game reset.

;; Set an event flag for the current tick.
(func $emit (param $bit i32)
  (i32.store (global.get $STATE_EVENTS)
    (i32.or (i32.load (global.get $STATE_EVENTS)) (local.get $bit))))

;; Clear temporary effects and falling capsules: Wide Paddle (width back to base, center kept) and Slow Ball timers
;; stop, and all capsules disappear. Used on life loss, level change and new game. The ball is reset separately.
(func $effects_reset
  (i32.store (global.get $PADDLE_WIDE_TIMER) (i32.const 0))
  (i32.store (global.get $STATE_SLOW_TIMER) (i32.const 0))
  (call $paddle_set_width (global.get $PADDLE_BASE_W))
  (call $caps_clear))
;; Start a new game: score, lives, paddle, ball, effects and events. Deliberately NOT reset here:
;;   - the PRNG state (the stream continues from init(seed), so a seed plus an input script stays deterministic),
;;   - STATE_PREV_INPUT (so an ACTION still held from the press that started the game is not a new edge),
;;   - STATE_TICK (total ticks since init) and STATE_SCREEN (the caller sets it).
(func $game_reset
  (i32.store (global.get $STATE_EVENTS) (i32.const 0))
  (i32.store (global.get $STATE_SCORE) (i32.const 0))
  (i32.store (global.get $STATE_LIVES) (global.get $LIVES_START))
  (call $paddle_reset)
  (call $effects_reset)
  (i32.store (global.get $STATE_LEVEL_TIMER) (i32.const 0))
  (call $level_load (i32.const 0))                ;; a new game always starts on level 1
  (call $ball_reset))

;; The ball left through the bottom. Costs exactly one life. Called once, at the moment the ball becomes EXITED.
(func $lose_life
  (local $lives i32)
  (local.set $lives (i32.sub (i32.load (global.get $STATE_LIVES)) (i32.const 1)))
  (i32.store (global.get $STATE_LIVES) (local.get $lives))
  (call $emit (global.get $EVT_LIFE_LOST))
  (call $effects_reset)
  (if (i32.le_s (local.get $lives) (i32.const 0))
    (then
      (i32.store (global.get $STATE_LIVES) (i32.const 0))
      (i32.store (global.get $STATE_SCREEN) (global.get $SCREEN_GAME_OVER))
      (call $emit (global.get $EVT_GAME_OVER)))     ;; ball stays EXITED and frozen
    (else
      (call $ball_reset))))                         ;; stuck above the paddle; ACTION launches again
