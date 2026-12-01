/* OmniArchive · Планы и задачи — канбан-доска: колонки статусов и карточки задач.
 *
 * Карточку можно перетащить мышью в другую колонку или на другое место в колонке (у края доски и
 * колонки она сама прокручивается; Esc — отменить). Внизу колонки — быстрое добавление задачи (срок,
 * приоритет и проект понимаются из текста: «Позвонить Пете завтра в 15:00, срочно»). Меню колонки:
 * переименовать, сдвинуть, считать задачи выполненными, удалить; в конце доски — «Колонка».
 */
import { esc, clamp } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openMenu } from '../../shell/ui.js';
import { taskTitle, byOrder } from './model.js';
import { parseTaskText } from './intents.js';
import { prioIcon, prioTip, dueChip, subsChip, linkChips } from './look.js';

const DRAG_START = 5;          // пикселей до начала перетаскивания
const EDGE = 64;               // зона автопрокрутки у края

export function createBoard(el, { svc, ctx, open, isOpen, isFlash, showProject, cardMenu, currentProject }) {
  const { store, links } = svc;
  let composer = null;         // { col, text } — форма новой задачи внизу колонки
  let renaming = null;         // id колонки, название которой правится
  let renameFresh = false;     // поле названия только что появилось — выделить текст
  let drag = null, suppressClick = false, lastTasks = [];

  // ───────── отрисовка ─────────
  function cardHtml(t) {
    const done = svc.isDone(t);
    const meta = [t.priority ? `<span class="pc-prio" title="${esc(prioTip(t.priority))}">${prioIcon(t.priority)}</span>` : '',
      dueChip(t, done), subsChip(t), linkChips(t, links, 4)].join('');
    const proj = showProject() ? svc.projectName(t) : '';
    return `<div class="pl-card${done ? ' done' : ''}${isOpen(t.id) ? ' sel' : ''}${isFlash(t.id) ? ' flash' : ''}" data-id="${t.id}" data-dropzone tabindex="0" role="button" aria-label="${esc(taskTitle(t))}">` +
      `<button type="button" class="pc-check${done ? ' on' : ''}" data-a="done" data-tip="${done ? 'Вернуть в работу' : 'Отметить выполненной'}" aria-label="${done ? 'Вернуть в работу' : 'Отметить выполненной'}">${icon(done ? 'checkCircle' : 'circle')}</button>` +
      (proj ? `<div class="pc-proj">${esc(proj)}</div>` : '') +
      `<div class="pc-title">${esc(taskTitle(t))}</div>` +
      (meta ? `<div class="pc-meta">${meta}</div>` : '') +
      '</div>';
  }

  function colHtml(c, tasks) {
    const list = tasks.filter((t) => t.status === c.id).sort(byOrder);
    const name = renaming === c.id
      ? `<input class="pch-input" value="${esc(c.name)}" maxlength="60" aria-label="Название колонки">`
      : `<h3 class="pch-name" title="${esc(c.name)}">${c.done ? icon('checkCircle', 'i pch-done') : ''}${esc(c.name)}</h3>`;
    return `<section class="pl-col${c.done ? ' is-done' : ''}" data-col="${c.id}" aria-label="${esc(c.name)}">` +
      `<header class="pch">${name}<span class="pch-count">${list.length}</span><span class="pch-sp"></span>` +
      `<button type="button" class="icon-btn pch-btn" data-a="col-add" data-tip="Добавить задачу" aria-label="Добавить задачу в «${esc(c.name)}»">${icon('plus')}</button>` +
      `<button type="button" class="icon-btn pch-btn" data-a="col-menu" data-tip="Колонка" aria-label="Меню колонки «${esc(c.name)}»" aria-haspopup="menu">${icon('more')}</button></header>` +
      `<div class="pcl">${list.map(cardHtml).join('')}</div>` +
      (composer && composer.col === c.id ? composeHtml() : `<button type="button" class="pc-addbtn" data-a="compose">${icon('plus')}Добавить задачу</button>`) +
      '</section>';
  }

  const composeHtml = () => '<div class="pc-compose"><textarea rows="2" maxlength="300" placeholder="Название задачи — можно со сроком: «Сдать отчёт до пятницы»" aria-label="Новая задача"></textarea>' +
    `<div class="pcc-row"><button type="button" class="btn btn-primary btn-sm" data-a="compose-ok">Добавить</button>` +
    `<button type="button" class="icon-btn" data-a="compose-x" aria-label="Закрыть" data-tip="Закрыть · Esc">${icon('x')}</button>` +
    '<span class="pcc-hint">Enter — добавить</span></div></div>';

  function render(tasks) {
    if (drag && drag.started) { lastTasks = tasks; return; }
    lastTasks = tasks;
    // прокрутка доски и колонок, фокус и черновик формы сохраняются
    const sx = el.scrollLeft;
    const sy = new Map([...el.querySelectorAll('.pl-col')].map((c) => [c.dataset.col, c.querySelector('.pcl').scrollTop]));
    const ta = el.querySelector('.pc-compose textarea');
    if (ta && composer) composer.text = ta.value;
    const hadFocus = ta && document.activeElement === ta;
    const focusId = document.activeElement && document.activeElement.closest && document.activeElement.closest('.pl-card') ? document.activeElement.closest('.pl-card').dataset.id : null;
    const oldInp = el.querySelector('.pch-input');
    const inpState = oldInp ? { value: oldInp.value, a: oldInp.selectionStart, b: oldInp.selectionEnd, focus: document.activeElement === oldInp } : null;
    el.innerHTML = svc.columns().map((c) => colHtml(c, tasks)).join('') +
      `<button type="button" class="pl-col-new" data-a="col-new">${icon('plus')}Колонка</button>`;
    el.scrollLeft = sx;
    for (const c of el.querySelectorAll('.pl-col')) if (sy.has(c.dataset.col)) c.querySelector('.pcl').scrollTop = sy.get(c.dataset.col);
    const nta = el.querySelector('.pc-compose textarea');
    if (nta) {
      nta.value = composer.text || '';
      autosize(nta);
      if (hadFocus || composer.focus) { nta.focus(); nta.setSelectionRange(nta.value.length, nta.value.length); composer.focus = false; }
    }
    const inp = el.querySelector('.pch-input');
    if (inp && renameFresh) { renameFresh = false; inp.focus(); inp.select(); }
    else if (inp && inpState) { inp.value = inpState.value; if (inpState.focus) { inp.focus(); inp.setSelectionRange(inpState.a, inpState.b); } }
    if (focusId) { const c = cardEl(focusId); if (c) c.focus({ preventScroll: true }); }
  }

  const autosize = (ta) => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 160) + 'px'; };
  const cardEl = (id) => el.querySelector(`.pl-card[data-id="${CSS.escape(id)}"]`);

  // ───────── форма новой задачи ─────────
  function startCompose(colId) {
    composer = { col: colId, text: '', focus: true };
    render(lastTasks);
    const f = el.querySelector('.pc-compose');
    if (f) f.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function closeCompose() { composer = null; render(lastTasks); }
  function submitCompose() {
    const ta = el.querySelector('.pc-compose textarea');
    if (!ta || !composer) return;
    const raw = ta.value.trim();
    if (!raw) { closeCompose(); return; }
    const p = parseTaskText(raw);
    const project = p.project ? svc.addProject(p.project).id : (currentProject() || '');
    ta.value = '';               // перерисовка берёт черновик из поля — очищаем и его
    composer.text = '';
    svc.addTask({ title: p.title || raw, due: p.due, time: p.time, priority: p.priority || 0, project, desc: p.desc, subtasks: [] }, { status: composer.col, top: false });
    composer.focus = true;
    const list = el.querySelector(`.pl-col[data-col="${CSS.escape(composer.col)}"] .pcl`);
    requestAnimationFrame(() => { if (list) list.scrollTop = list.scrollHeight; });
  }

  // ───────── переименование колонки ─────────
  function startRename(id) { renaming = id; renameFresh = true; render(lastTasks); }
  function commitRename(save) {
    const inp = el.querySelector('.pch-input');
    const id = renaming;
    renaming = null;
    if (save && inp && inp.value.trim()) svc.renameColumn(id, inp.value);
    else render(lastTasks);
  }

  function colMenu(anchor, id) {
    const c = store.column(id);
    if (!c) return;
    const cols = svc.columns();
    const i = cols.indexOf(c);
    openMenu(anchor, [
      { icon: 'plus', label: 'Добавить задачу', onSelect: () => startCompose(id) },
      { icon: 'pencil', label: 'Переименовать', onSelect: () => startRename(id) },
      '-',
      { icon: 'left', label: 'Сдвинуть влево', disabled: i <= 0, onSelect: () => svc.moveColumn(id, -1) },
      { icon: 'right', label: 'Сдвинуть вправо', disabled: i >= cols.length - 1, onSelect: () => svc.moveColumn(id, 1) },
      { icon: 'checkCircle', label: 'Задачи здесь выполнены', sub: 'Как в колонке «Готово»: срок не горит, счётчик — в выполненных', checked: !!c.done, onSelect: () => svc.setColumnDone(id, !c.done) },
      '-',
      ...(c.done && store.tasks().some((t) => t.status === id) ? [{ icon: 'trash', label: 'Удалить выполненные задачи', onSelect: () => svc.removeDone() }] : []),
      { icon: 'trash', label: 'Удалить колонку', disabled: cols.length <= 1, onSelect: () => svc.removeColumn(id) },
    ], { placement: 'bottom', align: 'end' });
  }

  // ───────── события ─────────
  el.addEventListener('click', (e) => {
    if (suppressClick) { e.preventDefault(); e.stopPropagation(); return; }
    const a = e.target.closest('[data-a], [data-link], .pl-card');
    if (!a) return;
    const card = e.target.closest('.pl-card');
    const colEl = e.target.closest('.pl-col');
    if (a.dataset.link != null && card) {
      const t = store.task(card.dataset.id);
      const l = t && t.links[Number(a.dataset.link)];
      if (l) links.open(l);
      return;
    }
    switch (a.dataset.a) {
      case 'done': { const t = store.task(card.dataset.id); if (t) svc.setDone(t.id, !svc.isDone(t)); return; }
      case 'col-add': case 'compose': startCompose(colEl.dataset.col); return;
      case 'compose-ok': submitCompose(); return;
      case 'compose-x': closeCompose(); return;
      case 'col-menu': colMenu(a, colEl.dataset.col); return;
      case 'col-new': { const c = svc.addColumn('Новая колонка'); startRename(c.id); el.scrollLeft = el.scrollWidth; return; }
      default: break;
    }
    if (a.classList.contains('pl-card')) open(a.dataset.id);
  });

  el.addEventListener('dblclick', (e) => {
    const n = e.target.closest('.pch-name');
    if (n) startRename(n.closest('.pl-col').dataset.col);
  });

  el.addEventListener('keydown', (e) => {
    const ta = e.target.closest('.pc-compose textarea');
    if (ta) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submitCompose(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeCompose(); }
      return;
    }
    if (e.target.closest('.pch-input')) {
      if (e.key === 'Enter') { e.preventDefault(); commitRename(true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); commitRename(false); }
      return;
    }
    const card = e.target.closest('.pl-card');
    if (!card || e.target !== card) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(card.dataset.id); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const sib = e.key === 'ArrowDown' ? card.nextElementSibling : card.previousElementSibling;
      if (sib) sib.focus();
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      // Alt+← / → — перенести в соседнюю колонку; без Alt — фокус на соседнюю колонку
      const cols = svc.columns();
      const t = store.task(card.dataset.id);
      const i = cols.findIndex((c) => c.id === t.status);
      const j = clamp(i + (e.key === 'ArrowRight' ? 1 : -1), 0, cols.length - 1);
      e.preventDefault();
      if (e.altKey && i !== j) { svc.moveTask(t.id, cols[j].id, { top: true }); requestAnimationFrame(() => { const c = cardEl(t.id); if (c) c.focus(); }); }
      else if (!e.altKey) { const f = el.querySelector(`.pl-col[data-col="${CSS.escape(cols[j].id)}"] .pl-card`); if (f) f.focus(); }
    } else if (e.key === 'Delete') { e.preventDefault(); svc.removeTasks([card.dataset.id]); }
  });
  el.addEventListener('focusout', (e) => {
    // ушли из поля названия колонки — сохраняем (commitRename сам сбрасывает renaming)
    if (e.target.closest('.pch-input')) setTimeout(() => { if (renaming) commitRename(true); }, 0);
  });
  el.addEventListener('input', (e) => { const ta = e.target.closest('.pc-compose textarea'); if (ta) autosize(ta); });
  el.addEventListener('contextmenu', (e) => {
    const card = e.target.closest('.pl-card');
    if (!card) return;
    e.preventDefault();
    cardMenu(card, card.dataset.id);
  });

  // ───────── перетаскивание карточек ─────────
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag) return;
    const card = e.target.closest('.pl-card');
    if (!card || e.target.closest('button, input, textarea, a')) return;
    drag = { id: card.dataset.id, card, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, started: false, raf: 0 };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  });

  function onMove(e) {
    if (!drag) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (!drag.started) {
      if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < DRAG_START) return;
      begin();
    }
    e.preventDefault();
    place();
  }

  function begin() {
    const r = drag.card.getBoundingClientRect();
    drag.dx = drag.x0 - r.left;
    drag.dy = drag.y0 - r.top;
    drag.ghost = drag.card.cloneNode(true);
    drag.ghost.classList.add('pl-ghost');
    drag.ghost.classList.remove('sel', 'flash');
    drag.ghost.style.width = r.width + 'px';
    document.body.appendChild(drag.ghost);
    drag.card.classList.add('dragging');
    drag.from = drag.card.closest('.pl-col').dataset.col;
    el.classList.add('is-dragging');
    document.documentElement.classList.add('pl-grabbing');
    drag.started = true;
    window.addEventListener('keydown', onKey, true);
    const tick = () => { if (!drag) return; autoScroll(); drag.raf = requestAnimationFrame(tick); };
    drag.raf = requestAnimationFrame(tick);
  }

  function colAt(x) {
    let best = null, dist = Infinity;
    for (const c of el.querySelectorAll('.pl-col')) {
      const r = c.getBoundingClientRect();
      const d = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      if (d < dist) { dist = d; best = c; }
    }
    return dist < 120 ? best : null;
  }

  function place() {
    drag.ghost.style.transform = `translate(${drag.x - drag.dx}px, ${drag.y - drag.dy}px)`;
    const col = colAt(drag.x);
    for (const c of el.querySelectorAll('.pl-col')) c.classList.toggle('drop-on', c === col);
    if (!col) return;
    const list = col.querySelector('.pcl');
    let before = null;
    for (const c of list.querySelectorAll('.pl-card:not(.dragging)')) {
      const r = c.getBoundingClientRect();
      if (drag.y < r.top + r.height / 2) { before = c; break; }
    }
    if (before) { if (drag.card.nextElementSibling !== before || drag.card.parentNode !== list) list.insertBefore(drag.card, before); }
    else if (drag.card.parentNode !== list || drag.card.nextElementSibling) list.appendChild(drag.card);
  }

  function autoScroll() {
    const r = el.getBoundingClientRect();
    let moved = false;
    if (drag.x < r.left + EDGE) { el.scrollLeft -= Math.ceil((r.left + EDGE - drag.x) / 4); moved = true; }
    else if (drag.x > r.right - EDGE) { el.scrollLeft += Math.ceil((drag.x - (r.right - EDGE)) / 4); moved = true; }
    const col = colAt(drag.x);
    if (col) {
      const list = col.querySelector('.pcl');
      const lr = list.getBoundingClientRect();
      if (drag.y < lr.top + 36 && list.scrollTop > 0) { list.scrollTop -= Math.ceil((lr.top + 36 - drag.y) / 3); moved = true; }
      else if (drag.y > lr.bottom - 36 && drag.y < lr.bottom + 60) { list.scrollTop += Math.ceil((drag.y - (lr.bottom - 36)) / 3); moved = true; }
    }
    if (moved) place();
  }

  function cleanup() {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey, true);
    if (!drag) return null;
    cancelAnimationFrame(drag.raf);
    if (drag.ghost) drag.ghost.remove();
    if (drag.card) drag.card.classList.remove('dragging');
    el.classList.remove('is-dragging');
    document.documentElement.classList.remove('pl-grabbing');
    for (const c of el.querySelectorAll('.pl-col.drop-on')) c.classList.remove('drop-on');
    const d = drag;
    drag = null;
    return d;
  }

  function onUp() {
    const d = cleanup();
    if (!d || !d.started) return;
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    const list = d.card.parentNode;
    const col = list && list.closest('.pl-col');
    if (!col) { render(lastTasks); return; }
    const next = d.card.nextElementSibling && d.card.nextElementSibling.classList.contains('pl-card') ? d.card.nextElementSibling : null;
    const prev = d.card.previousElementSibling && d.card.previousElementSibling.classList.contains('pl-card') ? d.card.previousElementSibling : null;
    const t = svc.moveTask(d.id, col.dataset.col, { before: next ? next.dataset.id : null, after: !next && prev ? prev.dataset.id : null, top: !next && !prev });
    if (!t) render(lastTasks);
    else if (d.from !== col.dataset.col && store.column(col.dataset.col).done) ctx.toast(`Задача «${taskTitle(t)}» выполнена`, { timeout: 2500 });
  }
  function onCancel() { const d = cleanup(); if (d && d.started) render(lastTasks); }
  function onKey(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    onCancel();
  }

  return {
    render,
    startCompose,
    startRename,
    cardEl,
    /** Прокрутить к карточке (доску — по горизонтали, колонку — по вертикали). */
    scrollTo(id) {
      const c = cardEl(id);
      if (c) c.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    },
    get dragging() { return !!(drag && drag.started); },
  };
}
