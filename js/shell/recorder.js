/* OmniArchive — запись голоса с микрофона.
 * Результат — WAV 16 кГц, моно, 16 бит: именно такой звук принимают модели распознавания речи.
 * Пока идёт запись, звук можно получать кусками (onChunk) — для текста по ходу речи.
 */
const TARGET_RATE = 16000;

/**
 * Включает микрофон и начинает запись.
 * onLevel(rms) — громкость ~25 раз в секунду (для индикатора), onLimit() — достигнут предел длины,
 * onChunk(pcm) — каждые ~40 мс новые отсчёты 16 кГц (Float32Array).
 * Возвращает { stop() → Promise<{ wav: Blob, seconds }>, cancel() }.
 */
export async function startRecording({ onLevel, onLimit, onChunk, maxSeconds = 120 } = {}) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    const err = new Error('Микрофон недоступен');
    err.name = 'NotFoundError';
    throw err;
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });

  let ctx;
  try {
    ctx = new AudioContext({ sampleRate: TARGET_RATE });
  } catch (e) {
    ctx = new AudioContext();                  // частоту приведём к 16 кГц при сохранении
  }

  let source, node, mute;
  try {
    await ctx.audioWorklet.addModule(new URL('./recorder-worklet.js', import.meta.url));
    source = ctx.createMediaStreamSource(stream);
    node = new AudioWorkletNode(ctx, 'omni-recorder', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    mute = ctx.createGain();
    mute.gain.value = 0;                       // в динамики ничего не идёт
    source.connect(node).connect(mute).connect(ctx.destination);
    if (ctx.state === 'suspended') await ctx.resume();
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    ctx.close().catch(() => {});
    throw e;
  }

  const rate = ctx.sampleRate;
  const limit = maxSeconds * rate;
  const chunks = [];
  const live = onChunk ? (rate === TARGET_RATE ? (x) => x : streamResampler(rate, TARGET_RATE)) : null;
  let total = 0, done = false, limited = false;

  node.port.onmessage = (e) => {
    if (done) return;
    const { samples, rms } = e.data;
    if (total < limit) {
      chunks.push(samples);
      if (live) { try { onChunk(live(samples)); } catch (err) { console.error(err); } }
    }
    total += samples.length;
    if (onLevel) onLevel(rms);
    if (total >= limit && !limited) { limited = true; if (onLimit) onLimit(); }
  };

  function release() {
    if (done) return;
    done = true;
    node.port.onmessage = null;
    try { source.disconnect(); node.disconnect(); mute.disconnect(); } catch (e) { /* уже отключено */ }
    stream.getTracks().forEach((t) => t.stop());
    ctx.close().catch(() => {});
  }

  return {
    async stop() {
      release();
      const pcm = merge(chunks, Math.min(total, limit));
      const out = rate === TARGET_RATE ? pcm : resample(pcm, rate, TARGET_RATE);
      return { wav: encodeWav(out, TARGET_RATE), seconds: out.length / TARGET_RATE };
    },
    cancel: release,
  };
}

function merge(chunks, length) {
  const out = new Float32Array(length);
  let off = 0;
  for (const c of chunks) {
    if (off >= length) break;
    const part = c.length > length - off ? c.subarray(0, length - off) : c;
    out.set(part, off);
    off += part.length;
  }
  return out;
}

/** То же понижение частоты для звука, приходящего кусками: остаток куска ждёт следующего. */
function streamResampler(from, to) {
  const ratio = from / to;
  let carry = new Float32Array(0), pos = 0;
  return (input) => {
    let buf = input;
    if (carry.length) { buf = new Float32Array(carry.length + input.length); buf.set(carry); buf.set(input, carry.length); }
    const out = [];
    for (;;) {
      const a = Math.floor(pos), b = Math.floor(pos + ratio);
      if (b > buf.length) break;
      let s = 0;
      for (let j = a; j < b; j++) s += buf[j];
      out.push(b > a ? s / (b - a) : buf[a] || 0);
      pos += ratio;
    }
    const used = Math.min(buf.length, Math.floor(pos));
    carry = buf.slice(used);
    pos -= used;
    return Float32Array.from(out);
  };
}

/** Понижение частоты усреднением — для речи этого достаточно. */
function resample(input, from, to) {
  const ratio = from / to;
  const n = Math.floor(input.length / ratio);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.min(input.length, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let j = a; j < b; j++) s += input[j];
    out[i] = b > a ? s / (b - a) : input[a] || 0;
  }
  return out;
}

function encodeWav(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF');
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);       // размер блока fmt
  v.setUint16(20, 1, true);        // PCM
  v.setUint16(22, 1, true);        // моно
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); // байт в секунду
  v.setUint16(32, 2, true);        // байт на отсчёт
  v.setUint16(34, 16, true);       // бит на отсчёт
  str(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0, o = 44; i < samples.length; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}
