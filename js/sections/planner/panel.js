/* OmniArchive · Планы и задачи — панель задачи справа от доски или списка.
 *
 * Название, колонка, срок (быстрые варианты, дата и время), приоритет, проект, описание, чек-лист
 * подзадач и материалы — файлы Проводника, заметки, материалы Архива и чаты, которые открываются
 * в один клик. «Разбить на подзадачи» — чек-лист от локальной модели: шаги появляются по мере
 * печати; без модели подзадачи берутся из списка в описании.
 * Правки записываются сами (после короткой паузы); Esc закрывает панель.
 */
import { esc, html } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openMenu, openPopover } from '../../shell/ui.js';
import { progress, PRIORITIES, prioLabel, newSubtask, cleanText, MAX_SUBTASKS } from './model.js';
import { dueInfo, quickDues, fromIso, normTime } from './dates.js';
import { source } from './links.js';
import { prioIcon } from './look.js';

const SAVE_DELAY = 300;
const fullDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const SOURCE_LABEL = { manual: '', ai: 'из ИИ-панели', drop: 'из перетащенных файлов' };

export function createPanel(el, { svc, ctx, close, askName, openTask }) {
  const { store, links } = svc;
  let id = null;
  const timers = new Map();
  let subsDirty = false;

  el.innerHTML = `
    <div class="pp-head">
      <button type="button" class="pp-status" data-a="status" aria-haspopup="menu"><span class="pps-ic"></span><span class="pps-name"></span>${icon('chevron', 'i pps-chev')}</button>
      <span class="pp-sp"></span>
      <button type="button" class="icon-btn" data-a="menu" data-tip="Ещё" aria-label="Действия с задачей" aria-haspopup="menu">${icon('more')}</button>
      <button type="button" class="icon-btn" data-a="close" data-tip="Закрыть" data-kbd="Esc" aria-label="Закрыть">${icon('x')}</button>
    </div>
    <div class="pp-scroll" data-dropzone>
      <textarea class="pp-title" rows="1" maxlength="300" placeholder="Название задачи" aria-label="Название задачи" spellcheck="true"></textarea>
      <div class="pp-props">
        <span class="pp-k">${icon('calendar')}Срок</span><div class="pp-v"><button type="button" class="pp-pill" data-a="due" aria-haspopup="dialog"></button></div>
        <span class="pp-k">${icon('flag')}Приоритет</span><div class="pp-v"><button type="button" class="pp-pill" data-a="prio" aria-haspopup="menu"></button></div>
        <span class="pp-k">${icon('layers')}Проект</span><div class="pp-v"><button type="button" class="pp-pill" data-a="project" aria-haspopup="menu"></button></div>
      </div>
      <section class="pp-sec">
        <h3 class="pp-h">Описание</h3>
        <textarea class="pp-desc" rows="2" maxlength="20000" placeholder="Подробности, ссылки, критерии готовности…" aria-label="Описание" spellcheck="true"></textarea>
      </section>
      <section class="pp-sec">
        <div class="pp-sh"><h3 class="pp-h">Подзадачи</h3><span class="pp-progress"></span><span class="pp-sp"></span>
          <button type="button" class="btn btn-quiet btn-sm pp-split" data-a="split">${icon('spark')}<span>Разбить на подзадачи</span></button></div>
        <div class="pp-bar" hidden><i></i></div>
        <ul class="pp-subs"></ul>
        <div class="pp-ai" hidden></div>
        <label class="pp-subadd">${icon('plus')}<input type="text" maxlength="300" placeholder="Добавить подзадачу" aria-label="Новая подзадача"></label>
      </section>
      <section class="pp-sec">
        <div class="pp-sh"><h3 class="pp-h">Материалы</h3><span class="pp-count"></span><span class="pp-sp"></span>
          <button type="button" class="btn btn-quiet btn-sm" data-a="attach">${icon('paperclip')}<span>Прикрепить</span></button></div>
        <div class="pp-links"></div>
      </section>
      <p class="pp-foot"></p>
    </div>`;

  const $ = (s) => el.querySelector(s);
  const titleEl = $('.pp-title'), descEl = $('.pp-desc'), subsEl = $('.pp-subs'), aiEl = $('.pp-ai'), addEl = $('.pp-subadd input');
  const linksEl = $('.pp-links'), footEl = $('.pp-foot'), barEl = $('.pp-bar'), progEl = $('.pp-progress');
  const task = () => (id ? store.task(id) : null);
  const autosize = (ta, max = 400) => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight + 2, max) + 'px'; };

  // ───────── отрисовка ─────────
  function update() {
    const t = task();
    if (!t) return;
    const done = svc.isDone(t);
    const col = svc.colOf(t);
    el.classList.toggle('is-done', done);
    $('.pps-ic').innerHTML = icon(done ? 'checkCircle' : 'circle');
    $('.pps-name').textContent = col.name;
    if (document.activeElement !== titleEl) { titleEl.value = t.title; autosize(titleEl, 200); }
    if (document.activeElement !== descEl) { descEl.value = t.desc || ''; autosize(descEl); }
    // свойства
    const d = dueInfo(t.due, t.time, { done });
    const dueBtn = $('[data-a="due"]');
    dueBtn.innerHTML = d ? `<span data-tone="${d.tone}">${esc(d.text)}</span>` : '<span class="pp-none">Без срока</span>';
    dueBtn.title = d ? d.title : 'Поставить срок';
    $('[data-a="prio"]').innerHTML = `${prioIcon(t.priority)}<span${t.priority ? '' : ' class="pp-none"'}>${esc(prioLabel(t.priority))}</span>`;
    const pn = svc.projectName(t);
    $('[data-a="project"]').innerHTML = pn ? `<span>${esc(pn)}</span>` : '<span class="pp-none">Без проекта</span>';
    renderSubs();
    renderAI();
    renderLinks();
    const created = fullDate.format(new Date(t.created));
    const src = SOURCE_LABEL[t.source] || '';
    footEl.textContent = `Создана ${created}${src ? ` · ${src}` : ''}${t.updated - t.created > 60e3 ? ` · изменена ${fullDate.format(new Date(t.updated))}` : ''}`;
  }

  function renderSubs() {
    const t = task();
    if (!t) return;
    const { n, d } = progress(t);
    progEl.textContent = n ? `${d} из ${n}` : '';
    barEl.hidden = !n;
    barEl.firstElementChild.style.width = n ? `${(d / n) * 100}%` : '0';
    // пока правится текст подзадачи, список не перестраиваем — после ухода из него
    if (subsEl.contains(document.activeElement)) { subsDirty = true; return; }
    subsDirty = false;
    subsEl.innerHTML = t.subtasks.map((s) => `<li class="pp-sub${s.done ? ' done' : ''}" data-sid="${s.id}">` +
      `<button type="button" class="pp-sc${s.done ? ' on' : ''}" data-a="sub-toggle" aria-label="${s.done ? 'Отметить невыполненной' : 'Отметить выполненной'}">${icon(s.done ? 'checkCircle' : 'circle')}</button>` +
      `<textarea class="pp-st" rows="1" maxlength="300" aria-label="Подзадача">${esc(s.text)}</textarea>` +
      `<button type="button" class="icon-btn pp-sx" data-a="sub-del" aria-label="Удалить подзадачу" data-tip="Удалить">${icon('x')}</button></li>`).join('');
    for (const ta of subsEl.querySelectorAll('.pp-st')) autosize(ta, 160);
    addEl.disabled = t.subtasks.length >= MAX_SUBTASKS;
  }

  function renderAI() {
    const job = id ? svc.splitJob(id) : null;
    const btn = $('[data-a="split"]');
    btn.disabled = !!job;
    btn.querySelector('span').textContent = task() && task().subtasks.length ? 'Дополнить шагами' : 'Разбить на подзадачи';
    btn.dataset.tip = ctx.ai.ready ? 'Чек-лист напишет локальная модель' : 'Без модели — из списка в описании; по смыслу разбивает локальная модель';
    aiEl.hidden = !job;
    if (!job) { aiEl.innerHTML = ''; return; }
    aiEl.innerHTML = `<div class="ppa-head"><span class="spinner"></span><span>${job.items.length ? 'Модель пишет шаги…' : 'Модель читает задачу…'}</span>` +
      '<button type="button" class="btn btn-quiet btn-sm" data-a="split-stop">Стоп</button></div>' +
      (job.items.length ? `<ul class="ppa-list">${job.items.map((s) => `<li>${icon('circle')}<span>${esc(s)}</span></li>`).join('')}</ul>` : '');
  }

  function renderLinks() {
    const t = task();
    if (!t) return;
    $('.pp-count').textContent = t.links.length ? String(t.links.length) : '';
    if (!t.links.length) {
      linksEl.innerHTML = '<p class="pp-empty">Прикрепите файлы Проводника, заметки, материалы Архива или чаты — они откроются отсюда в один клик. Файлы с компьютера можно перетащить прямо сюда.</p>';
      return;
    }
    linksEl.innerHTML = t.links.map((l, i) => {
      const r = links.resolve(l);
      const src = source(l.section);
      const sub = r.missing ? 'удалено из раздела' : r.pending ? 'раздел загружается…' : r.sub;
      return `<div class="pp-link${r.missing ? ' missing' : ''}" data-i="${i}">` +
        `<button type="button" class="ppl-main" data-a="link-open" title="${esc(r.missing ? 'Объект удалён' : `Открыть в разделе «${src ? src.title : ''}»`)}">` +
        `<span class="ppl-ic">${icon(r.icon || (src && src.icon) || 'file')}</span>` +
        `<span class="ppl-text"><b>${esc(r.title)}</b><span>${esc(src ? src.title : '')}${sub ? ` · ${esc(sub)}` : ''}</span></span></button>` +
        (l.section === 'explorer' && !r.missing && links.canRun(l) ? `<button type="button" class="icon-btn" data-a="link-run" data-tip="Открыть в программе" aria-label="Открыть файл в программе">${icon('external')}</button>` : '') +
        `<button type="button" class="icon-btn" data-a="link-del" data-tip="Открепить" aria-label="Открепить">${icon('x')}</button></div>`;
    }).join('');
  }

  // ───────── правки ─────────
  function later(key, fn) {
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => { timers.delete(key); fn(); }, SAVE_DELAY));
  }
  function flush() {
    for (const [k, t] of timers) { clearTimeout(t); timers.delete(k); }
    saveTitle();
    saveDesc();
    saveSubTexts();
  }
  function saveTitle() {
    const t = task();
    if (!t) return;
    const v = titleEl.value.replace(/\s+/g, ' ').trim();
    if (v !== t.title) svc.updateTask(t.id, { title: v });
  }
  function saveDesc() {
    const t = task();
    if (!t) return;
    const v = descEl.value.replace(/\s+$/, '');
    if (v !== (t.desc || '')) svc.updateTask(t.id, { desc: v });
  }
  function saveSubTexts() {
    const t = task();
    if (!t) return;
    let changed = false;
    const list = t.subtasks.map((s) => {
      const ta = subsEl.querySelector(`[data-sid="${CSS.escape(s.id)}"] .pp-st`);
      const v = ta ? cleanText(ta.value) : s.text;
      if (v !== s.text) { changed = true; return { ...s, text: v }; }
      return s;
    });
    if (changed) svc.updateTask(t.id, { subtasks: list });
  }
  function setSubs(list, focusSid = null, atEnd = true) {
    const t = task();
    if (!t) return;
    if (document.activeElement && subsEl.contains(document.activeElement)) document.activeElement.blur();
    subsDirty = true;
    svc.updateTask(t.id, { subtasks: list });
    renderSubs();
    if (focusSid) {
      const ta = subsEl.querySelector(`[data-sid="${CSS.escape(focusSid)}"] .pp-st`);
      if (ta) { ta.focus(); const p = atEnd ? ta.value.length : 0; ta.setSelectionRange(p, p); }
    }
  }

  titleEl.addEventListener('input', () => { autosize(titleEl, 200); later('title', saveTitle); });
  titleEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); titleEl.blur(); }
  });
  titleEl.addEventListener('blur', () => { clearTimeout(timers.get('title')); saveTitle(); });
  descEl.addEventListener('input', () => { autosize(descEl); later('desc', saveDesc); });
  descEl.addEventListener('blur', () => { clearTimeout(timers.get('desc')); saveDesc(); });

  subsEl.addEventListener('input', (e) => {
    const ta = e.target.closest('.pp-st');
    if (!ta) return;
    autosize(ta, 160);
    later('subs', saveSubTexts);
  });
  subsEl.addEventListener('keydown', (e) => {
    const ta = e.target.closest('.pp-st');
    if (!ta) return;
    const t = task();
    const li = ta.closest('.pp-sub');
    const i = t.subtasks.findIndex((s) => s.id === li.dataset.sid);
    if (i < 0) return;
    if (e.key === 'Enter' && !e.isComposing) {
      // Enter — новая подзадача ниже (текст после курсора переходит в неё)
      e.preventDefault();
      if (t.subtasks.length >= MAX_SUBTASKS) return;
      const head = cleanText(ta.value.slice(0, ta.selectionStart)), tail = cleanText(ta.value.slice(ta.selectionEnd));
      const list = t.subtasks.map((s) => ({ ...s }));
      list[i].text = head || list[i].text;
      const ns = newSubtask(tail);
      list.splice(i + 1, 0, ns);
      setSubs(list, ns.id, false);
    } else if (e.key === 'Backspace' && !ta.value && !e.repeat) {
      e.preventDefault();
      const list = t.subtasks.filter((s) => s.id !== li.dataset.sid);
      setSubs(list, list[i - 1] ? list[i - 1].id : null);
      if (!list[i - 1]) addEl.focus();
    } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const j = i + (e.key === 'ArrowUp' ? -1 : 1);
      if (j < 0 || j >= t.subtasks.length) return;
      saveSubTexts();
      const list = store.task(id).subtasks.map((s) => ({ ...s }));
      const [s] = list.splice(i, 1);
      list.splice(j, 0, s);
      setSubs(list, s.id);
    } else if (e.key === 'ArrowDown' && !e.altKey && ta.selectionStart === ta.value.length) {
      const next = li.nextElementSibling;
      e.preventDefault();
      if (next) next.querySelector('.pp-st').focus(); else addEl.focus();
    } else if (e.key === 'ArrowUp' && !e.altKey && ta.selectionStart === 0) {
      const prev = li.previousElementSibling;
      if (prev) { e.preventDefault(); prev.querySelector('.pp-st').focus(); }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      ta.blur();
    }
  });
  subsEl.addEventListener('focusout', () => {
    setTimeout(() => {
      if (subsEl.contains(document.activeElement)) return;
      saveSubTexts();
      if (subsDirty) renderSubs();
    }, 0);
  });

  addEl.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); addEl.value = ''; addEl.blur(); return; }
    if (e.key === 'ArrowUp') { const last = subsEl.querySelector('.pp-sub:last-child .pp-st'); if (last) { e.preventDefault(); last.focus(); } return; }
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    const v = cleanText(addEl.value);
    if (!v || !id) return;
    svc.addSubtasks(id, [v]);
    addEl.value = '';
  });

  // ───────── кнопки ─────────
  el.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (!a || !id) return;
    const t = task();
    if (!t) return;
    const linkRow = a.closest('.pp-link');
    const l = linkRow ? t.links[Number(linkRow.dataset.i)] : null;
    switch (a.dataset.a) {
      case 'close': close(); break;
      case 'status': statusMenu(a, t); break;
      case 'menu': taskMenu(a, t); break;
      case 'due': duePopover(a, t); break;
      case 'prio': prioMenu(a, t); break;
      case 'project': projectMenu(a, t); break;
      case 'split': flush(); svc.split(t.id); break;
      case 'split-stop': svc.stopSplit(t.id); break;
      case 'attach': svc.pickLinks(t.id); break;
      case 'sub-toggle': {
        const sid = a.closest('.pp-sub').dataset.sid;
        saveSubTexts();
        setSubs(store.task(id).subtasks.map((s) => (s.id === sid ? { ...s, done: !s.done } : s)));
        break;
      }
      case 'sub-del': {
        const sid = a.closest('.pp-sub').dataset.sid;
        saveSubTexts();
        setSubs(store.task(id).subtasks.filter((s) => s.id !== sid));
        break;
      }
      case 'link-open': if (l) links.open(l); break;
      case 'link-run': if (l) links.run(l); break;
      case 'link-del': if (l) svc.detach(t.id, l.section, l.id); break;
      default: break;
    }
  });

  function statusMenu(anchor, t) {
    openMenu(anchor, svc.columns().map((c) => ({
      icon: c.done ? 'checkCircle' : 'circle', label: c.name, checked: c.id === t.status,
      onSelect: () => { if (c.done) svc.setDone(t.id, true); else svc.moveTask(t.id, c.id, { top: true }); },
    })), { placement: 'bottom', align: 'start' });
  }
  function prioMenu(anchor, t) {
    const list = PRIORITIES.map((p) => ({ label: p.label, checked: p.v === t.priority, onSelect: () => svc.updateTask(t.id, { priority: p.v }) }));
    const pop = openMenu(anchor, list, { placement: 'bottom', align: 'start' });
    // значки приоритета у пунктов
    pop.el.querySelectorAll('.menu-item').forEach((b, i) => b.insertAdjacentHTML('afterbegin', prioIcon(PRIORITIES[i].v)));
  }
  function projectMenu(anchor, t) {
    openMenu(anchor, [
      ...store.projects().map((p) => ({ icon: 'layers', label: p.name, checked: p.id === t.project, onSelect: () => svc.updateTask(t.id, { project: p.id }) })),
      { icon: 'off', label: 'Без проекта', checked: !t.project, onSelect: () => svc.updateTask(t.id, { project: '' }) },
      '-',
      { icon: 'plus', label: 'Новый проект…', onSelect: async () => { const n = await askName({ title: 'Новый проект', placeholder: 'Название проекта' }); if (n) svc.updateTask(t.id, { project: svc.addProject(n).id }); } },
    ], { placement: 'bottom', align: 'start' });
  }
  function taskMenu(anchor, t) {
    openMenu(anchor, [
      { icon: 'copy', label: 'Дублировать', onSelect: () => { flush(); const c = svc.duplicate(t.id); if (c) openTask(c.id); } },
      { icon: 'paperclip', label: 'Прикрепить материалы…', onSelect: () => svc.pickLinks(t.id) },
      '-',
      { icon: 'trash', label: 'Удалить задачу', onSelect: () => { flush(); svc.removeTasks([t.id]); } },
    ], { placement: 'bottom', align: 'end' });
  }

  function duePopover(anchor, t) {
    const box = html(`<div class="pl-duepop">
      <div class="pdp-quick">${quickDues().map((q) => `<button type="button" class="pdp-q" data-date="${q.date}"><span>${esc(q.label)}</span><i>${esc(q.sub)}</i></button>`).join('')}</div>
      <div class="pdp-row"><label class="pdp-f"><span>Дата</span><input type="date" class="pdp-date"></label>
        <label class="pdp-f"><span>Время</span><input type="time" class="pdp-time"></label></div>
      <div class="pdp-foot"><button type="button" class="btn btn-quiet btn-sm" data-d="clear">Убрать срок</button><span class="pp-sp"></span>
        <button type="button" class="btn btn-primary btn-sm" data-d="ok">Готово</button></div></div>`);
    const dateIn = box.querySelector('.pdp-date'), timeIn = box.querySelector('.pdp-time');
    dateIn.value = t.due || '';
    timeIn.value = normTime(t.time);
    for (const q of box.querySelectorAll('.pdp-q')) q.classList.toggle('on', q.dataset.date === t.due);
    const pop = openPopover(anchor, box, { placement: 'bottom', align: 'start', className: 'pl-pop' });
    const apply = (date, time) => svc.updateTask(t.id, { due: fromIso(date) ? date : '', time: fromIso(date) ? normTime(time) : '' });
    box.addEventListener('click', (e) => {
      const q = e.target.closest('.pdp-q');
      if (q) { apply(q.dataset.date, timeIn.value); pop.close(); return; }
      const d = e.target.closest('[data-d]');
      if (!d) return;
      if (d.dataset.d === 'clear') apply('', '');
      else apply(dateIn.value, timeIn.value);
      pop.close();
    });
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); apply(dateIn.value, timeIn.value); pop.close(); } });
    setTimeout(() => (box.querySelector('.pdp-q.on') || box.querySelector('.pdp-q')).focus(), 20);
  }

  // Esc закрывает панель (если не правится поле — тогда сначала снимаем фокус)
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    const ed = document.activeElement;
    if (ed && el.contains(ed) && /^(INPUT|TEXTAREA)$/.test(ed.tagName)) { e.preventDefault(); ed.blur(); return; }
    e.preventDefault();
    close();
  });

  function open(taskId, { focusTitle = false } = {}) {
    if (id && id !== taskId) flush();
    id = taskId;
    el.hidden = false;
    subsDirty = false;
    subsEl.innerHTML = '';
    if (document.activeElement && el.contains(document.activeElement)) document.activeElement.blur();
    update();
    $('.pp-scroll').scrollTop = 0;
    svc.touchLast(taskId);
    if (focusTitle) setTimeout(() => { titleEl.focus(); titleEl.setSelectionRange(titleEl.value.length, titleEl.value.length); }, 30);
  }

  return {
    get id() { return id; },
    open,
    /** Закрыть: несохранённое — записать; пустой черновик — убрать. */
    hide() {
      if (!id) return;
      flush();
      const was = id;
      id = null;
      el.hidden = true;
      svc.dropIfBlank(was);
    },
    update() { if (id && !task()) { const was = id; id = null; el.hidden = true; return was; } update(); return null; },
    renderAI() { if (id) { renderAI(); renderSubs(); } },
    flush,
    focusTitle() { titleEl.focus(); },
  };
}
