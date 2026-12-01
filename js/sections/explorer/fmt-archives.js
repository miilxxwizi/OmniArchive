/* OmniArchive · Проводник — содержимое архивов и образов для окна просмотра (без DOM).
 *
 * ZIP (и всё, что на нём построено: JAR, APK, NuGet, VSIX, MSIX…), TAR, GZip (в том числе .tar.gz),
 * образы дисков ISO 9660 (с длинными именами Joliet) — с распаковкой файлов; RAR и CAB — только
 * список файлов (их сжатие приложение не распаковывает). Результат: { entries: [{ name (путь, у
 * папок — с «/» в конце), dir, size, date, read?() → Uint8Array }], note, inner }.
 */
import { openZip, inflate, latin, bytesSource, concat } from './fmt-core.js';

const utf8 = new TextDecoder();
const oem = new TextDecoder('ibm866');
const LIMIT = 20000;               // столько записей показываем
export const EXTRACT_LIMIT = 256 << 20;

export async function zipEntries(src) {
  const z = await openZip(src);
  return {
    entries: z.entries.map((e) => ({ name: e.name, dir: e.dir, size: e.usize, date: e.date, locked: e.locked, read: e.dir ? null : () => z.read(e, EXTRACT_LIMIT) })),
    note: z.entries.some((e) => e.locked) ? 'Часть файлов защищена паролем — их содержимое не показать' : '',
  };
}

// ───────── TAR ─────────
const tarStr = (h, o, n) => { let e = o; while (e < o + n && h[e]) e++; return utf8.decode(h.subarray(o, e)); };
const tarNum = (h, o, n) => {
  if (h[o] & 0x80) { let v = 0; for (let i = o + 1; i < o + n; i++) v = v * 256 + h[i]; return v; }   // base-256
  return parseInt(tarStr(h, o, n).trim() || '0', 8) || 0;
};

/** TAR читается по заголовкам: сами файлы — только при открытии. */
export async function tarEntries(src) {
  const entries = [];
  let off = 0, longName = '', paxPath = '';
  while (off + 512 <= src.size && entries.length < LIMIT) {
    const h = new Uint8Array(await src.read(off, 512));
    if (h.every((b) => b === 0)) break;
    let name = tarStr(h, 0, 100);
    const size = tarNum(h, 124, 12), date = tarNum(h, 136, 12) * 1000;
    const type = String.fromCharCode(h[156] || 48);
    if (tarStr(h, 257, 5) === 'ustar') { const prefix = tarStr(h, 345, 155); if (prefix) name = `${prefix}/${name}`; }
    const dataOff = off + 512;
    off = dataOff + Math.ceil(size / 512) * 512;
    if (type === 'L') { longName = utf8.decode(new Uint8Array(await src.read(dataOff, Math.min(size, 4096)))).replace(/\0+$/, ''); continue; }
    if (type === 'x') {
      const pax = utf8.decode(new Uint8Array(await src.read(dataOff, Math.min(size, 65536))));
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(pax);
      if (m) paxPath = m[1];
      continue;
    }
    if (type === 'g' || type === 'V') continue;
    if (paxPath) { name = paxPath; paxPath = ''; } else if (longName) { name = longName; longName = ''; }
    const dir = type === '5' || name.endsWith('/');
    entries.push({
      name: dir && !name.endsWith('/') ? `${name}/` : name, dir, size: dir ? 0 : size, date,
      read: dir ? null : async () => new Uint8Array(await src.read(dataOff, Math.min(size, EXTRACT_LIMIT))),
    });
  }
  return { entries, note: entries.length >= LIMIT ? `Показаны первые ${LIMIT} записей` : '' };
}

export const isTar = (u8) => u8.length > 262 && latin(u8.subarray(257, 262)) === 'ustar';

// ───────── GZip ─────────
/** Распаковать .gz целиком (сжатый поток нельзя читать с середины). → { name, bytes, truncated } */
export async function gunzip(src) {
  const u8 = new Uint8Array(await src.read(0, Math.min(src.size, EXTRACT_LIMIT)));
  let name = '';
  if (u8[3] & 8) {
    let p = 10;
    if (u8[3] & 4) p += 2 + (u8[10] | (u8[11] << 8));
    let e = p;
    while (e < u8.length && u8[e]) e++;
    name = latin(u8.subarray(p, e));
  }
  const bytes = await inflate(u8, 'gzip', EXTRACT_LIMIT);
  return { name, bytes, truncated: bytes.length >= EXTRACT_LIMIT };
}

// ───────── ISO 9660 ─────────
function isoDate(b) {
  if (!b[0]) return 0;
  return Date.UTC(1900 + b[0], b[1] - 1, b[2], b[3], b[4], b[5]) - ((b[6] << 24) >> 24) * 15 * 60000;
}

export async function isoEntries(src) {
  const S = 2048;
  const read = async (lba, len) => new Uint8Array(await src.read(lba * S, len));
  let pvd = null, joliet = null;
  for (let s = 16; s < 64; s++) {
    const d = await read(s, S);
    if (latin(d.subarray(1, 6)) !== 'CD001') break;
    if (d[0] === 1 && !pvd) pvd = d;
    else if (d[0] === 2 && /^%\/[@CE]$/.test(latin(d.subarray(88, 91)))) joliet = d;
    else if (d[0] === 255) break;
  }
  const vd = joliet || pvd;
  if (!vd) throw new Error('это не образ ISO 9660 (возможно, диск в формате UDF)');
  const entries = [];
  const seen = new Set();
  const dvOf = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  async function walk(lba, size, path, depth) {
    if (depth > 24 || entries.length >= LIMIT || seen.has(lba)) return;
    seen.add(lba);
    const data = await read(lba, Math.min(size, 16 << 20));
    for (let p = 0; p < data.length && entries.length < LIMIT;) {
      const len = data[p];
      if (!len) { p = (Math.floor(p / S) + 1) * S; continue; }
      const rec = data.subarray(p, p + len);
      p += len;
      if (rec.length < 34) break;
      const dv = dvOf(rec);
      const ext = dv.getUint32(2, true), sz = dv.getUint32(10, true), flags = rec[25], nlen = rec[32];
      const nb = rec.subarray(33, 33 + nlen);
      if (nlen === 1 && nb[0] <= 1) continue;                            // «.» и «..»
      const name = (joliet ? new TextDecoder('utf-16be').decode(nb) : latin(nb)).replace(/;\d+$/, '').replace(/\.$/, '');
      const date = isoDate(rec.subarray(18, 25));
      if (flags & 2) {
        entries.push({ name: `${path}${name}/`, dir: true, size: 0, date });
        await walk(ext, sz, `${path}${name}/`, depth + 1);
      } else {
        entries.push({ name: path + name, dir: false, size: sz, date, read: () => read(ext, Math.min(sz, EXTRACT_LIMIT)) });
      }
    }
  }
  const root = dvOf(vd.subarray(156, 190));
  await walk(root.getUint32(2, true), root.getUint32(10, true), '', 0);
  return { entries, note: joliet ? '' : 'Имена файлов — в коротком формате ISO 9660' };
}

// ───────── RAR (только список) ─────────
export async function rarEntries(src) {
  const head = new Uint8Array(await src.read(0, 8));
  const v5 = head[6] === 1;
  return v5 ? rar5(src) : rar4(src);
}

async function rar4(src) {
  const entries = [];
  let off = 7, note = 'RAR распаковывается в WinRAR или 7-Zip — здесь виден только список файлов';
  while (off + 7 <= src.size && entries.length < LIMIT) {
    const h = new Uint8Array(await src.read(off, 7 + 32 + 1024));
    const dv = new DataView(h.buffer);
    const type = h[2], flags = dv.getUint16(3, true), hsize = dv.getUint16(5, true);
    if (hsize < 7) break;
    let add = flags & 0x8000 ? dv.getUint32(7, true) : 0;
    if (type === 0x73 && flags & 0x80) { note = 'Список файлов зашифрован паролем'; break; }
    if (type === 0x74 && hsize >= 32) {
      add = dv.getUint32(7, true);
      const usize = dv.getUint32(11, true) + (flags & 0x100 ? dv.getUint32(36, true) * 2 ** 32 : 0);
      const ftime = dv.getUint32(20, true);
      const nlen = dv.getUint16(26, true);
      const nameAt = 32 + (flags & 0x100 ? 8 : 0);
      const raw = h.subarray(nameAt, nameAt + nlen);
      const zero = raw.indexOf(0);
      const bytes = zero >= 0 ? raw.subarray(0, zero) : raw;
      const name = (flags & 0x200 && zero < 0 ? utf8 : oem).decode(bytes).replace(/\\/g, '/');
      const dir = (flags & 0xE0) === 0xE0;
      entries.push({ name: dir ? `${name}/` : name, dir, size: dir ? 0 : usize, date: dosTime(ftime) });
    }
    if (type === 0x7B) break;
    off += hsize + add;
  }
  return { entries, note, listOnly: true };
}

async function rar5(src) {
  const entries = [];
  let off = 8, note = 'RAR распаковывается в WinRAR или 7-Zip — здесь виден только список файлов';
  while (off + 7 <= src.size && entries.length < LIMIT) {
    const h = new Uint8Array(await src.read(off, 4 + 3 + 2048));
    let p = 4;
    const vint = () => { let v = 0, mul = 1; for (let i = 0; i < 10 && p < h.length; i++) { const b = h[p++]; v += (b & 0x7F) * mul; mul *= 128; if (!(b & 0x80)) break; } return v; };
    const hsize = vint();
    const start = p;
    if (!hsize) break;
    const type = vint(), flags = vint();
    if (flags & 1) vint();
    const data = flags & 2 ? vint() : 0;
    if (type === 4) { note = 'Список файлов зашифрован паролем'; break; }
    if (type === 2) {
      const fflags = vint(), usize = vint();
      vint();                                                       // атрибуты
      let mtime = 0;
      if (fflags & 2) { mtime = new DataView(h.buffer).getUint32(p, true) * 1000; p += 4; }
      if (fflags & 4) p += 4;                                       // CRC32
      vint(); vint();                                               // сжатие, система
      const nlen = vint();
      const name = utf8.decode(h.subarray(p, p + nlen));
      const dir = !!(fflags & 1);
      entries.push({ name: dir ? `${name}/` : name, dir, size: dir ? 0 : usize, date: mtime });
    }
    if (type === 5) break;
    off += start + hsize + data;
  }
  return { entries, note, listOnly: true };
}

const dosTime = (t) => dosDateTime(t >>> 16, t & 0xFFFF);
function dosDateTime(d, t) { return d ? new Date(1980 + (d >> 9), ((d >> 5) & 15) - 1, d & 31, t >> 11, (t >> 5) & 63, (t & 31) * 2).getTime() : 0; }

// ───────── CAB (только список) ─────────
export async function cabEntries(src) {
  const h = new Uint8Array(await src.read(0, 64));
  const dv = new DataView(h.buffer);
  const coffFiles = dv.getUint32(16, true), cFiles = dv.getUint16(28, true);
  const buf = new Uint8Array(await src.read(coffFiles, Math.min(src.size - coffFiles, cFiles * 300 + 1024)));
  const fv = new DataView(buf.buffer);
  const entries = [];
  for (let p = 0, i = 0; i < cFiles && p + 16 < buf.length && entries.length < LIMIT; i++) {
    const size = fv.getUint32(p, true), date = fv.getUint16(p + 10, true), time = fv.getUint16(p + 12, true), attribs = fv.getUint16(p + 14, true);
    let e = p + 16;
    while (e < buf.length && buf[e]) e++;
    const name = (attribs & 0x80 ? utf8 : oem).decode(buf.subarray(p + 16, e)).replace(/\\/g, '/');
    entries.push({ name, dir: false, size, date: dosDateTime(date, time) });
    p = e + 1;
  }
  return { entries, note: 'Архив CAB распаковывается средствами Windows — здесь виден только список файлов', listOnly: true };
}

// ───────── одно целое: что за архив и что в нём ─────────
/** kind: 'zip' | 'tar' | 'gz' | 'iso' | 'rar' | 'cab'. Для .gz без TAR внутри → { single: { name, bytes } }. */
export async function openArchive(src, kind) {
  if (kind === 'zip') return zipEntries(src);
  if (kind === 'tar') return tarEntries(src);
  if (kind === 'iso') return isoEntries(src);
  if (kind === 'rar') return rarEntries(src);
  if (kind === 'cab') return cabEntries(src);
  if (kind === 'gz') {
    const g = await gunzip(src);
    const inner = g.name || src.name.replace(/\.t?gz$/i, (m) => (m.toLowerCase() === '.tgz' ? '.tar' : ''));
    if (isTar(g.bytes)) {
      const r = await tarEntries(bytesSource(inner || 'archive.tar', g.bytes));
      return { ...r, note: [r.note, g.truncated ? 'Распакованы первые 256 МБ' : ''].filter(Boolean).join('. ') };
    }
    return { entries: [], single: { name: inner || 'файл', bytes: g.bytes }, note: g.truncated ? 'Распакованы первые 256 МБ' : '' };
  }
  throw new Error('этот архив не открывается в приложении');
}

/** Склеить части (используется тестами и при сохранении файлов из архива). */
export const joinBytes = (parts) => concat(parts);
