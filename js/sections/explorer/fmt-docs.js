/* OmniArchive · Проводник — документы для окна просмотра (без DOM: работают и в Node-тестах).
 *
 * Word (DOCX), OpenDocument (ODT), FB2, EPUB, разметка HTML и превью документов Apple (Pages,
 * Numbers, Keynote). Результат — модель блоков; окно просмотра собирает из неё HTML, экранируя
 * весь текст, поэтому разметка из файла никогда не выполняется:
 *   { k: 'h', level, runs } | { k: 'p', runs, align } | { k: 'li', ordered, level, runs }
 *   | { k: 'table', rows: [[{ blocks, colspan, rowspan, head }]] } | { k: 'img', src }
 *   | { k: 'quote', blocks } | { k: 'pre', text } | { k: 'hr' } | { k: 'page' }
 * Отрезок текста (run): { t, b, i, u, s, sup, sub, code, href } | { br: true } | { img } —
 * img: путь внутри ZIP (окно просмотра достанет картинку) или адрес data:.
 */
import { parseXml, kids, kid, find, findAll, textOf, attr, lname, readRels, resolvePath, dirOf, relId } from './fmt-core.js';

const FMT = ['b', 'i', 'u', 's', 'sup', 'sub', 'code', 'href'];
const sameFmt = (a, b) => FMT.every((k) => (a[k] || false) === (b[k] || false));

/** Добавить текст к отрезкам, склеивая соседние с одинаковым оформлением. */
function pushText(out, t, fmt = {}) {
  if (!t) return;
  const last = out[out.length - 1];
  if (last && last.t !== undefined && sameFmt(last, fmt)) { last.t += t; return; }
  const run = { t };
  for (const k of FMT) if (fmt[k]) run[k] = fmt[k];
  out.push(run);
}

/** Пробелы по краям абзаца не нужны. */
function trimRuns(runs) {
  const r = runs.slice();
  while (r.length && r[0].t !== undefined && !r[0].t.trim()) r.shift();
  while (r.length && r[r.length - 1].t !== undefined && !r[r.length - 1].t.trim()) r.pop();
  if (r.length && r[0].t !== undefined) r[0] = { ...r[0], t: r[0].t.replace(/^\s+/, '') };
  if (r.length && r[r.length - 1].t !== undefined) r[r.length - 1] = { ...r[r.length - 1], t: r[r.length - 1].t.replace(/\s+$/, '') };
  return r;
}

const hasContent = (runs) => runs.some((r) => r.img || r.br || (r.t && r.t.trim()));
const onlyImages = (runs) => runs.length && runs.every((r) => r.img || (r.t !== undefined && !r.t.trim()));
const safeHref = (h) => (/^(https?:|mailto:)/i.test(h || '') ? h : '');

/** Текст всех блоков (для поиска по документу и для модели). */
export function blocksText(blocks) {
  const out = [];
  const runsText = (runs) => runs.map((r) => (r.t !== undefined ? r.t : r.br ? '\n' : '')).join('');
  for (const b of blocks) {
    if (b.runs) out.push(runsText(b.runs));
    else if (b.k === 'pre') out.push(b.text);
    else if (b.k === 'quote') out.push(blocksText(b.blocks));
    else if (b.k === 'table') for (const row of b.rows) out.push(row.map((c) => blocksText(c.blocks)).join('\t'));
  }
  return out.filter(Boolean).join('\n\n');
}

// ───────── Word (DOCX) ─────────
const HEADING_NAME = /^(?:heading|заголовок)\s*(\d)$/i;

function docxStyles(x) {
  const map = new Map();
  for (const s of findAll(x, 'style')) {
    const id = attr(s, 'styleId');
    if (!id) continue;
    const name = attr(kid(s, 'name'), 'val') || '';
    const pPr = kid(s, 'pPr');
    let heading = 0;
    const m = HEADING_NAME.exec(name) || HEADING_NAME.exec(id);
    if (m) heading = Number(m[1]);
    else if (/^title$/i.test(name)) heading = 1;
    const ol = attr(kid(pPr, 'outlineLvl'), 'val');
    if (!heading && ol != null && Number(ol) < 9) heading = Number(ol) + 1;
    const rPr = kid(s, 'rPr');
    map.set(id, {
      name, heading, subtitle: /^subtitle$/i.test(name), basedOn: attr(kid(s, 'basedOn'), 'val') || '',
      numPr: kid(pPr, 'numPr'), b: !!kid(rPr, 'b'), i: !!kid(rPr, 'i'),
    });
  }
  // заголовок по наследству: «Мой заголовок» на основе «heading 2»
  for (const st of map.values()) {
    let p = st, guard = 0;
    while (!st.heading && p && p.basedOn && guard++ < 10) { p = map.get(p.basedOn); if (p && p.heading) st.heading = p.heading; }
  }
  return map;
}

function docxNumbering(x) {
  const abstract = new Map();
  for (const a of findAll(x, 'abstractNum')) {
    const lv = new Map();
    for (const l of kids(a, 'lvl')) lv.set(Number(attr(l, 'ilvl') || 0), attr(kid(l, 'numFmt'), 'val') || 'decimal');
    abstract.set(attr(a, 'abstractNumId'), lv);
  }
  const nums = new Map();
  for (const n of kids(find(x, 'numbering'), 'num')) nums.set(attr(n, 'numId'), attr(kid(n, 'abstractNumId'), 'val'));
  return {
    ordered(numId, ilvl) {
      const lv = abstract.get(nums.get(numId));
      const f = lv ? lv.get(ilvl) || lv.get(0) : 'bullet';
      return !!f && f !== 'bullet' && f !== 'none';
    },
  };
}

export async function readDocx(zip) {
  let docPath = 'word/document.xml';
  for (const r of (await readRels(zip, '')).values()) if (/officeDocument$/.test(r.type) && !r.external) docPath = r.target;
  const xml = await zip.text(docPath);
  if (!xml) throw new Error('в файле нет основного текста документа');
  const dir = dirOf(docPath);
  const ctx = {
    rels: await readRels(zip, docPath),
    styles: docxStyles(parseXml(await zip.text(dir + 'styles.xml') || '')),
    numbering: docxNumbering(parseXml(await zip.text(dir + 'numbering.xml') || '')),
  };
  const body = find(parseXml(xml), 'body');
  const blocks = [];
  docxBody(body ? body.kids : [], blocks, ctx);
  return { blocks: squeeze(blocks) };
}

function docxBody(nodes, out, ctx) {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    const ln = lname(n.name);
    if (ln === 'p') docxPara(n, out, ctx);
    else if (ln === 'tbl') out.push(docxTable(n, ctx));
    else if (ln === 'sdt') docxBody((kid(n, 'sdtContent') || { kids: [] }).kids, out, ctx);
    else if (['customXml', 'smartTag', 'ins', 'moveTo', 'sdtContent'].includes(ln)) docxBody(n.kids, out, ctx);
  }
}

function docxPara(p, out, ctx) {
  const pPr = kid(p, 'pPr');
  const sid = attr(kid(pPr, 'pStyle'), 'val') || '';
  const st = ctx.styles.get(sid);
  let level = st ? st.heading : 0;
  const m = !st && HEADING_NAME.exec(sid);
  if (m) level = Number(m[1]);
  const ol = attr(kid(pPr, 'outlineLvl'), 'val');
  if (ol != null && Number(ol) < 9) level = Number(ol) + 1;
  const runs = [];
  docxRuns(p.kids, runs, ctx, { b: st && st.b, i: st && st.i });
  if (kid(pPr, 'pageBreakBefore') && !/^(0|false)$/.test(attr(kid(pPr, 'pageBreakBefore'), 'val') || '')) out.push({ k: 'page' });
  const numPr = kid(pPr, 'numPr') || (st && st.numPr);
  const align = { center: 'center', right: 'right', end: 'right', both: 'justify', distribute: 'justify' }[attr(kid(pPr, 'jc'), 'val')] || '';
  // разрывы страниц внутри абзаца делят его на части
  const parts = [[]];
  for (const r of runs) { if (r.page) parts.push([]); else parts[parts.length - 1].push(r); }
  parts.forEach((part, i) => {
    if (i) out.push({ k: 'page' });
    const rs = trimRuns(part);
    if (level && hasContent(rs)) out.push({ k: 'h', level: Math.min(level, 6), runs: rs });
    else if (numPr && attr(kid(numPr, 'numId'), 'val') && attr(kid(numPr, 'numId'), 'val') !== '0' && hasContent(rs)) {
      const ilvl = Number(attr(kid(numPr, 'ilvl'), 'val') || 0);
      out.push({ k: 'li', ordered: ctx.numbering.ordered(attr(kid(numPr, 'numId'), 'val'), ilvl), level: ilvl, runs: rs });
    } else if (onlyImages(rs)) for (const r of rs) { if (r.img) out.push({ k: 'img', src: r.img }); }
    else out.push({ k: 'p', runs: rs, align, sub: st && st.subtitle ? true : undefined });
  });
}

function docxRuns(nodes, out, ctx, base, href = '') {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    const ln = lname(n.name);
    if (ln === 'r') docxRun(n, out, ctx, base, href);
    else if (ln === 'hyperlink') {
      const rel = ctx.rels.get(relId(n));
      docxRuns(n.kids, out, ctx, base, rel && rel.external ? safeHref(rel.target) : '');
    } else if (['ins', 'smartTag', 'customXml', 'fldSimple', 'sdt', 'sdtContent', 'moveTo', 'bdo', 'dir'].includes(ln)) docxRuns(n.kids, out, ctx, base, href);
    else if (ln === 'oMath' || ln === 'oMathPara') pushText(out, findAll(n, 't').map(textOf).join(' '), { i: true });
  }
}

function docxRun(r, out, ctx, base, href) {
  const rPr = kid(r, 'rPr');
  const on = (name, dflt) => {
    const e = kid(rPr, name);
    if (!e) return dflt;
    const v = attr(e, 'val');
    return v == null || !/^(0|false|off|none)$/i.test(v);
  };
  const fmt = { b: on('b', base.b), i: on('i', base.i), u: on('u', false), s: on('strike', false) || on('dstrike', false) };
  const va = attr(kid(rPr, 'vertAlign'), 'val');
  if (va === 'superscript') fmt.sup = true;
  else if (va === 'subscript') fmt.sub = true;
  if (href) fmt.href = href;
  for (const n of r.kids) {
    if (typeof n === 'string') continue;
    const ln = lname(n.name);
    if (ln === 't') pushText(out, textOf(n), fmt);
    else if (ln === 'tab' || ln === 'ptab') pushText(out, '\t', fmt);
    else if (ln === 'br' || ln === 'cr') out.push(attr(n, 'type') === 'page' ? { page: true } : { br: true });
    else if (ln === 'noBreakHyphen') pushText(out, '-', fmt);
    else if (ln === 'sym') pushText(out, '•', fmt);
    else if (ln === 'footnoteReference' || ln === 'endnoteReference') pushText(out, '*', { sup: true });
    else if (ln === 'drawing' || ln === 'pict' || ln === 'object' || ln === 'AlternateContent') {
      const seen = new Set();
      for (const blip of [...findAll(n, 'blip'), ...findAll(n, 'imagedata')]) {
        const rel = ctx.rels.get(relId(blip, 'embed') || relId(blip));
        if (rel && !rel.external && !seen.has(rel.target)) { seen.add(rel.target); out.push({ img: rel.target }); }
      }
      // надписи (текстовые поля) — их текст тоже часть документа
      for (const box of findAll(n, 'txbxContent').slice(0, 1)) {
        const inner = [];
        docxBody(box.kids, inner, ctx);
        const t = blocksText(inner);
        if (t.trim()) pushText(out, ` ${t.trim()} `, fmt);
      }
    }
  }
}

function docxTable(tbl, ctx) {
  const rows = [], above = [];
  for (const tr of kids(tbl, 'tr')) {
    const row = [];
    let col = 0;
    for (const tc of kids(tr, 'tc')) {
      const tcPr = kid(tc, 'tcPr');
      const span = Math.max(1, Number(attr(kid(tcPr, 'gridSpan'), 'val') || 1));
      const vm = kid(tcPr, 'vMerge');
      const merge = vm ? attr(vm, 'val') || 'continue' : null;
      if (merge === 'continue' && above[col]) {
        above[col].rowspan = (above[col].rowspan || 1) + 1;
        col += span;
        continue;
      }
      const blocks = [];
      docxBody(tc.kids, blocks, ctx);
      const cell = { blocks };
      if (span > 1) cell.colspan = span;
      row.push(cell);
      for (let c = col; c < col + span; c++) above[c] = merge === 'restart' ? cell : null;
      col += span;
    }
    rows.push(row);
  }
  return { k: 'table', rows };
}

/** Несколько пустых абзацев подряд (отступы в Word) — один. */
function squeeze(blocks) {
  const out = [];
  for (const b of blocks) {
    const empty = b.k === 'p' && !hasContent(b.runs);
    if (empty && (!out.length || (out[out.length - 1].k === 'p' && !hasContent(out[out.length - 1].runs)))) continue;
    out.push(b);
  }
  while (out.length && out[out.length - 1].k === 'p' && !hasContent(out[out.length - 1].runs)) out.pop();
  return out;
}

// ───────── OpenDocument (ODT) ─────────
function odfStyles(...roots) {
  const text = new Map(), lists = new Map();
  for (const root of roots) {
    for (const s of findAll(root, 'style')) {
      const name = attr(s, 'name');
      const tp = kid(s, 'text-properties');
      const pos = attr(tp, 'text-position') || '';
      text.set(name, {
        parent: attr(s, 'parent-style-name') || '',
        b: /bold|[6-9]00/.test(attr(tp, 'font-weight') || ''),
        i: /italic|oblique/.test(attr(tp, 'font-style') || ''),
        u: !!attr(tp, 'text-underline-style') && attr(tp, 'text-underline-style') !== 'none',
        s: !!attr(tp, 'text-line-through-style') && attr(tp, 'text-line-through-style') !== 'none',
        sup: /^super|^\d/.test(pos) && !/^-/.test(pos), sub: /^sub|^-/.test(pos),
      });
    }
    for (const l of findAll(root, 'list-style')) {
      const first = l.kids.find((k) => typeof k !== 'string');
      lists.set(attr(l, 'name'), !!first && lname(first.name) === 'list-level-style-number');
    }
  }
  return { text, lists };
}

function odfHeading(styles, name) {
  for (let s = styles.text.get(name), guard = 0; guard < 10; guard++) {
    const m = /heading[_ ]?(?:_20_)?(\d)/i.exec(name || '');
    if (m) return Number(m[1]);
    if (!s || !s.parent) return 0;
    name = s.parent;
    s = styles.text.get(name);
  }
  return 0;
}

export async function readOdt(zip) {
  const content = parseXml(await zip.text('content.xml'));
  const styles = odfStyles(find(content, 'automatic-styles'), parseXml(await zip.text('styles.xml') || ''));
  const body = find(content, 'text');
  const blocks = [];
  odtBody(body ? body.kids : [], blocks, styles, 0, false);
  return { blocks: squeeze(blocks) };
}

function odtFmt(styles, name, base = {}) {
  const s = styles.text.get(name);
  if (!s) return base;
  const f = { ...base };
  for (const k of ['b', 'i', 'u', 's', 'sup', 'sub']) if (s[k]) f[k] = true;
  return f;
}

function odtBody(nodes, out, styles, depth, ordered) {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    const ln = lname(n.name);
    if (ln === 'h') out.push({ k: 'h', level: Math.min(6, Number(attr(n, 'outline-level') || 1)), runs: trimRuns(odtRuns(n.kids, styles, odtFmt(styles, attr(n, 'style-name')))) });
    else if (ln === 'p') {
      const runs = trimRuns(odtRuns(n.kids, styles, odtFmt(styles, attr(n, 'style-name'))));
      const level = odfHeading(styles, attr(n, 'style-name'));
      if (level && hasContent(runs)) out.push({ k: 'h', level, runs });
      else if (onlyImages(runs)) for (const r of runs) { if (r.img) out.push({ k: 'img', src: r.img }); }
      else out.push({ k: 'p', runs });
    } else if (ln === 'list') {
      const ord = styles.lists.has(attr(n, 'style-name')) ? styles.lists.get(attr(n, 'style-name')) : ordered;
      for (const item of kids(n).filter((k) => /^list-(item|header)$/.test(lname(k.name)))) {
        for (const c of item.kids) {
          if (typeof c === 'string') continue;
          const cl = lname(c.name);
          if (cl === 'list') odtBody([c], out, styles, depth + 1, ord);
          else if (cl === 'p' || cl === 'h') {
            const runs = trimRuns(odtRuns(c.kids, styles, odtFmt(styles, attr(c, 'style-name'))));
            if (hasContent(runs)) out.push({ k: 'li', ordered: ord, level: depth, runs });
          }
        }
      }
    } else if (ln === 'table') out.push(odtTable(n, styles));
    else if (['section', 'index-body', 'table-of-content', 'alphabetical-index', 'illustration-index'].includes(ln)) odtBody(n.kids, out, styles, depth, ordered);
    else if (ln === 'frame') { const im = find(n, 'image'); if (im && attr(im, 'href')) out.push({ k: 'img', src: attr(im, 'href') }); }
  }
}

function odtRuns(nodes, styles, fmt, out = []) {
  for (const n of nodes) {
    if (typeof n === 'string') { pushText(out, n.replace(/\s+/g, ' '), fmt); continue; }
    const ln = lname(n.name);
    if (ln === 'span') odtRuns(n.kids, styles, odtFmt(styles, attr(n, 'style-name'), fmt), out);
    else if (ln === 'a') odtRuns(n.kids, styles, { ...fmt, href: safeHref(attr(n, 'href')) }, out);
    else if (ln === 's') pushText(out, ' '.repeat(Math.min(50, Number(attr(n, 'c') || 1))), fmt);
    else if (ln === 'tab') pushText(out, '\t', fmt);
    else if (ln === 'line-break') out.push({ br: true });
    else if (ln === 'frame') { const im = find(n, 'image'); if (im && attr(im, 'href')) out.push({ img: attr(im, 'href') }); }
    else if (ln === 'note' || ln === 'annotation') pushText(out, '*', { sup: true });
    else if (!['bookmark', 'bookmark-start', 'bookmark-end', 'soft-page-break', 'sequence-decls'].includes(ln)) odtRuns(n.kids, styles, fmt, out);
  }
  return out;
}

function odtTable(t, styles) {
  const rows = [];
  const walk = (el) => {
    for (const r of kids(el)) {
      const ln = lname(r.name);
      if (ln === 'table-row') {
        const repeat = Math.min(Number(attr(r, 'number-rows-repeated') || 1), 50);
        const row = [];
        for (const c of kids(r)) {
          const cl = lname(c.name);
          if (cl === 'covered-table-cell') continue;
          if (cl !== 'table-cell') continue;
          const blocks = [];
          odtBody(c.kids, blocks, styles, 0, false);
          const times = Math.min(Number(attr(c, 'number-columns-repeated') || 1), blocks.length ? 50 : 1);
          for (let i = 0; i < times; i++) {
            const cell = { blocks };
            if (Number(attr(c, 'number-columns-spanned') || 1) > 1) cell.colspan = Number(attr(c, 'number-columns-spanned'));
            if (Number(attr(c, 'number-rows-spanned') || 1) > 1) cell.rowspan = Number(attr(c, 'number-rows-spanned'));
            row.push(cell);
          }
        }
        for (let i = 0; i < repeat && rows.length < 2000; i++) rows.push(row);
      } else if (/^table-(header-rows|rows|row-group)$/.test(ln)) walk(r);
    }
  };
  walk(t);
  // пустые столбцы и строки в конце (так ODF обозначает «до края листа») не показываем
  return { k: 'table', rows: trimTable(rows) };
}

function trimTable(rows) {
  const filled = (c) => c && c.blocks && c.blocks.length && blocksText(c.blocks).trim();
  let r = rows.slice();
  while (r.length && !r[r.length - 1].some(filled)) r.pop();
  const width = Math.max(0, ...r.map((row) => { let w = row.length; while (w && !filled(row[w - 1])) w--; return w; }));
  return r.map((row) => row.slice(0, Math.max(width, 1)));
}

// ───────── FB2 ─────────
export function readFb2(xmlText) {
  const x = parseXml(xmlText);
  const bins = new Map();
  for (const b of findAll(x, 'binary')) bins.set(attr(b, 'id'), `data:${attr(b, 'content-type') || 'image/jpeg'};base64,${textOf(b).replace(/\s+/g, '')}`);
  const img = (el) => bins.get(String(attr(el, 'href') || '').replace(/^#/, '')) || '';
  const ti = find(x, 'title-info');
  const title = textOf(find(ti, 'book-title')).trim();
  const author = kids(ti, 'author').map((a) => ['first-name', 'middle-name', 'last-name'].map((n) => textOf(kid(a, n)).trim()).filter(Boolean).join(' ')).filter(Boolean).join(', ');
  const blocks = [];
  const cover = find(find(ti, 'coverpage'), 'image');
  if (cover && img(cover)) blocks.push({ k: 'img', src: img(cover) });
  const ann = find(ti, 'annotation');
  if (ann) blocks.push({ k: 'quote', blocks: fb2Blocks(ann.kids, 1, img) });
  const book = find(x, 'FictionBook') || x;
  for (const body of kids(book, 'body')) {
    if (attr(body, 'name') === 'notes') blocks.push({ k: 'hr' });
    fb2Blocks(body.kids, 1, img, blocks);
  }
  return { title, author, blocks };
}

function fb2Runs(nodes, fmt = {}, out = []) {
  for (const n of nodes) {
    if (typeof n === 'string') { pushText(out, n.replace(/\s+/g, ' '), fmt); continue; }
    const ln = lname(n.name);
    const f = { ...fmt };
    if (ln === 'strong') f.b = true;
    else if (ln === 'emphasis') f.i = true;
    else if (ln === 'strikethrough') f.s = true;
    else if (ln === 'sub' || ln === 'sup' || ln === 'code') f[ln] = true;
    else if (ln === 'a') f.href = safeHref(attr(n, 'href'));
    fb2Runs(n.kids, f, out);
  }
  return out;
}

function fb2Blocks(nodes, depth, img, out = []) {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    const ln = lname(n.name);
    if (ln === 'section') fb2Blocks(n.kids, depth + 1, img, out);
    else if (ln === 'title') {
      const runs = [];
      for (const p of kids(n, 'p')) { if (runs.length) runs.push({ br: true }); fb2Runs(p.kids, {}, runs); }
      if (hasContent(runs)) out.push({ k: 'h', level: Math.min(depth, 6), runs: trimRuns(runs) });
    } else if (ln === 'subtitle') out.push({ k: 'p', runs: trimRuns(fb2Runs(n.kids, { b: true })), align: 'center' });
    else if (ln === 'p') out.push({ k: 'p', runs: trimRuns(fb2Runs(n.kids)) });
    else if (ln === 'empty-line') out.push({ k: 'p', runs: [] });
    else if (ln === 'image') { const src = img(n); if (src) out.push({ k: 'img', src }); }
    else if (ln === 'epigraph' || ln === 'cite' || ln === 'annotation') out.push({ k: 'quote', blocks: fb2Blocks(n.kids, depth, img) });
    else if (ln === 'text-author') out.push({ k: 'p', runs: trimRuns(fb2Runs(n.kids, { i: true })), align: 'right' });
    else if (ln === 'poem') {
      const inner = [];
      for (const part of kids(n)) {
        const pl = lname(part.name);
        if (pl === 'title') fb2Blocks([part], depth + 1, img, inner);
        else if (pl === 'stanza') {
          const runs = [];
          for (const v of kids(part, 'v')) { if (runs.length) runs.push({ br: true }); fb2Runs(v.kids, {}, runs); }
          inner.push({ k: 'p', runs });
        } else if (pl === 'text-author') inner.push({ k: 'p', runs: trimRuns(fb2Runs(part.kids, { i: true })), align: 'right' });
      }
      out.push({ k: 'quote', blocks: inner });
    } else if (ln === 'table') {
      out.push({ k: 'table', rows: kids(n, 'tr').map((tr) => kids(tr).map((c) => ({ blocks: [{ k: 'p', runs: trimRuns(fb2Runs(c.kids)) }], head: lname(c.name) === 'th' }))) });
    }
  }
  return out;
}

// ───────── HTML-разметка (главы EPUB) ─────────
const BLOCK = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'figure', 'figcaption', 'body',
  'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
  'hr', 'dl', 'dt', 'dd', 'center', 'address', 'details', 'summary', 'caption', 'html']);
const SKIP = new Set(['script', 'style', 'head', 'title', 'noscript', 'template', 'iframe', 'object', 'embed', 'button', 'input',
  'select', 'textarea', 'form', 'math', 'canvas', 'video', 'audio']);

function inlineFmt(tag, el, fmt) {
  const f = { ...fmt };
  if (tag === 'b' || tag === 'strong') f.b = true;
  else if (tag === 'i' || tag === 'em' || tag === 'cite' || tag === 'var' || tag === 'dfn') f.i = true;
  else if (tag === 'u' || tag === 'ins') f.u = true;
  else if (tag === 's' || tag === 'strike' || tag === 'del') f.s = true;
  else if (tag === 'sup' || tag === 'sub') f[tag] = true;
  else if (tag === 'code' || tag === 'kbd' || tag === 'samp' || tag === 'tt') f.code = true;
  else if (tag === 'a') { const h = safeHref(attr(el, 'href')); if (h) f.href = h; }
  return f;
}

/** Элемент HTML (из parseXml) → блоки. base — папка файла: от неё считаются пути картинок. */
export function htmlBlocks(el, base = '') {
  const out = [];
  let runs = [];
  const flush = () => {
    if (hasContent(runs)) {
      const rs = trimRuns(runs);
      if (onlyImages(rs)) for (const r of rs) { if (r.img) out.push({ k: 'img', src: r.img }); }
      else out.push({ k: 'p', runs: rs });
    }
    runs = [];
  };
  const imgSrc = (n) => {
    const s = String(attr(n, 'src') || attr(n, 'href') || '');
    if (!s) return '';
    if (/^data:image\//i.test(s)) return s;
    if (/^[a-z]+:/i.test(s)) return '';            // чужие сайты не загружаем
    let p = s.split('#')[0];
    try { p = decodeURI(p); } catch (e) { /* как есть */ }
    return resolvePath(base, p);
  };
  const inline = (node, fmt, into) => {
    for (const n of node.kids) {
      if (typeof n === 'string') { pushText(into, n.replace(/\s+/g, ' '), fmt); continue; }
      const tag = lname(n.name).toLowerCase();
      if (SKIP.has(tag)) continue;
      if (tag === 'br') into.push({ br: true });
      else if (tag === 'img' || tag === 'image') { const s = imgSrc(n); if (s) into.push({ img: s }); }
      else if (tag === 'svg') { const im = find(n, 'image'); if (im && imgSrc(im)) into.push({ img: imgSrc(im) }); }
      else inline(n, inlineFmt(tag, n, fmt), into);
    }
    return into;
  };
  const list = (node, ordered, level) => {
    for (const li of kids(node)) {
      const tag = lname(li.name).toLowerCase();
      if (tag === 'ul' || tag === 'ol') { list(li, tag === 'ol', level + 1); continue; }
      if (tag !== 'li') continue;
      const own = { kids: li.kids.filter((k) => typeof k === 'string' || !/^(ul|ol)$/i.test(lname(k.name))) };
      const rs = trimRuns(inline(own, {}, []));
      if (hasContent(rs)) out.push({ k: 'li', ordered, level, runs: rs });
      for (const sub of kids(li).filter((k) => /^(ul|ol)$/i.test(lname(k.name)))) list(sub, lname(sub.name).toLowerCase() === 'ol', level + 1);
    }
  };
  const walk = (node, fmt) => {
    for (const n of node.kids) {
      if (typeof n === 'string') { pushText(runs, n.replace(/\s+/g, ' '), fmt); continue; }
      const tag = lname(n.name).toLowerCase();
      if (SKIP.has(tag)) continue;
      if (tag === 'br') { runs.push({ br: true }); continue; }
      if (tag === 'img' || tag === 'image' || tag === 'svg') { inline({ kids: [n] }, fmt, runs); continue; }
      if (!BLOCK.has(tag)) { walk(n, inlineFmt(tag, n, fmt)); continue; }
      flush();
      if (/^h[1-6]$/.test(tag)) { const rs = trimRuns(inline(n, {}, [])); if (hasContent(rs)) out.push({ k: 'h', level: Number(tag[1]), runs: rs }); }
      else if (tag === 'ul' || tag === 'ol') list(n, tag === 'ol', 0);
      else if (tag === 'pre') out.push({ k: 'pre', text: textOf(n).replace(/^\n/, '') });
      else if (tag === 'blockquote') out.push({ k: 'quote', blocks: htmlBlocks(n, base) });
      else if (tag === 'table') out.push(htmlTable(n, base));
      else if (tag === 'hr') out.push({ k: 'hr' });
      else walk(n, fmt);
      flush();
    }
  };
  walk(el, {});
  flush();
  return out;
}

function htmlTable(t, base) {
  const rows = [];
  const walk = (el) => {
    for (const r of kids(el)) {
      const tag = lname(r.name).toLowerCase();
      if (tag === 'tr') {
        rows.push(kids(r).filter((c) => /^t[dh]$/i.test(lname(c.name))).map((c) => {
          const cell = { blocks: htmlBlocks(c, base), head: lname(c.name).toLowerCase() === 'th' };
          if (Number(attr(c, 'colspan')) > 1) cell.colspan = Math.min(50, Number(attr(c, 'colspan')));
          if (Number(attr(c, 'rowspan')) > 1) cell.rowspan = Math.min(500, Number(attr(c, 'rowspan')));
          return cell;
        }));
      } else if (/^(thead|tbody|tfoot)$/.test(tag)) walk(r);
    }
  };
  walk(t);
  return { k: 'table', rows };
}

// ───────── EPUB ─────────
/** Книга EPUB: { title, author, chapters: [{ path, title, blocks }] } (главы по порядку чтения). */
export async function readEpub(zip, { limit = 400 } = {}) {
  const container = parseXml(await zip.text('META-INF/container.xml'));
  const opfPath = attr(find(container, 'rootfile'), 'full-path');
  if (!opfPath) throw new Error('в книге нет описания содержимого');
  const opf = parseXml(await zip.text(opfPath));
  const dir = dirOf(opfPath);
  const manifest = new Map();
  for (const it of findAll(opf, 'item')) {
    let href = attr(it, 'href') || '';
    try { href = decodeURI(href); } catch (e) { /* как есть */ }
    manifest.set(attr(it, 'id'), { path: resolvePath(dir, href), type: attr(it, 'media-type') || '' });
  }
  const spine = findAll(opf, 'itemref').map((r) => manifest.get(attr(r, 'idref'))).filter((it) => it && /html|xml/.test(it.type));
  const chapters = [];
  for (const it of spine.slice(0, limit)) {
    const x = parseXml(await zip.text(it.path));
    const blocks = htmlBlocks(find(x, 'body') || x, dirOf(it.path));
    const h = blocks.find((b) => b.k === 'h');
    chapters.push({ path: it.path, title: h ? h.runs.map((r) => r.t || '').join('').trim() : '', blocks });
  }
  return { title: textOf(find(opf, 'title')).trim(), author: textOf(find(opf, 'creator')).trim(), chapters };
}

// ───────── Apple Pages, Numbers, Keynote ─────────
/** Готовое превью внутри файла iWork: { kind: 'image' | 'pdf', path } или null. */
export function iworkPreview(zip) {
  for (const n of ['preview.jpg', 'QuickLook/Preview.jpg', 'preview-web.jpg', 'QuickLook/Thumbnail.jpg', 'preview-micro.jpg']) {
    const e = zip.find(n);
    if (e) return { kind: 'image', path: e.name };
  }
  const pdf = zip.find('QuickLook/Preview.pdf');
  return pdf ? { kind: 'pdf', path: pdf.name } : null;
}
