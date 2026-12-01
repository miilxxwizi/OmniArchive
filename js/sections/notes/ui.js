/* OmniArchive · Заметки — окно раздела.
 *
 * Слева — поиск, «Мои заметки», «Термины» и командные пространства. В центре — заметки
 * карточками (название и краткое описание), страница открытой заметки или словарь терминов.
 * В пространстве справа — чат команды. Клавиши: Ctrl+F — поиск, Esc — к списку заметок,
 * стрелки и Enter — по карточкам, Delete — удалить заметку.
 */
import { esc, html, prefs, plural } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openMenu, confirmDialog, openDialog } from '../../shell/ui.js';
import { highlight, queryTerms, norm, shortDate } from '../explorer/look.js';
import {
  newNote, clone, cloneBlock, displayTitle, excerpt, noteStats, firstImage, noteText, toMarkdown, isEmptyNote,
} from './model.js';
import { createEditor } from './editor.js';
import { createTermsView } from './terms-ui.js';
import { createChat, createSpaceDialog, joinDialog, inviteDialog, avatar, STATUS } from './team-ui.js';
import { noteFromFiles } from './compose.js';

const SORTS = [
  { key: 'updated', label: 'Недавно изменённые' },
  { key: 'created', label: 'Недавно созданные' },
  { key: 'title', label: 'По названию' },
];
const collator = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });
const notesWord = (n) => `${n} ${plural(n, 'заметка', 'заметки', 'заметок')}`;

export function createView(root, ctx, svc) {
  const { store, terms, layer, ai, team } = svc;
  const validPlace = (p) => (p === 'mine' || p === 'terms' || (typeof p === 'string' && p.startsWith('space:') && team.space(p.slice(6))) ? p : 'mine');
  const S = {
    place: validPlace(prefs.get('notes.place', 'mine')),
    query: '',
    sort: SORTS.some((s) => s.key === prefs.get('notes.sort', 'updated')) ? prefs.get('notes.sort', 'updated') : 'updated',
    chat: prefs.get('notes.chat', true) !== false,
    noteId: null,
    noteSpace: null,
    visible: false,
  };
  let editor = null, sync = null;

  root.innerHTML = `
    <div class="notes" data-mode="list">
      <aside class="nt-side" aria-label="Разделы заметок">
        <label class="nt-search">${icon('search')}
          <input type="search" placeholder="Поиск заметок" aria-label="Поиск" spellcheck="false" autocomplete="off">
          <button type="button" class="nt-search-x" aria-label="Очистить поиск" hidden>${icon('x')}</button>
        </label>
        <nav class="nt-nav"></nav>
      </aside>
      <section class="nt-main">
        <div class="nt-pane nt-list-pane"></div>
        <div class="nt-pane nt-note-pane" hidden>
          <header class="nt-note-bar"></header>
          <div class="nt-note-scroll"><div class="nt-editor-host"></div></div>
        </div>
        <div class="nt-pane nt-terms-pane" hidden></div>
      </section>
    </div>`;
  ctx.actions.innerHTML = `<button type="button" class="btn btn-ghost btn-sm" data-a="new-note">${icon('plus')}Новая заметка</button>`;

  const $ = (s) => root.querySelector(s);
  const wrap = $('.notes'), nav = $('.nt-nav'), listPane = $('.nt-list-pane'), notePane = $('.nt-note-pane');
  const bar = $('.nt-note-bar'), editorHost = $('.nt-editor-host'), termsPane = $('.nt-terms-pane');
  const search = $('.nt-search input'), searchX = $('.nt-search-x');
  const termsView = createTermsView(termsPane, { terms, store, ai, toast: ctx.toast, openNote: (id) => openNote(id), spaceName: (id) => (team.space(id) || {}).name || 'Командное пространство' });
  const chat = createChat(team, { onSend: (space, text) => team.sendChat(space, text) });
  wrap.appendChild(chat.el);

  const spaceId = () => (S.place.startsWith('space:') ? S.place.slice(6) : null);
  const placeNotes = () => {
    const sp = spaceId();
    return store.all().filter((n) => (sp ? n.space === sp : !n.space));
  };

  // ───────── боковое меню ─────────
  function renderSide() {
    const mine = store.all().filter((n) => !n.space).length;
    const item = (place, ic, label, count, extra = '') =>
      `<button type="button" class="nt-place${S.place === place ? ' on' : ''}" data-place="${esc(place)}">${ic}<span class="nt-place-name">${esc(label)}</span>${extra}<span class="nt-count">${count}</span></button>`;
    const spaces = team.spaces.map((s) => {
      const st = STATUS[team.status(s.id)] || STATUS.offline;
      const unread = team.unread(s.id);
      const dot = `<i class="nt-dot ${st.dot}" data-tip="${esc(st.label)}"></i>`;
      return item(`space:${s.id}`, icon('users'), s.name, team.notesOf(s.id).length, (unread ? `<span class="nt-unread" data-tip="Новые сообщения в чате">${unread > 99 ? '99+' : unread}</span>` : '') + dot);
    }).join('');
    nav.innerHTML =
      item('mine', icon('notes'), 'Мои заметки', mine) +
      item('terms', icon('book'), 'Термины', terms.all().length) +
      `<div class="nt-heading"><span>Командная работа</span></div>` +
      (spaces || '<p class="nt-side-hint">Создайте пространство и пригласите друга — заметки в нём можно править вместе в реальном времени.</p>') +
      `<button type="button" class="nt-place quiet" data-a="space-new">${icon('plus')}<span class="nt-place-name">Новое пространство</span></button>` +
      `<button type="button" class="nt-place quiet" data-a="space-join">${icon('key')}<span class="nt-place-name">Войти по приглашению</span></button>`;
  }

  nav.addEventListener('click', async (e) => {
    const p = e.target.closest('[data-place]');
    if (p) { go(p.dataset.place); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'space-new') {
      const r = await createSpaceDialog(team);
      if (!r) return;
      team.setName(r.me);
      const s = team.create(r.name);
      go(`space:${s.id}`);
      inviteDialog(team, s.id, ctx.toast);
    }
    if (a.dataset.a === 'space-join') askJoin();
  });

  async function askJoin(code = '') {
    const r = await joinDialog(team, { code });
    if (!r) return;
    team.setName(r.me);
    try {
      const s = await team.join(r.code, { address: r.address });
      go(`space:${s.id}`);
    } catch (e) {
      ctx.toast(`Не удалось войти: ${(e && e.message) || e}`);
    }
  }

  // ───────── поиск ─────────
  search.addEventListener('input', () => {
    S.query = search.value.trim();
    searchX.hidden = !search.value;
    if (S.place === 'terms') termsView.setQuery(S.query);
    else { if (S.noteId) closeNote(); renderList(); }
  });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && search.value) { e.preventDefault(); e.stopPropagation(); setQuery(''); }
    if (e.key === 'Enter' && S.place !== 'terms') { const c = listPane.querySelector('.nt-card[data-id]'); if (c) c.focus(); }
  });
  searchX.addEventListener('click', () => { setQuery(''); search.focus(); });
  function setQuery(q) {
    search.value = q;
    S.query = q;
    searchX.hidden = !q;
    if (S.place === 'terms') termsView.setQuery(q); else renderList();
  }

  // ───────── переходы ─────────
  function setMode(mode) {
    wrap.dataset.mode = mode;
    listPane.hidden = mode !== 'list';
    notePane.hidden = mode !== 'note';
    termsPane.hidden = mode !== 'terms';
    const sp = spaceId();
    const showChat = !!sp && S.chat && mode !== 'terms';
    wrap.classList.toggle('with-chat', showChat);
    chat.el.hidden = !showChat;
    if (showChat) { chat.render(sp); team.markRead(sp); }
  }

  function go(place, { keepQuery = false } = {}) {
    if (S.noteId) closeNote();
    S.place = validPlace(place);
    prefs.set('notes.place', S.place);
    if (!keepQuery) { search.value = ''; S.query = ''; searchX.hidden = true; }
    search.placeholder = S.place === 'terms' ? 'Поиск терминов' : 'Поиск заметок';
    renderSide();
    if (S.place === 'terms') { setMode('terms'); termsView.setQuery(S.query); }
    else { setMode('list'); renderList(); }
  }

  // ───────── карточки ─────────
  function sorted(list) {
    const by = {
      updated: (a, b) => b.updated - a.updated,
      created: (a, b) => b.created - a.created,
      title: (a, b) => collator.compare(displayTitle(a), displayTitle(b)),
    }[S.sort];
    return [...list].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || by(a, b));
  }

  function matches(n, words) {
    if (!words.length) return true;
    const t = norm(noteText(n));
    return words.every((w) => t.includes(w));
  }

  function card(n, words) {
    const title = displayTitle(n);
    const desc = n.summary && !words.length ? n.summary : excerpt(n);
    const st = noteStats(n);
    const img = firstImage(n);
    const meta = [];
    if (st.todo) meta.push(`<span class="nt-meta-todo${st.done === st.todo ? ' done' : ''}">${icon('todo')}${st.done}/${st.todo}</span>`);
    if (st.images) meta.push(`<span>${icon('image')}${st.images}</span>`);
    if (st.tables) meta.push(`<span>${icon('sheet')}${st.tables}</span>`);
    if (st.charts) meta.push(`<span>${icon('stats')}${st.charts}</span>`);
    const aiTitle = !n.title && n.autoTitle && n.autoBy === 'ai';
    const url = img ? store.mediaUrl(img) : '';
    return `<article class="nt-card${n.pinned ? ' pinned' : ''}${img ? ' has-cover' : ''}" data-id="${esc(n.id)}" tabindex="0" role="button" aria-label="${esc(title)}">` +
      (img ? `<div class="nt-cover"><img alt="" data-media="${esc(img)}"${url ? ` src="${esc(url)}"` : ''} draggable="false"></div>` : '') +
      `<div class="nt-card-body"><h3 class="nt-card-title">${highlight(title, words)}${aiTitle ? `<span class="nt-ai" data-tip="Название придумано локальной моделью">${icon('spark')}</span>` : ''}</h3>` +
      `<p class="nt-card-desc">${desc ? highlight(desc, words) : '<span class="nt-card-empty">Пустая заметка</span>'}</p>` +
      `<div class="nt-card-meta"><span class="nt-card-date">${esc(shortDate(n.updated))}</span>${meta.join('')}${n.pinned ? `<span class="nt-pin" data-tip="Закреплена">${icon('pin')}</span>` : ''}</div></div>` +
      `<button type="button" class="icon-btn nt-card-more" data-a="card-menu" aria-label="Действия с заметкой" data-tip="Действия">${icon('more')}</button></article>`;
  }

  function spaceHeader(sp) {
    const s = team.space(sp);
    const status = team.status(sp);
    const st = STATUS[status] || STATUS.offline;
    const users = team.users(sp);
    const host = s.role === 'host';
    const err = team.error(sp);
    return `<header class="nt-head">
      <div class="nt-head-titles"><h2 class="nt-h">${esc(s.name)}</h2>
        <span class="nt-sub"><i class="nt-dot ${st.dot}"></i>${esc(st.label)}${!host && s.owner ? ` · владелец — ${esc(s.owner)}` : ''} · ${notesWord(team.notesOf(sp).length)}</span></div>
      <div class="nt-head-actions">
        <span class="nt-people">${users.map((u) => avatar(u)).join('')}</span>
        ${host ? `<button type="button" class="btn btn-ghost btn-sm" data-a="invite">${icon('share')}Пригласить</button>` : ''}
        <button type="button" class="icon-btn" data-a="toggle-chat" aria-label="Чат" data-tip="${S.chat ? 'Скрыть чат' : 'Показать чат'}">${icon('chat')}</button>
        <button type="button" class="icon-btn" data-a="space-menu" aria-label="Пространство" data-tip="Пространство" aria-haspopup="menu">${icon('more')}</button>
      </div></header>` +
      (!host && !team.canEdit(sp)
        ? `<div class="nt-banner">${icon('wifi')}<span>${status === 'connecting' ? 'Подключаемся к владельцу пространства…' : `Нет связи с владельцем${err ? ` — ${esc(err)}` : ''}. Заметки доступны только для чтения.`}</span>` +
          (status !== 'connecting' ? '<button type="button" class="btn btn-ghost btn-sm" data-a="reconnect">Подключиться</button>' : '<span class="spinner"></span>') + '</div>'
        : (host && err ? `<div class="nt-banner">${icon('info')}<span>${esc(err)}</span></div>` : ''));
  }

  let listTimer = 0;
  function renderListSoon() { clearTimeout(listTimer); listTimer = setTimeout(() => { if (wrap.dataset.mode === 'list') renderList(); renderSide(); }, 60); }

  function renderList() {
    if (S.place === 'terms') return;
    const sp = spaceId();
    const words = queryTerms(S.query);
    const all = placeNotes();
    const list = sorted(all.filter((n) => matches(n, words)));
    const canCreate = !sp || team.canEdit(sp);
    const sortLabel = SORTS.find((s) => s.key === S.sort).label;
    const head = sp ? spaceHeader(sp)
      : `<header class="nt-head"><div class="nt-head-titles"><h2 class="nt-h">Мои заметки</h2><span class="nt-sub">${all.length ? notesWord(all.length) : 'Здесь будут ваши заметки'}${ai.ready ? ' · названия придумывает локальная модель' : ''}</span></div>` +
        `<div class="nt-head-actions"></div></header>`;
    const tools = `<div class="nt-tools"><button type="button" class="nt-sort" data-a="sort" aria-haspopup="menu">${icon('sortDesc')}<span>${esc(sortLabel)}</span>${icon('chevron', 'i nt-chev')}</button>` +
      (S.query ? `<span class="nt-found">${list.length ? `Найдено: ${list.length}` : 'Ничего не найдено'}</span>` : '') + '</div>';
    let body;
    if (!all.length && !S.query) {
      body = `<div class="nt-empty">${icon(sp ? 'users' : 'notes')}<h3>${sp ? 'В пространстве пока нет заметок' : 'Заметок пока нет'}</h3>` +
        `<p>${sp ? 'Создайте первую — участники увидят её сразу и смогут править вместе с вами.' : 'Создайте страницу, надиктуйте мысли в ИИ-панель («Создай заметку про…») или перетащите сюда фото и документы.'}</p>` +
        (canCreate ? `<button type="button" class="btn btn-primary" data-a="new-note">${icon('plus')}Новая заметка</button>` : '') + '</div>';
    } else if (!list.length) {
      body = `<div class="nt-empty">${icon('search')}<h3>Ничего не найдено</h3><p>Поиск идёт по названиям и тексту заметок.</p></div>`;
    } else {
      body = '<div class="nt-grid">' + (canCreate && !S.query ? `<button type="button" class="nt-card nt-card-new" data-a="new-note">${icon('plus')}<span>Новая заметка</span></button>` : '') +
        list.map((n) => card(n, words)).join('') + '</div>';
    }
    const focusId = document.activeElement && document.activeElement.closest && document.activeElement.closest('.nt-card[data-id]') ? document.activeElement.closest('.nt-card').dataset.id : null;
    listPane.innerHTML = head + tools + `<div class="nt-scroll">${body}</div>`;
    if (focusId) { const c = listPane.querySelector(`.nt-card[data-id="${CSS.escape(focusId)}"]`); if (c) c.focus({ preventScroll: true }); }
    ctx.actions.querySelector('[data-a="new-note"]').disabled = !canCreate;
  }

  listPane.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (a) {
      const k = a.dataset.a;
      if (k === 'new-note') newNoteHere();
      else if (k === 'card-menu') cardMenu(a, a.closest('.nt-card').dataset.id);
      else if (k === 'sort') sortMenu(a);
      else if (k === 'invite') inviteDialog(team, spaceId(), ctx.toast);
      else if (k === 'toggle-chat') { S.chat = !S.chat; prefs.set('notes.chat', S.chat); setMode('list'); renderList(); if (S.chat) chat.focus(); }
      else if (k === 'space-menu') spaceMenu(a, spaceId());
      else if (k === 'reconnect') team.reconnect(spaceId());
      return;
    }
    const c = e.target.closest('.nt-card[data-id]');
    if (c) openNote(c.dataset.id);
  });
  listPane.addEventListener('contextmenu', (e) => {
    const c = e.target.closest('.nt-card[data-id]');
    if (!c) return;
    e.preventDefault();
    cardMenu(pointAnchor(e), c.dataset.id);
  });
  listPane.addEventListener('keydown', (e) => {
    const c = e.target.closest && e.target.closest('.nt-card[data-id]');
    if (!c || e.target !== c) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openNote(c.dataset.id); return; }
    if (e.key === 'Delete') { e.preventDefault(); removeNote(c.dataset.id); return; }
    if (/^Arrow/.test(e.key)) {
      e.preventDefault();
      const cards = [...listPane.querySelectorAll('.nt-card')];
      const i = cards.indexOf(c);
      const cols = Math.max(1, Math.round(listPane.querySelector('.nt-grid').clientWidth / (c.offsetWidth + 12)));
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }[e.key];
      const n = cards[Math.max(0, Math.min(cards.length - 1, i + step))];
      if (n) n.focus();
    }
  });

  function pointAnchor(ev) {
    const a = html('<span class="nb-point" aria-hidden="true"></span>');
    a.style.left = ev.clientX + 'px';
    a.style.top = ev.clientY + 'px';
    document.body.appendChild(a);
    setTimeout(() => a.remove(), 30000);
    return a;
  }

  function sortMenu(anchor) {
    openMenu(anchor, SORTS.map((s) => ({ label: s.label, checked: s.key === S.sort, onSelect: () => { S.sort = s.key; prefs.set('notes.sort', s.key); renderList(); } })), { placement: 'bottom' });
  }

  function cardMenu(anchor, id) {
    const n = store.get(id);
    if (!n) return;
    const personal = !n.space;
    const editable = personal || team.canEdit(n.space);
    openMenu(anchor, [
      { icon: 'external', label: 'Открыть', onSelect: () => openNote(id) },
      ...(personal ? [{ icon: 'pin', label: n.pinned ? 'Открепить' : 'Закрепить', onSelect: () => { n.pinned = !n.pinned; store.put(n); } }] : []),
      { icon: 'copy', label: 'Дублировать', disabled: !editable, onSelect: () => duplicateNote(n) },
      { icon: 'doc', label: 'Копировать как Markdown', onSelect: () => copyMarkdown(n) },
      '-',
      { icon: 'trash', label: 'Удалить', disabled: !editable, onSelect: () => removeNote(id) },
    ], { placement: 'bottom', align: 'end' });
  }

  function spaceMenu(anchor, sp) {
    const s = team.space(sp);
    if (!s) return;
    const items = s.role === 'host'
      ? [
        { icon: 'share', label: 'Пригласить', onSelect: () => inviteDialog(team, sp, ctx.toast) },
        { icon: 'pencil', label: 'Переименовать', onSelect: () => renameSpace(sp) },
        { icon: 'refresh', label: 'Новый код приглашения', sub: 'Старые коды перестанут работать', onSelect: () => { team.resetInvite(sp); ctx.toast('Создан новый код — старые приглашения больше не работают'); } },
        '-',
        { icon: 'trash', label: 'Закрыть пространство', sub: 'Заметки станут вашими личными', onSelect: () => closeSpace(sp) },
      ]
      : [
        { icon: 'refresh', label: 'Переподключиться', onSelect: () => team.reconnect(sp) },
        { icon: 'key', label: 'Новый код от владельца…', onSelect: () => askJoin() },
        '-',
        { icon: 'leave', label: 'Выйти из пространства', sub: 'Копия заметок удалится с этого компьютера', onSelect: () => leaveSpace(sp) },
      ];
    openMenu(anchor, items, { placement: 'bottom', align: 'end' });
  }

  function renameSpace(sp) {
    const s = team.space(sp);
    const body = html('<div class="nb-term-form"><label class="nb-field"><span>Название</span><input class="nb-input" maxlength="80"></label></div>');
    const foot = html('<div><button type="button" class="btn btn-quiet" data-a="cancel">Отмена</button><button type="button" class="btn btn-primary" data-a="ok">Сохранить</button></div>');
    const input = body.querySelector('input');
    input.value = s.name;
    const d = openDialog({ title: 'Переименовать пространство', body, footer: foot, width: 440, className: 'modal-term' });
    const ok = () => { const name = input.value.trim(); d.close(); if (name) team.rename(sp, name); };
    foot.addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (!b) return; if (b.dataset.a === 'ok') ok(); else d.close(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
    setTimeout(() => { input.focus(); input.select(); }, 30);
  }

  async function closeSpace(sp) {
    const s = team.space(sp);
    const ok = await confirmDialog({ title: `Закрыть «${s.name}»?`, text: 'Участники отключатся и больше не смогут войти. Общие заметки останутся у вас в «Моих заметках».', ok: 'Закрыть пространство' });
    if (!ok) return;
    team.close(sp);
    go('mine');
    ctx.toast(`Пространство «${s.name}» закрыто — заметки перенесены в «Мои заметки»`);
  }

  async function leaveSpace(sp) {
    const s = team.space(sp);
    const ok = await confirmDialog({ title: `Выйти из «${s.name}»?`, text: 'Копия общих заметок и чата удалится с этого компьютера. Вернуться можно по новому приглашению.', ok: 'Выйти' });
    if (!ok) return;
    await team.leave(sp);
    go('mine');
  }

  // ───────── заметки ─────────
  function newNoteHere(extra = {}) {
    const sp = spaceId();
    if (S.place === 'terms') { go('mine'); }
    if (sp) {
      if (!team.canEdit(sp)) { ctx.toast('Пространство не в сети — новую заметку создать нельзя'); return null; }
      const n = team.createNote(sp, extra);
      openNoteObject(n, sp);
      return n;
    }
    const n = newNote(extra);
    store.put(n);
    openNote(n.id);
    return n;
  }

  function duplicateNote(n) {
    const blocks = n.blocks.map(cloneBlock);
    const title = `${displayTitle(n)} (копия)`;
    if (n.space) {
      try { const c = team.createNote(n.space, { title, titleAuto: false, blocks }); openNoteObject(c, n.space); } catch (e) { ctx.toast(String(e.message || e)); }
      return;
    }
    const c = newNote({ title, titleAuto: false, blocks, pinned: false });
    store.put(c);
    ctx.toast(`Создана копия «${displayTitle(n)}»`, { action: 'Открыть', onAction: () => openNote(c.id) });
  }

  function copyMarkdown(n) {
    navigator.clipboard.writeText(toMarkdown(n)).then(() => ctx.toast('Заметка скопирована как Markdown')).catch(() => ctx.toast('Не удалось скопировать'));
  }

  async function removeNote(id) {
    const n = store.get(id);
    if (!n) return;
    if (n.space) {
      const ok = await confirmDialog({ title: `Удалить «${displayTitle(n)}»?`, text: 'Заметка удалится у всех участников пространства.', ok: 'Удалить' });
      if (!ok) return;
      try { team.deleteNote(n.space, id); } catch (e) { ctx.toast(String(e.message || e)); return; }
      if (S.noteId === id) showList();
      return;
    }
    if (S.noteId === id) showList();
    const empty = isEmptyNote(n);
    const gone = await store.remove([id]);
    if (!gone.length || empty) return;
    ctx.toast(`Заметка «${displayTitle(n)}» удалена`, {
      action: 'Вернуть', timeout: 8000,
      onAction: () => store.restore([id]).then(() => renderListSoon()).catch((e) => ctx.toast(`Не удалось вернуть: ${e}`)),
    });
  }

  function openNote(id) {
    const n = store.get(id);
    if (!n) { ctx.toast('Заметка не найдена — возможно, её удалили'); return; }
    if (n.space) openNoteObject(clone(n), n.space);
    else openNoteObject(n, null);
  }

  /** Открыть заметку: свою — напрямую, общую — копией, связанной с пространством. */
  function openNoteObject(note, sp) {
    closeNote();
    S.noteId = note.id;
    S.noteSpace = sp;
    const place = sp ? `space:${sp}` : 'mine';
    if (S.place !== place) { S.place = place; prefs.set('notes.place', place); }
    renderSide();
    setMode('note');
    const readOnly = !!sp && !team.canEdit(sp);
    editor = createEditor(editorHost, {
      note, store, terms, layer, ai, readOnly, toast: ctx.toast,
      onOps: (ops, meta) => {
        if (sp) { if (sync) sync.local(ops); }
        else { store.put(note); svc.noteChanged(note, meta); }
        if (svc.touchNote) svc.touchNote(note);
        renderBarTitle();
      },
      onCaret: (pos) => { if (sync) sync.caret(pos); },
      onOpenTerms: (termId) => { go('terms'); termsView.select(termId); },
      onFiles: (files) => addFilesToNote(files),
    });
    if (sp) {
      sync = team.bind(sp, note.id, editor, {
        onGone: () => { ctx.toast('Эту заметку удалили в пространстве'); showList(); },
      });
    }
    renderBar();
    // открытая заметка — та, о которой «сделай подробнее» и «добавь туда …» в ИИ-панели
    if (svc.touchNote) svc.touchNote(note);
    const fresh = !note.title && isEmptyNote(note);
    requestAnimationFrame(() => { if (!editor) return; if (fresh) editor.focusTitle(); else editor.focusStart(); });
    $('.nt-note-scroll').scrollTop = 0;
  }

  async function addFilesToNote(files) {
    if (!editor || editor.readOnly) return;
    ctx.toast('Разбираем документы…', { timeout: 2500 });
    const r = await noteFromFiles(files, store);
    if (editor) editor.insertBlocks(r.blocks.filter((b, i) => !(i === r.blocks.length - 1 && b.type === 'p' && !b.html)));
  }

  function closeNote() {
    if (sync) { sync.close(); sync = null; }
    if (editor) {
      const n = editor.note;
      editor.destroy();
      editor = null;
      // пустую новую заметку не храним
      if (n && !n.space && isEmptyNote(n) && store.get(n.id) && Date.now() - n.created < 10 * 60e3) store.remove([n.id]).catch(() => {});
      else if (n && !n.space) svc.noteChanged(n, { closed: true });
    }
    S.noteId = null;
    S.noteSpace = null;
  }

  function showList() {
    closeNote();
    if (S.place === 'terms') S.place = 'mine';
    setMode('list');
    renderSide();
    renderList();
  }

  function renderBarTitle() {
    const t = bar.querySelector('.nt-bar-title');
    if (t && editor) t.textContent = displayTitle(editor.note);
  }

  function renderBar() {
    if (!editor) return;
    const sp = S.noteSpace;
    const s = sp && team.space(sp);
    const users = sp ? team.users(sp).filter((u) => u.note === S.noteId) : [];
    const ro = editor.readOnly;
    bar.innerHTML =
      `<button type="button" class="btn btn-quiet btn-sm nt-back" data-a="back">${icon('back')}<span>${esc(s ? s.name : 'Мои заметки')}</span></button>` +
      `<span class="nt-crumb-sep">/</span><span class="nt-bar-title"></span>` +
      (ro ? `<span class="pill nt-ro">${icon('eye')}Только чтение</span>` : '') +
      '<span class="nt-bar-gap"></span>' +
      (users.length ? `<span class="nt-people">${users.map((u) => avatar(u)).join('')}</span>` : '') +
      (sp ? `<button type="button" class="icon-btn" data-a="toggle-chat" aria-label="Чат" data-tip="${S.chat ? 'Скрыть чат' : 'Показать чат'}">${icon('chat')}</button>` : '') +
      `<button type="button" class="icon-btn" data-a="note-menu" aria-label="Действия с заметкой" data-tip="Действия" aria-haspopup="menu">${icon('more')}</button>`;
    renderBarTitle();
  }

  bar.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'back') showList();
    if (a.dataset.a === 'toggle-chat') { S.chat = !S.chat; prefs.set('notes.chat', S.chat); setMode('note'); renderBar(); }
    if (a.dataset.a === 'note-menu' && editor) {
      const n = editor.note;
      const personal = !n.space;
      openMenu(a, [
        ...(personal ? [{ icon: 'pin', label: n.pinned ? 'Открепить' : 'Закрепить', onSelect: () => { n.pinned = !n.pinned; store.put(n); } }] : []),
        { icon: 'copy', label: 'Дублировать', disabled: editor.readOnly, onSelect: () => duplicateNote(store.get(n.id) || n) },
        { icon: 'doc', label: 'Копировать как Markdown', onSelect: () => copyMarkdown(n) },
        { icon: 'back', label: 'Отменить правку', sub: 'Ctrl+Z', disabled: editor.readOnly, onSelect: () => editor.undo() },
        '-',
        { icon: 'trash', label: 'Удалить заметку', disabled: editor.readOnly, onSelect: () => removeNote(n.id) },
      ], { placement: 'bottom', align: 'end' });
    }
  });

  ctx.actions.addEventListener('click', (e) => { if (e.target.closest('[data-a="new-note"]')) newNoteHere(); });
  chat.el.addEventListener('click', (e) => {
    if (e.target.closest('[data-a="close-chat"]')) { S.chat = false; prefs.set('notes.chat', false); setMode(wrap.dataset.mode); if (editor) renderBar(); else renderList(); }
  });

  // ───────── изменения снаружи ─────────
  store.on(({ why, ids }) => {
    if (!S.visible) return;
    if (why === 'remove' && S.noteId && ids.includes(S.noteId) && !S.noteSpace) showList();
    if (wrap.dataset.mode === 'list') renderListSoon(); else renderSide();
  });
  team.on(({ space, why }) => {
    renderSide();
    if (why === 'leave' || why === 'close') { if (S.place === `space:${space}`) go('mine'); return; }
    if (spaceId() === space && wrap.dataset.mode === 'list') renderList();
    if (editor && S.noteSpace === space) {
      const can = team.canEdit(space);
      if (editor.readOnly === can) { editor.setReadOnly(!can); }
      renderBar();
    }
    if (!chat.el.hidden && spaceId() === space) chat.render(space);
  });
  team.onNotes(() => { if (S.visible) renderListSoon(); });
  team.onChat(({ space }) => {
    if (S.visible && !chat.el.hidden && spaceId() === space) { chat.render(space); team.markRead(space); }
    else renderSide();
  });
  team.onMedia((name) => {
    if (editor) editor.refreshMedia(name);
    for (const img of root.querySelectorAll(`.nt-cover img[data-media="${CSS.escape(name)}"]`)) img.src = store.mediaUrl(name) + '?t=' + Date.now();
  });
  let termsTimer = 0;
  terms.on(() => {
    clearTimeout(termsTimer);
    termsTimer = setTimeout(() => { if (editor) editor.refreshTerms(); renderSide(); }, 120);
  });

  // ───────── клавиши раздела ─────────
  document.addEventListener('keydown', (e) => {
    if (!ctx.canHandleKey(e)) return;
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    if (mod && e.code === 'KeyF') { e.preventDefault(); search.focus(); search.select(); return; }
    if (e.key === 'Escape' && wrap.dataset.mode === 'note' && !e.target.closest('.nb-page')) { e.preventDefault(); showList(); }
  });

  search.placeholder = S.place === 'terms' ? 'Поиск терминов' : 'Поиск заметок';
  setMode(S.place === 'terms' ? 'terms' : 'list');

  // ───────── снаружи ─────────
  return {
    show() {
      S.visible = true;
      renderSide();
      if (wrap.dataset.mode === 'list') renderList();
      else if (wrap.dataset.mode === 'terms') termsView.render();
      else if (editor) { editor.renderTitle(); renderBar(); }
    },
    hide() {
      S.visible = false;
      if (editor) editor.hidePopups();
      store.flush();
    },
    /** Показать место, заметку или термин (команды ИИ-панели). */
    reveal({ place, noteId, note, space, termId, query } = {}) {
      if (note) { openNoteObject(note, space || null); return; }
      if (noteId) { openNote(noteId); return; }
      if (place) go(place, { keepQuery: query != null });
      if (query != null) setQuery(query);
      if (termId) termsView.select(termId);
    },
    /** Открытая заметка и её редактор. */
    current: () => (editor ? { note: editor.note, editor, space: S.noteSpace } : null),
    /** В каком месте раздела пользователь: 'mine', 'terms' или id пространства. */
    get place() { return S.place; },
    get spaceId() { return spaceId(); },
    newNote: newNoteHere,
    openNote,
    openNoteObject,
  };
}
