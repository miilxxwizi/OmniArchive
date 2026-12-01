/* OmniArchive · Проводник — презентации для окна просмотра (без DOM: работают и в Node-тестах).
 *
 * PowerPoint (PPTX, PPSX) и OpenDocument (ODP) → { width, height (в пунктах), slides: [{ hidden,
 * shapes }] }. Фигура: { x, y, w, h (доли размера слайда), kind: 'text' | 'img' | 'table' | 'chart',
 * paras, src, rows, title, anchor }. Абзац: { level, align, bullet, size (пт), runs: [{ t, b, i, u, s, size }] }.
 * Положение заполнителей без своих координат берётся из макета слайда и образца — как в PowerPoint.
 */
import { parseXml, kids, kid, find, findAll, textOf, attr, lname, readRels, relId } from './fmt-core.js';

const EMU_PT = 12700;
const identity = (b) => b;

function xfrmOf(el) {
  const x = el && (lname(el.name) === 'xfrm' ? el : kid(el, 'xfrm'));
  const off = kid(x, 'off'), ext = kid(x, 'ext');
  if (!off || !ext) return null;
  const b = { x: Number(attr(off, 'x')) || 0, y: Number(attr(off, 'y')) || 0, w: Number(attr(ext, 'cx')) || 0, h: Number(attr(ext, 'cy')) || 0 };
  return b.w || b.h ? b : null;
}

const phKey = (ph) => ({ type: attr(ph, 'type') || 'body', idx: attr(ph, 'idx') || '' });
function phBox(map, ph) {
  if (!map || !ph) return null;
  const { type, idx } = phKey(ph);
  return map.get(`${type}:${idx}`) || (idx && map.get(`:${idx}`)) || map.get(`${type}:`) ||
    (type === 'ctrTitle' && map.get('title:')) || (type === 'subTitle' && map.get('body:')) || null;
}

/** Заполнители макета (и его образца): «тип:номер» → координаты. */
async function placeholders(zip, path, cache) {
  if (cache.has(path)) return cache.get(path);
  const map = new Map();
  cache.set(path, map);
  for (const r of (await readRels(zip, path)).values()) {
    if (/slideMaster$/.test(r.type)) for (const [k, v] of await placeholders(zip, r.target, cache)) map.set(k, v);
  }
  for (const sp of findAll(parseXml(await zip.text(path)), 'sp')) {
    const ph = find(kid(sp, 'nvSpPr'), 'ph');
    const box = ph && xfrmOf(kid(sp, 'spPr'));
    if (!box) continue;
    const { type, idx } = phKey(ph);
    map.set(`${type}:${idx}`, box);
    map.set(`${type}:`, box);
    if (idx) map.set(`:${idx}`, box);
  }
  return map;
}

export async function readPptx(zip, { limit = 300 } = {}) {
  let presPath = 'ppt/presentation.xml';
  for (const r of (await readRels(zip, '')).values()) if (/officeDocument$/.test(r.type) && !r.external) presPath = r.target;
  const pres = parseXml(await zip.text(presPath));
  if (!find(pres, 'presentation')) throw new Error('в файле нет презентации');
  const sz = find(pres, 'sldSz');
  const cx = Number(attr(sz, 'cx')) || 9144000, cy = Number(attr(sz, 'cy')) || 6858000;
  const rels = await readRels(zip, presPath);
  const order = findAll(find(pres, 'sldIdLst'), 'sldId').map((s) => rels.get(relId(s))).filter((r) => r && !r.external).map((r) => r.target);
  const cache = new Map();
  const slides = [];
  for (const path of order.slice(0, limit)) {
    const xml = await zip.text(path);
    if (!xml) continue;
    const x = parseXml(xml);
    const srels = await readRels(zip, path);
    let ph = null;
    for (const r of srels.values()) if (/slideLayout$/.test(r.type)) ph = await placeholders(zip, r.target, cache);
    const shapes = [];
    walkTree(find(x, 'spTree'), shapes, { rels: srels, ph, cx, cy }, identity);
    slides.push({ hidden: attr(find(x, 'sld'), 'show') === '0', shapes });
  }
  return { width: cx / EMU_PT, height: cy / EMU_PT, slides, total: order.length };
}

const frac = (b, ctx) => ({ x: b.x / ctx.cx, y: b.y / ctx.cy, w: b.w / ctx.cx, h: b.h / ctx.cy });

function walkTree(tree, out, ctx, tf) {
  for (const n of kids(tree)) {
    const ln = lname(n.name);
    if (ln === 'sp') shapeSp(n, out, ctx, tf);
    else if (ln === 'pic') shapePic(n, out, ctx, tf);
    else if (ln === 'graphicFrame') shapeFrame(n, out, ctx, tf);
    else if (ln === 'grpSp') {
      const x = kid(kid(n, 'grpSpPr'), 'xfrm');
      const off = kid(x, 'off'), ext = kid(x, 'ext'), chOff = kid(x, 'chOff'), chExt = kid(x, 'chExt');
      if (off && ext && chOff && chExt) {
        const [ox, oy, ex, ey] = [attr(off, 'x'), attr(off, 'y'), attr(ext, 'cx'), attr(ext, 'cy')].map(Number);
        const [cox, coy, cex, cey] = [attr(chOff, 'x'), attr(chOff, 'y'), attr(chExt, 'cx'), attr(chExt, 'cy')].map(Number);
        const kx = cex ? ex / cex : 1, ky = cey ? ey / cey : 1;
        walkTree(n, out, ctx, (b) => tf({ x: ox + (b.x - cox) * kx, y: oy + (b.y - coy) * ky, w: b.w * kx, h: b.h * ky }));
      } else walkTree(n, out, ctx, tf);
    } else if (ln === 'AlternateContent') {
      const ch = kid(n, 'Choice') || kid(n, 'Fallback');
      if (ch) walkTree(ch, out, ctx, tf);
    }
  }
}

const BASE_SIZE = { title: 40, ctrTitle: 44, subTitle: 24, body: 22, obj: 22 };

function textParas(tx, base, bodyBullets) {
  const out = [];
  for (const p of kids(tx, 'p')) {
    const pPr = kid(p, 'pPr');
    const level = Number(attr(pPr, 'lvl') || 0);
    const align = { ctr: 'center', r: 'right', just: 'justify', dist: 'justify' }[attr(pPr, 'algn')] || '';
    const bullet = kid(pPr, 'buNone') ? false : kid(pPr, 'buChar') || kid(pPr, 'buAutoNum') ? true : bodyBullets;
    const runs = [];
    let size = 0;
    for (const r of kids(p)) {
      const ln = lname(r.name);
      if (ln === 'r' || ln === 'fld') {
        const rPr = kid(r, 'rPr');
        const sz = (Number(attr(rPr, 'sz')) || 0) / 100;
        if (sz) size = Math.max(size, sz);
        runs.push({
          t: textOf(kid(r, 't')), b: attr(rPr, 'b') === '1', i: attr(rPr, 'i') === '1',
          u: !!attr(rPr, 'u') && attr(rPr, 'u') !== 'none', s: (attr(rPr, 'strike') || 'noStrike') !== 'noStrike', size: sz,
        });
      } else if (ln === 'br') runs.push({ br: true });
    }
    const end = (Number(attr(kid(p, 'endParaRPr'), 'sz')) || 0) / 100;
    const has = runs.some((r) => r.t && r.t.trim());
    out.push({ level, align, bullet: bullet && has, runs, size: size || end || Math.max(10, base - level * 2) });
  }
  return out;
}

function shapeSp(sp, out, ctx, tf) {
  const ph = find(kid(sp, 'nvSpPr'), 'ph');
  const box = xfrmOf(kid(sp, 'spPr')) || phBox(ctx.ph, ph);
  if (!box) return;
  const type = ph ? phKey(ph).type : '';
  const tx = kid(sp, 'txBody');
  const paras = tx ? textParas(tx, BASE_SIZE[type] || 18, type === 'body' || type === 'obj') : [];
  const blip = find(kid(sp, 'spPr'), 'blip');
  const rel = blip && ctx.rels.get(relId(blip, 'embed'));
  const hasText = paras.some((p) => p.runs.some((r) => r.t && r.t.trim()));
  if (rel && !rel.external) out.push({ ...frac(tf(box), ctx), kind: 'img', src: rel.target });
  if (!hasText) return;
  out.push({
    ...frac(tf(box), ctx), kind: 'text', paras, title: /title/i.test(type),
    anchor: attr(kid(tx, 'bodyPr'), 'anchor') || (/title/i.test(type) ? 'ctr' : 't'),
  });
}

function shapePic(pic, out, ctx, tf) {
  const ph = find(kid(pic, 'nvPicPr'), 'ph');
  const box = xfrmOf(kid(pic, 'spPr')) || phBox(ctx.ph, ph);
  const blip = find(kid(pic, 'blipFill'), 'blip');
  const rel = blip && ctx.rels.get(relId(blip, 'embed'));
  if (box && rel && !rel.external) out.push({ ...frac(tf(box), ctx), kind: 'img', src: rel.target });
}

function shapeFrame(f, out, ctx, tf) {
  const box = xfrmOf(kid(f, 'xfrm'));
  if (!box) return;
  const data = find(f, 'graphicData');
  const tbl = find(data, 'tbl');
  if (tbl) {
    const rows = kids(tbl, 'tr').map((tr) => kids(tr, 'tc').filter((tc) => attr(tc, 'hMerge') !== '1' && attr(tc, 'vMerge') !== '1').map((tc) => {
      const cell = { paras: textParas(kid(tc, 'txBody') || { kids: [] }, 14, false) };
      if (Number(attr(tc, 'gridSpan')) > 1) cell.colspan = Number(attr(tc, 'gridSpan'));
      if (Number(attr(tc, 'rowSpan')) > 1) cell.rowspan = Number(attr(tc, 'rowSpan'));
      return cell;
    }));
    out.push({ ...frac(tf(box), ctx), kind: 'table', rows });
    return;
  }
  const uri = attr(data, 'uri') || '';
  const label = /chart/.test(uri) ? 'Диаграмма' : /diagram/.test(uri) ? 'Схема SmartArt' : /ole/i.test(uri) ? 'Встроенный объект' : '';
  // у встроенных объектов часто есть картинка-заменитель
  const blip = find(f, 'blip');
  const rel = blip && ctx.rels.get(relId(blip, 'embed'));
  if (rel && !rel.external) out.push({ ...frac(tf(box), ctx), kind: 'img', src: rel.target });
  else if (label) out.push({ ...frac(tf(box), ctx), kind: 'chart', label });
}

// ───────── ODP ─────────
const UNITS = { cm: 28.3465, mm: 2.83465, in: 72, pt: 1, px: 0.75, pc: 12 };
function len(v) {
  const m = /^(-?[\d.]+)\s*([a-z]*)$/i.exec(String(v || '').trim());
  return m ? Number(m[1]) * (UNITS[m[2].toLowerCase()] || 1) : 0;
}

function odpParas(el, base) {
  const out = [];
  const runsOf = (p) => {
    const runs = [];
    const walk = (n) => {
      for (const k of n.kids) {
        if (typeof k === 'string') { runs.push({ t: k.replace(/\s+/g, ' ') }); continue; }
        const ln = lname(k.name);
        if (ln === 'line-break') runs.push({ br: true });
        else if (ln === 's') runs.push({ t: ' '.repeat(Math.min(20, Number(attr(k, 'c') || 1))) });
        else if (ln === 'tab') runs.push({ t: '\t' });
        else walk(k);
      }
    };
    walk(p);
    return runs;
  };
  const visit = (n, level, bullet) => {
    for (const k of kids(n)) {
      const ln = lname(k.name);
      if (ln === 'p' || ln === 'h') out.push({ level, align: '', bullet, runs: runsOf(k), size: Math.max(10, base - level * 2) });
      else if (ln === 'list') visit(k, bullet ? level + 1 : level, true);
      else if (ln === 'list-item' || ln === 'list-header') visit(k, level, bullet);
    }
  };
  visit(el, 0, false);
  return out;
}

export async function readOdp(zip) {
  const content = parseXml(await zip.text('content.xml'));
  const pl = find(parseXml(await zip.text('styles.xml') || ''), 'page-layout-properties');
  const W = len(attr(pl, 'page-width')) || len('28cm'), H = len(attr(pl, 'page-height')) || len('15.75cm');
  const pres = find(content, 'presentation');
  if (!pres) throw new Error('в файле нет презентации OpenDocument');
  const slides = kids(pres, 'page').map((page) => {
    const shapes = [];
    for (const f of kids(page)) {
      const b = { x: len(attr(f, 'x')), y: len(attr(f, 'y')), w: len(attr(f, 'width')), h: len(attr(f, 'height')) };
      if (!b.w || !b.h) continue;
      const box = { x: b.x / W, y: b.y / H, w: b.w / W, h: b.h / H };
      const cls = attr(f, 'class') || '';
      const im = find(f, 'image');
      const tb = find(f, 'text-box') || (/custom-shape|rect|ellipse/.test(lname(f.name)) ? f : null);
      if (tb && findAll(tb, 'p').some((p) => textOf(p).trim())) {
        const title = cls === 'title';
        out(shapes, { ...box, kind: 'text', title, anchor: title ? 'ctr' : 't', paras: odpParas(tb, title ? 36 : cls === 'subtitle' ? 24 : 20) });
      } else if (im && attr(im, 'href')) out(shapes, { ...box, kind: 'img', src: attr(im, 'href') });
      else if (find(f, 'table')) {
        const rows = findAll(find(f, 'table'), 'table-row').map((tr) => kids(tr, 'table-cell').map((c) => ({ paras: odpParas(c, 14) })));
        out(shapes, { ...box, kind: 'table', rows });
      } else if (find(f, 'object')) out(shapes, { ...box, kind: 'chart', label: 'Встроенный объект' });
    }
    return { hidden: attr(page, 'visibility') === 'hidden', shapes };
  });
  return { width: W, height: H, slides, total: slides.length };
}
const out = (list, s) => list.push(s);
