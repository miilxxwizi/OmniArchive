/* OmniArchive · Проводник — таблицы для окна просмотра (без DOM: работают и в Node-тестах).
 *
 * Excel (XLSX, XLSM), OpenDocument (ODS), CSV и TSV. Лист: { name, rows, merges, width, height,
 * truncated, hidden } — rows[r][c] = { v: текст для показа, num: число (выравнивается вправо) } | null,
 * merges: [{ r, c, rs, cs }] (объединённые ячейки). Большие листы обрезаются до MAX_ROWS × MAX_COLS.
 */
import { parseXml, kids, find, findAll, textOf, attr, lname, readRels, entities, relId } from './fmt-core.js';

export const MAX_ROWS = 3000;
export const MAX_COLS = 150;

const ru = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 10, useGrouping: false });

/** 0 → "A", 26 → "AA". */
export function colName(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
/** "B12" → { r: 11, c: 1 }. */
export function cellRef(ref) {
  const m = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec(ref || '');
  if (!m) return null;
  let c = 0;
  for (const ch of m[1].toUpperCase()) c = c * 26 + ch.charCodeAt(0) - 64;
  return { r: Number(m[2]) - 1, c: c - 1 };
}

function finish(name, grid, merges, extra = {}) {
  let height = grid.length;
  while (height && !(grid[height - 1] || []).some((c) => c && c.v !== '')) height--;
  let width = 0;
  for (let r = 0; r < height; r++) {
    const row = grid[r] || [];
    for (let c = row.length - 1; c >= width; c--) if (row[c] && row[c].v !== '') { width = c + 1; break; }
  }
  for (const m of merges) { height = Math.max(height, Math.min(MAX_ROWS, m.r + m.rs)); width = Math.max(width, Math.min(MAX_COLS, m.c + m.cs)); }
  const rows = [];
  for (let r = 0; r < height; r++) rows.push((grid[r] || []).slice(0, width));
  return { name, rows, merges: merges.filter((m) => m.r < height && m.c < width), width, height, ...extra };
}

// ───────── CSV ─────────
/** Разделитель по первым строкам: ; , табуляция или |. */
export function csvDelimiter(text) {
  const sample = text.slice(0, 20000).split(/\r?\n/).filter((l) => l.trim()).slice(0, 10);
  let best = ',', score = -1;
  for (const d of [';', ',', '\t', '|']) {
    const counts = sample.map((l) => l.replace(/"[^"]*"/g, '').split(d).length - 1);
    if (!counts.length || !counts[0]) continue;
    const same = counts.filter((n) => n === counts[0]).length;
    const s = same * 100 + counts[0];
    if (s > score) { score = s; best = d; }
  }
  return best;
}

/** Строки CSV с учётом кавычек (поля могут содержать разделитель и переводы строк). */
export function parseCsv(text, delim = csvDelimiter(text), max = MAX_ROWS + 1) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
      continue;
    }
    if (ch === '"' && !cell.trim()) { q = true; cell = ''; continue; }
    if (ch === delim) { row.push(cell); cell = ''; continue; }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      if (rows.length >= max) return rows;
      continue;
    }
    cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const NUMERIC = /^[-+]?(?:\d[\d  ]*)(?:[.,]\d+)?(?:[eE][-+]?\d+)?\s*%?$/;

export function csvSheet(text, name = 'CSV') {
  const all = parseCsv(text.replace(/^﻿/, ''));
  const truncated = all.length > MAX_ROWS;
  const grid = all.slice(0, MAX_ROWS).map((r) => r.slice(0, MAX_COLS).map((v) => ({ v, num: NUMERIC.test(v.trim()) })));
  return finish(name, grid, [], { truncated, header: true });
}

// ───────── XLSX ─────────
const BUILTIN = {
  0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??',
  14: 'dd.mm.yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss',
  22: 'dd.mm.yyyy h:mm', 37: '#,##0 ;(#,##0)', 38: '#,##0 ;[Red](#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;[Red](#,##0.00)',
  45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mmss.0', 48: '##0.0E+0', 49: '@',
};

function isDateCode(code) {
  const c = String(code || '').replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '');
  return /[dmyhs]/i.test(c) && !/^[#0.,% E+-]+$/i.test(c) && !/0\.0*E/i.test(c);
}

function excelDate(n, date1904, code) {
  const ms = Math.round((n + (date1904 ? 1462 : 0)) * 864e5) + Date.UTC(1899, 11, 30);
  const d = new Date(ms);
  const p = (x) => String(x).padStart(2, '0');
  const c = String(code || '').toLowerCase().replace(/"[^"]*"/g, '');
  const date = `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
  const time = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}${/s/.test(c) ? ':' + p(d.getUTCSeconds()) : ''}`;
  const hasTime = /h|:mm|ss/.test(c), hasDate = /d|y/.test(c) || /m(?!m?:)/.test(c.replace(/h+:?m+/g, ''));
  if (hasTime && !hasDate) return n >= 1 && /\[h\]/.test(c) ? `${Math.floor(n * 24)}:${p(d.getUTCMinutes())}` : time;
  return hasTime ? `${date} ${time}` : date;
}

function formatNumber(raw, code) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  const c = String(code || 'General');
  if (/^general$/i.test(c) || c === '@') return ru.format(Number(n.toPrecision(12)));
  const sect = c.split(';')[n < 0 && c.includes(';') ? 1 : 0] || c;
  const dec = (/\.(0+)/.exec(sect) || ['', ''])[1].length;
  const pct = sect.includes('%');
  const v = pct ? n * 100 : n;
  const grouping = /#,#|0,0/.test(sect);
  const s = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: grouping })
    .format(n < 0 && c.includes(';') ? Math.abs(v) : v);
  const cur = (/\[\$([^\]-]+)/.exec(sect) || [])[1] || (/[₽$€£¥]|р\.|руб/.exec(sect) || [])[0] || '';
  return `${s}${pct ? ' %' : ''}${cur ? ' ' + cur.replace(/^\s+/, '') : ''}`;
}

function sharedStrings(xml) {
  const out = [];
  if (!xml) return out;
  for (const m of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    const body = m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
    let s = '';
    for (const t of body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) s += t[1];
    out.push(entities(s));
  }
  return out;
}

function xlsxStyles(xml) {
  const fmts = new Map(Object.entries(BUILTIN).map(([k, v]) => [Number(k), v]));
  const x = parseXml(xml || '');
  for (const f of findAll(x, 'numFmt')) fmts.set(Number(attr(f, 'numFmtId')), attr(f, 'formatCode') || '');
  const xfs = find(x, 'cellXfs');
  return kids(xfs, 'xf').map((xf) => fmts.get(Number(attr(xf, 'numFmtId') || 0)) || 'General');
}

/** Книга Excel: { sheets: [{ name, hidden, load() → лист }] } — листы читаются по запросу. */
export async function readXlsx(zip) {
  let wbPath = 'xl/workbook.xml';
  for (const r of (await readRels(zip, '')).values()) if (/officeDocument$/.test(r.type) && !r.external) wbPath = r.target;
  const wb = parseXml(await zip.text(wbPath));
  if (!find(wb, 'workbook')) throw new Error('в файле нет книги Excel');
  const date1904 = /^(1|true)$/.test(attr(find(wb, 'workbookPr'), 'date1904') || '');
  const rels = await readRels(zip, wbPath);
  let strings = null, styles = null;
  for (const r of rels.values()) {
    if (/sharedStrings$/.test(r.type)) strings = sharedStrings(await zip.text(r.target));
    else if (/styles$/.test(r.type)) styles = xlsxStyles(await zip.text(r.target));
  }
  strings = strings || sharedStrings(await zip.text('xl/sharedStrings.xml'));
  styles = styles || xlsxStyles(await zip.text('xl/styles.xml'));
  const sheets = findAll(wb, 'sheet').map((s) => {
    const rel = rels.get(relId(s));
    const name = attr(s, 'name') || 'Лист';
    return {
      name, hidden: !!attr(s, 'state') && attr(s, 'state') !== 'visible',
      load: async () => (rel ? xlsxSheet(name, await zip.text(rel.target), strings, styles, date1904) : finish(name, [], [])),
    };
  });
  return { sheets };
}

const ROW_OR_CELL = /<row\b([^>]*?)(\/)?>|<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
const ATTRS = { r: /\br="([^"]*)"/, t: /\bt="([^"]*)"/, s: /\bs="([^"]*)"/ };
const A = (s, name) => { const m = ATTRS[name].exec(s || ''); return m ? m[1] : null; };

export function xlsxSheet(name, xml, strings = [], styles = [], date1904 = false) {
  const grid = [];
  let r = -1, c = -1, truncated = false;
  ROW_OR_CELL.lastIndex = 0;
  let m;
  while ((m = ROW_OR_CELL.exec(xml || ''))) {
    if (m[1] !== undefined || m[2] !== undefined) {
      const rn = A(m[1], 'r');
      r = rn ? Number(rn) - 1 : r + 1;
      c = -1;
      if (r >= MAX_ROWS) { truncated = true; break; }
      continue;
    }
    const at = m[3], inner = m[4] || '';
    const ref = cellRef(A(at, 'r'));
    if (ref) { r = ref.r; c = ref.c; } else c++;
    if (r >= MAX_ROWS) { truncated = true; break; }
    if (c >= MAX_COLS) { truncated = true; continue; }
    const t = A(at, 't') || 'n';
    const vm = /<v>([\s\S]*?)<\/v>/.exec(inner);
    const raw = vm ? entities(vm[1]) : '';
    let v = '', num = false;
    if (t === 's') v = strings[Number(raw)] ?? '';
    else if (t === 'inlineStr') v = entities([...inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(''));
    else if (t === 'str') v = raw;
    else if (t === 'b') v = raw === '1' ? 'ИСТИНА' : 'ЛОЖЬ';
    else if (t === 'e') v = raw;
    else if (t === 'd') v = raw.replace('T', ' ').replace(/Z$/, '');
    else if (raw !== '') {
      const code = styles[Number(A(at, 's') || 0)] || 'General';
      v = isDateCode(code) ? excelDate(Number(raw), date1904, code) : formatNumber(raw, code);
      num = true;
    }
    if (v === '' && !vm) continue;
    (grid[r] || (grid[r] = []))[c] = { v, num };
  }
  const merges = [];
  for (const mm of (xml || '').matchAll(/<mergeCell\b[^>]*\bref="([A-Z]+\d+):([A-Z]+\d+)"/g)) {
    const a = cellRef(mm[1]), b = cellRef(mm[2]);
    if (a && b && a.r < MAX_ROWS && a.c < MAX_COLS) merges.push({ r: a.r, c: a.c, rs: b.r - a.r + 1, cs: b.c - a.c + 1 });
  }
  return finish(name, grid, merges, { truncated });
}

// ───────── ODS ─────────
export async function readOds(zip) {
  const x = parseXml(await zip.text('content.xml'));
  const book = find(x, 'spreadsheet');
  if (!book) throw new Error('в файле нет таблицы OpenDocument');
  return { sheets: kids(book, 'table').map((t) => ({ name: attr(t, 'name') || 'Лист', hidden: false, load: async () => odsSheet(t) })) };
}

function odsSheet(t) {
  const grid = [], merges = [];
  let r = 0, truncated = false;
  const rowsOf = (el, out = []) => {
    for (const k of kids(el)) {
      const ln = lname(k.name);
      if (ln === 'table-row') out.push(k);
      else if (/^table-(header-rows|rows|row-group)$/.test(ln)) rowsOf(k, out);
    }
    return out;
  };
  for (const row of rowsOf(t)) {
    const repeat = Number(attr(row, 'number-rows-repeated') || 1);
    const cells = [];
    let c = 0;
    for (const cell of kids(row)) {
      const ln = lname(cell.name);
      if (ln !== 'table-cell' && ln !== 'covered-table-cell') continue;
      const times = Number(attr(cell, 'number-columns-repeated') || 1);
      const text = kids(cell, 'p').map(textOf).join('\n');
      const type = attr(cell, 'value-type') || '';
      const v = ln === 'covered-table-cell' ? null : { v: text, num: /^(float|percentage|currency)$/.test(type) };
      if (text) for (let i = 0; i < Math.min(times, MAX_COLS); i++) cells[c + i] = v;
      if (v && (Number(attr(cell, 'number-rows-spanned') || 1) > 1 || Number(attr(cell, 'number-columns-spanned') || 1) > 1)) {
        merges.push({ r, c, rs: Number(attr(cell, 'number-rows-spanned') || 1), cs: Number(attr(cell, 'number-columns-spanned') || 1) });
      }
      c += times;
      if (c >= MAX_COLS) { if (cells.length > MAX_COLS) truncated = true; break; }
    }
    const has = cells.some(Boolean);
    // «до края листа» ODF пишет одной строкой с огромным повтором — пустые повторы не разворачиваем
    for (let i = 0; i < (has ? repeat : 1) && r < MAX_ROWS; i++) { if (has) grid[r] = cells.slice(0, MAX_COLS); r++; }
    if (!has) r += repeat - 1;
    if (r >= MAX_ROWS) { truncated = has || truncated; break; }
  }
  return finish(attr(t, 'name') || 'Лист', grid, merges, { truncated });
}
