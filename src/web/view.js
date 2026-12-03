// Read-only view of the WASM engine's memory for presentation. Everything here only READS: the engine is the sole
// writer of game state. Offsets and sizes come from the engine's exported constants, never from local copies.
export const SCREEN_NAMES = ['TITLE', 'PLAYING', 'PAUSED', 'LEVEL_CLEAR', 'GAME_OVER', 'VICTORY'];
const FP = 65536;

export class EngineView {
  /** @param exports the instance.exports object of engine.wasm (only `memory` and the exported constants are used) */
  constructor(exports) {
    this.memory = exports.memory;
    const O = {};
    for (const [name, v] of Object.entries(exports)) if (v instanceof WebAssembly.Global) O[name] = v.value;
    this.O = O;
    this.buf = null;
    this.refresh();
    this.layout = {
      cols: O.BRICK_COLS, rows: O.BRICK_ROWS,
      brickW: O.BRICK_W / FP, brickH: O.BRICK_H / FP, originX: O.BRICK_ORIGIN_X / FP, originY: O.BRICK_ORIGIN_Y / FP,
      fieldW: O.FIELD_W, fieldH: O.FIELD_H, fieldTop: O.FIELD_TOP, capW: O.CAP_W / FP, capH: O.CAP_H / FP, ballHalf: O.BALL_HALF / FP,
      paddleH: O.PADDLE_H / FP, ticksPerEffect: O.POWERUP_TICKS,
    };
    this.state = null;
  }

  refresh() {
    if (this.buf === this.memory.buffer) return;
    this.buf = this.memory.buffer;
    this.dv = new DataView(this.buf);
    this.bricks = new Uint8Array(this.buf, this.O.BRICKS_OFFSET, this.O.BRICKS_SIZE);   // read-only use
  }

  i32(name) { return this.dv.getInt32(this.O[name], true); }

  get memoryBytes() { return this.memory.buffer.byteLength; }

  /** A plain snapshot of everything the shell draws. Pixel values are converted from the engine's 16.16 format. */
  read() {
    this.refresh();
    const O = this.O, dv = this.dv;
    const caps = [];
    for (let i = 0; i < O.CAPS_COUNT; i++) {
      const a = O.CAPS_OFFSET + i * O.CAP_SIZE;
      if (dv.getInt32(a + O.CAP_ACTIVE, true)) {
        caps.push({ type: dv.getInt32(a + O.CAP_TYPE, true), x: dv.getInt32(a + O.CAP_X, true) / FP, y: dv.getInt32(a + O.CAP_Y, true) / FP });
      }
    }
    const screen = this.i32('STATE_SCREEN');
    const level = this.i32('STATE_LEVEL');
    this.state = {
      screen, screenName: SCREEN_NAMES[screen] ?? `?${screen}`,
      level: level + 1,                                   // shown 1-based; the engine counts from 0
      score: this.i32('STATE_SCORE'), lives: this.i32('STATE_LIVES'), tick: this.dv.getUint32(O.STATE_TICK, true),
      events: this.i32('STATE_EVENTS'), bricksLeft: this.i32('STATE_BRICKS_LEFT'), levelTimer: this.i32('STATE_LEVEL_TIMER'),
      wideTimer: this.i32('PADDLE_WIDE_TIMER'), slowTimer: this.i32('STATE_SLOW_TIMER'),
      paddle: { x: this.i32('PADDLE_X') / FP, y: this.i32('PADDLE_Y') / FP, w: this.i32('PADDLE_W') / FP, h: this.layout.paddleH },
      ball: { x: this.i32('BALL_X') / FP, y: this.i32('BALL_Y') / FP, mode: this.i32('BALL_STATE') },
      caps,
      bricks: this.bricks,
    };
    return this.state;
  }
}

/** The labelled values of the Assembly Proof panel. Every value is read from the engine or the loaded module. */
export function proofRows(view, st, info) {
  return [
    ['Gameplay engine', 'hand-written WAT'],
    ['Assembled with', 'WABT -> WASM'],
    ['Loaded module', `${info.wasmBytes} bytes`],
    ['WASM memory', `${view.memoryBytes} bytes (${view.memoryBytes / 65536} page)`],
    ['Engine tick', String(st.tick)],
    ['Screen', st.screenName],
    ['Level', `${st.level} of ${view.O.LEVEL_COUNT}`],
    ['Shell calls', 'init, tick'],
    ['Shell memory access', 'read only'],
    ['Ticks sent by shell', String(info.ticksSent)],
    ...(info.audioStatus === undefined ? [] : [['Sound', info.audioStatus]]),
    ...(info.musicStatus === undefined ? [] : [['Music', info.musicStatus]]),
    ...(info.highScoreText === undefined ? [] : [['High score', info.highScoreText]]),
  ];
}

