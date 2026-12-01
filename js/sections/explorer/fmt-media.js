/* OmniArchive · Проводник — картинки и звук, которые браузер сам не показывает (без DOM).
 *
 * PSD (сведённое изображение), TIFF (без сжатия, LZW, Deflate, PackBits), снимки RAW (крупнейшее
 * встроенное JPEG-превью), AIFF → WAV для проигрывания, MIDI → ноты для нотной ленты и синтезатора.
 * Картинки возвращаются как { width, height, rgba } (Uint8ClampedArray) — окно просмотра рисует их
 * на холсте; слишком большие уменьшаются при разборе (не больше maxPixels точек).
 */
import { inflate } from './fmt-core.js';

const MAX_PIXELS = 36e6;

function packBits(src, n) {
  const out = new Uint8Array(n);
  let i = 0, o = 0;
  while (o < n && i < src.length) {
    const h = src[i++];
    if (h < 128) { const len = Math.min(h + 1, n - o); out.set(src.subarray(i, i + len), o); i += h + 1; o += len; }
    else if (h > 128) { const len = Math.min(257 - h, n - o); out.fill(src[i++], o, o + len); o += len; }
  }
  return out;
}

const stepFor = (w, h, max) => Math.max(1, Math.ceil(Math.sqrt((w * h) / max)));

// ───────── PSD ─────────
export function decodePsd(u8, maxPixels = MAX_PIXELS) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8.length < 30 || dv.getUint32(0) !== 0x38425053 || dv.getUint16(4) !== 1) return null;
  const channels = dv.getUint16(12), height = dv.getUint32(14), width = dv.getUint32(18), depth = dv.getUint16(22), mode = dv.getUint16(24);
  if (!width || !height || (depth !== 8 && depth !== 16) || ![1, 3, 4].includes(mode)) return null;
  let p = 26;
  for (let i = 0; i < 3; i++) p += 4 + dv.getUint32(p);       // палитра, ресурсы, слои — пропускаем
  const comp = dv.getUint16(p);
  p += 2;
  if (comp > 1) return null;
  const bps = depth / 8, rowBytes = width * bps;
  const step = stepFor(width, height, maxPixels);
  const ow = Math.ceil(width / step), oh = Math.ceil(height / step);
  const planes = new Array(Math.min(channels, mode === 4 ? 5 : mode === 3 ? 4 : 2)).fill(null).map(() => new Uint8Array(ow * oh));
  const counts = comp === 1 ? channels * height : 0;
  let data = p + counts * 2;
  for (let ch = 0; ch < channels; ch++) {
    for (let y = 0; y < height; y++) {
      let row;
      if (comp === 1) {
        const len = dv.getUint16(p + (ch * height + y) * 2);
        if (ch < planes.length && y % step === 0) row = packBits(u8.subarray(data, data + len), rowBytes);
        data += len;
      } else {
        if (ch < planes.length && y % step === 0) row = u8.subarray(data, data + rowBytes);
        data += rowBytes;
      }
      if (!row) continue;
      const plane = planes[ch], base = (y / step) * ow;
      for (let x = 0, ox = 0; x < width; x += step, ox++) plane[base + ox] = row[x * bps];
    }
  }
  const rgba = new Uint8ClampedArray(ow * oh * 4);
  for (let i = 0; i < ow * oh; i++) {
    let r, g, b, a = 255;
    if (mode === 1) { r = g = b = planes[0][i]; if (planes[1]) a = planes[1][i]; }
    else if (mode === 3) { r = planes[0][i]; g = planes[1] ? planes[1][i] : r; b = planes[2] ? planes[2][i] : r; if (planes[3]) a = planes[3][i]; }
    else {                                                          // CMYK хранится «инвертированным»
      const k = planes[3] ? planes[3][i] : 255;
      r = (planes[0][i] * k) / 255; g = ((planes[1] ? planes[1][i] : 255) * k) / 255; b = ((planes[2] ? planes[2][i] : 255) * k) / 255;
    }
    rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = a;
  }
  return { width: ow, height: oh, rgba, original: { width, height } };
}

// ───────── TIFF ─────────
function lzw(src, expected) {
  const out = new Uint8Array(expected);
  const prefix = new Int32Array(4096), suffix = new Uint8Array(4096), first = new Uint8Array(4096), length = new Uint16Array(4096);
  for (let i = 0; i < 256; i++) { prefix[i] = -1; suffix[i] = i; first[i] = i; length[i] = 1; }
  let next = 258, width = 9, prev = -1, op = 0, buf = 0, bits = 0, ip = 0;
  const code = () => {
    while (bits < width) { buf = ((buf << 8) | (ip < src.length ? src[ip++] : 0)) & 0xFFFFFF; bits += 8; }
    bits -= width;
    return (buf >>> bits) & ((1 << width) - 1);
  };
  const emit = (c) => {
    const len = length[c];
    let k = Math.min(op + len, expected) - 1, x = c, skip = op + len - 1 - k;
    while (x >= 0 && skip > 0) { x = prefix[x]; skip--; }
    for (; x >= 0 && k >= op; k--) { out[k] = suffix[x]; x = prefix[x]; }
    op = Math.min(op + len, expected);
  };
  const add = (p, ch) => {
    if (next >= 4096) return;
    prefix[next] = p; suffix[next] = ch; first[next] = first[p]; length[next] = length[p] + 1; next++;
  };
  while (op < expected && ip <= src.length) {
    const c = code();
    if (c === 257) break;
    if (c === 256) { next = 258; width = 9; prev = -1; continue; }
    if (prev < 0) { if (c > 255) break; emit(c); prev = c; continue; }
    if (c < next) { emit(c); add(prev, first[c]); } else { add(prev, first[prev]); emit(next - 1); }
    prev = c;
    if (next + 1 >= 1 << width && width < 12) width++;
    if (ip >= src.length && bits < width) break;
  }
  return out;
}

/** TIFF: первая страница. → { width, height, rgba } или исключение с понятной причиной. */
export async function decodeTiff(u8, maxPixels = MAX_PIXELS) {
  const le = u8[0] === 0x49;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const u16 = (o) => dv.getUint16(o, le), u32 = (o) => dv.getUint32(o, le);
  if (u16(2) !== 42) throw new Error('это не TIFF (или BigTIFF, он не поддерживается)');
  const ifd = u32(4);
  const tags = new Map();
  for (let i = 0, n = u16(ifd); i < n; i++) {
    const e = ifd + 2 + i * 12;
    const type = u16(e + 2), count = u32(e + 4);
    const size = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 }[type] || 1;
    const at = size * count > 4 ? u32(e + 8) : e + 8;
    const vals = [];
    for (let k = 0; k < Math.min(count, 1 << 20); k++) {
      const o = at + k * size;
      vals.push(type === 3 || type === 8 ? u16(o) : type === 4 || type === 9 ? u32(o) : type === 5 ? u32(o) / (u32(o + 4) || 1) : u8[o]);
    }
    tags.set(u16(e), vals);
  }
  const one = (t, d) => (tags.has(t) ? tags.get(t)[0] : d);
  const W = one(256, 0), H = one(257, 0);
  const bps = tags.get(258) || [1], spp = one(277, 1), comp = one(259, 1), photo = one(262, spp >= 3 ? 2 : 1);
  const predictor = one(317, 1), planar = one(284, 1), bits = bps[0];
  if (!W || !H) throw new Error('в TIFF нет размеров картинки');
  if (![1, 5, 8, 32946, 32773].includes(comp)) throw new Error(comp === 7 ? 'TIFF со сжатием JPEG не поддерживается' : comp === 3 || comp === 4 ? 'факс-сжатие TIFF не поддерживается' : 'сжатие TIFF не поддерживается');
  if (![1, 8, 16].includes(bits) || (planar === 2 && spp > 1) || one(339, 1) === 3) throw new Error('формат пикселей TIFF не поддерживается');
  const tiled = tags.has(322);
  const tw = tiled ? one(322) : W, th = tiled ? one(323) : one(278, H);
  const offsets = tags.get(tiled ? 324 : 273) || [], counts = tags.get(tiled ? 325 : 279) || [];
  const bpp = Math.ceil((bits * spp) / 8);
  const rowBytes = Math.ceil((tw * spp * bits) / 8);
  const step = stepFor(W, H, maxPixels);
  const ow = Math.ceil(W / step), oh = Math.ceil(H / step);
  const rgba = new Uint8ClampedArray(ow * oh * 4);
  const map = tags.get(320);
  const across = tiled ? Math.ceil(W / tw) : 1;
  for (let s = 0; s < offsets.length; s++) {
    const raw = u8.subarray(offsets[s], offsets[s] + (counts[s] || 0));
    const expected = rowBytes * th;
    let px = comp === 1 ? raw : comp === 5 ? lzw(raw, expected) : comp === 32773 ? packBits(raw, expected) : await inflate(raw, 'deflate', expected);
    if (predictor === 2 && bits === 8) {
      px = new Uint8Array(px);
      for (let y = 0; y < th; y++) for (let x = spp; x < tw * spp; x++) px[y * rowBytes + x] = (px[y * rowBytes + x] + px[y * rowBytes + x - spp]) & 255;
    }
    const x0 = tiled ? (s % across) * tw : 0, y0 = tiled ? Math.floor(s / across) * th : s * th;
    for (let ty = 0; ty < th; ty++) {
      const y = y0 + ty;
      if (y >= H || y % step) continue;
      for (let tx = 0; tx < tw; tx++) {
        const x = x0 + tx;
        if (x >= W || x % step) continue;
        const sample = (k) => {
          if (bits === 1) { const bit = ty * rowBytes * 8 + tx; return (px[bit >> 3] >> (7 - (bit & 7))) & 1 ? 255 : 0; }
          const o = ty * rowBytes + tx * bpp + k * (bits / 8);
          return bits === 16 ? px[o + (le ? 1 : 0)] : px[o];
        };
        let r, g, b, a = 255;
        if (photo === 2) { r = sample(0); g = sample(1); b = sample(2); if (spp > 3) a = sample(3); }
        else if (photo === 3 && map) { const i = sample(0), n = map.length / 3; r = map[i] >> 8; g = map[n + i] >> 8; b = map[2 * n + i] >> 8; }
        else if (photo === 5) { const k = 255 - sample(3); r = ((255 - sample(0)) * k) / 255; g = ((255 - sample(1)) * k) / 255; b = ((255 - sample(2)) * k) / 255; }
        else { r = g = b = photo === 0 ? 255 - sample(0) : sample(0); if (spp > 1) a = sample(1); }
        const o = ((y / step) * ow + x / step) * 4;
        rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = a;
      }
    }
  }
  return { width: ow, height: oh, rgba, original: { width: W, height: H } };
}

// ───────── RAW: встроенное превью ─────────
function jpegEnd(u8, start) {
  let p = start + 2;
  while (p + 4 < u8.length) {
    if (u8[p] !== 0xFF) return -1;
    const m = u8[p + 1];
    if (m === 0xD9) return p + 2;
    if (m === 0x01 || (m >= 0xD0 && m <= 0xD7) || m === 0xFF) { p += m === 0xFF ? 1 : 2; continue; }
    const len = (u8[p + 2] << 8) | u8[p + 3];
    p += 2 + len;
    if (m === 0xDA) {
      while (p + 1 < u8.length && !(u8[p] === 0xFF && u8[p + 1] !== 0 && !(u8[p + 1] >= 0xD0 && u8[p + 1] <= 0xD7))) p++;
    }
  }
  return -1;
}

/** Самое крупное JPEG-изображение внутри файла (RAW-снимки хранят полноразмерное превью). */
export function largestJpeg(u8) {
  let best = null;
  for (let i = 0; i + 3 < u8.length; i++) {
    if (u8[i] !== 0xFF || u8[i + 1] !== 0xD8 || u8[i + 2] !== 0xFF) continue;
    const end = jpegEnd(u8, i);
    if (end < 0) continue;
    if (!best || end - i > best[1] - best[0]) best = [i, end];
    i = end - 1;
  }
  return best && best[1] - best[0] > 8192 ? u8.subarray(best[0], best[1]) : null;
}

// ───────── AIFF → WAV ─────────
const str4 = (u8, o) => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);

function ext80(dv, o) {
  const exp = dv.getUint16(o) & 0x7FFF, hi = dv.getUint32(o + 2), lo = dv.getUint32(o + 6);
  return (hi * 2 ** 32 + lo) * 2 ** (exp - 16383 - 63);
}

/** AIFF (PCM) → WAV, который браузер умеет проигрывать. → { wav, channels, rate, bits, seconds } | null */
export function aiffToWav(u8) {
  if (str4(u8, 0) !== 'FORM' || !/^AIF[FC]$/.test(str4(u8, 8))) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const aifc = str4(u8, 8) === 'AIFC';
  let ch = 0, frames = 0, bits = 0, rate = 0, comp = 'NONE', data = null;
  for (let p = 12; p + 8 <= u8.length;) {
    const id = str4(u8, p), size = dv.getUint32(p + 4), body = p + 8;
    if (id === 'COMM') { ch = dv.getUint16(body); frames = dv.getUint32(body + 2); bits = dv.getUint16(body + 6); rate = ext80(dv, body + 8); if (aifc) comp = str4(u8, body + 18); }
    else if (id === 'SSND') { const off = dv.getUint32(body); data = u8.subarray(body + 8 + off, Math.min(u8.length, body + size)); }
    p = body + size + (size & 1);
  }
  if (!data || !ch || !bits || !['NONE', 'sowt', 'twos', 'raw '].includes(comp)) return null;
  const bytes = Math.ceil(bits / 8);
  const n = Math.min(data.length - (data.length % (bytes * ch)), frames * bytes * ch);
  const wav = new Uint8Array(44 + n);
  const w = new DataView(wav.buffer);
  const tag = (o, s) => { for (let i = 0; i < 4; i++) wav[o + i] = s.charCodeAt(i); };
  tag(0, 'RIFF'); w.setUint32(4, 36 + n, true); tag(8, 'WAVE'); tag(12, 'fmt ');
  w.setUint32(16, 16, true); w.setUint16(20, 1, true); w.setUint16(22, ch, true); w.setUint32(24, Math.round(rate), true);
  w.setUint32(28, Math.round(rate) * ch * bytes, true); w.setUint16(32, ch * bytes, true); w.setUint16(34, bytes * 8, true);
  tag(36, 'data'); w.setUint32(40, n, true);
  const little = comp === 'sowt';
  for (let i = 0; i < n; i += bytes) {
    if (bytes === 1) wav[44 + i] = (data[i] + 128) & 255;               // в WAV 8 бит — без знака
    else for (let k = 0; k < bytes; k++) wav[44 + i + k] = little ? data[i + k] : data[i + bytes - 1 - k];
  }
  return { wav, channels: ch, rate: Math.round(rate), bits, seconds: frames / (rate || 1) };
}

// ───────── MIDI ─────────
export const GM_FAMILIES = ['Фортепиано', 'Хроматические ударные', 'Орган', 'Гитара', 'Бас', 'Струнные', 'Ансамбль', 'Медные духовые',
  'Язычковые', 'Флейты', 'Синтезатор (соло)', 'Синтезатор (фон)', 'Синтезатор (эффекты)', 'Этнические', 'Ударные', 'Звуковые эффекты'];

/** MIDI → { tracks: [имена], notes: [{ t, d, note, vel, ch }], duration, instruments: [названия] }. */
export function parseMidi(u8) {
  if (str4(u8, 0) !== 'MThd') return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const hlen = dv.getUint32(4), ntrks = dv.getUint16(10), division = dv.getUint16(12);
  const smpte = division & 0x8000;
  const ticksPerSec = smpte ? (256 - (division >> 8)) * (division & 0xFF) : 0;
  const tempos = [];
  const raw = [], names = [];
  const programs = new Map();
  let p = 8 + hlen;
  for (let t = 0; t < ntrks && p + 8 <= u8.length; t++) {
    if (str4(u8, p) !== 'MTrk') break;
    const end = Math.min(u8.length, p + 8 + dv.getUint32(p + 4));
    let q = p + 8, tick = 0, status = 0, name = '';
    const vlq = () => { let v = 0; for (let i = 0; i < 4 && q < end; i++) { const b = u8[q++]; v = (v << 7) | (b & 0x7F); if (!(b & 0x80)) break; } return v; };
    while (q < end) {
      tick += vlq();
      const b = u8[q];
      if (b === 0xFF) {
        const type = u8[q + 1];
        q += 2;
        const l = vlq();
        if (type === 0x51 && l >= 3) tempos.push({ tick, us: (u8[q] << 16) | (u8[q + 1] << 8) | u8[q + 2] });
        else if (type === 0x03 && !name) name = new TextDecoder('windows-1251').decode(u8.subarray(q, q + l)).trim();
        q += l;
        if (type === 0x2F) break;
        continue;
      }
      if (b === 0xF0 || b === 0xF7) { q++; q += vlq(); continue; }
      if (b & 0x80) { status = b; q++; }
      const type = status & 0xF0, ch = status & 15;
      if (type === 0x90 || type === 0x80) { raw.push({ tick, on: type === 0x90 && u8[q + 1] > 0, note: u8[q], vel: u8[q + 1], ch }); q += 2; }
      else if (type === 0xC0) { if (!programs.has(ch)) programs.set(ch, u8[q]); q += 1; }
      else if (type === 0xD0) q += 1;
      else if (type) q += 2;
      else q++;
    }
    names.push(name);
    p = end;
  }
  tempos.sort((a, b) => a.tick - b.tick);
  const secOf = (tick) => {
    if (smpte) return tick / ticksPerSec;
    let s = 0, last = 0, us = 500000;
    for (const tp of tempos) {
      if (tp.tick >= tick) break;
      s += ((tp.tick - last) * us) / division / 1e6;
      last = tp.tick;
      us = tp.us;
    }
    return s + ((tick - last) * us) / division / 1e6;
  };
  raw.sort((a, b) => a.tick - b.tick || (a.on ? 1 : -1));
  const open = new Map(), notes = [];
  for (const e of raw) {
    const key = e.ch * 128 + e.note;
    if (e.on) { if (!open.has(key)) open.set(key, []); open.get(key).push(e); }
    else if (open.has(key) && open.get(key).length) {
      const s = open.get(key).shift();
      const t = secOf(s.tick);
      notes.push({ t, d: Math.max(0.03, secOf(e.tick) - t), note: e.note, vel: s.vel, ch: e.ch });
    }
  }
  notes.sort((a, b) => a.t - b.t);
  const duration = notes.reduce((m, n) => Math.max(m, n.t + n.d), 0);
  const instruments = [...new Set([...programs].map(([ch, pr]) => (ch === 9 ? 'Ударная установка' : GM_FAMILIES[pr >> 3])))];
  if (notes.some((n) => n.ch === 9) && !instruments.includes('Ударная установка')) instruments.push('Ударная установка');
  return { tracks: names.filter(Boolean), notes: notes.slice(0, 50000), duration, instruments, programs };
}
