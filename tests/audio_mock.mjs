// A controllable AudioContext double (shared by the audio and music tests). Same double as used in t12_audio.test.mjs.
class Param {
  constructor() { this.value = 0; this.calls = []; }
  setValueAtTime(v, t) { this.calls.push(['set', v, t]); return this; }
  linearRampToValueAtTime(v, t) { this.calls.push(['lin', v, t]); return this; }
  exponentialRampToValueAtTime(v, t) { this.calls.push(['exp', v, t]); return this; }
}
export function makeContextClass({ startState = 'suspended', failCreate = false, failResume = false } = {}) {
  const log = { contexts: [], created: {}, live: new Set(), resumeCalls: 0, suspendCalls: 0, starts: [], maxLive: 0 };
  class Ctx {
    constructor() {
      if (failCreate) throw new Error('blocked');
      this.state = startState; this.currentTime = 0; this.sampleRate = 8000; this.destination = { kind: 'destination' };
      log.contexts.push(this); this.nodes = [];
    }
    track(kind, node) {
      node.kind = kind; node.connections = new Set(); node.disconnected = false;
      node.connect = (to) => { node.connections.add(to); return to; };
      node.disconnect = () => { node.connections.clear(); node.disconnected = true; log.live.delete(node); };
      log.created[kind] = (log.created[kind] ?? 0) + 1;
      if (['oscillator', 'gain', 'noise', 'filter'].includes(kind)) { log.live.add(node); log.maxLive = Math.max(log.maxLive, log.live.size); }
      this.nodes.push(node);
      return node;
    }
    createGain() { return this.track('gain', { gain: new Param() }); }
    createDynamicsCompressor() { return this.track('compressor', { threshold: new Param(), knee: new Param(), ratio: new Param(), attack: new Param(), release: new Param() }); }
    createBiquadFilter() { return this.track('filter', { type: '', frequency: new Param() }); }
    createBuffer(ch, len, rate) { const d = new Float32Array(len); return { length: len, sampleRate: rate, getChannelData: () => d }; }
    createOscillator() {
      const n = this.track('oscillator', { type: 'sine', frequency: new Param(), onended: null, startAt: null, stopAt: null });
      n.start = (t) => { n.startAt = t; log.starts.push({ kind: 'oscillator', t, node: n }); };
      n.stop = (t = this.currentTime) => { if (n.startAt === null) throw new Error('stop before start'); n.stopAt = t; };
      return n;
    }
    createBufferSource() {
      const n = this.track('noise', { buffer: null, onended: null, startAt: null, stopAt: null });
      n.start = (t) => { n.startAt = t; log.starts.push({ kind: 'noise', t, node: n }); };
      n.stop = (t = this.currentTime) => { if (n.startAt === null) throw new Error('stop before start'); n.stopAt = t; };
      return n;
    }
    resume() { log.resumeCalls++; if (failResume) return Promise.reject(new Error('blocked')); this.state = 'running'; return Promise.resolve(); }
    suspend() { log.suspendCalls++; this.state = 'suspended'; return Promise.resolve(); }
    /** Move the clock: every source whose stop time has passed fires `onended`, like a real context. */
    advance(seconds) {
      this.currentTime += seconds;
      for (const n of [...this.nodes]) {
        if ((n.kind === 'oscillator' || n.kind === 'noise') && n.stopAt !== null && n.stopAt <= this.currentTime && n.onended) { const f = n.onended; n.onended = null; f(); }
      }
    }
  }
  return { Ctx, log };
}

