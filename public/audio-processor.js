// Captures mic audio, downsamples to 16 kHz mono, converts to Int16 PCM,
// and posts ~128 ms chunks (2048 samples) to the main thread.
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000; // `sampleRate` is the AudioContext rate
    this.phase = 0;
    this.acc = 0;
    this.cnt = 0;
    this.size = 2048;
    this.buf = new Int16Array(this.size);
    this.len = 0;
    this.sumSq = 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;

    for (let i = 0; i < ch.length; i++) {
      this.acc += ch[i];
      this.cnt++;
      this.phase += 1;
      if (this.phase >= this.ratio) {
        const s = Math.max(-1, Math.min(1, this.acc / this.cnt));
        this.buf[this.len++] = s < 0 ? s * 32768 : s * 32767;
        this.sumSq += s * s;
        this.acc = 0;
        this.cnt = 0;
        this.phase -= this.ratio;

        if (this.len === this.size) {
          const level = Math.sqrt(this.sumSq / this.size);
          this.port.postMessage({ pcm: this.buf.buffer, level }, [this.buf.buffer]);
          this.buf = new Int16Array(this.size);
          this.len = 0;
          this.sumSq = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
