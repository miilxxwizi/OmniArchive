/* OmniArchive · Планы и задачи — окно раздела.
 *
 * Сверху — переключатель «Доска / Список», проект, фильтры по сроку и приоритету и сводка; в верхней
 * строке приложения — поиск, «Задача» и меню. Ниже — канбан-доска (board.js) или компактный список
 * (list.js); справа — панель открытой задачи (panel.js), в узком окне — поверх.
 * Файлы из системы, брошенные на карточку или открытую задачу, сохраняются в Проводник и
 * прикрепляются к ней. Клавиши: N — новая задача, / — поиск, Esc — закрыть задачу.
 */
import { esc, html, prefs } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openMenu, openDialog } from '../../shell/ui.js';
import { takeDropped } from '../explorer/drop.js';
import { createBoard } from './board.js';
import { createList, GROUPS } from './list.js';
import { createPanel } from './panel.js';
import { prioIcon } from './look.js';
import { dueBucket } from './dates.js';
import { tasksWord, queryWords, matchWords, taskText, isLate, SORTS, cleanName } from './model.js';

const DUES = [['', 'Любой срок'], ['late', 'Просроченные'], ['today', 'Сегодня'], ['tomorrow', 'Завтра'], ['week', 'Ближайшие 7 дней'], ['none', 'Без срока']];
const PRIOS = [[0, 'Любой приоритет'], [3, 'Высокий'], [2, 'Средний и выше'], [1, 'С приоритетом']];
const EXAMPLES = [
  'Добавь задачу: доделать вёрстку главного меню до пятницы и привяжи к ней файл стилей',
  'Разбей задачу по разработке бэкенда на подзадачи',
  'Покажи задачи на сегодня',
];

export function createView(host, ctx, svc) {
  const { store, links } = svc;
  const S = {
    mode: prefs.get('planner.view', 'board') === 'list' ? 'list' : 'board',
    project: prefs.get('planner.project', 'all'),
    due: '', prio: 0, status: '',
    q: '', words: [],
    sort: prefs.get('planner.sort', 'due'),
    group: prefs.get('planner.group', 'status'),
    hideDone: prefs.get('planner.hideDone', false),
    flash: new Set(),
    hint: true,
    visible: false, dirty: true,
  };
  if (S.project !== 'all' && S.project !== 'none' && !store.project(S.project)) S.project = 'all';

  const root = html(`<div class="planner" data-mode="${S.mode}">
    <div class="pl-bar">
      <div class="pl-seg" role="tablist" aria-label="Вид">
        <button type="button" class="pl-seg-b" role="tab" data-mode="board" data-tip="Канбан-доска">${icon('kanban')}<span>Доска</span></button>
        <button type="button" class="pl-seg-b" role="tab" data-mode="list" data-tip="Компактный список">${icon('list')}<span>Список</span></button>
      </div>
      <button type="button" class="pl-chip" data-a="project" aria-haspopup="menu">${icon('layers')}<span class="plc-t"></span>${icon('chevron', 'i plc-chev')}</button>
      <button type="button" class="pl-chip" data-a="due" aria-haspopup="menu">${icon('calendar')}<span class="plc-t"></span>${icon('chevron', 'i plc-chev')}</button>
      <button type="button" class="pl-chip" data-a="prio" aria-haspopup="menu"><span class="plc-i"></span><span class="plc-t"></span>${icon('chevron', 'i plc-chev')}</button>
      <button type="button" class="pl-chip pl-list-opts" data-a="list-opts" aria-haspopup="menu">${icon('sortDesc')}<span class="plc-t"></span>${icon('chevron', 'i plc-chev')}</button>
      <button type="button" class="pl-chip pl-reset" data-a="reset" hidden>${icon('x')}<span>Сбросить</span></button>
      <span class="pl-sp"></span>
      <span class="pl-stat" aria-live="polite"></span>
    </div>
    <div class="pl-hint" hidden></div>
    <div class="pl-body">
      <div class="pl-main">
        <div class="pl-board" aria-label="Канбан-доска"></div>
        <div class="pl-list" aria-label="Список задач"></div>
      </div>
      <aside class="pl-panel" aria-label="Задача" hidden></aside>
    </div>
  </div>`);
  host.appendChild(root);

  ctx.actions.innerHTML = `
    <label class="pl-search">${icon('search')}<input type="search" placeholder="Поиск по задачам" spellcheck="false" aria-label="Поиск по задачам">
      <button type="button" class="pl-search-x" aria-label="Очистить поиск" hidden>${icon('x')}</button></label>
    <button type="button" class="btn btn-primary btn-sm" data-a="new" data-tip="Новая задача" data-kbd="N">${icon('plus')}Задача</button>
    <button type="button" class="icon-btn" data-a="menu" data-tip="Ещё" aria-label="Ещё" aria-haspopup="menu">${icon('more')}</button>`;

  const $ = (s) => root.querySelector(s);
  const bar = $('.pl-bar'), hintEl = $('.pl-hint'), statEl = $('.pl-stat');
  const search = ctx.actions.querySelector('.pl-search input'), searchX = ctx.actions.querySelector('.pl-search-x');

  // ───────── данные ─────────
  const currentProject = () => (S.project !== 'all' && S.project !== 'none' && store.project(S.project) ? S.project : '');
  function filtered() {
    let list = store.tasks();
    if (S.project === 'none') list = list.filter((t) => !t.project || !store.project(t.project));
    else if (S.project !== 'all') list = list.filter((t) => t.project === S.project);
    if (S.prio) list = list.filter((t) => t.priority >= S.prio);
    if (S.due === 'late') list = list.filter((t) => isLate(t, svc.isDone(t)));
    else if (S.due === 'week') list = list.filter((t) => ['late', 'today', 'tomorrow', 'week'].includes(dueBucket(t.due)) && !(dueBucket(t.due) === 'late' && svc.isDone(t)));
    else if (S.due) list = list.filter((t) => dueBucket(t.due) === S.due);
    if (S.status === 'done') list = list.filter((t) => svc.isDone(t));
    else if (S.status === 'doing') { const c = store.column('doing'); list = list.filter((t) => (c ? t.status === c.id : !svc.isDone(t))); }
    if (S.words.length) list = list.filter((t) => matchWords(taskText(t, svc.projectName(t)), S.words));
    return list;
  }
  const filtering = () => !!(S.due || S.prio || S.status || S.words.length);

  // ───────── части окна ─────────
  const isOpen = (id) => panel && panel.id === id;
  const isFlash = (id) => S.flash.has(id);
  const board = createBoard($('.pl-board'), {
    svc, ctx, open: (id) => openTask(id), isOpen, isFlash,
    showProject: () => S.project === 'all' && store.projects().length > 0,
    cardMenu: (anchor, id) => cardMenu(anchor, id), currentProject,
  });
  const list = createList($('.pl-list'), {
    svc, open: (id) => openTask(id), isOpen, isFlash, currentProject,
    opts: () => ({ sort: S.sort, group: S.group, hideDone: S.hideDone }),
    cardMenu: (anchor, id) => cardMenu(anchor, id),
  });
  const panelEl = $('.pl-panel');
  const panel = createPanel(panelEl, { svc, ctx, close: () => closeTask(), askName, openTask: (id) => openTask(id) });

  // ───────── отрисовка ─────────
  let timer = 0;
  function schedule() {
    if (!S.visible) { S.dirty = true; return; }
    clearTimeout(timer);
    timer = setTimeout(renderAll, 30);
  }

  function renderBar() {
    for (const b of bar.querySelectorAll('.pl-seg-b')) {
      const on = b.dataset.mode === S.mode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    }
    root.dataset.mode = S.mode;
    const p = S.project === 'all' ? 'Все проекты' : S.project === 'none' ? 'Без проекта' : (store.project(S.project) || {}).name || 'Все проекты';
    const pc = bar.querySelector('[data-a="project"]');
    pc.querySelector('.plc-t').textContent = p;
    pc.classList.toggle('on', S.project !== 'all');
    const dc = bar.querySelector('[data-a="due"]');
    dc.querySelector('.plc-t').textContent = S.due ? DUES.find((d) => d[0] === S.due)[1] : 'Срок';
    dc.classList.toggle('on', !!S.due);
    const rc = bar.querySelector('[data-a="prio"]');
    rc.querySelector('.plc-i').innerHTML = prioIcon(S.prio || 3);
    rc.querySelector('.plc-t').textContent = S.prio ? PRIOS.find((x) => x[0] === S.prio)[1] : 'Приоритет';
    rc.classList.toggle('on', !!S.prio);
    bar.querySelector('[data-a="list-opts"] .plc-t').textContent = list.summary();
    bar.querySelector('[data-a="reset"]').hidden = !(S.due || S.prio || S.status || S.project !== 'all' || S.words.length);
  }

  function renderStat(tasks) {
    const open = tasks.filter((t) => !svc.isDone(t));
    const late = open.filter((t) => isLate(t, false)).length;
    const today = open.filter((t) => dueBucket(t.due) === 'today').length;
    const parts = [esc(tasksWord(tasks.length))];
    if (tasks.length) {
      const doneN = tasks.length - open.length;
      if (doneN) parts.push(`выполнено ${doneN}`);
      if (today) parts.push(`на сегодня ${today}`);
      if (late) parts.push(`<b data-tone="late">просрочено ${late}</b>`);
    }
    statEl.innerHTML = parts.join(' · ');
  }

  function renderHint() {
    const show = S.hint && !store.tasks().length;
    hintEl.hidden = !show;
    if (!show || hintEl.firstChild) return;
    hintEl.innerHTML = `<span class="plh-ic">${icon('spark')}</span><div class="plh-text"><b>Задачи можно ставить голосом или текстом в ИИ-панели внизу</b>` +
      `<span class="plh-ex">${EXAMPLES.map((x) => `<button type="button" class="plh-q" data-ex="${esc(x)}">«${esc(x)}»</button>`).join('')}</span></div>` +
      `<button type="button" class="icon-btn" data-a="hint-x" aria-label="Скрыть подсказку">${icon('x')}</button>`;
  }

  function renderAll() {
    clearTimeout(timer);
    S.dirty = false;
    if (root.clientWidth) root.classList.toggle('narrow', root.clientWidth < 860);
    const tasks = filtered();
    renderBar();
    renderHint();
    renderStat(tasks);
    if (S.mode === 'board') board.render(tasks); else list.render(tasks);
    if (panel.id) {
      const gone = panel.update();
      if (gone) panelClosed();
    }
  }

  function flash(ids) {
    for (const id of ids) S.flash.add(id);
    setTimeout(() => {
      for (const id of ids) S.flash.delete(id);
      for (const el of root.querySelectorAll('.flash')) if (!S.flash.has(el.dataset.id)) el.classList.remove('flash');
    }, 1800);
  }

  // ───────── задача в панели ─────────
  function openTask(id, opts = {}) {
    const t = store.task(id);
    if (!t) return;
    panel.open(id, opts);
    root.classList.add('has-panel');
    for (const el of root.querySelectorAll('.pl-card.sel, .pl-row.sel')) el.classList.remove('sel');
    const el = S.mode === 'board' ? board.cardEl(id) : list.rowEl(id);
    if (el) { el.classList.add('sel'); el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  }
  function panelClosed() {
    root.classList.remove('has-panel');
    for (const el of root.querySelectorAll('.pl-card.sel, .pl-row.sel')) el.classList.remove('sel');
  }
  function closeTask() {
    const id = panel.id;
    panel.hide();
    panelClosed();
    const el = id && (S.mode === 'board' ? board.cardEl(id) : list.rowEl(id));
    if (el) el.focus({ preventScroll: true });
  }

  /** Новая задача: наверх первой колонки (или колонки col) и сразу в панель — с фокусом на названии. */
  function newTask(col = null) {
    const t = svc.addTask({ title: '', project: currentProject() }, { status: col });
    if (filtering()) resetFilters(false);
    renderAll();
    openTask(t.id, { focusTitle: true });
  }

  // ───────── фильтры и вид ─────────
  function setMode(m) {
    if (m !== 'board' && m !== 'list') return;
    S.mode = m;
    prefs.set('planner.view', m);
    renderAll();
  }
  function setProject(p) {
    S.project = p || 'all';
    prefs.set('planner.project', S.project);
    renderAll();
  }
  function setQuery(q) {
    S.q = q;
    S.words = queryWords(q);
    if (search.value !== q) search.value = q;
    searchX.hidden = !q;
  }
  function resetFilters(render = true) {
    S.due = '';
    S.prio = 0;
    S.status = '';
    setQuery('');
    if (render) renderAll();
  }

  bar.addEventListener('click', (e) => {
    const m = e.target.closest('[data-mode]');
    if (m) { setMode(m.dataset.mode); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'project') projectMenu(a);
    else if (a.dataset.a === 'due') openMenu(a, DUES.map(([k, label]) => ({ label, checked: S.due === k, onSelect: () => { S.due = k; S.status = ''; renderAll(); } })), { placement: 'bottom', align: 'start' });
    else if (a.dataset.a === 'prio') {
      const pop = openMenu(a, PRIOS.map(([v, label]) => ({ label, checked: S.prio === v, onSelect: () => { S.prio = v; renderAll(); } })), { placement: 'bottom', align: 'start' });
      pop.el.querySelectorAll('.menu-item').forEach((b, i) => { if (PRIOS[i][0]) b.insertAdjacentHTML('afterbegin', prioIcon(PRIOS[i][0])); });
    } else if (a.dataset.a === 'list-opts') listMenu(a);
    else if (a.dataset.a === 'reset') { resetFilters(false); setProject('all'); }
  });

  function projectMenu(anchor) {
    const items = [
      { icon: 'layers', label: 'Все проекты', checked: S.project === 'all', onSelect: () => setProject('all') },
      ...store.projects().map((p) => ({ icon: 'folder', label: p.name, sub: tasksWord(store.tasks().filter((t) => t.project === p.id).length), checked: S.project === p.id, onSelect: () => setProject(p.id) })),
      { icon: 'off', label: 'Без проекта', checked: S.project === 'none', onSelect: () => setProject('none') },
      '-',
      { icon: 'plus', label: 'Новый проект…', onSelect: newProject },
    ];
    if (store.projects().length) items.push({ icon: 'pencil', label: 'Управление проектами…', onSelect: projectsDialog });
    openMenu(anchor, items, { placement: 'bottom', align: 'start' });
  }

  function listMenu(anchor) {
    openMenu(anchor, [
      { heading: 'Сортировка' },
      ...Object.entries(SORTS).map(([k, s]) => ({ label: s.label, checked: S.sort === k, onSelect: () => { S.sort = k; prefs.set('planner.sort', k); renderAll(); } })),
      { heading: 'Группировка' },
      ...GROUPS.map(([k, label]) => ({ label, checked: S.group === k, onSelect: () => { S.group = k; prefs.set('planner.group', k); renderAll(); } })),
      '-',
      { label: 'Скрывать выполненные', checked: S.hideDone, onSelect: () => { S.hideDone = !S.hideDone; prefs.set('planner.hideDone', S.hideDone); renderAll(); } },
    ], { placement: 'bottom', align: 'start' });
  }

  async function newProject() {
    const name = await askName({ title: 'Новый проект', placeholder: 'Например, «Сайт» или «Ремонт»', ok: 'Создать' });
    if (!name) return;
    const p = svc.addProject(name);
    setProject(p.id);
  }

  function projectsDialog() {
    const body = html('<div class="pj-list"></div>');
    const foot = html(`<div><button type="button" class="btn btn-quiet" data-a="add">${icon('plus')}Новый проект</button><span class="pk-sp"></span><button type="button" class="btn btn-primary" data-a="close">Готово</button></div>`);
    const dlg = openDialog({ title: 'Проекты', subtitle: 'Название меняется сразу; при удалении проекта его задачи остаются на доске', body, footer: foot, width: 480, className: 'planner-dlg' });
    const paint = () => {
      const list = store.projects();
      body.innerHTML = list.length ? list.map((p) => `<div class="pj-row" data-id="${p.id}"><input value="${esc(p.name)}" maxlength="60" aria-label="Название проекта">` +
        `<span class="pj-n">${tasksWord(store.tasks().filter((t) => t.project === p.id).length)}</span>` +
        `<button type="button" class="icon-btn" data-a="del" data-tip="Удалить проект" aria-label="Удалить проект">${icon('trash')}</button></div>`).join('')
        : '<p class="pk-empty">Проектов пока нет</p>';
    };
    paint();
    body.addEventListener('change', (e) => { const r = e.target.closest('.pj-row'); if (r) svc.renameProject(r.dataset.id, e.target.value); });
    body.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-a="del"]');
      if (!b) return;
      await svc.removeProject(b.closest('.pj-row').dataset.id);
      if (S.project !== 'all' && S.project !== 'none' && !store.project(S.project)) setProject('all');
      paint();
    });
    foot.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-a]');
      if (!a) return;
      if (a.dataset.a === 'close') dlg.close();
      else { svc.addProject(uniqueProjectName()); paint(); const inputs = body.querySelectorAll('input'); const last = inputs[inputs.length - 1]; if (last) { last.focus(); last.select(); } }
    });
  }
  function uniqueProjectName() {
    const names = new Set(store.projects().map((p) => p.name.toLowerCase()));
    for (let i = 1; ; i++) { const n = i === 1 ? 'Новый проект' : `Новый проект ${i}`; if (!names.has(n.toLowerCase())) return n; }
  }

  /** Окно с одним полем → Promise<строка | ''>. */
  function askName({ title, placeholder = '', value = '', ok = 'Готово' }) {
    return new Promise((resolve) => {
      let result = '';
      const body = html(`<form class="pl-ask"><input type="text" maxlength="60" placeholder="${esc(placeholder)}" value="${esc(value)}" aria-label="${esc(title)}"></form>`);
      const foot = html(`<div><button type="button" class="btn btn-quiet" data-a="no">Отмена</button><button type="button" class="btn btn-primary" data-a="ok">${esc(ok)}</button></div>`);
      const dlg = openDialog({ title, body, footer: foot, width: 420, className: 'planner-dlg', onClose: () => resolve(result) });
      const input = body.querySelector('input');
      const done = () => { result = cleanName(input.value); dlg.close(); };
      body.addEventListener('submit', (e) => { e.preventDefault(); done(); });
      foot.addEventListener('click', (e) => { const a = e.target.closest('[data-a]'); if (!a) return; if (a.dataset.a === 'ok') done(); else dlg.close(); });
      setTimeout(() => { input.focus(); input.select(); }, 30);
    });
  }

  // ───────── меню карточки ─────────
  function cardMenu(anchor, id) {
    const t = store.task(id);
    if (!t) return;
    const done = svc.isDone(t);
    openMenu(anchor, [
      { icon: 'eye', label: 'Открыть', onSelect: () => openTask(id) },
      { icon: done ? 'circle' : 'checkCircle', label: done ? 'Вернуть в работу' : 'Отметить выполненной', onSelect: () => svc.setDone(id, !done) },
      { heading: 'Переместить в' },
      ...svc.columns().map((c) => ({ label: c.name, checked: c.id === t.status, onSelect: () => { if (c.done) svc.setDone(id, true); else svc.moveTask(id, c.id, { top: true }); } })),
      '-',
      { icon: 'spark', label: 'Разбить на подзадачи', onSelect: () => { openTask(id); svc.split(id); } },
      { icon: 'paperclip', label: 'Прикрепить материалы…', onSelect: () => svc.pickLinks(id) },
      { icon: 'copy', label: 'Дублировать', onSelect: () => { const c = svc.duplicate(id); if (c) flash([c.id]); } },
      { icon: 'trash', label: 'Удалить', onSelect: () => svc.removeTasks([id]) },
    ], { placement: 'bottom', align: 'start' });
  }

  // ───────── верхняя строка ─────────
  search.addEventListener('input', () => { setQuery(search.value); renderAll(); });
  search.addEventListener('keydown', (e) => { if (e.key === 'Escape' && search.value) { e.preventDefault(); setQuery(''); renderAll(); } });
  searchX.addEventListener('click', () => { setQuery(''); renderAll(); search.focus(); });
  ctx.actions.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'new') newTask();
    else if (a.dataset.a === 'menu') {
      openMenu(a, [
        { icon: 'plus', label: 'Новый проект…', onSelect: newProject },
        ...(store.projects().length ? [{ icon: 'layers', label: 'Проекты…', onSelect: projectsDialog }] : []),
        { icon: 'kanban', label: 'Новая колонка', sub: 'Например, «На проверке»', onSelect: () => { const c = svc.addColumn('Новая колонка'); setMode('board'); board.startRename(c.id); } },
        '-',
        { icon: 'trash', label: 'Удалить выполненные задачи…', disabled: !store.tasks().some((t) => svc.isDone(t)), onSelect: () => svc.removeDone() },
      ], { placement: 'bottom', align: 'end' });
    }
  });

  hintEl.addEventListener('click', (e) => {
    const q = e.target.closest('[data-ex]');
    if (q) { ctx.composer.insertText(q.dataset.ex); return; }
    if (e.target.closest('[data-a="hint-x"]')) { S.hint = false; renderHint(); }
  });

  // ───────── файлы из системы ─────────
  // Карточки, строки и открытая задача помечены [data-dropzone]: ИИ-панель их не перехватывает,
  // файлы прикрепляются к задаче под курсором. Остальная область — через ctx.acceptDrops (index.js).
  const hasFiles = (e) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  const zoneTask = (target) => {
    const card = target.closest && target.closest('.pl-card, .pl-row');
    if (card) return { el: card, id: card.dataset.id };
    if (target.closest && target.closest('.pl-panel') && panel.id) return { el: panelEl, id: panel.id };
    return null;
  };
  let over = null;
  const setOver = (el) => { if (over === el) return; if (over) over.classList.remove('drop-over'); over = el; if (over) over.classList.add('drop-over'); };
  root.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    const z = zoneTask(e.target);
    if (!z) { setOver(null); return; }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setOver(z.el);
  });
  root.addEventListener('dragleave', (e) => { if (!e.relatedTarget || !root.contains(e.relatedTarget)) setOver(null); });
  root.addEventListener('drop', (e) => {
    setOver(null);
    if (!hasFiles(e)) return;
    const z = zoneTask(e.target);
    if (!z) return;
    e.preventDefault();
    takeDropped(e.dataTransfer).then((r) => {
      if (!r.files.length) { if (r.folders) ctx.toast('В папке нет файлов'); return; }
      svc.filesToTask(r.files.slice(0, 30), z.id).then(() => flash([z.id]));
    });
  });
  window.addEventListener('dragend', () => setOver(null));
  window.addEventListener('drop', () => setOver(null));

  // ───────── клавиши ─────────
  document.addEventListener('keydown', (e) => {
    if (!ctx.isActive()) return;
    if (e.key === 'Escape' && panel.id && !e.defaultPrevented && ctx.canHandleKey(e)) { e.preventDefault(); closeTask(); return; }
    if (!ctx.canHandleKey(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'KeyN') { e.preventDefault(); newTask(); }
    else if (e.key === '/') { e.preventDefault(); search.focus(); search.select(); }
  });

  // ───────── изменения ─────────
  store.on(() => schedule());
  links.on(() => schedule());
  svc.on('split', (id) => { if (panel.id === id) panel.renderAI(); });
  // узкая область — панель поверх задач (в скрытой панели превью ResizeObserver молчит — меряем
  // ещё и при отрисовке и при изменении окна)
  const measure = () => { if (root.clientWidth) root.classList.toggle('narrow', root.clientWidth < 860); };
  new ResizeObserver(measure).observe(root);
  window.addEventListener('resize', measure);
  // полночь: «Сегодня» и «Завтра» сдвигаются
  setInterval(() => { if (S.visible) schedule(); else S.dirty = true; }, 60e3);

  renderAll();

  return {
    show() {
      S.visible = true;
      if (S.dirty) renderAll();
    },
    hide() {
      S.visible = false;
      panel.flush();
      store.flush();
    },
    /** Показать: { taskId, open, flash: [id…], filter: { due, project, query, status }, view, project }. */
    reveal(o = {}) {
      if (o.view) { S.mode = o.view === 'list' ? 'list' : 'board'; prefs.set('planner.view', S.mode); }
      if (o.project !== undefined) { S.project = o.project || 'all'; prefs.set('planner.project', S.project); }
      if (o.filter) {
        S.due = o.filter.due || '';
        S.status = o.filter.status || '';
        S.prio = 0;
        if (o.filter.project !== undefined) S.project = o.filter.project || 'all';
        setQuery(o.filter.query || '');
        if (S.status === 'done' && S.hideDone) S.hideDone = false;
      }
      if (o.taskId) {
        const t = store.task(o.taskId);
        if (t && !filtered().includes(t)) {
          resetFilters(false);
          if (S.project !== 'all' && t.project !== S.project) S.project = 'all';
        }
        if (t && S.hideDone && svc.isDone(t) && S.mode === 'list') S.hideDone = false;
      }
      if (o.flash) flash(Array.isArray(o.flash) ? o.flash : [o.taskId]);
      renderAll();
      if (o.taskId && store.task(o.taskId)) {
        if (o.open) openTask(o.taskId);
        else if (S.mode === 'board') board.scrollTo(o.taskId); else list.scrollTo(o.taskId);
      }
    },
    openTaskId: () => panel.id,
    projectFilter: currentProject,
    /** Файлы из ИИ-панели или перетаскивания: к открытой задаче или новой задачей. */
    dropFiles(files) {
      svc.filesToTask(files, panel.id).then((t) => { if (t) { if (!panel.id) openTask(t.id); flash([t.id]); } });
    },
  };
}
