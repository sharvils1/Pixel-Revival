// Persistent high score. The engine owns the score; this module only REMEMBERS the best value the engine has reported
// (read from memory by the shell) in the browser's localStorage. It never writes engine state.
// If localStorage is missing, blocked, full or holds junk, the high score still works for the current page session.
export const STORAGE_KEY = 'pixelRevival.highScore';
const MAX = 2147483647;                // the engine's score is a 32-bit signed integer

/** The page's localStorage, or null if the browser does not offer it (some privacy modes throw on access). */
export function browserStorage() {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

/** A stored value is accepted only if it is a plain non-negative integer string that fits the engine's score. */
export function parseStored(raw) {
  if (typeof raw !== 'string' || !/^\d{1,10}$/.test(raw)) return 0;
  const n = Number(raw);
  return n <= MAX ? n : 0;
}

export class HighScore {
  /** @param storage an object with getItem/setItem (localStorage), or null/undefined when unavailable */
  constructor(storage) {
    this.storage = storage ?? null;
    this.persistent = false;            // true while the last read or write of the store worked
    this.best = 0;
    this.record = false;                // the current game has beaten the stored best
    try {
      if (!this.storage) throw new Error('no storage');
      this.best = parseStored(this.storage.getItem(STORAGE_KEY));
      this.persistent = true;
    } catch { this.best = 0; this.persistent = false; }
  }

  /**
   * Called every frame with the engine's snapshot. Raises the best score when the engine's score exceeds it and saves it,
   * so the record survives closing the tab in the middle of a game. A new game (score back to 0 while playing) clears the
   * "new record" flag.
   */
  observe(st) {
    if (st.screenName === 'PLAYING' && st.score === 0) this.record = false;
    if (Number.isSafeInteger(st.score) && st.score > this.best && st.score <= MAX) {
      this.best = st.score;
      this.record = true;
      this.save();
    }
  }

  save() {
    if (!this.storage) { this.persistent = false; return; }
    try { this.storage.setItem(STORAGE_KEY, String(this.best)); this.persistent = true; } catch { this.persistent = false; }
  }
}
