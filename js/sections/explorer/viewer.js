/* OmniArchive · Проводник — окно просмотра: любой файл открывается прямо в приложении.
 *
 * Картинки (с масштабом), видео и звук, PDF, документы Word/OpenDocument/RTF, книги EPUB и FB2,
 * таблицы Excel/OpenDocument/CSV, презентации PowerPoint/OpenDocument, код с подсветкой, Markdown,
 * веб-страницы (в песочнице, без скриптов), JSON, блокноты Jupyter, шрифты, архивы (с просмотром
 * файлов внутри), программы (значок, версия, библиотеки) и всё остальное — байтами.
 * «Открыть в программе» остаётся отдельной кнопкой. ← → — соседние файлы, Esc — закрыть.
 */
import { esc, html, formatBytes, plural, prefs } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openDialog } from '../../shell/ui.js';
import { typeLabel, extOf, categoryOf, category } from './types.js';
import { fileIcon } from './look.js';
import { briefHtml, BRIEF_HEAD } from './details.js';
import { analyze } from './brief.js';
import { decode, sniffKind, hexRows, bytesSource, readAll } from './fmt-core.js';
import { highlightLines } from './highlight.js';
import { renderMarkdown } from '../chats/markdown.js';
import { OFFICE_VIEWS } from './view-office.js';
import { MEDIA_VIEWS, mimeOf, picture } from './view-media.js';

const TEXT_LIMIT = 4 << 20;          // столько текста показываем
const HEX_PAGE = 64 << 10;

// ───────── какой вид у файла ─────────
const EXT_KIND = {};
const kinds = (kind, exts) => { for (const e of exts.split(' ')) EXT_KIND[e] = kind; };
kinds('image', 'png jpg jpeg jfif gif webp bmp ico avif');
kinds('svg', 'svg');
kinds('psd', 'psd');
kinds('tiff', 'tif tiff');
kinds('raw', 'cr2 cr3 nef arw dng raw orf rw2 raf pef srw');
kinds('heic', 'heic heif');
kinds('video', 'mp4 m4v mkv avi mov wmv webm flv mpg mpeg 3gp ogv');
kinds('audio', 'mp3 wav flac ogg oga opus m4a aac wma amr');
kinds('aiff', 'aiff aif aifc');
kinds('midi', 'mid midi');
kinds('pdf', 'pdf');
kinds('xps', 'xps oxps');
kinds('docx', 'docx docm dotx');
kinds('odt', 'odt');
kinds('legacy', 'doc dot wps xls ppt pps msi');
kinds('rtf', 'rtf');
kinds('epub', 'epub');
kinds('fb2', 'fb2');
kinds('iwork', 'pages numbers key');
kinds('markdown', 'md markdown');
kinds('text', 'txt log');
kinds('html', 'html htm xhtml shtml');
kinds('json', 'json jsonc json5');
kinds('ipynb', 'ipynb');
kinds('csv', 'csv tsv');
kinds('xlsx', 'xlsx xlsm');
kinds('ods', 'ods');
kinds('pptx', 'pptx ppsx');
kinds('odp', 'odp');
kinds('font', 'ttf otf woff woff2');
kinds('zip', 'zip jar apk xapk aab nupkg vsix whl appx msix appxbundle msixbundle');
kinds('tar', 'tar');
kinds('gz', 'gz tgz');
kinds('iso', 'iso');
kinds('rar', 'rar');
kinds('cab', 'cab');
kinds('pe', 'exe dll scr sys ocx cpl efi');
kinds('info', 'xlsb djvu eot fon 7z bz2 tbz2 xz txz zst lz lzma dmg pkg deb rpm appimage com');

const BY_SNIFF = {
  image: 'image', psd: 'psd', tiff: 'tiff', pdf: 'pdf', zip: 'zip', ole: 'legacy', pe: 'pe', aiff: 'aiff', midi: 'midi',
  audio: 'audio', video: 'video', heic: 'heic', rar: 'rar', '7z': 'info', gz: 'gz', cab: 'cab', tar: 'tar', font: 'font',
  text: 'text', bin: 'hex', empty: 'empty',
};

async function kindOf(src) {
  const k = EXT_KIND[src.ext];
  if (k) return k;
  if (category(src.cat).group === 'code') return 'code';
  if (src.ext === 'tex') return 'code';
  const head = new Uint8Array(await src.read(0, Math.min(src.size, 4096)));
  return BY_SNIFF[sniffKind(head)] || 'hex';
}

/** Источник для разбора и показа: файл хранилища или байты (файл из архива, вложение). */
export function sourceOf(store, e) {
  const name = e.name;
  const base = { name, ext: extOf(name), cat: categoryOf(name), entry: e.id ? e : null };
  if (e.bytes) return { ...bytesSource(name, e.bytes), ...base };
  return { ...base, size: e.size, url: store.url(e), read: (o, l) => store.read(e, o, l) };
}

// ───────── общие виды ─────────
// номер строки — в ::before, сам текст — одним элементом (строка сеткой: номер | текст)
const linesHtml = (lines) => lines.map((l) => `<span class="vw-line"><span>${l || ' '}</span></span>`).join('');

async function readText(src, env) {
  const u8 = await readAll(src, TEXT_LIMIT);
  if (src.size > TEXT_LIMIT) env.note(`Показаны первые ${formatBytes(TEXT_LIMIT)} из ${formatBytes(src.size)}`);
  return decode(u8).replace(/\r\n?/g, '\n');
}

function copyButton(env, getText) {
  env.tool('copy', 'Копировать', () => navigator.clipboard.writeText(getText()).then(() => env.toast('Скопировано'), () => env.toast('Не удалось скопировать')));
}

/** Код с номерами строк и подсветкой. */
function codeView(env, text, ext, { lead = '' } = {}) {
  const long = text.length > 300000 || /[^\n]{4000}/.test(text.slice(0, 200000));
  const lines = long ? text.split('\n').map((l) => esc(l)) : highlightLines(text, ext);
  env.stage.innerHTML = `${lead}<pre class="vw-code${long ? ' wrap' : ''}"><code>${linesHtml(lines)}</code></pre>`;
  const pre = env.stage.querySelector('.vw-code');
  env.toggle('wrap', 'Перенос строк', pre.classList.contains('wrap'), (on) => pre.classList.toggle('wrap', on));
  copyButton(env, () => text);
  env.sub(`${lines.length} ${plural(lines.length, 'строка', 'строки', 'строк')}`);
}

async function viewText(src, env) {
  const text = await readText(src, env);
  if (src.ext === 'log') return codeView(env, text, 'log');
  env.stage.innerHTML = `<article class="vw-doc vw-plain">${esc(text)}</article>`;
  copyButton(env, () => text);
}

async function viewCode(src, env) {
  codeView(env, await readText(src, env), src.ext);
}

/** Вкладки «Оформление / Код» (Markdown, HTML, SVG). */
function tabs(env, items, start) {
  const bar = env.tools;
  const group = html('<div class="vw-seg" role="tablist"></div>');
  for (const it of items) group.appendChild(html(`<button type="button" class="vw-seg-btn" data-tab="${it.id}" role="tab">${esc(it.label)}</button>`));
  bar.prepend(group);
  const select = (id) => {
    group.querySelectorAll('[data-tab]').forEach((b) => { const on = b.dataset.tab === id; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    env.clearTools(group);
    items.find((it) => it.id === id).show();
  };
  group.addEventListener('click', (ev) => { const b = ev.target.closest('[data-tab]'); if (b) select(b.dataset.tab); });
  select(start);
}

async function viewMarkdown(src, env) {
  const text = await readText(src, env);
  tabs(env, [
    { id: 'view', label: 'Оформление', show: () => { env.stage.innerHTML = `<article class="vw-doc vw-md">${renderMarkdown(text)}</article>`; copyButton(env, () => text); } },
    { id: 'code', label: 'Текст', show: () => codeView(env, text, 'md') },
  ], 'view');
}

/** Веб-страница в песочнице: без скриптов, форм и обращений к сайтам. Стили и картинки с такими же
 *  именами, как у файлов в Проводнике, подставляются оттуда — так видна вёрстка своих проектов. */
async function pageHtml(text, env) {
  const store = env.store;
  if (!store || !store.files) return text;
  const byName = new Map(store.files.map((f) => [f.name.toLowerCase(), f]));
  const local = (ref) => {
    if (!ref || /^(?:[a-z]+:|\/\/|#)/i.test(ref)) return null;
    let n = ref.split(/[?#]/)[0].split('/').pop();
    try { n = decodeURIComponent(n); } catch (e) { /* как есть */ }
    return byName.get(n.toLowerCase()) || null;
  };
  let out = text;
  const styles = [];
  for (const m of text.matchAll(/<link\b[^>]*rel=["']?stylesheet[^>]*>/gi)) {
    const href = (/href=["']?([^"'\s>]+)/i.exec(m[0]) || [])[1];
    const f = local(href);
    if (f && f.size < (2 << 20)) styles.push({ tag: m[0], css: decode(new Uint8Array(await store.read(f, 0, f.size))) });
  }
  for (const s of styles) out = out.replace(s.tag, `<style>${s.css.replace(/<\/style/gi, '<\\/style')}</style>`);
  const imgs = new Map();
  for (const m of out.matchAll(/<img\b[^>]*\bsrc=["']?([^"'\s>]+)/gi)) {
    const f = local(m[1]);
    if (f && !imgs.has(m[1]) && f.size < (32 << 20)) imgs.set(m[1], env.url(new Uint8Array(await store.read(f, 0, f.size)), mimeOf(f.name)));
  }
  for (const [ref, url] of imgs) out = out.split(`"${ref}"`).join(`"${url}"`).split(`'${ref}'`).join(`'${url}'`);
  return out;
}

async function viewHtml(src, env) {
  const text = await readText(src, env);
  const page = await pageHtml(text, env);
  tabs(env, [
    {
      id: 'view', label: 'Страница', show: () => {
        env.stage.innerHTML = `<iframe class="vw-frame vw-page" sandbox="" referrerpolicy="no-referrer" title="${esc(src.name)}" src="${env.url(new TextEncoder().encode(page), 'text/html')}"></iframe>` +
          '<p class="vw-hint">Страница показана без скриптов и без загрузки с сайтов — так безопасно</p>';
      },
    },
    { id: 'code', label: 'Код', show: () => codeView(env, text, src.ext) },
  ], 'view');
}

async function viewSvg(src, env) {
  const text = await readText(src, env);
  tabs(env, [
    { id: 'view', label: 'Изображение', show: () => picture(env, env.url(new TextEncoder().encode(text), 'image/svg+xml')) },
    { id: 'code', label: 'Код', show: () => codeView(env, text, 'svg') },
  ], 'view');
}

async function viewJson(src, env) {
  const text = await readText(src, env);
  let pretty = text;
  if (text.length < (8 << 20)) {
    try { pretty = JSON.stringify(JSON.parse(text.replace(/^﻿/, '')), null, 2); }
    catch (e) { env.note(`Ошибка в разметке JSON: ${e.message} — показан исходный текст`); }
  }
  codeView(env, pretty, 'json');
}

async function viewNotebook(src, env) {
  const text = await readText(src, env);
  let nb;
  try { nb = JSON.parse(text); } catch (e) { codeView(env, text, 'json'); return; }
  const lang = (nb.metadata && ((nb.metadata.language_info || {}).name || (nb.metadata.kernelspec || {}).language)) || 'py';
  const ext = /python/i.test(lang) ? 'py' : /javascript/i.test(lang) ? 'js' : /^r$/i.test(lang) ? 'r' : 'py';
  const join = (v) => (Array.isArray(v) ? v.join('') : String(v || ''));
  const cells = (nb.cells || []).map((c, i) => {
    const source = join(c.source);
    if (c.cell_type === 'markdown') return `<section class="vw-nb-md">${renderMarkdown(source)}</section>`;
    if (c.cell_type !== 'code') return `<pre class="vw-nb-raw">${esc(source)}</pre>`;
    const outs = (c.outputs || []).map((o) => {
      const data = o.data || {};
      if (data['image/png']) return `<img class="vw-nb-img" alt="" src="data:image/png;base64,${esc(join(data['image/png']).replace(/\s+/g, ''))}">`;
      if (data['image/jpeg']) return `<img class="vw-nb-img" alt="" src="data:image/jpeg;base64,${esc(join(data['image/jpeg']).replace(/\s+/g, ''))}">`;
      const t = o.text || data['text/plain'] || (o.ename ? `${o.ename}: ${o.evalue}` : '');
      return t ? `<pre class="vw-nb-out${o.output_type === 'error' ? ' err' : ''}">${esc(join(t).replace(/\u001b\[[\d;]*m/g, ''))}</pre>` : '';
    }).join('');
    return `<section class="vw-nb-cell"><div class="vw-nb-in">[${c.execution_count ?? ' '}]</div>` +
      `<pre class="vw-code"><code>${linesHtml(highlightLines(source, ext))}</code></pre>${outs}</section>`;
  }).join('');
  env.stage.innerHTML = `<article class="vw-doc vw-nb">${cells || '<p>Блокнот пуст</p>'}</article>`;
  const n = (nb.cells || []).length;
  env.sub(`${n} ${plural(n, 'ячейка', 'ячейки', 'ячеек')}`);
}

async function viewHex(src, env) {
  let shown = 0;
  env.stage.innerHTML = '<div class="vw-hex" role="table"></div><div class="vw-more" hidden><button type="button" class="btn btn-ghost btn-sm">Показать ещё</button></div>';
  const box = env.stage.querySelector('.vw-hex'), more = env.stage.querySelector('.vw-more');
  const page = async () => {
    const u8 = new Uint8Array(await src.read(shown, Math.min(HEX_PAGE, src.size - shown)));
    if (!env.alive()) return;
    box.insertAdjacentHTML('beforeend', hexRows(u8, shown).map((r) => `<div class="vw-hex-row"><span class="vw-hex-off">${r.off}</span><span class="vw-hex-b">${r.hex}</span><span class="vw-hex-t">${esc(r.txt)}</span></div>`).join(''));
    shown += u8.length;
    more.hidden = shown >= src.size;
  };
  more.querySelector('button').addEventListener('click', page);
  await page();
  env.sub('двоичные данные');
}

/** Нет своего вида — сведения о файле, байты и «Открыть в программе». */
async function viewInfo(src, env, reason = '') {
  env.stage.innerHTML = `<div class="vw-info-card">${fileIcon({ name: src.name, cat: src.cat }, 'lg')}
    <h3>${esc(src.name)}</h3><p class="vw-dim">${esc(typeLabel(src.name))} · ${formatBytes(src.size)}</p>
    ${reason ? `<p class="vw-reason">${esc(reason)}</p>` : ''}
    <section class="ex-brief" data-state="loading">${BRIEF_HEAD}<div class="ex-brief-wait"><span class="spinner"></span>Разбираем содержимое…</div></section>
    <div class="vw-actions"><button type="button" class="btn btn-ghost btn-sm" data-vw="hex">${icon('code')}Показать байты</button></div></div>`;
  env.stage.querySelector('[data-vw="hex"]').addEventListener('click', () => env.rerender('hex'));
  const b = await env.brief();
  const sec = env.stage.querySelector('.ex-brief');
  if (env.alive() && sec) { sec.dataset.state = 'ready'; sec.innerHTML = BRIEF_HEAD + briefHtml(b); }
}

async function viewEmpty(src, env) {
  env.stage.innerHTML = `<div class="vw-info-card">${fileIcon({ name: src.name, cat: src.cat }, 'lg')}<h3>${esc(src.name)}</h3><p class="vw-dim">Пустой файл — в нём нет содержимого</p></div>`;
}

/** Текст из файла (RTF, старые форматы Office) — через разбор «Кратко о файле». */
async function viewTextOf(src, env) {
  const b = await env.brief();
  if (!env.alive()) return;
  const text = (b.text || '').trim();
  if (!text) { await viewInfo(src, env, 'Текст из этого файла извлечь не удалось'); return; }
  if (src.kind === 'legacy') env.note('Старый формат Office: показан текст без оформления — точнее файл откроется в своей программе');
  env.stage.innerHTML = `<article class="vw-doc">${text.split(/\n\s*\n/).filter((p) => p.trim()).map((p) => `<p>${esc(p.trim()).replace(/\n/g, '<br>')}</p>`).join('')}</article>`;
  copyButton(env, () => text);
}

const VIEWS = {
  text: viewText, code: viewCode, markdown: viewMarkdown, html: viewHtml, svg: viewSvg, json: viewJson, ipynb: viewNotebook,
  hex: viewHex, info: (s, e) => viewInfo(s, e), empty: viewEmpty, rtf: viewTextOf, legacy: viewTextOf,
  ...OFFICE_VIEWS, ...MEDIA_VIEWS,
};

// ───────── окно ─────────
/** list — файлы хранилища (или { name, bytes } — файлы не из хранилища), index — с какого начать. */
export function openViewer({ list, index = 0, store, svc, ctx }) {
  let i = Math.max(0, Math.min(index, list.length - 1));
  let stack = [];                       // открытые файлы из архивов: [{ name, bytes }]
  let token = 0, cleanups = [];
  // память вида на время окна: открытая папка архива и его разобранный список (после «Назад»)
  const memos = new WeakMap();
  const memoOf = (item) => { if (!memos.has(item)) memos.set(item, {}); return memos.get(item); };
  const body = html(`<div class="vw">
    <div class="vw-bar">
      <button type="button" class="btn btn-quiet btn-sm vw-back" data-cmd="back" hidden>${icon('back')}<span></span></button>
      <div class="vw-tools"></div><span class="vw-gap"></span>
      <button type="button" class="btn btn-quiet btn-sm vw-info-btn" data-cmd="info" aria-pressed="false">${icon('spark')}Кратко о файле</button>
    </div>
    <div class="vw-note" hidden></div>
    <div class="vw-main"><div class="vw-stage" tabindex="-1"></div><aside class="vw-side" hidden></aside></div>
  </div>`);
  const foot = html(`<div class="vw-foot">
    <button type="button" class="icon-btn" data-nav="-1" aria-label="Предыдущий файл" data-tip="Предыдущий" data-kbd="←">${icon('left')}</button>
    <span class="vw-pos"></span>
    <button type="button" class="icon-btn" data-nav="1" aria-label="Следующий файл" data-tip="Следующий" data-kbd="→">${icon('right')}</button>
    <span class="vw-gap"></span>
    <button type="button" class="btn btn-quiet" data-cmd="attach">${icon('paperclip')}В ИИ-панель</button>
    <button type="button" class="btn btn-quiet" data-cmd="save" hidden>${icon('upload')}Сохранить в Проводник</button>
    ${store.native ? `<button type="button" class="btn btn-quiet" data-cmd="reveal">${icon('folder')}Показать в папке</button>` : ''}
    <button type="button" class="btn btn-ghost" data-cmd="run">${icon('external')}${store.native ? 'Открыть в программе' : 'Открыть во вкладке'}</button>
  </div>`);
  const dlg = openDialog({ title: '', body, footer: foot, width: 1480, className: 'modal-viewer', onClose: cleanup });
  const title = dlg.el.querySelector('.modal-title'), sub = dlg.el.querySelector('.modal-sub');
  const $ = (s) => body.querySelector(s);
  const stage = $('.vw-stage'), tools = $('.vw-tools'), side = $('.vw-side'), note = $('.vw-note');
  let showInfo = prefs.get('explorer.viewerInfo', false) === true;

  function cleanup() {
    token++;
    for (const fn of cleanups.splice(0)) { try { fn(); } catch (e) { /* уже убрано */ } }
  }

  const current = () => (stack.length ? stack[stack.length - 1] : list[i]);

  async function brief(item) {
    if (item.id && svc.brief) return svc.brief(item);
    const src = sourceOf(store, item);
    const url = URL.createObjectURL(new Blob([item.bytes], { type: mimeOf(item.name) }));
    try { return await analyze({ ...src, url }); } finally { setTimeout(() => URL.revokeObjectURL(url), 15000); }
  }

  function renderSide(item, my) {
    side.hidden = !showInfo;
    $('.vw-info-btn').setAttribute('aria-pressed', showInfo);
    $('.vw-info-btn').classList.toggle('on', showInfo);
    if (!showInfo) return;
    side.innerHTML = `<section class="ex-brief" data-state="loading">${BRIEF_HEAD}<div class="ex-brief-wait"><span class="spinner"></span>Разбираем содержимое…</div></section>`;
    brief(item).then((b) => {
      if (my !== token) return;
      side.innerHTML = `<section class="ex-brief" data-state="ready">${BRIEF_HEAD}${briefHtml(b)}</section>`;
    }).catch(() => { if (my === token) side.innerHTML = '<p class="vw-dim">Не удалось разобрать файл</p>'; });
  }

  async function show(force) {
    cleanup();
    const my = token;
    const item = current();
    if (!item) return;
    const nested = stack.length > 0;
    title.textContent = item.name;
    const baseSub = `${typeLabel(item.name)} · ${formatBytes(item.size ?? (item.bytes ? item.bytes.length : 0))}`;
    sub.textContent = baseSub;
    sub.hidden = false;
    foot.querySelector('.vw-pos').textContent = list.length > 1 && !nested ? `${i + 1} из ${list.length}` : '';
    foot.querySelectorAll('[data-nav]').forEach((b) => { b.hidden = list.length < 2 || nested; });
    foot.querySelector('[data-cmd="save"]').hidden = !item.bytes || !svc.importFiles;
    foot.querySelector('[data-cmd="run"]').hidden = !item.id;
    const rev = foot.querySelector('[data-cmd="reveal"]');
    if (rev) rev.hidden = !item.id;
    const back = $('.vw-back');
    back.hidden = !nested;
    if (nested) back.querySelector('span').textContent = stack.length > 1 ? stack[stack.length - 2].name : list[i].name;
    tools.innerHTML = '';
    note.hidden = true;
    stage.className = 'vw-stage';
    stage.innerHTML = '<div class="vw-wait"><span class="spinner"></span>Открываем…</div>';
    renderSide(item, my);

    const src = sourceOf(store, item);
    const env = {
      stage, tools, store, svc, ctx, native: !!store.native, entry: item.id ? item : null, memo: memoOf(item),
      alive: () => my === token,
      url(bytes, type = '') {
        const u = URL.createObjectURL(bytes instanceof Blob ? bytes : new Blob([bytes], { type }));
        cleanups.push(() => URL.revokeObjectURL(u));
        return u;
      },
      later: (fn) => cleanups.push(fn),
      sub: (t) => { if (my === token) sub.textContent = t ? `${baseSub} · ${t}` : baseSub; },
      note: (t) => { if (my === token && t) { note.textContent = t; note.hidden = false; } },
      toast: (t) => ctx.toast(t),
      brief: () => brief(item),
      tool(ic, label, fn, { primary = false } = {}) {
        const b = html(`<button type="button" class="btn ${primary ? 'btn-ghost' : 'btn-quiet'} btn-sm">${icon(ic)}<span>${esc(label)}</span></button>`);
        b.addEventListener('click', fn);
        tools.appendChild(b);
        return b;
      },
      toggle(id, label, on, fn) {
        const b = html(`<button type="button" class="btn btn-quiet btn-sm vw-toggle" aria-pressed="${on}"><span>${esc(label)}</span></button>`);
        b.classList.toggle('on', on);
        b.addEventListener('click', () => { on = !on; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); fn(on); });
        tools.appendChild(b);
        return b;
      },
      clearTools(keep) { for (const el of [...tools.children]) if (el !== keep) el.remove(); },
      open(name, bytes) { stack.push({ name, bytes, size: bytes.length }); show(); },
      save: (name, bytes) => svc.importFiles([new File([bytes], name)], { source: 'drop' }),
      rerender: (kind) => show(kind),
    };
    try {
      if (!src.size && !force) { await viewEmpty(src, env); return; }
      const kind = force || (await kindOf(src));
      src.kind = kind;
      if (my !== token) return;
      const fn = VIEWS[kind] || ((s, e) => viewInfo(s, e));
      await fn(src, env);
    } catch (err) {
      if (my !== token) return;
      console.error('просмотр', item.name, err);
      tools.innerHTML = '';
      await viewInfo(src, env, `Не удалось показать содержимое: ${(err && err.message) || err}`).catch(() => {});
    }
    if (item.id && my === token && svc.touch) svc.touch(item.id);
  }

  function go(d) {
    if (list.length < 2 || stack.length) return;
    i = (i + d + list.length) % list.length;
    show();
  }

  body.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-cmd]');
    if (!b) return;
    if (b.dataset.cmd === 'back') { stack.pop(); show(); }
    else if (b.dataset.cmd === 'info') {
      showInfo = !showInfo;
      prefs.set('explorer.viewerInfo', showInfo);
      renderSide(current(), token);
    }
  });
  foot.addEventListener('click', (ev) => {
    const nav = ev.target.closest('[data-nav]');
    if (nav) { go(Number(nav.dataset.nav)); return; }
    const b = ev.target.closest('[data-cmd]');
    if (!b) return;
    const item = current();
    if (b.dataset.cmd === 'run' && item.id) svc.open([item.id]);
    else if (b.dataset.cmd === 'reveal' && item.id) svc.reveal(item.id);
    else if (b.dataset.cmd === 'save' && item.bytes) svc.importFiles([new File([item.bytes], item.name)], { source: 'drop' });
    else if (b.dataset.cmd === 'attach') {
      if (item.id) svc.attach([item.id]);
      else { ctx.composer.addFiles([new File([item.bytes], item.name, { type: mimeOf(item.name) })]); ctx.composer.focus(); }
    }
  });
  dlg.el.addEventListener('keydown', (ev) => {
    const t = ev.target;
    if (t.closest && t.closest('video, audio, iframe, input, textarea, select, [contenteditable="true"]')) return;
    if (ev.key === 'ArrowRight' && !ev.altKey) { ev.preventDefault(); go(1); }
    else if (ev.key === 'ArrowLeft' && !ev.altKey) { ev.preventDefault(); go(-1); }
    else if (ev.key === 'Backspace' && stack.length) { ev.preventDefault(); stack.pop(); show(); }
  });
  show();
  return dlg;
}
