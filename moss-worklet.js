// 音频线程：麦克风采集（重采样到 16 kHz PCM16，每 40 ms 一包）与播放队列
class MossCap extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / 16000; this.pos = 0; this.sum = 0; this.cnt = 0; this.buf = new Int16Array(640); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i]; this.cnt++; this.pos += 1;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        let v = this.sum / this.cnt; this.sum = 0; this.cnt = 0;
        v = v < -1 ? -1 : v > 1 ? 1 : v;
        this.buf[this.n++] = v < 0 ? v * 32768 : v * 32767;
        if (this.n === 640) { const out = this.buf; this.buf = new Int16Array(640); this.n = 0; this.port.postMessage(out.buffer, [out.buffer]); }
      }
    }
    return true;
  }
}
registerProcessor('moss-cap', MossCap);

class MossPlay extends AudioWorkletProcessor {
  constructor() {
    super(); this.q = [];
    this.port.onmessage = e => {
      const m = e.data;
      if (m.t === 'push') this.q.push({ id: m.id, run: m.run, d: new Float32Array(m.buf), o: 0 });
      else if (m.t === 'clear') {
        const head = this.q[0]; let played = 0;
        if (head && (m.run == null || head.run === m.run)) played = head.o;
        this.q = m.run == null ? [] : this.q.filter(c => c.run !== m.run);
        this.port.postMessage({ t: 'cleared', tag: m.tag, played });
      }
    };
  }
  process(_, outputs) {
    const out = outputs[0][0]; let i = 0;
    while (this.q.length) {
      const c = this.q[0];
      const n = Math.min(out.length - i, c.d.length - c.o);
      if (n > 0) { out.set(c.d.subarray(c.o, c.o + n), i); i += n; c.o += n; }
      if (c.o >= c.d.length) { this.q.shift(); this.port.postMessage({ t: 'done', id: c.id }); }
      else break;
    }
    return true;
  }
}
registerProcessor('moss-play', MossPlay);
