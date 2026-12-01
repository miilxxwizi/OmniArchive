/* OmniArchive · Проводник — программы Windows для окна просмотра (без DOM).
 *
 * Значок программы из ресурсов EXE/DLL (собирается в файл ICO или берётся готовый PNG) и список
 * библиотек, которые она подключает. Файл читается частями: заголовки и раздел ресурсов.
 */
const latin = (u8) => String.fromCharCode(...u8);

async function peLayout(src) {
  const head = new DataView(await src.read(0, 1024));
  if (head.byteLength < 64 || head.getUint16(0, true) !== 0x5A4D) return null;
  const peOff = head.getUint32(0x3C, true);
  const hdr = new DataView(await src.read(peOff, 24 + 240 + 40 * 96));
  if (hdr.byteLength < 24 + 96 || hdr.getUint32(0, true) !== 0x00004550) return null;
  const nsec = hdr.getUint16(6, true), optSize = hdr.getUint16(20, true);
  const plus = hdr.getUint16(24, true) === 0x20B;
  const nDirs = hdr.getUint32(24 + (plus ? 108 : 92), true);
  const dir = (i) => (i < nDirs ? { rva: hdr.getUint32(24 + (plus ? 112 : 96) + i * 8, true), size: hdr.getUint32(24 + (plus ? 116 : 100) + i * 8, true) } : { rva: 0, size: 0 });
  const sections = [];
  for (let i = 0; i < nsec && 24 + optSize + i * 40 + 40 <= hdr.byteLength; i++) {
    const o = 24 + optSize + i * 40;
    sections.push({ vsize: hdr.getUint32(o + 8, true), va: hdr.getUint32(o + 12, true), rsize: hdr.getUint32(o + 16, true), ptr: hdr.getUint32(o + 20, true) });
  }
  const toOff = (rva) => { const s = sections.find((x) => rva >= x.va && rva < x.va + Math.max(x.vsize, x.rsize)); return s ? s.ptr + rva - s.va : -1; };
  return { dir, toOff, plus };
}

/** Значок программы: { type: 'image/png' | 'image/x-icon', bytes } или null. */
export async function peIcon(src) {
  const pe = await peLayout(src);
  if (!pe) return null;
  const { rva, size } = pe.dir(2);
  const resOff = rva ? pe.toOff(rva) : -1;
  if (resOff < 0) return null;
  const res = new DataView(await src.read(resOff, Math.min(size, 16 << 20)));
  const entries = (off) => {
    if (off + 16 > res.byteLength) return [];
    const n = res.getUint16(off + 12, true) + res.getUint16(off + 14, true);
    const out = [];
    for (let i = 0; i < n && off + 24 + i * 8 <= res.byteLength; i++) out.push({ id: res.getUint32(off + 16 + i * 8, true), data: res.getUint32(off + 20 + i * 8, true) });
    return out;
  };
  const sub = (e) => (e && e.data & 0x80000000 ? entries(e.data & 0x7FFFFFFF) : []);
  const leaf = (e) => {
    let cur = e;
    for (let guard = 0; cur && cur.data & 0x80000000 && guard < 4; guard++) cur = sub(cur)[0];
    if (!cur || cur.data & 0x80000000 || cur.data + 8 > res.byteLength) return null;
    return { rva: res.getUint32(cur.data, true), size: res.getUint32(cur.data + 4, true) };
  };
  const read = async (l) => {
    const off = l ? pe.toOff(l.rva) : -1;
    return off < 0 ? null : new Uint8Array(await src.read(off, Math.min(l.size, 4 << 20)));
  };
  const top = entries(0);
  const groups = sub(top.find((e) => e.id === 14));
  const icons = sub(top.find((e) => e.id === 3));
  if (!groups.length || !icons.length) return null;
  const grp = await read(leaf(groups[0]));
  if (!grp || grp.length < 6) return null;
  const g = new DataView(grp.buffer, grp.byteOffset, grp.byteLength);
  let best = null;
  for (let i = 0, n = g.getUint16(4, true); i < n && 6 + i * 14 + 14 <= grp.length; i++) {
    const o = 6 + i * 14;
    const e = { w: grp[o] || 256, h: grp[o + 1] || 256, colors: grp[o + 2], planes: g.getUint16(o + 4, true), bits: g.getUint16(o + 6, true), id: g.getUint16(o + 12, true) };
    if (!best || e.w * e.h > best.w * best.h || (e.w * e.h === best.w * best.h && e.bits > best.bits)) best = e;
  }
  const entry = best && icons.find((e) => e.id === best.id);
  const img = entry && (await read(leaf(entry)));
  if (!img || img.length < 8) return null;
  if (img[0] === 0x89 && img[1] === 0x50 && img[2] === 0x4E && img[3] === 0x47) return { type: 'image/png', bytes: img };
  const ico = new Uint8Array(22 + img.length);
  const v = new DataView(ico.buffer);
  v.setUint16(2, 1, true); v.setUint16(4, 1, true);
  ico[6] = best.w >= 256 ? 0 : best.w; ico[7] = best.h >= 256 ? 0 : best.h; ico[8] = best.colors;
  v.setUint16(10, best.planes || 1, true); v.setUint16(12, best.bits, true);
  v.setUint32(14, img.length, true); v.setUint32(18, 22, true);
  ico.set(img, 22);
  return { type: 'image/x-icon', bytes: ico };
}

/** Библиотеки, которые подключает программа (таблица импорта): ['KERNEL32.dll', …]. */
export async function peImports(src) {
  const pe = await peLayout(src);
  if (!pe) return [];
  const { rva, size } = pe.dir(1);
  const off = rva ? pe.toOff(rva) : -1;
  if (off < 0 || !size) return [];
  const buf = new DataView(await src.read(off, Math.min(size, 64 << 10)));
  const out = [];
  for (let p = 0; p + 20 <= buf.byteLength && out.length < 200; p += 20) {
    const nameRva = buf.getUint32(p + 12, true);
    if (!nameRva) break;
    const at = pe.toOff(nameRva);
    if (at < 0) continue;
    const raw = new Uint8Array(await src.read(at, 128));
    const end = raw.indexOf(0);
    const name = latin(raw.subarray(0, end < 0 ? raw.length : end));
    if (/^[\w.-]+$/.test(name)) out.push(name);
  }
  return [...new Set(out)];
}
