/* OmniArchive · Проводник — документы, таблицы и презентации в окне просмотра.
 *
 * Word, OpenDocument, EPUB, FB2, XPS и превью Apple iWork — страницей с оглавлением и картинками;
 * Excel, OpenDocument и CSV — листами с заголовками столбцов; PowerPoint и OpenDocument — слайдами,
 * где надписи и рисунки стоят на своих местах. Разметка собирается из моделей fmt-*.js, весь текст
 * экранируется: ничего из файла не выполняется.
 */
import { esc, html, plural, formatBytes } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openZip, parseXml, findAll, attr, decode, readAll } from './fmt-core.js';
import { readDocx, readOdt, readFb2, readEpub, iworkPreview, blocksText } from './fmt-docs.js';
import { readXlsx, readOds, csvSheet, colName, MAX_COLS } from './fmt-sheets.js';
import { readPptx, readOdp } from './fmt-slides.js';
import { mimeOf, picture } from './view-media.js';

const BATCH = 400;               // строк таблицы за раз

// ───────── блоки документа → HTML ─────────
function runsHtml(runs) {
  let out = '';
  for (const r of runs) {
    if (r.br) { out += '<br>'; continue; }
    if (r.img) { out += `<img class="vw-inline-img" alt="" data-src="${esc(r.img)}">`; continue; }
    if (r.t === undefined) continue;
    let s = esc(r.t);
    if (r.code) s = `<code>${s}</code>`;
    if (r.b) s = `<strong>${s}</strong>`;
    if (r.i) s = `<em>${s}</em>`;
    if (r.u) s = `<u>${s}</u>`;
    if (r.s) s = `<s>${s}</s>`;
    if (r.sup) s = `<sup>${s}</sup>`;
    if (r.sub) s = `<sub>${s}</sub>`;
    if (r.href) s = `<span class="vw-link" title="${esc(r.href)}">${s}</span>`;
    out += s;
  }
  return out;
}

function tableHtml(b) {
  const rows = b.rows.map((row) => `<tr>${row.map((c) => {
    const tag = c.head ? 'th' : 'td';
    return `<${tag}${c.colspan ? ` colspan="${c.colspan}"` : ''}${c.rowspan ? ` rowspan="${c.rowspan}"` : ''}>${blocksHtml(c.blocks || [])}</${tag}>`;
  }).join('')}</tr>`).join('');
  return `<div class="vw-table-wrap"><table class="vw-table">${rows}</table></div>`;
}

let headSeq = 0;
/** Модель блоков (fmt-docs.js) → HTML. Заголовки получают id для оглавления. */
export function blocksHtml(blocks) {
  let out = '';
  const lists = [];
  const close = () => { out += lists.pop().ordered ? '</ol>' : '</ul>'; };
  for (const b of blocks) {
    if (b.k !== 'li') while (lists.length) close();
    if (b.k === 'h') out += `<h${b.level} id="vw-h${++headSeq}">${runsHtml(b.runs)}</h${b.level}>`;
    else if (b.k === 'p') {
      const inner = runsHtml(b.runs);
      out += inner ? `<p${b.align ? ` style="text-align:${b.align}"` : ''}${b.sub ? ' class="vw-subtitle"' : ''}>${inner}</p>` : '<p class="vw-empty-p"></p>';
    } else if (b.k === 'li') {
      while (lists.length && lists[lists.length - 1].level > b.level) close();
      if (lists.length && lists[lists.length - 1].level === b.level && lists[lists.length - 1].ordered !== b.ordered) close();
      while (!lists.length || lists[lists.length - 1].level < b.level) {
        // первый список открывается сразу на уровне пункта, следующие уровни — вложенными списками
        lists.push({ ordered: b.ordered, level: lists.length ? lists[lists.length - 1].level + 1 : b.level });
        out += b.ordered ? '<ol>' : '<ul>';
      }
      out += `<li>${runsHtml(b.runs)}</li>`;
    } else if (b.k === 'table') out += tableHtml(b);
    else if (b.k === 'img') out += `<figure class="vw-figure"><img alt="" data-src="${esc(b.src)}"></figure>`;
    else if (b.k === 'quote') out += `<blockquote>${blocksHtml(b.blocks)}</blockquote>`;
    else if (b.k === 'pre') out += `<pre class="vw-pre">${esc(b.text)}</pre>`;
    else if (b.k === 'hr') out += '<hr>';
    else if (b.k === 'page') out += '<div class="vw-pagebreak" aria-hidden="true"></div>';
  }
  while (lists.length) close();
  return out;
}

/** Картинки документа: пути внутри ZIP превращаются в адреса blob:. */
async function hydrateImages(root, env, resolve) {
  for (const img of [...root.querySelectorAll('img[data-src]')]) {
    const src = img.dataset.src;
    img.removeAttribute('data-src');
    if (src.startsWith('data:')) { img.src = src; continue; }
    const type = mimeOf(src);
    if (!type.startsWith('image/')) {
      img.replaceWith(html(`<span class="vw-noimg">${icon('image')}рисунок ${esc((src.split('.').pop() || '').toUpperCase())}</span>`));
      continue;
    }
    try {
      const bytes = await resolve(src);
      if (!env.alive()) return;
      img.src = env.url(bytes, type);
    } catch (e) {
      if (img.isConnected) img.replaceWith(html(`<span class="vw-noimg">${icon('image')}рисунок</span>`));
    }
  }
}

const wordsIn = (t) => (t.match(/[\p{L}\p{N}]+/gu) || []).length;

/** Страница документа с оглавлением слева (если заголовков три и больше). */
function docView(env, blocks, resolve, { chapters = null, lead = '' } = {}) {
  const body = chapters
    ? chapters.map((ch, n) => `<section class="vw-chapter" id="vw-ch${n}">${blocksHtml(ch.blocks)}</section>`).join('<hr class="vw-chapter-sep">')
    : blocksHtml(blocks);
  const heads = [];
  env.stage.innerHTML = `<div class="vw-docwrap"><nav class="vw-toc" hidden></nav><article class="vw-doc">${lead}${body || '<p class="vw-dim">Документ пуст</p>'}</article></div>`;
  const article = env.stage.querySelector('.vw-doc'), toc = env.stage.querySelector('.vw-toc');
  if (chapters) chapters.forEach((ch, n) => heads.push({ id: `vw-ch${n}`, text: ch.title || `Часть ${n + 1}`, level: 1 }));
  else for (const h of article.querySelectorAll('h1, h2, h3')) heads.push({ id: h.id, text: h.textContent.trim(), level: Number(h.tagName[1]) });
  if (heads.length >= 3) {
    toc.hidden = false;
    toc.innerHTML = `<div class="vw-toc-title">Содержание</div>${heads.slice(0, 300).map((h) => `<button type="button" class="vw-toc-item l${h.level}" data-go="${h.id}">${esc(h.text.slice(0, 120))}</button>`).join('')}`;
    toc.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-go]');
      const el = b && env.stage.querySelector(`#${CSS.escape(b.dataset.go)}`);
      if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  }
  hydrateImages(article, env, resolve);
  const all = chapters ? chapters.flatMap((c) => c.blocks) : blocks;
  const text = blocksText(all);
  const w = wordsIn(text);
  env.sub(`≈${w.toLocaleString('ru-RU')} ${plural(w, 'слово', 'слова', 'слов')}`);
  env.tool('copy', 'Копировать текст', () => navigator.clipboard.writeText(text).then(() => env.toast('Текст скопирован'), () => env.toast('Не удалось скопировать')));
}

async function viewDocx(src, env) {
  const zip = await openZip(src);
  const { blocks } = await readDocx(zip);
  docView(env, blocks, (p) => zip.read(p));
}

async function viewOdt(src, env) {
  const zip = await openZip(src);
  const { blocks } = await readOdt(zip);
  docView(env, blocks, (p) => zip.read(p));
}

async function viewFb2(src, env) {
  const book = readFb2(decode(await readAll(src, 128 << 20)));
  const lead = book.title || book.author
    ? `<header class="vw-book"><h1>${esc(book.title || 'Без названия')}</h1>${book.author ? `<p class="vw-dim">${esc(book.author)}</p>` : ''}</header>` : '';
  docView(env, book.blocks, async () => { throw new Error('нет'); }, { lead });
}

async function viewEpub(src, env) {
  const zip = await openZip(src);
  const book = await readEpub(zip);
  const lead = `<header class="vw-book"><h1>${esc(book.title || 'Без названия')}</h1>${book.author ? `<p class="vw-dim">${esc(book.author)}</p>` : ''}</header>`;
  docView(env, [], (p) => zip.read(p), { chapters: book.chapters, lead });
}

/** XPS: текст страниц по строкам (глифы сортируются по положению). */
async function viewXps(src, env) {
  const zip = await openZip(src);
  const pages = zip.entries.filter((e) => /\.fpage$/i.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  const blocks = [];
  for (const [n, e] of pages.slice(0, 500).entries()) {
    const x = parseXml(await zip.text(e));
    const glyphs = findAll(x, 'Glyphs').map((g) => ({ t: attr(g, 'UnicodeString') || '', x: Number(attr(g, 'OriginX')) || 0, y: Number(attr(g, 'OriginY')) || 0 }))
      .filter((g) => g.t.trim()).sort((a, b) => a.y - b.y || a.x - b.x);
    blocks.push({ k: 'h', level: 3, runs: [{ t: `Страница ${n + 1}` }] });
    let line = [], y = null;
    const flush = () => { if (line.length) blocks.push({ k: 'p', runs: [{ t: line.map((g) => g.t).join(' ') }] }); line = []; };
    for (const g of glyphs) { if (y !== null && Math.abs(g.y - y) > 4) flush(); y = g.y; line.push(g); }
    flush();
  }
  if (!pages.length) throw new Error('в документе XPS нет страниц');
  docView(env, blocks, (p) => zip.read(p));
}

async function viewIwork(src, env) {
  const zip = await openZip(src).catch(() => null);
  const pv = zip && iworkPreview(zip);
  if (!pv) throw new Error('в файле нет готового превью — откройте его в программе Apple');
  const bytes = await zip.read(pv.path);
  env.note('Показано превью, которое программа Apple сохранила внутри файла');
  if (pv.kind === 'pdf') env.stage.innerHTML = `<iframe class="vw-frame vw-pdf" title="${esc(src.name)}" src="${env.url(bytes, 'application/pdf')}"></iframe>`;
  else picture(env, env.url(bytes, 'image/jpeg'));
}

// ───────── таблицы ─────────
function sheetTable(sheet, header) {
  const mergeAt = new Map(), covered = new Set();
  for (const m of sheet.merges) {
    mergeAt.set(m.r * MAX_COLS + m.c, m);
    for (let r = m.r; r < m.r + m.rs; r++) for (let c = m.c; c < m.c + m.cs; c++) if (r !== m.r || c !== m.c) covered.add(r * MAX_COLS + c);
  }
  const rowsHtml = (from, to) => {
    let h = '';
    for (let r = from; r < to; r++) {
      const row = sheet.rows[r] || [];
      h += `<tr${header && r === 0 ? ' class="vw-head-row"' : ''}><th>${r + 1}</th>`;
      for (let c = 0; c < sheet.width; c++) {
        const key = r * MAX_COLS + c;
        if (covered.has(key)) continue;
        const m = mergeAt.get(key), cell = row[c];
        h += `<td${cell && cell.num ? ' class="num"' : ''}${m ? ` rowspan="${m.rs}" colspan="${m.cs}"` : ''}>${cell ? esc(cell.v) : ''}</td>`;
      }
      h += '</tr>';
    }
    return h;
  };
  const head = `<thead><tr><th class="vw-corner"></th>${Array.from({ length: sheet.width }, (_, c) => `<th>${colName(c)}</th>`).join('')}</tr></thead>`;
  return { head, rowsHtml };
}

function sheetView(env, sheets, { header = false } = {}) {
  env.stage.innerHTML = '<div class="vw-sheet"><div class="vw-grid"></div><div class="vw-sheet-tabs" role="tablist"></div></div>';
  const grid = env.stage.querySelector('.vw-grid'), tabsBox = env.stage.querySelector('.vw-sheet-tabs');
  const visible = sheets.filter((s) => !s.hidden);
  const list = visible.length ? visible : sheets;
  tabsBox.hidden = list.length < 2;
  tabsBox.innerHTML = list.map((s, n) => `<button type="button" class="vw-sheet-tab" data-sheet="${n}" role="tab">${esc(s.name)}</button>`).join('');
  let seq = 0;
  async function open(n) {
    const my = ++seq;
    tabsBox.querySelectorAll('[data-sheet]').forEach((b) => { const on = Number(b.dataset.sheet) === n; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    grid.innerHTML = '<div class="vw-wait"><span class="spinner"></span>Читаем лист…</div>';
    const sheet = list[n].rows ? list[n] : await list[n].load();
    if (my !== seq || !env.alive()) return;
    if (!sheet.height) { grid.innerHTML = '<p class="vw-dim vw-pad">Лист пуст</p>'; env.sub(''); return; }
    const t = sheetTable(sheet, header);
    let shown = Math.min(sheet.height, BATCH);
    grid.innerHTML = `<table class="vw-cells">${t.head}<tbody>${t.rowsHtml(0, shown)}</tbody></table>` +
      '<div class="vw-more" hidden><button type="button" class="btn btn-ghost btn-sm">Показать ещё строки</button></div>';
    const tbody = grid.querySelector('tbody'), more = grid.querySelector('.vw-more');
    const next = () => {
      if (shown >= sheet.height) return;
      const to = Math.min(sheet.height, shown + BATCH);
      tbody.insertAdjacentHTML('beforeend', t.rowsHtml(shown, to));
      shown = to;
      more.hidden = shown >= sheet.height;
    };
    more.hidden = shown >= sheet.height;
    more.querySelector('button').addEventListener('click', next);
    grid.onscroll = () => { if (grid.scrollTop + grid.clientHeight > grid.scrollHeight - 400) next(); };
    env.sub(`${sheet.height.toLocaleString('ru-RU')} ${plural(sheet.height, 'строка', 'строки', 'строк')} × ${sheet.width} ${plural(sheet.width, 'столбец', 'столбца', 'столбцов')}${list.length > 1 ? ` · ${list.length} ${plural(list.length, 'лист', 'листа', 'листов')}` : ''}`);
    if (sheet.truncated) env.note('Лист большой — показана его часть. Полностью он откроется в программе');
  }
  tabsBox.addEventListener('click', (ev) => { const b = ev.target.closest('[data-sheet]'); if (b) open(Number(b.dataset.sheet)); });
  return open(0);
}

async function viewCsv(src, env) {
  const text = decode(await readAll(src, 32 << 20));
  if (src.size > (32 << 20)) env.note(`Показаны первые 32 МБ из ${formatBytes(src.size)}`);
  const sheet = csvSheet(text, src.name);
  await sheetView(env, [sheet], { header: true });
}

async function viewXlsx(src, env) {
  const book = await readXlsx(await openZip(src));
  if (!book.sheets.length) throw new Error('в книге нет листов');
  await sheetView(env, book.sheets);
}

async function viewOds(src, env) {
  const book = await readOds(await openZip(src));
  if (!book.sheets.length) throw new Error('в таблице нет листов');
  await sheetView(env, book.sheets);
}

// ───────── презентации ─────────
const fs = (pt, W) => `font-size:calc(${(+pt).toFixed(2)} / ${W.toFixed(2)} * 100cqw)`;

function parasHtml(paras, W) {
  return paras.map((p) => {
    const runs = p.runs.map((r) => {
      if (r.br) return '<br>';
      let s = esc(r.t || '');
      if (r.b) s = `<strong>${s}</strong>`;
      if (r.i) s = `<em>${s}</em>`;
      if (r.u) s = `<u>${s}</u>`;
      if (r.s) s = `<s>${s}</s>`;
      return r.size && Math.abs(r.size - p.size) > 0.5 ? `<span style="${fs(r.size, W)}">${s}</span>` : s;
    }).join('');
    const style = [fs(p.size, W), p.align ? `text-align:${p.align}` : '', p.level ? `padding-left:${p.level * 4}%` : ''].filter(Boolean).join(';');
    return `<p style="${style}">${p.bullet ? '<span class="vw-bul">•</span>' : ''}${runs || ' '}</p>`;
  }).join('');
}

function shapeHtml(s, W) {
  const pos = `left:${(s.x * 100).toFixed(3)}%;top:${(s.y * 100).toFixed(3)}%;width:${(s.w * 100).toFixed(3)}%;height:${(s.h * 100).toFixed(3)}%`;
  if (s.kind === 'img') return `<div class="vw-sh vw-sh-img" style="${pos}"><img alt="" data-src="${esc(s.src)}"></div>`;
  if (s.kind === 'chart') return `<div class="vw-sh vw-sh-chart" style="${pos}">${icon('chartPie')}<span>${esc(s.label)}</span></div>`;
  if (s.kind === 'table') {
    const rows = s.rows.map((r) => `<tr>${r.map((c) => `<td${c.colspan ? ` colspan="${c.colspan}"` : ''}${c.rowspan ? ` rowspan="${c.rowspan}"` : ''}>${parasHtml(c.paras, W)}</td>`).join('')}</tr>`).join('');
    return `<div class="vw-sh vw-sh-table" style="${pos}"><table>${rows}</table></div>`;
  }
  return `<div class="vw-sh vw-sh-text${s.title ? ' title' : ''}" data-anchor="${esc(s.anchor || 't')}" style="${pos}"><div class="vw-sh-in">${parasHtml(s.paras, W)}</div></div>`;
}

function slidesView(env, deck, resolve) {
  const W = deck.width || 720, H = deck.height || 540;
  if (!deck.slides.length) throw new Error('в презентации нет слайдов');
  env.stage.innerHTML = `<div class="vw-deck">${deck.slides.map((s, n) =>
    `<figure class="vw-slide${s.hidden ? ' is-hidden' : ''}"><div class="vw-slide-in" style="aspect-ratio:${W.toFixed(2)} / ${H.toFixed(2)}">` +
    `${s.shapes.map((sh) => shapeHtml(sh, W)).join('')}</div><figcaption>${n + 1}${s.hidden ? ' · скрытый слайд' : ''}</figcaption></figure>`).join('')}</div>`;
  hydrateImages(env.stage, env, resolve);
  env.sub(`${deck.slides.length} ${plural(deck.slides.length, 'слайд', 'слайда', 'слайдов')}`);
  if (deck.total > deck.slides.length) env.note(`Показаны первые ${deck.slides.length} слайдов из ${deck.total}`);
  const text = deck.slides.map((s, n) => `${n + 1}. ${s.shapes.filter((x) => x.paras).map((x) => x.paras.map((p) => p.runs.map((r) => r.t || '').join('')).join('\n')).join('\n')}`).join('\n\n');
  env.tool('copy', 'Копировать текст', () => navigator.clipboard.writeText(text).then(() => env.toast('Текст слайдов скопирован'), () => env.toast('Не удалось скопировать')));
}

async function viewPptx(src, env) {
  const zip = await openZip(src);
  slidesView(env, await readPptx(zip), (p) => zip.read(p));
}

async function viewOdp(src, env) {
  const zip = await openZip(src);
  slidesView(env, await readOdp(zip), (p) => zip.read(p));
}

export const OFFICE_VIEWS = {
  docx: viewDocx, odt: viewOdt, fb2: viewFb2, epub: viewEpub, xps: viewXps, iwork: viewIwork,
  csv: viewCsv, xlsx: viewXlsx, ods: viewOds, pptx: viewPptx, odp: viewOdp,
};
