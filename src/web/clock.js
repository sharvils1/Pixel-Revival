// Fixed-timestep accumulator: converts display frame times into a whole number of 60 Hz engine ticks.
// The simulation speed never depends on the display refresh rate.
export const TICK_HZ = 60;
export const TICK_MS = 1000 / TICK_HZ;

export class FixedStepper {
  /**
   * @param maxFrameMs  longest frame time that is believed (a slow frame or a background tab is clamped to this)
   * @param maxSteps    most ticks run for one frame, so a slow device cannot fall into a catch-up spiral
   */
  constructor({ maxFrameMs = 100, maxSteps = 5 } = {}) {
    this.maxFrameMs = maxFrameMs;
    this.maxSteps = maxSteps;
    this.reset();
  }

  /** Forget the previous timestamp and any stored time (start, focus regained, tab shown again). */
  reset() {
    this.last = null;
    this.acc = 0;
  }

  /** Number of engine ticks to run for the frame that starts at `now` (ms, any monotonic clock). */
  advance(now) {
    if (this.last === null) { this.last = now; return 0; }
    const dt = Math.min(Math.max(now - this.last, 0), this.maxFrameMs);
    this.last = now;
    this.acc += dt;
    let steps = Math.floor(this.acc / TICK_MS + 1e-9);
    this.acc -= steps * TICK_MS;
    if (steps > this.maxSteps) {          // never catch up more than maxSteps ticks, and drop the surplus time
      steps = this.maxSteps;
      this.acc = 0;
    }
    if (this.acc < 0) this.acc = 0;
    return steps;
  }
}
