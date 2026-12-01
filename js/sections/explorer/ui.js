/* OmniArchive · Проводник — окно раздела.
 *
 * Слева — меню: поиск по названию, сортировка, «Недавние», «Избранное», «Все файлы» и разделы
 * по типам. В центре — файлы значками или таблицей, справа — панель сведений. Файлы из системы
 * можно бросить в любое место раздела (на «Избранное» — сразу в избранное), а файлы из списка —
 * перетащить на «Избранное». Двойной щелчок, Enter и Пробел открывают файл прямо в приложении
 * (viewer.js), Shift+Enter — в программе Windows. Ещё клавиши: стрелки, Delete, F2, Ctrl+A, Ctrl+F, Ctrl+D.
 */
import { esc, html, prefs, formatBytes, plural } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openMenu, confirmDialog, toast } from '../../shell/ui.js';
import { CATEGORIES, GROUPS, category, typeLabel, canThumb, extOf, menuOf } from './types.js';
import { nameError } from './store.js';
import { fileIcon, glyphOf, shortDate, dayGroup, highlight, queryTerms, norm } from './look.js';
import { createDetails } from './details.js';
import { openViewer } from './viewer.js';

const RECENT_DAYS = 30;
const RECENT_MAX = 100;
const NARROW = 960;          // уже этого раздел показывает панель сведений поверх файлов
const INTERNAL = 'application/x-omni-files';
const SORTS = [
  { key: 'added', label: 'Дата добавления', dir: 'desc' },
  { key: 'modified', label: 'Дата изменения', dir: 'desc' },
  { key: 'name', label: 'Имя', dir: 'asc' },
  { key: 'type', label: 'Тип', dir: 'asc' },
  { key: 'size', label: 'Размер', dir: 'desc' },
];
const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });
const filesWord = (n) => `${n} ${plural(n, 'файл', 'файла', 'файлов')}`;

function validPlace(p) {
  if (p === 'recent' || p === 'favorites' || p === 'all') return p;
  if (typeof p === 'string' && p.startsWith('group:') && GROUPS[p.slice(6)]) return p;
  return CATEGORIES.some((c) => c.id === p) ? p : 'all';
}

export function placeInfo(place) {
  if (place === 'recent') return { title: 'Недавние', icon: 'clock' };
  if (place === 'favorites') return { title: 'Избранное', icon: 'star' };
  if (place === 'all') return { title: 'Все файлы', icon: 'layers' };
  if (place.startsWith('group:')) { const g = GROUPS[place.slice(6)]; return { title: g.title, icon: g.icon, gen: g.gen }; }
  const c = category(place);
  return { title: c.title, icon: glyphOf(c.id), gen: c.gen };
}

/** Файлы раздела меню. «Недавние» — использованные за 30 дней, сначала новые. */
export function filesOf(files, place) {
  if (place === 'all') return files;
  if (place === 'favorites') return files.filter((f) => f.favorite);
  if (place === 'recent') {
    const since = Date.now() - RECENT_DAYS * 864e5;
    return files.filter((f) => f.used >= since).sort((a, b) => b.used - a.used).slice(0, RECENT_MAX);
  }
  if (place.startsWith('group:')) return files.filter((f) => category(f.cat).group === place.slice(6));
  return files.filter((f) => f.cat === place);
}

function sortFiles(list, { key, dir }) {
  const by = {
    name: (a, b) => collator.compare(a.name, b.name),
    type: (a, b) => collator.compare(a.ext, b.ext) || collator.compare(a.name, b.name),
    size: (a, b) => a.size - b.size || collator.compare(a.name, b.name),
    modified: (a, b) => a.modified - b.modified,
    added: (a, b) => a.added - b.added,
  }[key] || ((a, b) => a.added - b.added);
  const m = dir === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => by(a, b) * m);
}

export function createView(root, ctx, svc) {
  const { store } = svc;
  const savedSort = prefs.get('explorer.sort', null);
  const S = {
    place: validPlace(prefs.get('explorer.place', 'all')),
    query: '',
    sort: savedSort && SORTS.some((s) => s.key === savedSort.key) ? { key: savedSort.key, dir: savedSort.dir === 'asc' ? 'asc' : 'desc' } : { key: 'added', dir: 'desc' },
    mode: prefs.get('explorer.mode', 'grid') === 'list' ? 'list' : 'grid',
    details: prefs.get('explorer.details', true) !== false,
    overlay: false,          // панель сведений поверх файлов в узком окне
    narrow: false,
    sel: new Set(),
    anchor: null,
    cursor: null,
    items: [],
    flash: new Set(),
    renaming: null,
  };

  root.innerHTML = `
    <div class="explorer" data-dropzone>
      <aside class="ex-side" aria-label="Разделы проводника">
        <label class="ex-search">${icon('search')}
          <input type="search" placeholder="Поиск по названию" aria-label="Поиск по названию" spellcheck="false" autocomplete="off">
          <button type="button" class="ex-search-x" aria-label="Очистить поиск" hidden>${icon('x')}</button>
        </label>
        <div class="ex-sortbar">
          <button type="button" class="ex-sort" data-act="sort" aria-haspopup="menu">${icon('sortDesc')}<span class="ex-sort-key"></span>${icon('chevron', 'i ex-chev')}</button>
          <button type="button" class="icon-btn ex-dir" data-act="dir"></button>
        </div>
        <nav class="ex-nav"></nav>
        <div class="ex-storage"></div>
      </aside>
      <section class="ex-main">
        <header class="ex-head"></header>
        <div class="ex-body" tabindex="-1" role="listbox" aria-multiselectable="true" aria-label="Файлы"></div>
        <div class="ex-drop" aria-hidden="true"><div class="ex-drop-box">${icon('upload')}<b class="ex-drop-title"></b><span class="ex-drop-sub"></span></div></div>
      </section>
      <aside class="ex-details" aria-label="Сведения о файле"></aside>
    </div>`;

  ctx.actions.innerHTML = `
    <div class="ex-seg" role="group" aria-label="Вид файлов">
      <button type="button" class="ex-seg-btn" data-mode="grid" data-tip="Значки" aria-label="Значки">${icon('grid')}</button>
      <button type="button" class="ex-seg-btn" data-mode="list" data-tip="Таблица" aria-label="Таблица">${icon('list')}</button>
    </div>
    <button type="button" class="icon-btn" data-act="details" data-tip="Панель сведений" aria-label="Панель сведений">${icon('panelRight')}</button>
    <button type="button" class="btn btn-ghost btn-sm" data-act="add">${icon('upload')}Добавить файлы</button>`;

  const $ = (s) => root.querySelector(s);
  const ex = $('.explorer'), nav = $('.ex-nav'), body = $('.ex-body'), head = $('.ex-head'), drop = $('.ex-drop');
  const search = $('.ex-search input'), searchX = $('.ex-search-x');
  const details = createDetails($('.ex-details'), {
    store, svc, ctx,
    menu: (anchor, ids) => itemMenu(anchor, ids),
    viewer: (id, ids) => viewer(id, ids),
  });

  // ───────── отрисовка ─────────
  // несколько изменений хранилища подряд перерисовываем один раз (микрозадача не зависит
  // от таймеров и кадров, которые браузер придерживает в свёрнутом окне)
  let queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; renderNav(); renderBody(); });
  }

  // «Изображения» и «Документы» видны всегда, остальные разделы — когда в них появились файлы
  // (menuOf); появившийся раздел плавно раскрывается. Меню перерисовывается целиком, часто дважды
  // подряд (сохранение, затем показ файла), — поэтому анимация продолжается с прошедшего времени.
  const FRESH_MS = 300;
  let navShown = null;           // разделы меню при прошлой отрисовке
  const appeared = new Map();    // раздел → когда появился
  function renderNav() {
    const files = store.files;
    const count = new Map();
    for (const f of files) count.set(f.cat, (count.get(f.cat) || 0) + 1);
    const menu = menuOf(count, S.place);
    const now = performance.now();
    const shown = new Set(menu.flatMap((m) => [m.place, ...(m.kids || []).map((k) => k.place)]));
    if (navShown) for (const p of shown) if (!navShown.has(p)) appeared.set(p, now);
    navShown = shown;
    const age = (place) => {
      const t = appeared.get(place);
      if (t === undefined) return -1;
      if (now - t >= FRESH_MS) { appeared.delete(place); return -1; }
      return Math.round(now - t);
    };
    const row = (place, ic, title, n, cls = '') => {
      const on = S.place === place, a = age(place);
      return `<button type="button" class="ex-place${cls}${on ? ' on' : ''}${n ? '' : ' empty'}${a >= 0 ? ' fresh' : ''}" data-place="${place}"` +
        `${a > 0 ? ` style="animation-delay:-${a}ms"` : ''}${on ? ' aria-current="true"' : ''}>` +
        `${ic ? icon(ic) : '<i class="ex-twig" aria-hidden="true"></i>'}<span class="ex-place-name">${esc(title)}</span><span class="ex-count">${n || ''}</span></button>`;
    };
    let h = row('recent', 'clock', 'Недавние', filesOf(files, 'recent').length, ' quick') +
      row('favorites', 'star', 'Избранное', files.filter((f) => f.favorite).length, ' quick') +
      row('all', 'layers', 'Все файлы', files.length, ' quick') +
      '<div class="ex-heading">Типы файлов</div>';
    for (const m of menu) {
      h += row(m.place, m.icon, m.title, m.n);
      if (m.kids && m.kids.length) h += `<div class="ex-sub">${m.kids.map((k) => row(k.place, null, k.title, k.n, ' child')).join('')}</div>`;
    }
    nav.innerHTML = h;

    const total = files.reduce((a, f) => a + f.size, 0);
    $('.ex-storage').innerHTML = `<div class="ex-storage-row">${icon('hdd')}<span><b>${formatBytes(total)}</b> · ${filesWord(files.length)}</span></div>` +
      (store.native ? '<button type="button" class="ex-link" data-act="folder">Открыть папку хранилища</button>'
        : '<span class="ex-storage-note">Превью в браузере: файлы хранятся в нём самом</span>');

    const recent = S.place === 'recent';
    const sort = SORTS.find((s) => s.key === S.sort.key);
    $('.ex-sort-key').textContent = recent ? 'Сначала новые' : sort.label;
    $('.ex-sort').disabled = recent;
    $('.ex-sort').dataset.tip = recent ? 'В «Недавних» файлы идут от новых к старым' : 'Сортировка';
    const dirBtn = $('.ex-dir');
    dirBtn.disabled = recent;
    dirBtn.innerHTML = icon(S.sort.dir === 'asc' ? 'sortAsc' : 'sortDesc');
    dirBtn.dataset.tip = S.sort.dir === 'asc' ? 'По возрастанию' : 'По убыванию';
    dirBtn.setAttribute('aria-label', dirBtn.dataset.tip);
  }

  function compute() {
    const terms = queryTerms(S.query);
    let list = filesOf(store.files, S.place);
    if (terms.length) list = list.filter((f) => terms.every((t) => norm(f.name).includes(t)));
    return S.place === 'recent' ? list : sortFiles(list, S.sort);
  }

  function metaOf(e) {
    if (S.place === 'recent') return shortDate(e.used);
    if (S.sort.key === 'size' || S.sort.key === 'name') return formatBytes(e.size);
    if (S.sort.key === 'modified') return shortDate(e.modified);
    if (S.sort.key === 'type') return typeLabel(e.name);
    return shortDate(e.added);
  }

  const star = `<span class="ex-star" title="В избранном">${icon('starFill')}</span>`;
  const thumb = (e) => (canThumb(e.name) && e.size < (64 << 20)
    ? `<img src="${esc(store.url(e))}" alt="" loading="lazy" decoding="async" draggable="false" data-fallback>` : fileIcon(e));
  const cls = (e) => (S.sel.has(e.id) ? ' on' : '') + (S.flash.has(e.id) ? ' flash' : '') + (S.cursor === e.id ? ' cursor' : '');

  function tileHtml(e, terms) {
    return `<div class="ex-item ex-tile${cls(e)}" data-id="${e.id}" role="option" aria-selected="${S.sel.has(e.id)}" draggable="true" title="${esc(e.name)}">` +
      `<div class="ex-thumb">${thumb(e)}${e.favorite ? star : ''}</div>` +
      `<div class="ex-name">${highlight(e.name, terms)}</div><div class="ex-meta">${esc(metaOf(e))}</div></div>`;
  }

  function rowHtml(e, terms, dateKey) {
    return `<div class="ex-item ex-row${cls(e)}" data-id="${e.id}" role="option" aria-selected="${S.sel.has(e.id)}" draggable="true">` +
      `<span class="ex-c ex-c-name"><span class="ex-ricon" data-cat="${e.cat}">${icon(glyphOf(e.cat))}</span>` +
      `<span class="ex-name" title="${esc(e.name)}">${highlight(e.name, terms)}</span>${e.favorite ? star : ''}</span>` +
      `<span class="ex-c ex-c-type">${esc(typeLabel(e.name))}</span><span class="ex-c ex-c-size">${formatBytes(e.size)}</span>` +
      `<span class="ex-c ex-c-date">${esc(shortDate(e[dateKey]))}</span></div>`;
  }

  /** «Недавние» делятся на группы по дням. */
  function grouped(items, fn) {
    if (S.place !== 'recent') return fn(items);
    const out = [];
    let title = null, buf = [];
    const flush = () => { if (buf.length) out.push(`<div class="ex-group"><div class="ex-group-title">${esc(title)}<span>${buf.length}</span></div>${fn(buf)}</div>`); };
    for (const e of items) {
      const g = dayGroup(e.used);
      if (g !== title) { flush(); title = g; buf = []; }
      buf.push(e);
    }
    flush();
    return out.join('');
  }

  function gridHtml() {
    const terms = queryTerms(S.query);
    return grouped(S.items, (list) => `<div class="ex-grid">${list.map((e) => tileHtml(e, terms)).join('')}</div>`);
  }

  function listHtml() {
    const terms = queryTerms(S.query);
    const recent = S.place === 'recent';
    const dateKey = recent ? 'used' : S.sort.key === 'modified' ? 'modified' : 'added';
    const col = (key, label, c) => {
      const on = !recent && S.sort.key === key;
      return `<button type="button" class="ex-c ex-c-${c}${on ? ' on' : ''}" data-sort="${key}"${recent ? ' disabled' : ''}>` +
        `<span>${label}</span>${on ? icon(S.sort.dir === 'asc' ? 'sortAsc' : 'sortDesc') : ''}</button>`;
    };
    const top = `<div class="ex-lhead">${col('name', 'Имя', 'name')}${col('type', 'Тип', 'type')}${col('size', 'Размер', 'size')}` +
      `${col(dateKey, dateKey === 'modified' ? 'Изменён' : dateKey === 'used' ? 'Использован' : 'Добавлен', 'date')}</div>`;
    return `<div class="ex-list">${top}${grouped(S.items, (list) => `<div class="ex-rows">${list.map((e) => rowHtml(e, terms, dateKey)).join('')}</div>`)}</div>`;
  }

  const says = () => `<div class="ex-says">
      <button type="button" class="ex-say" data-say="Сохрани это в проводник">${icon('paperclip')}<span>Прикрепите файл к ИИ-панели и напишите <q>Сохрани это в проводник</q></span></button>
      <button type="button" class="ex-say" data-say="Найди мне последний файл с кодом">${icon('search')}<span>Спросите <q>Найди мне последний файл с кодом</q></span></button>
      <button type="button" class="ex-say" data-say="Кратко объясни, что внутри этого документа">${icon('spark')}<span>Или <q>Кратко объясни, что внутри этого документа</q></span></button>
    </div>`;

  function heroHtml() {
    return `<div class="ex-hero">
      <div class="ex-hero-art">${icon('upload')}</div>
      <h2 class="ex-hero-title">Перетащите файлы сюда</h2>
      <p class="ex-hero-text">Они сохранятся на этом компьютере и сами разложатся по разделам: изображения, документы, код, программы и другие.` +
      `${store.native ? '' : ' В превью браузера файлы хранятся в самом браузере.'}</p>
      <div class="ex-hero-actions"><button type="button" class="btn btn-primary" data-act="add">${icon('upload')}Выбрать файлы</button></div>
      ${says()}
    </div>`;
  }

  function elsewhere() {
    if (!S.query || S.place === 'all') return 0;
    const terms = queryTerms(S.query);
    const here = new Set(S.items.map((e) => e.id));
    return store.files.filter((f) => !here.has(f.id) && terms.every((t) => norm(f.name).includes(t))).length;
  }

  function emptyHtml() {
    const info = placeInfo(S.place);
    const box = (ic, title, text, extra = '') => `<div class="ex-empty"><div class="ex-empty-icon">${icon(ic)}</div><h3>${esc(title)}</h3><p>${esc(text)}</p>${extra}</div>`;
    if (S.query) {
      const other = elsewhere();
      return box('search', 'Ничего не найдено', `В разделе «${info.title}» нет файлов, в названии которых есть «${S.query}».`,
        other ? `<button type="button" class="btn btn-ghost btn-sm" data-act="everywhere">Найдено в других разделах: ${other} — показать</button>` : '');
    }
    if (S.place === 'favorites') return box('star', 'В избранном пока пусто', 'Отметьте файл звёздочкой или перетащите его сюда: он останется в своём разделе, а здесь появится для быстрого доступа.');
    if (S.place === 'recent') return box('clock', 'Недавних файлов нет', 'Здесь появятся файлы, которые вы добавили или открывали за последние 30 дней.');
    return box(info.icon, `Пока нет ${info.gen}`, 'Перетащите файлы сюда — раздел определится по расширению автоматически.');
  }

  function headMeta() {
    if (!store.loaded) return 'загрузка…';
    const total = S.items.reduce((a, e) => a + e.size, 0);
    if (S.query) return `найдено: ${S.items.length}`;
    return S.items.length ? `${filesWord(S.items.length)} · ${formatBytes(total)}` : 'пусто';
  }

  function renderHead() {
    const info = placeInfo(S.place);
    const n = S.sel.size;
    const selList = [...S.sel].map((id) => store.get(id)).filter(Boolean);
    const allFav = selList.length && selList.every((e) => e.favorite);
    head.innerHTML = `<div class="ex-loc"><span class="ex-loc-icon">${icon(info.icon)}</span><h2 class="ex-loc-title">${esc(info.title)}</h2>` +
      `<span class="ex-loc-meta">${esc(headMeta())}</span></div>` +
      (n ? `<div class="ex-tools">
        <span class="ex-sel-count">Выбрано: ${n} · ${formatBytes(selList.reduce((a, e) => a + e.size, 0))}</span>
        <button type="button" class="btn btn-quiet btn-sm" data-cmd="open">${icon('external')}Открыть</button>
        <button type="button" class="icon-btn${allFav ? ' on' : ''}" data-cmd="fav" data-tip="${allFav ? 'Убрать из избранного' : 'В избранное'}" data-kbd="Ctrl+D" aria-label="В избранное">${icon(allFav ? 'starFill' : 'star')}</button>
        ${n === 1 ? `<button type="button" class="icon-btn" data-cmd="rename" data-tip="Переименовать" data-kbd="F2" aria-label="Переименовать">${icon('pencil')}</button>` : ''}
        <button type="button" class="icon-btn" data-cmd="remove" data-tip="Удалить" data-kbd="Delete" aria-label="Удалить">${icon('trash')}</button>
        <button type="button" class="icon-btn" data-cmd="clear" data-tip="Снять выделение" data-kbd="Esc" aria-label="Снять выделение">${icon('x')}</button>
      </div>` : '');
  }

  /** Узкий раздел: панель сведений открывается поверх файлов, а не отдельной колонкой. */
  function measure() {
    const w = root.clientWidth;
    if (!w) return false;                    // раздел скрыт — оставляем как было
    const narrow = w < NARROW;
    if (narrow === S.narrow) return false;
    S.narrow = narrow;
    S.overlay = false;
    return true;
  }

  function renderDetails() {
    measure();
    ex.classList.toggle('no-details', S.narrow ? !S.overlay : !S.details);
    ex.classList.toggle('details-over', S.narrow && S.overlay);
    ctx.actions.querySelector('[data-act="details"]').classList.toggle('on', S.narrow ? S.overlay : S.details);
    if (S.narrow ? !S.overlay : !S.details) return;
    const info = placeInfo(S.place);
    details.render([...S.sel], { title: info.title, icon: info.icon, meta: headMeta() });
  }

  function renderBody(resetScroll = false) {
    if (S.renaming) return;
    const top = body.scrollTop;
    S.items = compute();
    const visible = new Set(S.items.map((e) => e.id));
    for (const id of [...S.sel]) if (!visible.has(id)) S.sel.delete(id);
    if (S.cursor && !visible.has(S.cursor)) S.cursor = null;
    let h;
    if (!store.loaded) h = '<div class="ex-wait"><span class="spinner"></span>Загружаем файлы…</div>';
    else if (!store.files.length) h = heroHtml();
    else if (!S.items.length) h = emptyHtml();
    else {
      const other = elsewhere();
      h = (S.mode === 'grid' ? gridHtml() : listHtml()) +
        (other ? `<button type="button" class="ex-elsewhere" data-act="everywhere">${icon('search')}Ещё ${other} в других разделах — искать во всех файлах</button>` : '');
    }
    body.innerHTML = h;
    body.classList.toggle('is-list', S.mode === 'list');
    body.scrollTop = resetScroll ? 0 : top;
    S.flash.clear();
    renderHead();
    renderDetails();
    ctx.actions.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.mode));
  }

  const itemEl = (id) => (id ? body.querySelector(`.ex-item[data-id="${CSS.escape(id)}"]`) : null);

  function syncSel() {
    for (const el of body.querySelectorAll('.ex-item')) {
      const id = el.dataset.id, on = S.sel.has(id);
      el.classList.toggle('on', on);
      el.classList.toggle('cursor', id === S.cursor);
      el.setAttribute('aria-selected', on);
    }
    renderHead();
    renderDetails();
  }

  function setSel(ids, at = ids[ids.length - 1] || null) {
    S.sel = new Set(ids);
    S.anchor = at;
    S.cursor = at;
    syncSel();
  }

  function selectRange(a, b, add) {
    const ids = S.items.map((e) => e.id);
    let i = ids.indexOf(a), j = ids.indexOf(b);
    if (i < 0) i = j;
    if (i > j) [i, j] = [j, i];
    const range = ids.slice(i, j + 1);
    S.sel = new Set(add ? [...S.sel, ...range] : range);
    S.cursor = b;
    syncSel();
  }

  // ───────── места, поиск, сортировка, вид ─────────
  function setPlace(p) {
    p = validPlace(p);
    if (p === S.place) { body.scrollTop = 0; return; }
    S.place = p;
    prefs.set('explorer.place', p);
    S.sel.clear();
    S.anchor = S.cursor = null;
    renderNav();
    renderBody(true);
  }

  function setQuery(q) {
    S.query = q;
    if (search.value !== q) search.value = q;
    searchX.hidden = !q;
    renderBody(true);
  }

  function setSort(sort) {
    S.sort = sort;
    prefs.set('explorer.sort', sort);
    renderNav();
    renderBody();
  }
  const chooseSort = (key) => { if (key !== S.sort.key) setSort({ key, dir: SORTS.find((s) => s.key === key).dir }); };
  const toggleSort = (key) => (key === S.sort.key ? setSort({ key, dir: S.sort.dir === 'asc' ? 'desc' : 'asc' }) : chooseSort(key));

  function setMode(mode) {
    if (mode === S.mode) return;
    S.mode = mode;
    prefs.set('explorer.mode', mode);
    renderBody();
    const el = itemEl(S.cursor);
    if (el) el.scrollIntoView({ block: 'nearest' });
  }

  function toggleDetails() {
    measure();
    if (S.narrow) S.overlay = !S.overlay;
    else { S.details = !S.details; prefs.set('explorer.details', S.details); }
    renderDetails();
  }

  // ───────── действия ─────────
  const selected = () => [...S.sel].filter((id) => store.get(id));

  function pointAnchor(ev) {
    const a = html('<span class="ex-point" aria-hidden="true"></span>');
    a.style.left = ev.clientX + 'px';
    a.style.top = ev.clientY + 'px';
    document.body.appendChild(a);
    return a;
  }

  function itemMenu(anchor, ids) {
    const list = ids.map((id) => store.get(id)).filter(Boolean);
    if (!list.length) return;
    const one = list.length === 1 ? list[0] : null;
    const allFav = list.every((e) => e.favorite);
    const items = [
      { icon: 'eye', label: 'Открыть', sub: one ? 'Прямо в OmniArchive · Enter' : `${list.length} ${plural(list.length, 'файл', 'файла', 'файлов')} в OmniArchive`, onSelect: () => viewer(list[0].id, ids) },
      { icon: 'external', label: store.native ? 'Открыть в программе' : 'Открыть во вкладке', sub: store.native ? 'Программой Windows по умолчанию' : '', onSelect: () => svc.open(ids) },
      one && { icon: 'spark', label: 'Кратко о файле', sub: 'Что внутри — без открытия', onSelect: () => api.reveal({ select: [one.id], brief: true }) },
      store.native && one && { icon: 'folder', label: 'Показать в папке', onSelect: () => svc.reveal(one.id) },
      { icon: 'paperclip', label: 'Прикрепить к ИИ-панели', onSelect: () => svc.attach(ids) },
      '-',
      { icon: allFav ? 'star' : 'starFill', label: allFav ? 'Убрать из избранного' : 'В избранное', sub: 'Ctrl+D', onSelect: () => svc.favorite(ids, !allFav) },
      one && { icon: 'pencil', label: 'Переименовать', sub: 'F2', onSelect: () => startRename(one.id) },
      one && { icon: 'copy', label: 'Копировать имя', onSelect: () => copyText(one.name) },
      '-',
      { icon: 'trash', label: list.length > 1 ? `Удалить (${list.length})` : 'Удалить', sub: 'Delete', onSelect: () => svc.remove(ids) },
    ].filter(Boolean);
    const temp = anchor.classList.contains('ex-point');
    openMenu(anchor, items, { placement: 'bottom', align: temp ? 'start' : 'end', onClose: () => { if (temp) anchor.remove(); } });
  }

  function bodyMenu(anchor) {
    openMenu(anchor, [
      { icon: 'upload', label: 'Добавить файлы…', onSelect: () => svc.pick() },
      '-',
      { icon: 'grid', label: 'Значки', checked: S.mode === 'grid', onSelect: () => setMode('grid') },
      { icon: 'list', label: 'Таблица', checked: S.mode === 'list', onSelect: () => setMode('list') },
      { icon: 'panelRight', label: 'Панель сведений', checked: S.narrow ? S.overlay : S.details, onSelect: toggleDetails },
      S.items.length && '-',
      S.items.length && { icon: 'check', label: 'Выделить все', sub: 'Ctrl+A', onSelect: () => setSel(S.items.map((e) => e.id)) },
      store.native && '-',
      store.native && { icon: 'folder', label: 'Открыть папку хранилища', onSelect: () => svc.reveal(null) },
    ].filter(Boolean), { placement: 'bottom', align: 'start', onClose: () => anchor.remove() });
  }

  function copyText(t) {
    navigator.clipboard.writeText(t).then(() => toast('Имя скопировано'), () => toast('Не удалось скопировать'));
  }

  /** Открыть файл в окне просмотра; ← → листают выделенные файлы (если выделено несколько) или весь раздел. */
  function viewer(id, ids = []) {
    const pool = ids.length > 1 ? ids.map((x) => store.get(x)).filter(Boolean) : S.items;
    const i = pool.findIndex((e) => e.id === id);
    if (i >= 0) openViewer({ store, svc, ctx, list: pool, index: i });
    else { const e = store.get(id); if (e) openViewer({ store, svc, ctx, list: [e], index: 0 }); }
  }

  function startRename(id) {
    const e = store.get(id);
    const el = itemEl(id);
    if (!e || !el) return;
    if (!S.sel.has(id) || S.sel.size !== 1) setSel([id]);
    S.renaming = id;
    el.draggable = false;
    const box = el.querySelector('.ex-name');
    const input = html('<input class="ex-rename" type="text" spellcheck="false" maxlength="180" aria-label="Новое имя файла">');
    input.value = e.name;
    box.replaceWith(input);
    input.focus();
    const dot = e.name.lastIndexOf('.');
    input.setSelectionRange(0, dot > 0 ? dot : e.name.length);
    let busy = false;
    const end = () => { S.renaming = null; renderBody(); const it = itemEl(id); if (it) body.focus({ preventScroll: true }); };
    async function commit() {
      if (busy) return;
      const v = input.value.trim();
      if (!v || v === e.name) { end(); return; }
      const err = nameError(v);
      if (err) { toast(err); input.focus(); return; }
      busy = true;
      if (extOf(v) !== e.ext) {
        const ok = await confirmDialog({
          title: 'Изменить расширение?',
          text: `«${e.name}» станет «${v}». С другим расширением файл может открываться другой программой и переедет в другой раздел.`,
          ok: 'Изменить',
        });
        if (!ok) { busy = false; end(); return; }
      }
      try { await svc.rename(id, v); } catch (er) { toast(`Не удалось переименовать: ${er.message || er}`); }
      busy = false;
      end();
    }
    input.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') { ev.preventDefault(); commit(); }
      else if (ev.key === 'Escape') { ev.preventDefault(); end(); }
    });
    input.addEventListener('blur', () => { if (!busy && S.renaming === id) commit(); });
    for (const t of ['click', 'dblclick', 'mousedown']) input.addEventListener(t, (ev) => ev.stopPropagation());
  }

  // ───────── события ─────────
  nav.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-place]');
    if (b) setPlace(b.dataset.place);
  });

  root.addEventListener('click', (ev) => {
    const a = ev.target.closest('[data-act]');
    if (!a || !root.contains(a)) return;
    const act = a.dataset.act;
    if (act === 'sort') {
      openMenu(a, [
        { heading: 'Сортировка' },
        ...SORTS.map((s) => ({ label: s.label, checked: S.sort.key === s.key, onSelect: () => chooseSort(s.key) })),
        '-',
        { icon: 'sortAsc', label: 'По возрастанию', checked: S.sort.dir === 'asc', onSelect: () => setSort({ key: S.sort.key, dir: 'asc' }) },
        { icon: 'sortDesc', label: 'По убыванию', checked: S.sort.dir === 'desc', onSelect: () => setSort({ key: S.sort.key, dir: 'desc' }) },
      ], { placement: 'bottom', align: 'start' });
    } else if (act === 'dir') setSort({ key: S.sort.key, dir: S.sort.dir === 'asc' ? 'desc' : 'asc' });
    else if (act === 'add') svc.pick();
    else if (act === 'folder') svc.reveal(null);
    else if (act === 'everywhere') { S.place = 'all'; prefs.set('explorer.place', 'all'); renderNav(); renderBody(true); }
  });

  head.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-cmd]');
    if (!b) return;
    const ids = selected();
    const cmd = b.dataset.cmd;
    if (cmd === 'open' && ids.length) viewer(ids[0], ids);
    else if (cmd === 'fav') svc.favorite(ids, !ids.every((id) => store.get(id).favorite));
    else if (cmd === 'rename' && ids.length === 1) startRename(ids[0]);
    else if (cmd === 'remove') svc.remove(ids);
    else if (cmd === 'clear') setSel([]);
  });

  ctx.actions.addEventListener('click', (ev) => {
    const m = ev.target.closest('[data-mode]');
    if (m) { setMode(m.dataset.mode); return; }
    const a = ev.target.closest('[data-act]');
    if (!a) return;
    if (a.dataset.act === 'details') toggleDetails();
    else if (a.dataset.act === 'add') svc.pick();
  });

  search.addEventListener('input', () => setQuery(search.value.trim()));
  search.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && search.value) { ev.preventDefault(); ev.stopPropagation(); setQuery(''); }
    else if ((ev.key === 'ArrowDown' || ev.key === 'Enter') && S.items.length) {
      ev.preventDefault();
      body.focus({ preventScroll: true });
      if (!S.sel.size) setSel([S.items[0].id]);
    }
  });
  searchX.addEventListener('click', () => { setQuery(''); search.focus(); });

  body.addEventListener('click', (ev) => {
    const say = ev.target.closest('[data-say]');
    if (say) { ctx.composer.insertText(say.dataset.say); return; }
    const sort = ev.target.closest('[data-sort]');
    if (sort) { toggleSort(sort.dataset.sort); return; }
    if (ev.target.closest('[data-act], button')) return;
    const item = ev.target.closest('.ex-item');
    if (!item) { if (S.sel.size) setSel([]); return; }
    const id = item.dataset.id;
    body.focus({ preventScroll: true });
    if (ev.shiftKey && S.anchor) selectRange(S.anchor, id, ev.ctrlKey || ev.metaKey);
    else if (ev.ctrlKey || ev.metaKey) {
      const s = new Set(S.sel);
      if (s.has(id)) s.delete(id); else s.add(id);
      S.sel = s;
      S.anchor = S.cursor = id;
      syncSel();
    } else setSel([id]);
  });

  body.addEventListener('dblclick', (ev) => {
    const item = ev.target.closest('.ex-item');
    if (item && !S.renaming) viewer(item.dataset.id);
  });

  body.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    if (S.renaming) return;
    const item = ev.target.closest('.ex-item');
    if (item) {
      if (!S.sel.has(item.dataset.id)) setSel([item.dataset.id]);
      itemMenu(pointAnchor(ev), selected());
    } else if (store.loaded) bodyMenu(pointAnchor(ev));
  });

  // картинка не открылась (формат или повреждённый файл) — показываем значок
  body.addEventListener('error', (ev) => {
    const img = ev.target;
    if (!(img instanceof HTMLImageElement) || !img.hasAttribute('data-fallback')) return;
    const e = store.get((img.closest('.ex-item') || {}).dataset?.id);
    if (e) img.replaceWith(html(fileIcon(e)));
  }, true);

  // перетаскивание файлов из списка на «Избранное»
  body.addEventListener('dragstart', (ev) => {
    const item = ev.target.closest('.ex-item');
    if (!item || S.renaming) return;
    if (!S.sel.has(item.dataset.id)) setSel([item.dataset.id]);
    ev.dataTransfer.setData(INTERNAL, JSON.stringify(selected()));
    ev.dataTransfer.effectAllowed = 'copyLink';
    ex.classList.add('dragging-items');
  });
  body.addEventListener('dragend', () => { ex.classList.remove('dragging-items'); markFav(false); });

  const hasType = (ev, t) => !!ev.dataTransfer && [...ev.dataTransfer.types].includes(t);
  function markFav(on) {
    const f = nav.querySelector('[data-place="favorites"]');
    if (f) f.classList.toggle('drop-target', !!on);
  }
  let dropTimer = 0;
  function showDrop(fav) {
    drop.classList.add('on');
    drop.querySelector('.ex-drop-title').textContent = fav ? 'Сохранить и добавить в избранное' : 'Отпустите, чтобы сохранить';
    drop.querySelector('.ex-drop-sub').textContent = 'Файлы скопируются в хранилище и сами разложатся по разделам';
    clearTimeout(dropTimer);
    dropTimer = setTimeout(hideDrop, 180);
  }
  function hideDrop() { drop.classList.remove('on'); markFav(false); }

  ex.addEventListener('dragover', (ev) => {
    const files = hasType(ev, 'Files'), internal = hasType(ev, INTERNAL);
    if (!files && !internal) return;
    const fav = !!ev.target.closest('[data-place="favorites"]');
    markFav(fav);
    if (internal) {
      if (fav) { ev.preventDefault(); ev.dataTransfer.dropEffect = 'link'; }
      return;
    }
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'copy';
    showDrop(fav);
  });
  ex.addEventListener('drop', (ev) => {
    const fav = !!ev.target.closest('[data-place="favorites"]');
    hideDrop();
    if (hasType(ev, INTERNAL)) {
      ev.preventDefault();
      if (fav) {
        let ids = [];
        try { ids = JSON.parse(ev.dataTransfer.getData(INTERNAL) || '[]'); } catch (e) { /* чужие данные */ }
        if (ids.length) svc.favorite(ids, true);
      }
      return;
    }
    if (!hasType(ev, 'Files')) return;
    ev.preventDefault();
    svc.importDropped(ev.dataTransfer, { favorite: fav, here: true });
  });

  // клавиатура (только когда раздел открыт и фокус не в поле ввода)
  function vertical(fromId, dir) {
    const cur = itemEl(fromId);
    if (!cur) return null;
    const r = cur.getBoundingClientRect(), cx = r.left + r.width / 2;
    let best = null, score = Infinity;
    for (const el of body.querySelectorAll('.ex-item')) {
      if (el === cur) continue;
      const q = el.getBoundingClientRect();
      const dy = dir > 0 ? q.top - r.bottom : r.top - q.bottom;
      if (dy < -2) continue;
      const s = dy * 1000 + Math.abs(q.left + q.width / 2 - cx);
      if (s < score) { score = s; best = el; }
    }
    return best;
  }

  function move(key, extend) {
    const ids = S.items.map((e) => e.id);
    const idx = ids.indexOf(S.cursor || [...S.sel].pop());
    let next;
    if (idx < 0) next = 0;
    else if (key === 'Home') next = 0;
    else if (key === 'End') next = ids.length - 1;
    else if (key === 'ArrowLeft' || (key === 'ArrowUp' && S.mode === 'list')) next = Math.max(0, idx - 1);
    else if (key === 'ArrowRight' || (key === 'ArrowDown' && S.mode === 'list')) next = Math.min(ids.length - 1, idx + 1);
    else {
      const el = vertical(ids[idx], key === 'ArrowDown' ? 1 : -1);
      next = el ? ids.indexOf(el.dataset.id) : idx;
    }
    const id = ids[next];
    if (extend && S.anchor) selectRange(S.anchor, id, false);
    else setSel([id]);
    const el = itemEl(id);
    if (el) el.scrollIntoView({ block: 'nearest' });
  }

  document.addEventListener('keydown', (ev) => {
    if (!ctx.canHandleKey(ev) || S.renaming) return;
    const k = ev.key, mod = ev.ctrlKey || ev.metaKey;
    if (mod && ev.code === 'KeyF') { ev.preventDefault(); search.focus(); search.select(); return; }
    if (!mod && k === '/') { ev.preventDefault(); search.focus(); return; }
    if (ev.altKey) return;
    if (mod && ev.code === 'KeyA') { if (S.items.length) { ev.preventDefault(); setSel(S.items.map((e) => e.id)); } return; }
    if (!S.items.length) return;
    const onControl = ev.target.closest && ev.target.closest('button, a, video, audio, iframe, [role="menuitem"]');
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(k)) {
      if (ev.target.closest && ev.target.closest('video, audio')) return;
      ev.preventDefault();
      move(k, ev.shiftKey);
      return;
    }
    const ids = selected();
    if (k === 'Enter' && ev.shiftKey && !onControl && ids.length) { ev.preventDefault(); svc.open(ids); }
    else if ((k === 'Enter' || k === ' ') && !onControl && (ids.length || S.cursor)) { ev.preventDefault(); viewer(ids[0] || S.cursor, ids); }
    else if (k === 'Delete' && ids.length) { ev.preventDefault(); svc.remove(ids); }
    else if (k === 'F2' && ids.length === 1) { ev.preventDefault(); startRename(ids[0]); }
    else if (mod && ev.code === 'KeyD' && ids.length) { ev.preventDefault(); svc.favorite(ids, !ids.every((id) => store.get(id).favorite)); }
    else if (k === 'Escape') {
      if (S.narrow && S.overlay) { ev.preventDefault(); S.overlay = false; renderDetails(); }
      else if (ids.length) { ev.preventDefault(); setSel([]); }
      else if (S.query) { ev.preventDefault(); setQuery(''); }
    }
  });

  // ширина раздела: в узком окне панель сведений открывается поверх файлов
  new ResizeObserver(() => { if (measure()) renderDetails(); }).observe(root);

  let pendingReveal = null;          // просьба показать файлы, пришедшая до загрузки списка
  store.on(({ why, ids }) => {
    if (why === 'add' || why === 'restore') for (const id of ids) S.flash.add(id);
    if (why === 'load' && pendingReveal) {
      const p = pendingReveal;
      pendingReveal = null;
      api.reveal(p);
      return;
    }
    schedule();
  });

  renderNav();
  renderBody(true);

  const api = {
    /** Показать файлы: раздел меню, поиск, выделение; brief — открыть «Кратко о файле». */
    reveal(opts = {}) {
      if (!store.loaded) { pendingReveal = opts; return; }
      const { place, query, select = [], flash = false, brief = false, keepPlace = false } = opts;
      if (place) { S.place = validPlace(place); prefs.set('explorer.place', S.place); }
      if (query !== undefined) { S.query = query; search.value = query; searchX.hidden = !query; }
      // файлы не видны в текущем разделе или поиске — показываем их среди всех файлов
      if (!place && !keepPlace && select.length) {
        const shown = new Set(compute().map((e) => e.id));
        if (!select.every((id) => shown.has(id))) {
          S.place = 'all';
          prefs.set('explorer.place', 'all');
          S.query = '';
          search.value = '';
          searchX.hidden = true;
        }
      }
      if (brief) { if (S.narrow) S.overlay = true; else if (!S.details) { S.details = true; prefs.set('explorer.details', true); } }
      S.sel = new Set(select);
      S.anchor = S.cursor = select[0] || null;
      if (flash) S.flash = new Set(select);
      renderNav();
      renderBody(true);
      const el = itemEl(select[0]);
      if (el) el.scrollIntoView({ block: 'center' });
      if (brief) setTimeout(() => details.focusBrief(), 60);
    },
    selection: () => selected(),
    /** Какие из файлов видны в текущем разделе и поиске. */
    visible(ids) {
      const shown = new Set(compute().map((e) => e.id));
      return ids.filter((id) => shown.has(id));
    },
    show() {
      renderNav();
      renderBody();
      const el = itemEl(S.cursor);
      if (el) el.scrollIntoView({ block: 'nearest' });
    },
    hide() {},
  };
  return api;
}
