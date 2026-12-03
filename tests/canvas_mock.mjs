// A recording CanvasRenderingContext2D double for Node tests. It keeps the drawing state that the renderer sets
// (fillStyle, globalAlpha, font, shadow...) and records every drawing call with the style that was active.
export function mockCtx(canvas = { width: 320, height: 240 }) {
  const calls = [];
  const stack = [];
  const gradient = (kind, args) => ({ kind, args, stops: [], addColorStop(o, c) { this.stops.push([o, c]); } });
  const ctx = {
    canvas, calls, fillStyle: '', strokeStyle: '', font: '', textAlign: '', textBaseline: '', globalAlpha: 1, lineWidth: 1,
    shadowColor: '', shadowBlur: 0, globalCompositeOperation: 'source-over', transform: [1, 0, 0, 1, 0, 0],
    fillRect(x, y, w, h) { calls.push({ op: 'rect', x, y, w, h, color: ctx.fillStyle, alpha: ctx.globalAlpha }); },
    clearRect(x, y, w, h) { calls.push({ op: 'clear', x, y, w, h }); },
    fillText(s, x, y) { calls.push({ op: 'text', s, x, y, color: ctx.fillStyle, alpha: ctx.globalAlpha, font: ctx.font }); },
    createLinearGradient(...a) { return gradient('linear', a); },
    createRadialGradient(...a) { const g = gradient('radial', a); calls.push({ op: 'radial', args: a, g }); return g; },
    beginPath() { calls.push({ op: 'beginPath' }); },
    rect(x, y, w, h) { calls.push({ op: 'pathRect', x, y, w, h, color: ctx.fillStyle, transform: [...ctx.transform] }); },
    arc(x, y, r, a0, a1) { calls.push({ op: 'arc', x, y, r, a0, a1 }); },
    fill() { calls.push({ op: 'fill', color: ctx.fillStyle, alpha: ctx.globalAlpha, shadowBlur: ctx.shadowBlur, shadowColor: ctx.shadowColor }); },
    clip() { calls.push({ op: 'clip' }); },
    save() { stack.push({ fillStyle: ctx.fillStyle, globalAlpha: ctx.globalAlpha, shadowBlur: ctx.shadowBlur, shadowColor: ctx.shadowColor, transform: [...ctx.transform] }); calls.push({ op: 'save' }); },
    restore() { Object.assign(ctx, stack.pop()); calls.push({ op: 'restore' }); },
    translate(x, y) { calls.push({ op: 'translate', x, y }); },
    setTransform(a, b, c, d, e, f) { ctx.transform = [a, b, c, d, e, f]; },
  };
  return ctx;
}
export function mockCanvas(width = 320, height = 240) {
  const canvas = { width, height };
  canvas.getContext = () => canvas.ctx ?? (canvas.ctx = mockCtx(canvas));
  return canvas;
}
