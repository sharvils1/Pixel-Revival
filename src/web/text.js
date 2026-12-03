// Text rendering for the presentation layer.
//
// The game canvas is 320x240 and is scaled up with nearest-neighbor filtering, so any text drawn on it would be
// blurry or blocky in an uneven way. Text (and the round ball) therefore go on a second canvas stacked on top of it,
// whose backing store is sized in DEVICE pixels (CSS width x devicePixelRatio). Game coordinates stay logical
// (320x240): the layer only multiplies them by `scale` = deviceWidth / 320.
//
// The font is a built-in 5x7 pixel font drawn as filled squares, so nothing is loaded from a file. The square size
// ("cell") is a whole number of device pixels, so every glyph edge lands exactly on a device pixel at any DPR:
// text stays sharp at 1x, 1.25x, 2x, 3x... Presentation only; it never reads or writes engine state.
export const FIELD_W = 320, FIELD_H = 240;
export const GLYPH_W = 5, GLYPH_H = 7, ADVANCE = 6;      // 5 columns + 1 column of spacing
const G = (s) => s.split(' ');
const FONT = {
  A: G('.###. #...# #...# ##### #...# #...# #...#'), B: G('####. #...# #...# ####. #...# #...# ####.'),
  C: G('.###. #...# #.... #.... #.... #...# .###.'), D: G('####. #...# #...# #...# #...# #...# ####.'),
  E: G('##### #.... #.... ####. #.... #.... #####'), F: G('##### #.... #.... ####. #.... #.... #....'),
  G: G('.###. #...# #.... #.### #...# #...# .####'), H: G('#...# #...# #...# ##### #...# #...# #...#'),
  I: G('.###. ..#.. ..#.. ..#.. ..#.. ..#.. .###.'), J: G('..### ...#. ...#. ...#. ...#. #..#. .##..'),
  K: G('#...# #..#. #.#.. ##... #.#.. #..#. #...#'), L: G('#.... #.... #.... #.... #.... #.... #####'),
  M: G('#...# ##.## #.#.# #.#.# #...# #...# #...#'), N: G('#...# ##..# #.#.# #..## #...# #...# #...#'),
  O: G('.###. #...# #...# #...# #...# #...# .###.'), P: G('####. #...# #...# ####. #.... #.... #....'),
  Q: G('.###. #...# #...# #...# #.#.# #..#. .##.#'), R: G('####. #...# #...# ####. #.#.. #..#. #...#'),
  S: G('.#### #.... #.... .###. ....# ....# ####.'), T: G('##### ..#.. ..#.. ..#.. ..#.. ..#.. ..#..'),
  U: G('#...# #...# #...# #...# #...# #...# .###.'), V: G('#...# #...# #...# #...# #...# .#.#. ..#..'),
  W: G('#...# #...# #...# #.#.# #.#.# ##.## #...#'), X: G('#...# #...# .#.#. ..#.. .#.#. #...# #...#'),
  Y: G('#...# #...# .#.#. ..#.. ..#.. ..#.. ..#..'), Z: G('##### ....# ...#. ..#.. .#... #.... #####'),
  0: G('.###. #...# #..## #.#.# ##..# #...# .###.'), 1: G('..#.. .##.. ..#.. ..#.. ..#.. ..#.. .###.'),
  2: G('.###. #...# ....# ...#. ..#.. .#... #####'), 3: G('####. ....# ....# .###. ....# ....# ####.'),
  4: G('...#. ..##. .#.#. #..#. ##### ...#. ...#.'), 5: G('##### #.... ####. ....# ....# #...# .###.'),
  6: G('..##. .#... #.... ####. #...# #...# .###.'), 7: G('##### ....# ...#. ..#.. .#... .#... .#...'),
  8: G('.###. #...# #...# .###. #...# #...# .###.'), 9: G('.###. #...# #...# .#### ....# ...#. .##..'),
  ' ': G('..... ..... ..... ..... ..... ..... .....'), '/': G('....# ....# ...#. ..#.. .#... #.... #....'),
  '.': G('..... ..... ..... ..... ..... .##.. .##..'), ',': G('..... ..... ..... ..... .##.. ..#.. .#...'),
  '!': G('..#.. ..#.. ..#.. ..#.. ..#.. ..... ..#..'), '+': G('..... ..#.. ..#.. ##### ..#.. ..#.. .....'),
  '-': G('..... ..... ..... ##### ..... ..... .....'), ':': G('..... .##.. .##.. ..... .##.. .##.. .....'),
  '(': G('...#. ..#.. .#... .#... .#... ..#.. ...#.'), ')': G('.#... ..#.. ...#. ...#. ...#. ..#.. .#...'),
  '?': G('.###. #...# ....# ...#. ..#.. ..... ..#..'), "'": G('..#.. ..#.. .#... ..... ..... ..... .....'),
  '<': G('...#. ..#.. .#... #.... .#... ..#.. ...#.'), '>': G('.#... ..#.. ...#. ....# ...#. ..#.. .#...'),
};
/** Rows of a glyph as strings of '#' and '.'. Unknown characters draw as '?'; lowercase draws as uppercase. */
export function hasGlyph(ch) { return ch in FONT || String(ch).toUpperCase() in FONT; }
export function glyph(ch) { return FONT[ch] ?? FONT[String(ch).toUpperCase()] ?? FONT['?']; }
/** The size in device pixels of one font square for text whose capital letters are `size` logical px tall. Always a whole number >= 1. */
export function cellSize(size, scale) { return Math.max(1, Math.round((size * scale) / GLYPH_H)); }
/** Width and height in device pixels that `s` takes up (exact: made of whole cells). With `maxWidth` (logical px) the cell shrinks until the text fits. */
export function textMetrics(s, size, scale, maxWidth = Infinity) {
  let cell = cellSize(size, scale);
  const n = String(s).length;
  while (cell > 1 && n && (n * ADVANCE - 1) * cell > maxWidth * scale) cell--;
  return { cell, width: n ? (n * ADVANCE - 1) * cell : 0, height: GLYPH_H * cell };
}
/** Backing-store size for a canvas that is shown `cssWidth` CSS px wide on a display with `dpr` device pixels per CSS pixel. */
export function deviceSize(cssWidth, dpr) {
  const d = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const width = Math.max(FIELD_W, Math.round(cssWidth * d));
  const height = Math.round((width * FIELD_H) / FIELD_W);
  return { width, height, scale: width / FIELD_W };
}
/** The same call shape as TextLayer, for a plain 2D context (used when no device-resolution layer exists, e.g. in tests). */
export class LegacyText {
  constructor(ctx) { this.ctx = ctx; }
  text(s, x, y, size, color, align = 'center', opts = {}) {
    const c = this.ctx;
    c.font = `bold ${size}px monospace`; c.textAlign = align; c.textBaseline = 'middle';
    if (opts.shadow) { c.fillStyle = '#000010'; c.fillText(s, Math.round(x) + 1, Math.round(y) + 1); }
    c.fillStyle = color;
    c.fillText(s, x, y);
  }
}
/** A canvas whose backing store is in device pixels. All coordinates passed in are logical (320x240). */
export class TextLayer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.scale = 1;
    this.ox = 0; this.oy = 0;
    this.drawn = 0;                     // glyph squares drawn in the last frame (diagnostics)
    this.resize(canvas.width, 1);
  }
  /** Match the CSS size and pixel ratio. Returns true when the backing store changed. */
  resize(cssWidth, dpr) {
    const { width, height, scale } = deviceSize(cssWidth, dpr);
    this.scale = scale;
    this.dpr = dpr;
    if (this.canvas.width === width && this.canvas.height === height) return false;
    this.canvas.width = width; this.canvas.height = height;
    return true;
  }
  /** Start a frame: clear, and apply the same shake offset the game canvas uses. Logical units drawn afterwards are scaled. */
  begin(ox = 0, oy = 0) {
    const c = this.ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    c.globalAlpha = 1;
    c.setTransform(this.scale, 0, 0, this.scale, ox * this.scale, oy * this.scale);
    this.ox = ox; this.oy = oy;
    this.drawn = 0;
  }
  /**
   * Draw `s` with its vertical middle at logical y. align: 'left' | 'center' | 'right' relative to x.
   * opts: { alpha, glow: color, shadow: bool, maxWidth: logical px the text may not exceed }.
   */
  text(s, x, y, size, color, align = 'center', opts = {}) {
    s = String(s);
    if (!s) return;
    const c = this.ctx, k = this.scale;
    const { cell, width, height } = textMetrics(s, size, k, opts.maxWidth);
    let px = Math.round((x + this.ox) * k);
    if (align === 'center') px -= Math.floor(width / 2); else if (align === 'right') px -= width;
    const py = Math.round((y + this.oy) * k - height / 2);
    c.save();
    c.setTransform(1, 0, 0, 1, 0, 0);                       // device pixels from here on
    if (opts.alpha !== undefined) c.globalAlpha = opts.alpha;
    if (opts.shadow) { this.paint(s, px + cell, py + cell, cell, '#000010'); }
    if (opts.glow) { c.shadowColor = opts.glow; c.shadowBlur = Math.max(2, cell * 2); }
    this.paint(s, px, py, cell, color);
    c.restore();
  }
  paint(s, px, py, cell, color) {
    const c = this.ctx;
    c.fillStyle = color;
    c.beginPath();
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const rows = glyph(s[i]);
      const gx = px + i * ADVANCE * cell;
      for (let r = 0; r < GLYPH_H; r++) {
        const row = rows[r];
        for (let q = 0; q < GLYPH_W; q++) if (row[q] === '#') { c.rect(gx + q * cell, py + r * cell, cell, cell); n++; }
      }
    }
    c.fill();
    this.drawn += n;
  }
}
