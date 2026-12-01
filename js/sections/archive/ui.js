/* OmniArchive · Архив — окно раздела.
 *
 * Сверху — лента групп (ribbon.js). Слева внизу — выбранная группа: название, общая выжимка
 * (вписанная вручную или написанная локальной моделью по всем элементам группы; без модели —
 * сводка по составу и темам) и список элементов. Справа — рабочая область: полное содержимое
 * выбранного элемента или обзор группы (view.js).
 * Поиск в верхней строке ищет по содержимому и #тегам во всех группах: лента приглушает группы
 * без совпадений, над папками — сколько найдено, списки показывают только найденное.
 * Ctrl+V в разделе сохраняет содержимое буфера обмена, ссылку из браузера можно перетащить в окно.
 */
import { esc, html, clamp, isEditable } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openMenu, openDialog, hasOverlay } from '../../shell/ui.js';
import { createRibbon } from './ribbon.js';
import { runTyper } from './typer.js';
import { itemHtml, hydrateItem, overviewHtml, hydrateMedia, mark } from './view.js';
import { itemDialog, promptDialog } from './dialogs.js';
import {
  parseQuery, matchItem, displayTitle, kindIcon, kindLabel, ago, autoOverview, groupSig, itemsWord, parseTags, mergeTags,
} from './model.js';
import { findUrls } from './web.js';

const ibtn = (a, ic, tip, extra = '') => `<button type="button" class="icon-btn" data-a="${a}" data-tip="${esc(tip)}" aria-label="${esc(tip)}"${extra}>${icon(ic)}</button>`;
const SORTS = [['new', 'Сначала новые'], ['old', 'Сначала старые'], ['az', 'По названию'], ['kind', 'По виду']];

export function createView(host, ctx, svc) {
  const { store } = svc;
  const root = html(`<div class="archive">
    <section class="panel list-panel" aria-label="Группа">
      <div class="lp-head"><span class="vh-dot"></span><h2 class="lp-title"></h2>
        <span class="lp-acts">${ibtn('group-menu', 'more', 'Действия с группой', ' aria-haspopup="menu"')}</span></div>
      <div class="lp-sum"></div>
      <div class="lp-bar"><span class="lp-count"></span>
        <button type="button" class="lp-sort" data-a="sort" aria-haspopup="menu">${icon('sortDesc')}<span></span></button></div>
      <div class="list" role="listbox" aria-label="Элементы группы"></div>
    </section>
    <section class="panel view-panel" aria-label="Содержимое"><div class="vp"></div></section>
  </div>`);
  host.appendChild(root);

  ctx.actions.innerHTML = `
    <label class="ar-search">${icon('search')}<input type="search" placeholder="Поиск по архиву и #тегам" spellcheck="false" aria-label="Поиск по архиву">
      <button type="button" class="ar-search-x" aria-label="Очистить поиск" hidden>${icon('x')}</button></label>
    <button type="button" class="btn btn-primary btn-sm" data-a="add">${icon('plus')}Добавить</button>
    <button type="button" class="icon-btn" data-a="menu" data-tip="Ещё" aria-label="Ещё" aria-haspopup="menu">${icon('more')}</button>`;

  const $ = (s) => root.querySelector(s);
  const titleEl = $('.lp-title'), sumBox = $('.lp-sum'), countEl = $('.lp-count'), list = $('.list'), vp = $('.vp');
  const sortBtn = $('.lp-sort');
  const search = ctx.actions.querySelector('.ar-search input'), searchX = ctx.actions.querySelector('.ar-search-x');

  const S = {
    groupId: null,
    itemId: null,                 // null — обзор группы
    q: parseQuery(''), qText: '',
    sort: store.setting('sort', 'new'),
    sumOpen: false,               // выжимка развёрнута целиком
    sumEdit: false,               // выжимка правится
    want: null,                   // { groupId, itemId, until } — выбрать элемент, когда лента доедет до группы
    flash: null,
  };
  let typers = [];
  let rightT = 0, autoT = 0;

  const ribbon = createRibbon(root, {
    onSelect: (i) => { const g = store.groups()[i]; if (g) selectGroup(g.id, { fromRibbon: true }); },
    onAdd: () => newGroup(),
    onMenu: (i, anchor) => { const g = store.groups()[i]; if (g) groupMenu(anchor, g); },
  });

  // ───────── данные ─────────
  const curGroup = () => store.group(S.groupId);
  const sorters = {
    new: (a, b) => b.created - a.created,
    old: (a, b) => a.created - b.created,
    az: (a, b) => displayTitle(a).localeCompare(displayTitle(b), 'ru'),
    kind: (a, b) => a.kind.localeCompare(b.kind) || b.created - a.created,
  };
  const shownOf = (gid) => store.inGroup(gid).filter((it) => matchItem(it, S.q)).sort(sorters[S.sort] || sorters.new);

  function stopTypers(finish = true) {
    for (const t of typers) if (t) t.stop(finish);
    typers = [];
  }

  // ───────── лента ─────────
  function ribbonList() {
    return store.groups().map((g) => {
      const all = store.inGroup(g.id);
      if (S.q.empty) return { id: g.id, name: g.name, label: itemsWord(all.length), count: all.length, dim: false };
      const n = all.filter((it) => matchItem(it, S.q)).length;
      return { id: g.id, name: g.name, label: n ? `найдено ${n} из ${all.length}` : 'нет совпадений', count: all.length, dim: !n };
    });
  }

  function renderRibbon(instant = false) {
    const items = ribbonList();
    let i = items.findIndex((g) => g.id === S.groupId);
    if (i < 0 && items.length) { i = 0; S.groupId = items[0].id; S.itemId = null; }
    if (!items.length) { S.groupId = null; S.itemId = null; }
    ribbon.set(items, { select: Math.max(0, i), instant });
  }

  // ───────── выбор ─────────
  /** Выбрать группу. С ленты (fromRibbon) — когда к маркеру подъехала другая папка; иначе лента
   *  переставляется сразу (плавный переход — goTo). */
  function selectGroup(id, { item = null, fromRibbon = false } = {}) {
    if (S.want && Date.now() > S.want.until) S.want = null;
    if (fromRibbon && S.want && id === S.want.groupId) { item = S.want.itemId; S.want = null; }
    if (id === S.groupId) {
      if (!fromRibbon && item !== S.itemId) selectItem(item);
      return;
    }
    S.groupId = id;
    S.itemId = item || null;
    S.sumOpen = false;
    S.sumEdit = false;
    if (!fromRibbon) ribbon.set(ribbonList(), { select: store.groups().findIndex((g) => g.id === id), instant: true });
    store.setSetting('lastGroup', id);
    renderLeft(true);
    scheduleRight(fromRibbon ? 110 : 0);
    scheduleAutoSummary();
  }

  function selectItem(id, { scroll = true } = {}) {
    S.itemId = id || null;
    for (const r of list.querySelectorAll('.row')) {
      const on = (r.dataset.id || null) === S.itemId;
      r.classList.toggle('sel', on);
      r.setAttribute('aria-selected', String(on));
    }
    if (scroll) {
      const s = list.querySelector('.row.sel');
      if (s) s.scrollIntoView({ block: 'nearest' });
    }
    renderRight();
  }

  /** Переход к соседнему элементу списка (-1 — обзор группы). */
  function moveItem(d) {
    const g = curGroup();
    if (!g) return;
    const ids = [null, ...shownOf(g.id).map((it) => it.id)];
    const i = Math.max(0, ids.indexOf(S.itemId));
    selectItem(ids[clamp(i + d, 0, ids.length - 1)]);
  }

  // ───────── левая панель ─────────
  function renderLeft(animate = false) {
    const g = curGroup();
    titleEl.textContent = g ? g.name : 'Архив';
    titleEl.title = g ? g.name : '';
    root.querySelector('.lp-acts').hidden = !g;
    renderSummary(animate);
    renderList();
  }

  function sumMeta(g, items) {
    const stale = g.summary && g.summarySig && g.summarySig !== groupSig(items);
    const who = g.summaryBy === 'ai' ? `${icon('spark')}Выжимка модели · ${ago(g.summaryAt)}` : g.summaryBy === 'user' ? `${icon('pencil')}Вписано вручную` : '';
    return `${who}${stale ? '<span class="lp-stale" data-tip="После выжимки в группе появились или исчезли элементы">· есть изменения</span>' : ''}`;
  }

  function renderSummary(animate = false) {
    const g = curGroup();
    stopTypers(true);
    if (!g) {
      sumBox.innerHTML = '<p class="lp-sum-empty">Групп пока нет. Создайте первую на ленте сверху — пунктирная папка «Новая группа».</p>';
      return;
    }
    const items = store.inGroup(g.id);
    const job = svc.summaryJob(g.id);
    const ai = ctx.ai.ready;
    if (S.sumEdit) {
      sumBox.innerHTML = `<div class="lp-sum-edit"><textarea class="lp-sum-input" rows="5" placeholder="О чём эта группа, что в ней важного">${esc(g.summary || '')}</textarea>` +
        '<div class="lp-sum-bar"><span class="lp-sum-hint"><kbd>Ctrl</kbd>+<kbd>Enter</kbd> — сохранить</span>' +
        '<button type="button" class="btn btn-quiet btn-sm" data-a="sum-cancel">Отмена</button>' +
        '<button type="button" class="btn btn-primary btn-sm" data-a="sum-save">Сохранить</button></div></div>';
      const ta = sumBox.querySelector('textarea');
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      return;
    }
    if (job) {
      sumBox.innerHTML = `<div class="lp-sum-card busy"><p class="lp-sum-text">${job.text ? esc(job.text) : `<span class="lp-wait"><span class="spinner"></span>${job.started ? `Модель читает ${itemsWord(items.length)}…` : 'Ждёт очереди к модели…'}</span>`}</p>` +
        `<div class="lp-sum-meta"><span>${icon('spark')}Модель пишет выжимку</span><span class="lp-sum-acts"><button type="button" class="lp-link" data-a="sum-stop">Остановить</button></span></div></div>`;
      return;
    }
    const acts = `${ai && items.length ? ibtn('sum-gen', 'spark', g.summary ? 'Обновить выжимку моделью' : 'Написать выжимку моделью') : ''}${ibtn('sum-edit', 'pencil', g.summary ? 'Изменить выжимку' : 'Вписать выжимку вручную')}`;
    if (g.summary) {
      sumBox.innerHTML = `<div class="lp-sum-card${S.sumOpen ? ' open' : ''}"><p class="lp-sum-text">${esc(g.summary)}</p>` +
        `<div class="lp-sum-meta"><span>${sumMeta(g, items)}</span><span class="lp-sum-acts"><button type="button" class="lp-link" data-a="sum-more" hidden>${S.sumOpen ? 'Свернуть' : 'Развернуть'}</button>${acts}</span></div></div>`;
    } else if (items.length) {
      sumBox.innerHTML = `<div class="lp-sum-card auto${S.sumOpen ? ' open' : ''}"><p class="lp-sum-text">${esc(autoOverview(items))}</p>` +
        `<div class="lp-sum-meta"><span data-tip="${ai ? 'Модель напишет осмысленную выжимку по всем элементам' : 'С локальной моделью здесь будет осмысленная выжимка'}">Сводка без модели</span>` +
        `<span class="lp-sum-acts"><button type="button" class="lp-link" data-a="sum-more" hidden>${S.sumOpen ? 'Свернуть' : 'Развернуть'}</button>${acts}</span></div></div>`;
    } else {
      sumBox.innerHTML = `<div class="lp-sum-card auto"><p class="lp-sum-text lp-sum-none">Выжимка появится, когда в группе будут элементы. Её можно и вписать самому.</p>` +
        `<div class="lp-sum-meta"><span></span><span class="lp-sum-acts">${acts}</span></div></div>`;
    }
    const text = sumBox.querySelector('.lp-sum-text');
    const more = sumBox.querySelector('[data-a="sum-more"]');
    // «Развернуть» — только если текст не уместился (в скрытой панели кадров нет — подстраховка таймером)
    const fits = () => { if (more && text && text.isConnected) more.hidden = !(S.sumOpen || text.scrollHeight > text.clientHeight + 2); };
    requestAnimationFrame(fits);
    setTimeout(fits, 150);
    if (animate && text && !text.classList.contains('lp-sum-none')) typers.push(runTyper(text));
  }

  function rowHtml(it) {
    const meta = [kindLabel(it)];
    if (it.site && it.kind !== 'code') meta.push(it.site);
    else if (it.kind === 'prompt' && it.model) meta.push(it.model);
    else if (it.kind === 'quote' && it.author) meta.push(it.author);
    meta.push(ago(it.created));
    const busy = it._busy ? '<span class="spinner" aria-label="Сохраняется"></span>' : '';
    return `<div class="row${it.id === S.itemId ? ' sel' : ''}${it.id === S.flash ? ' flash' : ''}" data-id="${esc(it.id)}" role="option" aria-selected="${it.id === S.itemId}">` +
      `<span class="ri">${icon(kindIcon(it))}</span><span class="rt"><span class="t">${mark(esc(displayTitle(it)), S.q.words)}</span>` +
      `<span class="m">${esc(meta.join(' · '))}</span></span>${busy}</div>`;
  }

  function renderList() {
    const g = curGroup();
    const sortName = (SORTS.find((s) => s[0] === S.sort) || SORTS[0])[1];
    sortBtn.querySelector('span').textContent = sortName;
    sortBtn.hidden = !g;
    if (!g) { countEl.textContent = ''; list.innerHTML = ''; return; }
    const all = store.inGroup(g.id);
    const shown = shownOf(g.id);
    countEl.textContent = S.q.empty ? `Элементы · ${all.length}` : `Найдено · ${shown.length} из ${all.length}`;
    let h = `<div class="row ov${S.itemId === null ? ' sel' : ''}" data-id="" role="option" aria-selected="${S.itemId === null}">` +
      `<span class="ri">${icon('grid')}</span><span class="rt"><span class="t">Обзор группы</span><span class="m">${esc(itemsWord(all.length))}</span></span></div>`;
    if (shown.length) h += `<div class="subs">${shown.map(rowHtml).join('')}</div>`;
    else if (!S.q.empty) {
      const other = store.groups().filter((x) => x.id !== g.id).map((x) => [x, store.inGroup(x.id).filter((it) => matchItem(it, S.q)).length]).filter(([, n]) => n);
      h += `<div class="hint">В этой группе ничего не нашлось.${other.length ? ` Совпадения есть в группах: ${other.map(([x, n]) =>
        `<button type="button" class="lp-link" data-a="goto-group" data-id="${esc(x.id)}">${esc(x.name)} (${n})</button>`).join(', ')}.` : ' В других группах тоже.'}</div>`;
    } else {
      h += '<div class="hint">Пока пусто. Нажмите «Добавить», вставьте что-нибудь через <kbd>Ctrl</kbd>+<kbd>V</kbd> или перетащите в окно ссылку, картинку или файл.</div>';
    }
    list.innerHTML = h;
  }

  // ───────── правая панель ─────────
  function scheduleRight(delay = 0) {
    clearTimeout(rightT);
    if (delay) rightT = setTimeout(renderRight, delay);
    else renderRight();
  }

  function renderRight() {
    clearTimeout(rightT);
    const g = curGroup();
    const it = S.itemId ? store.item(S.itemId) : null;
    const area0 = vp.querySelector('.vscroll-area');
    const same = it && vp.dataset.shown === it.id;
    const keep = same && area0 ? area0.scrollTop : 0;
    if (it && g && it.group === g.id) {
      vp.innerHTML = itemHtml(it, { busy: it._busy || '', aiReady: ctx.ai.ready, words: S.q.words });
      vp.dataset.shown = it.id;
      const done = hydrateItem(vp, it, { store });
      const area = vp.querySelector('.vscroll-area');
      if (area) {
        area.addEventListener('scroll', updScroll, { passive: true });
        if (keep) { area.scrollTop = keep; done.then(() => { area.scrollTop = keep; updScroll(); }); }
      }
      done.then(updScroll);
    } else {
      if (S.itemId && !it) S.itemId = null;
      const all = g ? store.inGroup(g.id) : [];
      vp.innerHTML = overviewHtml(g, all, g ? shownOf(g.id) : [], { words: S.q.words, searching: !S.q.empty });
      vp.dataset.shown = '';
      hydrateMedia(vp, store);
      const area = vp.querySelector('.vscroll-area');
      if (area) area.addEventListener('scroll', updScroll, { passive: true });
    }
    // картинки догружаются — полоса прокрутки пересчитывается
    for (const img of vp.querySelectorAll('img')) img.addEventListener('load', updScroll, { once: true });
    updScroll();
  }

  function updScroll() {
    const sc = vp.querySelector('.vscroll-area');
    const thumb = vp.querySelector('.vthumb');
    if (!sc || !thumb) return;
    const trackH = thumb.parentElement.clientHeight;
    const max = sc.scrollHeight - sc.clientHeight;
    if (max <= 1 || !trackH) { thumb.style.display = 'none'; return; }
    const hh = Math.max(18, trackH * sc.clientHeight / sc.scrollHeight);
    thumb.style.display = 'block';
    thumb.style.height = hh + 'px';
    thumb.style.top = ((trackH - hh) * sc.scrollTop / max) + 'px';
  }
  new ResizeObserver(() => updScroll()).observe(vp);

  // ───────── поиск ─────────
  let searchT = 0;
  function setQuery(text, { input = true } = {}) {
    S.qText = String(text || '');
    S.q = parseQuery(S.qText);
    if (input && search.value !== S.qText) search.value = S.qText;
    searchX.hidden = !S.qText;
    renderRibbon();
    renderList();
    if (!S.itemId) renderRight();
    else {
      // выбранный элемент остаётся открытым — только подсветка в названии
      const t = vp.querySelector('.vh-title');
      const it = store.item(S.itemId);
      if (t && it) t.innerHTML = mark(esc(displayTitle(it)), S.q.words);
    }
  }
  search.addEventListener('input', () => {
    clearTimeout(searchT);
    searchT = setTimeout(() => setQuery(search.value, { input: false }), 140);
  });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && search.value) { e.preventDefault(); e.stopPropagation(); setQuery(''); }
    else if (e.key === 'Enter') { e.preventDefault(); clearTimeout(searchT); setQuery(search.value, { input: false }); jumpToMatch(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); jumpToMatch(); search.blur(); }
  });
  searchX.addEventListener('click', () => { setQuery(''); search.focus(); });

  /** К первому найденному: в этой группе или в ближайшей группе с совпадениями. */
  function jumpToMatch() {
    if (S.q.empty) return;
    const g = curGroup();
    const here = g ? shownOf(g.id) : [];
    if (here.length) { selectItem(here[0].id); return; }
    const gs = store.groups();
    const start = Math.max(0, gs.findIndex((x) => x.id === S.groupId));
    for (let k = 1; k <= gs.length; k++) {
      const x = gs[(start + k) % gs.length];
      const found = shownOf(x.id);
      if (found.length) { goTo(x.id, found[0].id); return; }
    }
    ctx.toast(`В архиве ничего не нашлось по запросу «${S.qText}»`);
  }

  /** Плавно к группе (лента едет, панели следуют за ней) и выбрать в ней элемент. */
  function goTo(groupId, itemId = null, { instant = false } = {}) {
    if (groupId === S.groupId) { selectItem(itemId); return; }
    const i = store.groups().findIndex((g) => g.id === groupId);
    if (i < 0) return;
    if (instant || !ctx.isActive()) { selectGroup(groupId, { item: itemId }); return; }
    S.want = { groupId, itemId, until: Date.now() + 2500 };
    ribbon.select(i);
  }

  // ───────── группы ─────────
  const nameCheck = (except) => (v) => {
    if (!v) return 'Введите название группы';
    if (v.length > 40) return 'Название длиннее 40 знаков';
    if (store.groups().some((g) => g.id !== except && g.name.toLowerCase() === v.toLowerCase())) return 'Такая группа уже есть';
    return '';
  };

  async function newGroup({ select = true } = {}) {
    const name = await promptDialog({
      title: 'Новая группа', subtitle: 'Группа — папка на ленте: «Статьи», «Программирование», «Промпты для картинок»…',
      label: 'Название', placeholder: 'Например, Референсы', ok: 'Создать', validate: nameCheck(null),
    });
    if (!name) return null;
    const g = svc.addGroup(name);
    if (select) goTo(g.id);
    return g;
  }

  async function renameGroup(g) {
    const name = await promptDialog({ title: 'Переименовать группу', label: 'Название', value: g.name, validate: nameCheck(g.id) });
    if (name && name !== g.name) svc.renameGroup(g.id, name);
  }

  function groupMenu(anchor, g = curGroup()) {
    if (!g) return;
    const gs = store.groups();
    const i = gs.indexOf(g);
    const n = store.inGroup(g.id).length;
    openMenu(anchor, [
      { heading: g.name },
      { icon: 'spark', label: g.summary ? 'Обновить выжимку' : 'Написать выжимку', sub: ctx.ai.ready ? 'Локальная модель прочитает все элементы группы' : 'Нужна локальная модель', disabled: !ctx.ai.ready || !n, onSelect: () => svc.summarizeGroup(g.id, { announce: true }) },
      { icon: 'pencil', label: g.summary ? 'Изменить выжимку' : 'Вписать выжимку вручную', onSelect: () => { if (g.id !== S.groupId) selectGroup(g.id); S.sumEdit = true; renderSummary(); } },
      ...(g.summary ? [{ icon: 'x', label: 'Убрать выжимку', sub: 'Останется сводка по составу группы', onSelect: () => svc.setGroupSummary(g.id, '') }] : []),
      '-',
      { icon: 'plus', label: 'Добавить в группу…', onSelect: () => addDialog({ groupId: g.id }) },
      { icon: 'text', label: 'Переименовать', onSelect: () => renameGroup(g) },
      { icon: 'left', label: 'Сдвинуть влево', disabled: i <= 0, onSelect: () => svc.moveGroup(g.id, -1) },
      { icon: 'right', label: 'Сдвинуть вправо', disabled: i >= gs.length - 1, onSelect: () => svc.moveGroup(g.id, 1) },
      '-',
      { icon: 'trash', label: 'Удалить группу', sub: n ? `Вместе с элементами: ${n}` : 'Группа пуста', onSelect: () => svc.removeGroup(g.id) },
    ], { placement: 'bottom', align: 'end' });
  }

  function mainMenu(anchor) {
    const g = curGroup();
    const auto = store.setting('autoSummary', true);
    openMenu(anchor, [
      { icon: 'plus', label: 'Новая группа', onSelect: () => newGroup() },
      ...(g ? [
        { icon: 'text', label: `Переименовать «${g.name}»`, onSelect: () => renameGroup(g) },
        { icon: 'trash', label: `Удалить «${g.name}»`, onSelect: () => svc.removeGroup(g.id) },
      ] : []),
      '-',
      { icon: 'spark', label: 'Автовыжимки групп', sub: 'Модель сама обновляет выжимку открытой группы', checked: auto, onSelect: () => { store.setSetting('autoSummary', !auto); if (!auto) scheduleAutoSummary(500); } },
      '-',
      { icon: 'upload', label: 'Импорт из файла…', sub: 'Архив .omniarchive.json первой версии приложения', onSelect: () => importPicker.click() },
      ...(store.native ? [{ icon: 'folder', label: 'Показать папку архива', onSelect: () => store.reveal().catch((e) => ctx.toast(String(e))) }] : []),
    ], { placement: 'bottom', align: 'end' });
  }

  const importPicker = html('<input type="file" accept=".json,application/json" hidden>');
  root.appendChild(importPicker);
  importPicker.addEventListener('change', () => {
    const f = importPicker.files[0];
    importPicker.value = '';
    if (f) svc.importLegacy(f);
  });

  // ───────── элементы ─────────
  function addDialog({ groupId = S.groupId, kind, files, text } = {}) {
    return itemDialog({
      groups: () => store.groups(), groupId, kind, files, text, aiReady: ctx.ai.ready,
      newGroup: () => newGroup({ select: false }),
    }).then((r) => {
      if (!r) return;
      svc.addDrafts(r.drafts, { groupId: r.groupId, ai: r.ai, via: 'manual', select: true });
    });
  }

  function editItem(it) {
    itemDialog({
      groups: () => store.groups(), groupId: it.group, item: it, aiReady: ctx.ai.ready,
      newGroup: () => newGroup({ select: false }),
    }).then((r) => {
      if (!r) return;
      svc.updateItem(it, r.patch);
      if (r.groupId !== it.group) { svc.moveItems([it.id], r.groupId); goTo(r.groupId, it.id); }
    });
  }

  function moveMenu(anchor, it) {
    const others = store.groups().filter((g) => g.id !== it.group);
    if (!others.length) { ctx.toast('Других групп нет — создайте новую на ленте сверху'); return; }
    openMenu(anchor, [{ heading: 'Переместить в группу' }, ...others.map((g) => ({
      icon: 'archive', label: g.name, sub: itemsWord(store.inGroup(g.id).length),
      onSelect: () => { svc.moveItems([it.id], g.id); ctx.toast(`«${displayTitle(it)}» перемещён в «${g.name}»`, { action: 'Показать', onAction: () => goTo(g.id, it.id) }); },
    }))], { placement: 'bottom', align: 'end' });
  }

  function itemMenu(anchor, it) {
    const web = it.kind === 'article' || it.kind === 'link';
    openMenu(anchor, [
      { icon: 'archive', label: 'Переместить в группу…', onSelect: () => setTimeout(() => moveMenu(anchor, it), 0) },
      ...(web ? [{ icon: 'download', label: it.kind === 'article' ? 'Обновить офлайн-копию' : 'Сохранить офлайн-копию', sub: 'Скачать страницу заново', disabled: !!it._busy, onSelect: () => svc.refetch(it.id) }] : []),
      { icon: 'spark', label: 'Выжимка и теги от модели', sub: ctx.ai.ready ? 'Написать заново' : 'Нужна локальная модель', disabled: !ctx.ai.ready || !!it._busy, onSelect: () => svc.redescribe(it.id) },
      ...(it.url ? [{ icon: 'link', label: 'Копировать ссылку', onSelect: () => copy(it.url, 'Ссылка скопирована') }] : []),
      ...(it.kind === 'prompt' ? [{ icon: 'send', label: 'Вставить в ИИ-панель', onSelect: () => toComposer(it) }] : []),
      '-',
      { icon: 'trash', label: 'Удалить', sub: 'Можно вернуть до перезапуска', onSelect: () => svc.removeItems([it.id]) },
    ], { placement: 'bottom', align: 'end' });
  }

  async function copy(text, done = 'Скопировано') {
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      const ta = html('<textarea style="position:fixed;opacity:0"></textarea>');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    ctx.toast(done, { timeout: 2000 });
  }

  function copyItem(it) {
    const text = it.kind === 'quote' ? `«${it.text}»${it.author ? ` — ${it.author}` : ''}${it.origin ? `, ${it.origin}` : ''}` : it.text || it.url || '';
    copy(text, it.kind === 'code' ? 'Код скопирован' : it.kind === 'prompt' ? 'Промпт скопирован' : 'Скопировано');
  }

  function toComposer(it) {
    ctx.composer.insertText(it.text || '');
    ctx.composer.focus();
  }

  function zoom(it) {
    const body = html(`<div class="ar-zoom"><img alt="${esc(displayTitle(it))}" data-media="${esc(it.media)}"></div>`);
    const img = body.querySelector('img');
    const u = store.mediaUrl(it.media);
    if (u) img.src = u;
    openDialog({ title: displayTitle(it), body, width: 1200, className: 'archive-dlg archive-zoom' });
  }

  function addTagInline(btn, it) {
    const input = html('<input class="ar-tag-input" type="text" maxlength="60" placeholder="тег, ещё тег" spellcheck="false">');
    btn.replaceWith(input);
    input.focus();
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      const tags = save ? parseTags(input.value) : [];
      if (tags.length) svc.updateItem(it, { tags: mergeTags(it.tags, tags, 12) });
      else renderRight();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
  }

  async function editItemSummary(it) {
    const text = await promptDialog({ title: 'Выжимка элемента', subtitle: displayTitle(it), value: it.summary || '', multiline: true, placeholder: 'Коротко: о чём материал и чем полезен', ok: 'Сохранить' });
    if (text == null) return;
    svc.updateItem(it, { summary: text, summaryBy: text ? 'user' : '' });
  }

  // ───────── события ─────────
  root.addEventListener('click', (e) => {
    const link = e.target.closest('a[data-link]');
    if (link) { e.preventDefault(); store.openUrl(link.getAttribute('href')).catch(() => {}); return; }
    const code = e.target.closest('[data-code="copy"]');
    if (code) { const pre = code.closest('.md-code'); if (pre) copy(pre.querySelector('pre').textContent, 'Код скопирован'); return; }
    const card = e.target.closest('.ar-card[data-id]');
    if (card) { selectItem(card.dataset.id); return; }
    const a = e.target.closest('[data-a]');
    const row = !a && e.target.closest('.row[data-id]');
    if (row) { selectItem(row.dataset.id || null); return; }
    if (!a) return;
    const g = curGroup();
    const it = S.itemId ? store.item(S.itemId) : null;
    switch (a.dataset.a) {
      case 'group-menu': groupMenu(a, g); break;
      case 'group-new': newGroup(); break;
      case 'sort': openMenu(a, SORTS.map(([id, label]) => ({ label, checked: S.sort === id, onSelect: () => { S.sort = id; store.setSetting('sort', id); renderList(); if (!S.itemId) renderRight(); } })), { placement: 'bottom', align: 'end' }); break;
      case 'goto-group': goTo(a.dataset.id, (shownOf(a.dataset.id)[0] || {}).id || null); break;
      case 'sum-gen': if (g) svc.summarizeGroup(g.id, { announce: true }); break;
      case 'sum-stop': if (g) svc.stopSummary(g.id); break;
      case 'sum-edit': S.sumEdit = true; renderSummary(); break;
      case 'sum-cancel': S.sumEdit = false; renderSummary(); break;
      case 'sum-save': saveSummary(); break;
      case 'sum-more': S.sumOpen = !S.sumOpen; renderSummary(); break;
      case 'add': addDialog({ groupId: g && g.id, kind: a.dataset.kind }); break;
      case 'tag': setQuery(`#${a.dataset.tag}`); break;
      case 'tag-remove': if (it) svc.updateItem(it, { tags: it.tags.filter((t) => t !== a.dataset.tag) }); break;
      case 'tag-add': if (it) addTagInline(a, it); break;
      case 'open-url': if (it && it.url) store.openUrl(it.url).catch((err) => ctx.toast(`Не удалось открыть ссылку: ${err}`)); break;
      case 'copy': if (it) copyItem(it); break;
      case 'to-composer': if (it) toComposer(it); break;
      case 'edit': if (it) editItem(it); break;
      case 'item-menu': if (it) itemMenu(a, it); break;
      case 'describe': if (it) svc.redescribe(it.id); break;
      case 'summary-edit': if (it) editItemSummary(it); break;
      case 'refetch': if (it) svc.refetch(it.id); break;
      case 'zoom': if (it) zoom(it); break;
      default: break;
    }
  });

  root.addEventListener('contextmenu', (e) => {
    const row = e.target.closest('.row[data-id]');
    if (!row || !row.dataset.id) return;
    const it = store.item(row.dataset.id);
    if (!it) return;
    e.preventDefault();
    if (S.itemId !== it.id) selectItem(it.id);
    itemMenu(row, it);
  });

  function saveSummary() {
    const g = curGroup();
    const ta = sumBox.querySelector('textarea');
    if (!g || !ta) return;
    S.sumEdit = false;
    svc.setGroupSummary(g.id, ta.value.trim());
  }
  sumBox.addEventListener('keydown', (e) => {
    if (!e.target.matches('textarea')) return;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveSummary(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); S.sumEdit = false; renderSummary(); }
  });

  ctx.actions.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'add') addDialog();
    else if (a.dataset.a === 'menu') mainMenu(a);
  });

  // щелчок по появляющемуся тексту показывает его целиком
  root.addEventListener('mousedown', (e) => {
    for (const t of typers) if (t && !t.done && t.el.contains(e.target)) t.stop(true);
  });

  // Стрелки и WASD — только когда открыт Архив и фокус не в поле ввода (ИИ-панель).
  document.addEventListener('keydown', (e) => {
    if (!ctx.isActive() || hasOverlay()) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyF') { e.preventDefault(); search.focus(); search.select(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || !ctx.canHandleKey(e)) return;
    const k = e.key.toLowerCase();
    if (k === 'arrowleft' || k === 'a' || k === 'ф') ribbon.step(-1);
    else if (k === 'arrowright' || k === 'd' || k === 'в') ribbon.step(1);
    else if (k === 'arrowup' || k === 'w' || k === 'ц') moveItem(-1);
    else if (k === 'arrowdown' || k === 's' || k === 'ы') moveItem(1);
    else if (k === '/') { search.focus(); search.select(); }
    else if (k === 'delete' && S.itemId) svc.removeItems([S.itemId]);
    else return;
    e.preventDefault();
  });

  // Ctrl+V в разделе: картинка, ссылка, код или текст из буфера обмена — в открытую группу
  document.addEventListener('paste', (e) => {
    if (!ctx.isActive() || hasOverlay() || isEditable(e.target) || !S.groupId) return;
    const cd = e.clipboardData;
    if (!cd) return;
    const files = [...cd.files];
    const text = cd.getData('text/plain');
    if (!files.length && !(text && text.trim())) return;
    e.preventDefault();
    if (files.length) svc.addFiles(files, S.groupId, { via: 'paste' });
    else svc.addText(text, S.groupId, { via: 'paste' });
  });

  // ссылка, перетащенная из браузера (без файлов — их принимает каркас через acceptDrops)
  const isUriDrag = (e) => {
    const types = [...((e.dataTransfer && e.dataTransfer.types) || [])];
    return types.includes('text/uri-list') && !types.includes('Files');
  };
  root.addEventListener('dragover', (e) => {
    if (!isUriDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    root.classList.add('url-drop');
  });
  root.addEventListener('dragleave', (e) => { if (!e.relatedTarget || !root.contains(e.relatedTarget)) root.classList.remove('url-drop'); });
  root.addEventListener('drop', (e) => {
    root.classList.remove('url-drop');
    if (!isUriDrag(e)) return;
    e.preventDefault();
    const urls = findUrls(e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain'));
    if (urls.length && S.groupId) svc.addDrafts(urls.map((url) => ({ kind: 'link', url })), { groupId: S.groupId, via: 'drop', select: true });
  });

  // ───────── изменения данных ─────────
  store.on(({ why, ids }) => {
    if (why === 'load' || why === 'groups') {
      renderRibbon(why === 'load');
      renderLeft(false);
      if (!S.itemId || !store.item(S.itemId)) renderRight();
      return;
    }
    renderRibbon();
    const g = curGroup();
    const here = !g ? false : ids.some((id) => { const it = store.item(id); return !it || it.group === g.id; });
    if (here) {
      renderList();
      if (!S.sumEdit && why !== 'touch') renderSummary(false);
      // состав группы меняется пачками (несколько ссылок подряд) — выжимку пишем, когда всё уляжется
      if (why !== 'touch') scheduleAutoSummary(g.summary ? 15000 : 5000);
    }
    if (S.itemId && ids.includes(S.itemId)) {
      if (!store.item(S.itemId)) { S.itemId = null; renderRight(); }
      else scheduleRight(30);
    } else if (!S.itemId && here) scheduleRight(60);
  });

  svc.on('summary', (gid) => {
    if (gid !== S.groupId || S.sumEdit) return;
    const job = svc.summaryJob(gid);
    const text = sumBox.querySelector('.lp-sum-card.busy .lp-sum-text');
    // во время печати обновляем только текст — без перерисовки панели
    if (job && job.text && text) text.textContent = job.text;
    else renderSummary(false);
  });

  ctx.ai.onChange(() => {
    renderSummary(false);
    if (S.itemId) scheduleRight(30);
    scheduleAutoSummary(1500);
  });

  // ───────── автовыжимка открытой группы ─────────
  function scheduleAutoSummary(delay = 2500) {
    clearTimeout(autoT);
    autoT = setTimeout(() => { if (ctx.isActive() && S.groupId) svc.maybeAutoSummary(S.groupId); }, delay);
  }

  // ───────── запуск ─────────
  const firstGroup = store.groups()[0];
  S.groupId = store.setting('lastGroup', firstGroup && firstGroup.id);
  if (!store.group(S.groupId)) S.groupId = firstGroup ? firstGroup.id : null;
  renderRibbon(true);
  renderLeft(false);
  renderRight();

  return {
    show() { scheduleAutoSummary(); requestAnimationFrame(updScroll); },
    hide() { stopTypers(true); ribbon.stop(); clearTimeout(autoT); },
    /** Показать группу, элемент или результаты поиска: { groupId, itemId, query, flash, jump —
     *  перейти к первому найденному }. */
    reveal({ groupId, itemId = null, query, flash = false, jump = false } = {}) {
      if (query != null) setQuery(query);
      if (jump && !S.q.empty && !groupId && !itemId) { jumpToMatch(); return; }
      let gid = groupId;
      if (!gid && itemId) { const it = store.item(itemId); gid = it && it.group; }
      if (gid && store.group(gid)) {
        if (flash && itemId) { S.flash = itemId; setTimeout(() => { S.flash = null; const r = list.querySelector('.row.flash'); if (r) r.classList.remove('flash'); }, 1600); }
        if (gid === S.groupId) { if (flash) renderList(); selectItem(itemId); }
        else goTo(gid, itemId, { instant: !ctx.isActive() });
      }
    },
    /** Открытая группа и элемент. */
    currentGroup: () => curGroup(),
    currentItem: () => (S.itemId ? store.item(S.itemId) : null),
    addDialog,
    newGroup,
  };
}
