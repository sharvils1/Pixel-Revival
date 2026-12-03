// Keyboard -> engine input bits. No gameplay here: this only turns physical keys into the four bits the engine
// reads (LEFT=1, RIGHT=2, ACTION=4, PAUSE=8). The engine itself turns ACTION and PAUSE into edges by comparing
// consecutive ticks, so what matters is that every physical press and release reaches the engine on some tick.
export const LEFT = 1, RIGHT = 2, ACTION = 4, PAUSE = 8;

export const KEY_BITS = {
  ArrowLeft: LEFT, KeyA: LEFT,
  ArrowRight: RIGHT, KeyD: RIGHT,
  Space: ACTION, Enter: ACTION,
  KeyP: PAUSE, Escape: PAUSE,
};
// Keys that must not scroll or otherwise act on the page while the game has focus.
const SWALLOW = new Set([...Object.keys(KEY_BITS), 'ArrowUp', 'ArrowDown']);
const MAX_QUEUE = 8;

export class InputState {
  constructor() {
    this.held = 0;       // bits for keys currently down
    this.queue = [];     // every distinct held-state since the last tick, oldest first (one per tick)
  }

  /** Returns true when the event was a game key (the caller then calls preventDefault). */
  keydown(e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return false;
    const bit = KEY_BITS[e.code];
    if (bit !== undefined) this.change(this.held | bit);
    return SWALLOW.has(e.code);
  }

  keyup(e) {
    const bit = KEY_BITS[e.code];
    if (bit !== undefined) this.change(this.held & ~bit);
    return SWALLOW.has(e.code);
  }

  change(next) {
    if (next === this.held) return;          // key repeat, or two keys for the same bit
    this.held = next;
    this.queue.push(next);
    if (this.queue.length > MAX_QUEUE) this.queue.shift();
  }

  /** Forget everything held and anything not yet delivered (window blur, tab hidden). Nothing is replayed afterwards. */
  clear() { this.held = 0; this.queue.length = 0; }

  /**
   * The bits for the next engine tick. Every press and release is delivered on its own tick, in order, so a tap
   * shorter than a frame still gives the engine exactly one rising edge, and a quick release-and-press gives two.
   */
  sample() {
    return this.queue.length ? this.queue.shift() : this.held;
  }
}
