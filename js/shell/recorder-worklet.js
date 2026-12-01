/* OmniArchive — обработчик звука (AudioWorklet): собирает отсчёты микрофона пачками ~40 мс
 * и передаёт их в основной поток вместе с громкостью пачки. */
class OmniRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.max(128, Math.round(sampleRate / 25));
    this.buf = new Float32Array(this.size);
    this.n = 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.size) {
          let sum = 0;
          for (let k = 0; k < this.size; k++) sum += this.buf[k] * this.buf[k];
          const out = this.buf;
          this.port.postMessage({ samples: out, rms: Math.sqrt(sum / this.size) }, [out.buffer]);
          this.buf = new Float32Array(this.size);
          this.n = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('omni-recorder', OmniRecorder);
