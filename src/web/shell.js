// The browser shell's loop, with no DOM so it can be tested in Node against the real engine.
// Its only calls into the engine are init(seed) once and tick(bits) at 60 Hz. It reads memory through EngineView
// and never writes it.
import { FixedStepper } from './clock.js';
import { InputState } from './input.js';
import { EngineView } from './view.js';

// Cosmetic flash colors for engine events (event ids are the engine's exported EVT_* constants).
const FLASHES = [['EVT_LIFE_LOST', '#ff2020'], ['EVT_POWERUP_CAUGHT', '#30e0f0'], ['EVT_LEVEL_CLEAR', '#ffd040'], ['EVT_VICTORY', '#ffd040'], ['EVT_GAME_OVER', '#ff2020']];

export class Shell {
  constructor(exports, { seed }) {
    this.engine = exports;
    this.view = new EngineView(exports);
    this.input = new InputState();
    this.stepper = new FixedStepper();
    this.active = true;          // false while the page is hidden or the window is not focused
    this.ticksSent = 0;
    this.lastSteps = 0;
    this.fx = { frames: 0, color: '#ffffff' };
    this.onEvents = null;        // optional (bits, tickIndexInFrame) callback, e.g. the audio layer; it only receives the flags
    this.state = null;
    exports.init(seed | 0);      // the one and only init: the engine starts a new game itself on ACTION from the title
    this.state = this.view.read();
  }

  /** Page hidden / window blurred: stop advancing time and drop held keys. Nothing is replayed on return. */
  setActive(active) {
    if (active === this.active) return;
    this.active = active;
    this.input.clear();
    this.stepper.reset();
  }

  /** One display frame at `now` ms. Runs 0..maxSteps engine ticks and returns the snapshot to draw. */
  frame(now) {
    let events = 0;
    this.lastSteps = 0;                                // engine ticks run by this frame (cosmetic effects advance by this)
    if (this.active) {
      const steps = this.stepper.advance(now);
      this.lastSteps = steps;
      for (let i = 0; i < steps; i++) {
        this.engine.tick(this.input.sample());
        this.ticksSent++;
        const ev = this.view.i32('STATE_EVENTS');      // flags last one tick, so read them right after each tick
        events |= ev;                                  // (OR-ed for the cosmetic flash across this frame's ticks)
        if (ev && this.onEvents) this.onEvents(ev, i);
      }
    }
    const st = this.view.read();
    st.events = events | st.events;
    this.updateFlash(events);
    this.state = st;
    return st;
  }

  updateFlash(events) {
    if (this.fx.frames > 0) this.fx.frames--;
    for (const [name, color] of FLASHES) {
      if (events & this.view.O[name]) { this.fx.frames = 14; this.fx.color = color; break; }
    }
  }
}
