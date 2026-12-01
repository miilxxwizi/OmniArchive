/* OmniArchive · Планы и задачи — компактный список задач.
 *
 * Строка: отметка «выполнено», приоритет, название с подзадачами и вложениями, проект, срок и колонка.
 * Группы — по статусу (колонкам), сроку, проекту или без групп; внутри — сортировка (по сроку,
 * приоритету, новизне, названию). Группы сворачиваются. Сверху — быстрое добавление: срок,
 * приоритет и проект понимаются из текста («Позвонить Пете завтра в 15:00, срочно»).
 */
import { esc, prefs } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { taskTitle, SORTS } from './model.js';
import { BUCKETS, dueBucket } from './dates.js';
import { parseTaskText } from './intents.js';
import { prioIcon, prioTip, dueChip, subsChip, linkChips } from './look.js';

export const GROUPS = [['status', 'По статусу'], ['due', 'По сроку'], ['project', 'По проекту'], ['none', 'Без групп']];

export function createList(el, { svc, open, isOpen, isFlash, opts, currentProject, cardMenu }) {
  const { store, links } = svc;
  const collapsed = new Set(prefs.get('planner.collapsed', []));
  let lastTasks = [];

  el.innerHTML = `<div class="pl-quick">${icon('plus')}<input type="text" maxlength="300" placeholder="Новая задача — например: «Позвонить Пете завтра в 15:00, срочно»" aria-label="Новая задача" spellcheck="true">` +
    '<kbd>Enter</kbd></div><div class="pl-groups" role="list"></div>';
  const quick = el.querySelector('.pl-quick input');
  const box = el.querySelector('.pl-groups');

  function rowHtml(t) {
    const done = svc.isDone(t);
    const proj = svc.projectName(t);
    const col = svc.colOf(t);
    return `<div class="pl-row${done ? ' done' : ''}${isOpen(t.id) ? ' sel' : ''}${isFlash(t.id) ? ' flash' : ''}" data-id="${t.id}" data-dropzone tabindex="0" role="listitem" aria-label="${esc(taskTitle(t))}">` +
      `<button type="button" class="pr-check${done ? ' on' : ''}" data-a="done" aria-label="${done ? 'Вернуть в работу' : 'Отметить выполненной'}" data-tip="${done ? 'Вернуть в работу' : 'Отметить выполненной'}">${icon(done ? 'checkCircle' : 'circle')}</button>` +
      `<span class="pr-prio"${t.priority ? ` title="${esc(prioTip(t.priority))}"` : ''}>${t.priority ? prioIcon(t.priority) : ''}</span>` +
      `<span class="pr-main"><span class="pr-title">${esc(taskTitle(t))}</span>${subsChip(t)}${linkChips(t, links, 3)}</span>` +
      `<span class="pr-proj" title="${esc(proj)}">${esc(proj)}</span>` +
      `<span class="pr-due">${dueChip(t, done)}</span>` +
      `<span class="pr-status${col.done ? ' is-done' : ''}" title="${esc(col.name)}">${esc(col.name)}</span>` +
      '</div>';
  }

  /** Группы: [{ key, title, tasks }]. */
  function groupsOf(tasks) {
    const o = opts();
    const sort = (SORTS[o.sort] || SORTS.due).fn;
    let list = o.hideDone ? tasks.filter((t) => !svc.isDone(t)) : tasks;
    const doneLast = (a, b) => (svc.isDone(a) - svc.isDone(b)) || sort(a, b);
    if (o.group === 'status') {
      return svc.columns().map((c) => ({ key: `s:${c.id}`, title: c.name, done: !!c.done, tasks: list.filter((t) => t.status === c.id).sort(sort) }));
    }
    if (o.group === 'project') {
      const out = store.projects().map((p) => ({ key: `p:${p.id}`, title: p.name, tasks: list.filter((t) => t.project === p.id).sort(doneLast) }));
      out.push({ key: 'p:', title: 'Без проекта', tasks: list.filter((t) => !t.project || !store.project(t.project)).sort(doneLast) });
      return out.filter((g) => g.tasks.length || g.key === 'p:');
    }
    if (o.group === 'due') {
      const open = list.filter((t) => !svc.isDone(t));
      const out = BUCKETS.map(([k, title]) => ({ key: `d:${k}`, title, late: k === 'late', tasks: open.filter((t) => dueBucket(t.due) === k).sort(sort) }));
      out.push({ key: 'd:done', title: 'Выполнено', done: true, tasks: list.filter((t) => svc.isDone(t)).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0)) });
      return out.filter((g) => g.tasks.length);
    }
    return [{ key: 'all', title: 'Все задачи', tasks: [...list].sort(doneLast) }];
  }

  function render(tasks) {
    lastTasks = tasks;
    el.dataset.group = opts().group;            // по статусу — колонка статуса в строках не нужна
    const groups = groupsOf(tasks);
    const total = groups.reduce((n, g) => n + g.tasks.length, 0);
    if (!total && !tasks.length) {
      box.innerHTML = '<p class="pl-empty-list">Задач по этим условиям нет</p>';
      return;
    }
    const sy = el.scrollTop;
    box.innerHTML = groups.map((g) => {
      const shut = collapsed.has(g.key);
      return `<section class="pl-group${shut ? ' shut' : ''}${g.done ? ' is-done' : ''}${g.late ? ' is-late' : ''}" data-key="${esc(g.key)}">` +
        `<button type="button" class="plg-head" data-a="group" aria-expanded="${!shut}">${icon('chevron', 'i plg-chev')}<span class="plg-title">${esc(g.title)}</span><span class="plg-count">${g.tasks.length}</span></button>` +
        (shut ? '' : `<div class="plg-rows">${g.tasks.map(rowHtml).join('') || '<p class="plg-empty">Пусто</p>'}</div>`) +
        '</section>';
    }).join('');
    el.scrollTop = sy;
  }

  const rowEl = (id) => box.querySelector(`.pl-row[data-id="${CSS.escape(id)}"]`);

  // ───────── быстрое добавление ─────────
  quick.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { quick.value = ''; quick.blur(); return; }
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    const raw = quick.value.trim();
    if (!raw) return;
    const p = parseTaskText(raw);
    const project = p.project ? svc.addProject(p.project).id : (currentProject() || '');
    const col = p.status === 'doing' ? (store.column('doing') || null) : null;
    const t = svc.addTask({ title: p.title || raw, due: p.due, time: p.time, priority: p.priority || 0, project, desc: p.desc }, { status: col ? col.id : null });
    quick.value = '';
    requestAnimationFrame(() => { const r = rowEl(t.id); if (r) r.scrollIntoView({ block: 'nearest' }); });
  });

  // ───────── события ─────────
  box.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a], [data-link], .pl-row');
    if (!a) return;
    const row = e.target.closest('.pl-row');
    if (a.dataset.link != null && row) {
      const t = store.task(row.dataset.id);
      const l = t && t.links[Number(a.dataset.link)];
      if (l) links.open(l);
      return;
    }
    if (a.dataset.a === 'group') {
      const key = a.closest('.pl-group').dataset.key;
      if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key);
      prefs.set('planner.collapsed', [...collapsed]);
      render(lastTasks);
      return;
    }
    if (a.dataset.a === 'done' && row) { const t = store.task(row.dataset.id); if (t) svc.setDone(t.id, !svc.isDone(t)); return; }
    if (a.classList.contains('pl-row')) open(a.dataset.id);
  });
  box.addEventListener('keydown', (e) => {
    const row = e.target.closest('.pl-row');
    if (!row || e.target !== row) return;
    const rows = [...box.querySelectorAll('.pl-row')];
    const i = rows.indexOf(row);
    if (e.key === 'Enter') { e.preventDefault(); open(row.dataset.id); }
    else if (e.key === ' ') { e.preventDefault(); const t = store.task(row.dataset.id); if (t) svc.setDone(t.id, !svc.isDone(t)); }
    else if (e.key === 'ArrowDown' && rows[i + 1]) { e.preventDefault(); rows[i + 1].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (rows[i - 1]) rows[i - 1].focus(); else quick.focus(); }
    else if (e.key === 'Delete') { e.preventDefault(); svc.removeTasks([row.dataset.id]); }
  });
  quick.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { const f = box.querySelector('.pl-row'); if (f) { e.preventDefault(); f.focus(); } }
  });
  box.addEventListener('contextmenu', (e) => {
    const row = e.target.closest('.pl-row');
    if (!row) return;
    e.preventDefault();
    cardMenu(row, row.dataset.id);
  });

  return {
    render,
    focusQuick() { quick.focus(); },
    rowEl,
    scrollTo(id) { const r = rowEl(id); if (r) r.scrollIntoView({ block: 'nearest' }); },
    /** Подпись для кнопки настроек списка. */
    summary() { const o = opts(); return `${(SORTS[o.sort] || SORTS.due).label} · ${(GROUPS.find((g) => g[0] === o.group) || GROUPS[0])[1].toLowerCase()}`; },
  };
}
