/* OmniArchive · Проводник — общие разборщики форматов (без DOM: работают и в Node-тестах).
 *
 * Текст и кодировки, мини-разбор XML (Office, EPUB, FB2 — DOMParser не нужен), ZIP с распаковкой
 * через DecompressionStream, связи частей документов Office, сигнатуры файлов и шестнадцатеричный вид.
 * Источник файла src: { name, size, read(offset, length) → Promise<ArrayBuffer> } — так читаются и
 * файлы хранилища, и вложения ИИ-панели, и файлы внутри архивов.
 */

export const INFLATE_LIMIT = 48 << 20;     // предел распакованных данных одного элемента

// ───────── текст ─────────
/** Байты → текст: метка UTF-16, UTF-8 или (старые русские файлы) windows-1251. */
export function decode(u8) {
  if (u8[0] === 0xFF && u8[1] === 0xFE) return new TextDecoder('utf-16le').decode(u8);
  if (u8[0] === 0xFE && u8[1] === 0xFF) return new TextDecoder('utf-16be').decode(u8);
  try {
    // stream: обрезанный на середине символ в конце не считается ошибкой
    return new TextDecoder('utf-8', { fatal: true }).decode(u8, { stream: true });
  } catch (e) {
    return new TextDecoder('windows-1251').decode(u8);
  }
}

/** Похоже ли начало файла на двоичные данные (нули, управляющие символы). */
export function isBinary(u8) {
  const n = Math.min(u8.length, 8000);
  if ((u8[0] === 0xFF && u8[1] === 0xFE) || (u8[0] === 0xFE && u8[1] === 0xFF)) return false;
  let bad = 0;
  for (let i = 0; i < n; i++) {
    const c = u8[i];
    if (c === 0) return true;
    if (c < 9 || (c > 13 && c < 32 && c !== 27)) bad++;
  }
  return bad > n * 0.02;
}

/** Байты → строка «один байт — один символ» (для разбора структуры двоичных форматов). */
export function latin(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return s;
}

const ENT = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '', ensp: ' ', emsp: ' ', thinsp: ' ',
  laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', sbquo: '‚', bdquo: '„', mdash: '—', ndash: '–',
  hellip: '…', copy: '©', reg: '®', trade: '™', bull: '•', middot: '·', deg: '°', plusmn: '±', times: '×', divide: '÷',
  euro: '€', pound: '£', yen: '¥', sect: '§', para: '¶', prime: '′', Prime: '″', larr: '←', rarr: '→', uarr: '↑', darr: '↓',
  frac12: '½', frac14: '¼', frac34: '¾', iexcl: '¡', iquest: '¿', laquo2: '«', minus: '−', le: '≤', ge: '≥', ne: '≠', infin: '∞',
};
/** Сущности XML/HTML: &amp; &#1040; &#x41; &nbsp; … */
export function entities(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e) => {
    if (e[0] !== '#') return ENT[e] ?? ENT[e.toLowerCase()] ?? m;
    const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : '';
  });
}

// ───────── XML ─────────
// CDATA | комментарий | <?…?> | <!DOCTYPE …> | </закрывающий> | <открывающий атрибуты /> | текст | одиночный «<»
const XML_RE = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!(?:DOCTYPE|doctype)[^>[]*(?:\[[\s\S]*?\])?\s*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/)?>|([^<]+)|</g;
const ATTR_RE = /([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g;

/** Разбор XML в дерево { name, attrs, kids } (kids — узлы и строки). Терпим к ошибкам разметки. */
export function parseXml(src) {
  const root = { name: '#root', attrs: {}, kids: [] };
  const stack = [root];
  XML_RE.lastIndex = 0;
  let m;
  while ((m = XML_RE.exec(src))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.kids.push(m[1]);
    else if (m[2]) {
      for (let i = stack.length - 1; i > 0; i--) if (stack[i].name === m[2]) { stack.length = i; break; }
    } else if (m[3]) {
      const attrs = {};
      if (m[4]) for (const a of m[4].matchAll(ATTR_RE)) attrs[a[1]] = entities(a[2] ?? a[3] ?? a[4] ?? '');
      const el = { name: m[3], attrs, kids: [] };
      top.kids.push(el);
      if (!m[5] && !VOID.has(m[3].toLowerCase())) stack.push(el);
    } else if (m[6] !== undefined) top.kids.push(entities(m[6]));
    else if (m[0] === '<') top.kids.push('<');
  }
  return root;
}
// пустые элементы HTML (в XHTML они закрыты, в обычном HTML — нет)
const VOID = new Set(['br', 'hr', 'img', 'meta', 'link', 'input', 'col', 'area', 'base', 'wbr', 'source', 'param', 'embed', 'track']);

/** Имя без префикса пространства имён: "w:p" → "p". */
export const lname = (n) => { const i = n.indexOf(':'); return i < 0 ? n : n.slice(i + 1); };
const isEl = (k) => typeof k !== 'string';
/** Дочерние элементы (с именем name без префикса или все). */
export const kids = (el, name) => (el ? el.kids.filter((k) => isEl(k) && (!name || lname(k.name) === name)) : []);
/** Первый дочерний элемент с таким именем. */
export function kid(el, name) {
  if (el) for (const k of el.kids) if (isEl(k) && lname(k.name) === name) return k;
  return null;
}
/** Первый потомок с таким именем (в глубину). */
export function find(el, name) {
  if (!el) return null;
  for (const k of el.kids) {
    if (!isEl(k)) continue;
    if (lname(k.name) === name) return k;
    const r = find(k, name);
    if (r) return r;
  }
  return null;
}
/** Все потомки с таким именем. */
export function findAll(el, name, out = []) {
  if (el) for (const k of el.kids) {
    if (!isEl(k)) continue;
    if (lname(k.name) === name) out.push(k);
    findAll(k, name, out);
  }
  return out;
}
/** Весь текст элемента. */
export function textOf(el) {
  if (!el) return '';
  if (typeof el === 'string') return el;
  let s = '';
  for (const k of el.kids) s += typeof k === 'string' ? k : textOf(k);
  return s;
}
/** Атрибут по имени с префиксом или без: attr(el, 'val') найдёт и "w:val". */
export function attr(el, name) {
  if (!el) return undefined;
  if (name in el.attrs) return el.attrs[name];
  for (const k in el.attrs) if (lname(k) === name) return el.attrs[k];
  return undefined;
}

/** Ссылка на связь OOXML: r:id, r:embed… (у элемента может быть и свой простой id — его не берём). */
export function relId(el, name = 'id') {
  if (!el) return undefined;
  for (const k in el.attrs) if (k.includes(':') && lname(k) === name) return el.attrs[k];
  return el.attrs[name];
}

// ───────── пути частей документа ─────────
/** "word/" + "../media/a.png" → "media/a.png"; "/xl/media/b.png" → "xl/media/b.png". */
export function resolvePath(dir, target) {
  if (!target) return '';
  const t = String(target).replace(/\\/g, '/');
  const parts = (t.startsWith('/') ? t.slice(1) : dir + t).split('/');
  const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}
export const dirOf = (path) => { const i = path.lastIndexOf('/'); return i >= 0 ? path.slice(0, i + 1) : ''; };

/** Связи части OOXML (…/_rels/<часть>.rels): Id → { target (путь в ZIP), type, external }. */
export async function readRels(zip, part) {
  const dir = dirOf(part);
  const map = new Map();
  const x = await zip.text(`${dir}_rels/${part.slice(dir.length)}.rels`);
  if (!x) return map;
  for (const r of findAll(parseXml(x), 'Relationship')) {
    const external = r.attrs.TargetMode === 'External';
    map.set(r.attrs.Id, { target: external ? r.attrs.Target : resolvePath(dir, r.attrs.Target), type: r.attrs.Type || '', external });
  }
  return map;
}

// ───────── ZIP ─────────
/** Распаковка DEFLATE ('deflate-raw' — ZIP, 'deflate' — zlib, 'gzip'); повреждённый хвост не мешает. */
export async function inflate(bytes, format, limit = INFLATE_LIMIT) {
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  writer.write(bytes).catch(() => {});
  writer.close().catch(() => {});
  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
      if (total >= limit) { reader.cancel().catch(() => {}); break; }
    }
  } catch (e) { /* хвост повреждён — оставляем то, что успели распаковать */ }
  return concat(chunks, total);
}

export function concat(chunks, total = chunks.reduce((a, c) => a + c.length, 0)) {
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c.subarray(0, Math.min(c.length, total - o)), o); o += c.length; if (o >= total) break; }
  return out;
}

const dosDate = (d, t) => (d ? new Date(1980 + (d >> 9), ((d >> 5) & 15) - 1, d & 31, t >> 11, (t >> 5) & 63, (t & 31) * 2).getTime() : 0);
const utf8 = new TextDecoder();
const looksUtf8 = (u8) => { try { new TextDecoder('utf-8', { fatal: true }).decode(u8); return true; } catch (e) { return false; } };

/** Оглавление ZIP и чтение элементов. → { entries: [{ name, dir, size, usize, csize, date, … }], find, read, text } */
export async function openZip(src) {
  const tailLen = Math.min(src.size, 65557);
  const tail = new Uint8Array(await src.read(src.size - tailLen, tailLen));
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail[i] === 0x50 && tail[i + 1] === 0x4B && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('это не ZIP');
  const dv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let count = dv.getUint16(eocd + 10, true), cdSize = dv.getUint32(eocd + 12, true), cdOff = dv.getUint32(eocd + 16, true);
  if ((cdOff === 0xFFFFFFFF || count === 0xFFFF) && eocd >= 20 && dv.getUint32(eocd - 20, true) === 0x07064B50) {
    const z = new DataView(await src.read(Number(dv.getBigUint64(eocd - 12, true)), 56));
    if (z.getUint32(0, true) === 0x06064B50) {
      count = Number(z.getBigUint64(32, true)); cdSize = Number(z.getBigUint64(40, true)); cdOff = Number(z.getBigUint64(48, true));
    }
  }
  const cdBuf = new Uint8Array(await src.read(cdOff, Math.min(cdSize, 16 << 20)));
  const cd = new DataView(cdBuf.buffer, cdBuf.byteOffset, cdBuf.byteLength);
  const entries = [];
  for (let p = 0; p + 46 <= cd.byteLength && entries.length < Math.min(count, 50000);) {
    if (cd.getUint32(p, true) !== 0x02014B50) break;
    const flags = cd.getUint16(p + 8, true);
    const nlen = cd.getUint16(p + 28, true), xlen = cd.getUint16(p + 30, true), clen = cd.getUint16(p + 32, true);
    const raw = cdBuf.subarray(p + 46, p + 46 + nlen);
    // без признака UTF-8 имена в архивах Windows записаны в DOS-кодировке (866)
    const name = (flags & 0x800) || looksUtf8(raw) ? utf8.decode(raw) : new TextDecoder('ibm866').decode(raw);
    let csize = cd.getUint32(p + 20, true), usize = cd.getUint32(p + 24, true), off = cd.getUint32(p + 42, true);
    if (csize === 0xFFFFFFFF || usize === 0xFFFFFFFF || off === 0xFFFFFFFF) {
      // ZIP64: настоящие размеры — в дополнительном поле 0x0001
      for (let x = p + 46 + nlen; x + 4 <= p + 46 + nlen + xlen;) {
        const id = cd.getUint16(x, true), len = cd.getUint16(x + 2, true);
        if (id === 1) {
          let q = x + 4;
          if (usize === 0xFFFFFFFF) { usize = Number(cd.getBigUint64(q, true)); q += 8; }
          if (csize === 0xFFFFFFFF) { csize = Number(cd.getBigUint64(q, true)); q += 8; }
          if (off === 0xFFFFFFFF) off = Number(cd.getBigUint64(q, true));
          break;
        }
        x += 4 + len;
      }
    }
    entries.push({
      name, flags, method: cd.getUint16(p + 10, true), csize, usize, size: usize, off,
      date: dosDate(cd.getUint16(p + 14, true), cd.getUint16(p + 12, true)),
      dir: name.endsWith('/'), locked: !!(flags & 1),
    });
    p += 46 + nlen + xlen + clen;
  }
  const byName = new Map(entries.map((e) => [e.name, e]));
  const lower = new Map(entries.map((e) => [e.name.toLowerCase(), e]));
  const find = (name) => {
    if (!name) return null;
    if (byName.has(name)) return byName.get(name);
    let d = name;
    try { d = decodeURIComponent(name); } catch (e) { /* не URI */ }
    return byName.get(d) || lower.get(d.toLowerCase()) || null;
  };
  async function read(e, limit = INFLATE_LIMIT) {
    if (typeof e === 'string') e = find(e);
    if (!e) throw new Error('нет такого файла в архиве');
    if (e.locked) throw new Error('файл в архиве защищён паролем');
    const h = new DataView(await src.read(e.off, 30));
    if (h.getUint32(0, true) !== 0x04034B50) throw new Error('ZIP повреждён');
    const start = e.off + 30 + h.getUint16(26, true) + h.getUint16(28, true);
    const raw = new Uint8Array(await src.read(start, Math.min(e.csize, 256 << 20)));
    if (e.method === 0) return raw;
    if (e.method === 8) return inflate(raw, 'deflate-raw', limit);
    throw new Error('этот способ сжатия не поддерживается (нужен 7-Zip или WinRAR)');
  }
  const text = async (name, limit) => {
    const e = typeof name === 'string' ? find(name) : name;
    return e ? utf8.decode(await read(e, limit)) : '';
  };
  return { entries, find, read, text };
}

// ───────── источники ─────────
/** Источник для разбора из байтов в памяти (файл из архива, вложение). */
export function bytesSource(name, u8, extra = {}) {
  return { name, size: u8.length, read: async (o, l) => u8.slice(o, o + l).buffer, bytes: u8, ...extra };
}

/** Весь файл (не больше limit байт) одним массивом. */
export async function readAll(src, limit = 256 << 20) {
  if (src.bytes) return src.bytes.subarray(0, Math.min(src.bytes.length, limit));
  return new Uint8Array(await src.read(0, Math.min(src.size, limit)));
}

// ───────── сигнатуры ─────────
/** Что это за файл по первым байтам (нужно ≥ 512 байт для TAR). */
export function sniffKind(u8) {
  const s = (o, str) => { for (let i = 0; i < str.length; i++) if (u8[o + i] !== str.charCodeAt(i)) return false; return true; };
  const b = (o, ...bytes) => bytes.every((x, i) => u8[o + i] === x);
  if (!u8.length) return 'empty';
  if (b(0, 0x89, 0x50, 0x4E, 0x47) || b(0, 0xFF, 0xD8, 0xFF) || s(0, 'GIF8') || (s(0, 'RIFF') && s(8, 'WEBP')) || b(0, 0, 0, 1, 0)) return 'image';
  if (s(0, 'BM') && u8.length > 30 && u8[14] >= 12 && u8[15] === 0) return 'image';
  if (s(0, '8BPS')) return 'psd';
  if (s(0, 'II*\0') || s(0, 'MM\0*')) return 'tiff';
  if (s(0, '%PDF')) return 'pdf';
  if (s(0, 'PK\x03\x04') || s(0, 'PK\x05\x06')) return 'zip';
  if (b(0, 0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1)) return 'ole';
  if (s(0, 'MZ')) return 'pe';
  if (s(0, 'FORM') && (s(8, 'AIFF') || s(8, 'AIFC'))) return 'aiff';
  if (s(0, 'MThd')) return 'midi';
  if (s(0, 'ID3') || s(0, 'OggS') || s(0, 'fLaC') || (s(0, 'RIFF') && s(8, 'WAVE'))) return 'audio';
  if (s(0, 'RIFF') && s(8, 'AVI ')) return 'video';
  if (s(4, 'ftyp')) {
    const brand = String.fromCharCode(u8[8], u8[9], u8[10], u8[11]);
    if (/^(heic|heix|hevc|heim|heis|mif1|msf1)/.test(brand)) return 'heic';
    return brand === 'M4A ' ? 'audio' : 'video';
  }
  if (b(0, 0x1A, 0x45, 0xDF, 0xA3)) return 'video';
  if (s(0, 'Rar!\x1A\x07')) return 'rar';
  if (b(0, 0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C)) return '7z';
  if (b(0, 0x1F, 0x8B)) return 'gz';
  if (s(0, 'MSCF')) return 'cab';
  if (u8.length > 262 && s(257, 'ustar')) return 'tar';
  if (s(0, 'wOFF') || s(0, 'wOF2') || b(0, 0, 1, 0, 0) || s(0, 'OTTO')) return 'font';
  if (u8[0] === 0xFF && (u8[1] & 0xE0) === 0xE0) return 'audio';
  return isBinary(u8) ? 'bin' : 'text';
}

// ───────── шестнадцатеричный вид ─────────
/** Строки по 16 байт: { off, hex, text }. */
export function hexRows(u8, base = 0) {
  const rows = [];
  for (let i = 0; i < u8.length; i += 16) {
    let hex = '', txt = '';
    for (let j = 0; j < 16; j++) {
      const k = i + j;
      if (k < u8.length) {
        const c = u8[k];
        hex += c.toString(16).padStart(2, '0') + (j === 7 ? '  ' : ' ');
        txt += c >= 32 && c < 127 ? String.fromCharCode(c) : '·';
      } else hex += j === 7 ? '    ' : '   ';
    }
    rows.push({ off: (base + i).toString(16).padStart(8, '0'), hex: hex.trimEnd(), txt });
  }
  return rows;
}
