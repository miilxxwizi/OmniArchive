/* OmniArchive · Статистика — окно раздела.
 *
 * Сверху — таймер (как в Toggl Track): занятие, описание, проект, время и «Старт / Стоп»; под ним —
 * недавние занятия для старта одним щелчком. Ниже — «Обзор» (дашборд за день, неделю, месяц или всё
 * время), «Таймлайн» (день по часам: отрезки двигаются и растягиваются мышью, на пустом месте можно
 * протянуть новую сессию) и «Журнал» (все сессии по дням). В верхней строке приложения — «Сессия»
 * (добавить забытую) и меню. Клавиши: S — старт и стоп, N — новая сессия, ← → — соседний период
 * или день, T — сегодня.
 */
import { esc, html, prefs } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openMenu } from '../../shell/ui.js';
import { createDashboard } from './dashboard.js';
import { createTimeline } from './timeline.js';
import { createJournal } from './journal.js';
import { activityPopover, projectPopover, editEntry, manageDialog } from './dialogs.js';
import {
  PERIODS, periodRange, shiftAnchor, startOfDay, addDays, sameDay, dayTitle, fmtClock, fmtDur, hhmm, colorVar, sum, dayKey,
} from './model.js';

const VIEWS = [['overview', 'Обзор', 'stats'], ['timeline', 'Таймлайн', 'clock'], ['journal', 'Журнал', 'list']];
const EXAMPLES = ['Я начал программировать', 'Сколько времени я сегодня потратил на учёбу?', 'Добавь сессию дизайна вчера с 14 до 16'];

export function createView(host, ctx, svc) {
  const { store } = svc;
  const S = {
    view: VIEWS.some((v) => v[0] === prefs.get('stats.view', 'overview')) ? prefs.get('stats.view', 'overview') : 'overview',
    period: PERIODS.some((p) => p[0] === prefs.get('stats.period', 'week')) ? prefs.get('stats.period', 'week') : 'week',
    anchor: startOfDay(),
    day: startOfDay(),
    group: prefs.get('stats.group', 'activity') === 'project' ? 'project' : 'activity',
    focus: { activity: '', project: '' },        // «Обзор» только по одному занятию или проекту
    jf: { activity: '', project: '', q: '' },     // фильтры журнала
    draft: { activity: '', project: '', note: '' },
    hint: true, visible: false, dirty: true,
  };

  const root = html(`<div class="stats" data-view="${S.view}">
    <div class="st-top">
      <div class="st-timer">
        <button type="button" class="st-act" data-a="act" aria-haspopup="dialog"><span class="st-dotc"></span><span class="st-act-name"></span>${icon('chevron', 'i st-chev')}</button>
        <input class="st-note" maxlength="300" spellcheck="false" autocomplete="off" placeholder="Что именно делаете?" aria-label="Описание сессии">
        <button type="button" class="st-proj" data-a="proj" aria-haspopup="dialog">${icon('layers')}<span class="st-proj-name"></span></button>
        <button type="button" class="st-clock" data-a="clock"><span class="st-dot"></span><span class="st-clock-t">0:00:00</span><span class="st-clock-s"></span></button>
        <button type="button" class="st-go" data-a="go" data-kbd="S"></button>
        <button type="button" class="icon-btn st-more" data-a="more" data-tip="Ещё" aria-label="Ещё" aria-haspopup="menu">${icon('more')}</button>
      </div>
      <div class="st-quick" aria-label="Недавние занятия"></div>
    </div>
    <div class="st-bar">
      <div class="st-seg" role="tablist" aria-label="Вид">
        ${VIEWS.map(([id, label, ic]) => `<button type="button" class="st-seg-b" role="tab" data-view="${id}">${icon(ic)}<span>${label}</span></button>`).join('')}
      </div>
      <div class="st-ctl" data-for="overview">
        <div class="st-seg st-seg-sm" role="tablist" aria-label="Период">
          ${PERIODS.map(([id, label]) => `<button type="button" class="st-seg-b" role="tab" data-period="${id}">${label}</button>`).join('')}
        </div>
        <div class="st-nav">
          <button type="button" class="icon-btn" data-a="prev" data-tip="Раньше" data-kbd="←" aria-label="Раньше">${icon('left')}</button>
          <span class="st-nav-t"></span>
          <button type="button" class="icon-btn" data-a="next" data-tip="Позже" data-kbd="→" aria-label="Позже">${icon('right')}</button>
        </div>
        <button type="button" class="st-chip-btn" data-a="today" data-kbd="T">Сейчас</button>
        <button type="button" class="st-chip-btn st-focus" data-a="focus" hidden><span class="st-dotc"></span><span class="st-focus-t"></span>${icon('x')}</button>
        <button type="button" class="st-chip-btn" data-a="group" aria-haspopup="menu">${icon('layers')}<span class="st-group-t"></span>${icon('chevron', 'i st-chev')}</button>
      </div>
      <div class="st-ctl" data-for="timeline">
        <div class="st-nav">
          <button type="button" class="icon-btn" data-a="prev" data-tip="Предыдущий день" data-kbd="←" aria-label="Предыдущий день">${icon('left')}</button>
          <span class="st-nav-t"></span>
          <button type="button" class="icon-btn" data-a="next" data-tip="Следующий день" data-kbd="→" aria-label="Следующий день">${icon('right')}</button>
        </div>
        <button type="button" class="st-chip-btn" data-a="today" data-kbd="T">Сегодня</button>
      </div>
      <div class="st-ctl" data-for="journal">
        <button type="button" class="st-chip-btn" data-a="jact" aria-haspopup="menu"><span class="st-dotc"></span><span class="st-jact-t"></span>${icon('chevron', 'i st-chev')}</button>
        <button type="button" class="st-chip-btn" data-a="jproj" aria-haspopup="menu">${icon('layers')}<span class="st-jproj-t"></span>${icon('chevron', 'i st-chev')}</button>
        <label class="st-search">${icon('search')}<input type="search" placeholder="Поиск по описанию" spellcheck="false" aria-label="Поиск по сессиям"></label>
      </div>
      <span class="st-sp"></span>
      <span class="st-stat" aria-live="polite"></span>
    </div>
    <div class="st-hint" hidden></div>
    <div class="st-body">
      <div class="st-pane" data-pane="overview"></div>
      <div class="st-pane" data-pane="timeline"></div>
      <div class="st-pane" data-pane="journal"></div>
    </div>
  </div>`);
  host.appendChild(root);

  ctx.actions.innerHTML = `
    <button type="button" class="btn btn-primary btn-sm" data-a="add" data-tip="Добавить забытую сессию" data-kbd="N">${icon('plus')}Сессия</button>
    <button type="button" class="icon-btn" data-a="menu" data-tip="Ещё" aria-label="Ещё" aria-haspopup="menu">${icon('more')}</button>`;

  const $ = (s) => root.querySelector(s);
  const timerEl = $('.st-timer'), quickEl = $('.st-quick'), bar = $('.st-bar'), hintEl = $('.st-hint'), statEl = $('.st-stat');
  const actBtn = $('.st-act'), noteIn = $('.st-note'), projBtn = $('.st-proj'), clockBtn = $('.st-clock'), goBtn = $('.st-go');
  const jSearch = bar.querySelector('.st-search input');

  const pane = (id) => root.querySelector(`[data-pane="${id}"]`);
  const dashboard = createDashboard(pane('overview'), {
    svc, ctx,
    openDay: (d) => { S.day = startOfDay(d); setView('timeline'); },
    openActivity: (id) => { S.jf = { activity: id, project: '', q: '' }; jSearch.value = ''; setView('journal'); },
    openProject: (id) => { S.jf = { activity: '', project: id, q: '' }; jSearch.value = ''; setView('journal'); },
    insertExample: (t) => ctx.composer.insertText(t),
  });
  const timeline = createTimeline(pane('timeline'), {
    svc, ctx,
    edit: (id) => editEntry({ svc, ctx, entry: store.entry(id) }),
    editRunning: () => editEntry({ svc, ctx, running: true }),
    create: (start, end) => editEntry({ svc, ctx, defaults: { start, end, activity: S.draft.activity || undefined } }),
  });
  const journal = createJournal(pane('journal'), {
    svc, ctx,
    edit: (id) => editEntry({ svc, ctx, entry: store.entry(id) }),
    editRunning: () => editEntry({ svc, ctx, running: true }),
    openDay: (d) => { S.day = startOfDay(d); setView('timeline'); },
  });

  // ───────── таймер ─────────
  const draftActivity = () => {
    if (S.draft.activity && svc.activity(S.draft.activity) && !svc.activity(S.draft.activity).hidden) return S.draft.activity;
    const last = store.setting('lastActivity', '');
    if (last && svc.activity(last) && !svc.activity(last).hidden) return last;
    const r = svc.recentActivities(1)[0];
    return r ? r.id : '';
  };

  function renderTimer() {
    const t = svc.timer();
    root.classList.toggle('running', !!t);
    const aid = t ? t.activity : draftActivity();
    const a = svc.activity(aid);
    actBtn.querySelector('.st-dotc').style.setProperty('--c', a ? colorVar(a.color) : 'var(--text-3)');
    actBtn.querySelector('.st-act-name').textContent = a ? a.name : 'Выберите занятие';
    actBtn.classList.toggle('empty', !a);
    actBtn.dataset.tip = t ? 'Сменить занятие идущего таймера' : 'Занятие для таймера';
    const pid = t ? t.project : S.draft.project;
    const p = svc.project(pid);
    projBtn.querySelector('.st-proj-name').textContent = p ? p.name : 'Проект';
    projBtn.classList.toggle('on', !!p);
    projBtn.dataset.tip = p ? `Проект «${p.name}»` : 'Указать проект';
    if (document.activeElement !== noteIn) noteIn.value = t ? t.note || '' : S.draft.note;
    goBtn.innerHTML = t ? icon('stop') : icon('play');
    goBtn.classList.toggle('stop', !!t);
    goBtn.setAttribute('aria-label', t ? 'Остановить таймер' : 'Запустить таймер');
    goBtn.dataset.tip = t ? 'Остановить' : 'Запустить';
    clockBtn.disabled = !t;
    clockBtn.dataset.tip = t ? `Начало в ${hhmm(t.start)} — изменить` : '';
    tickTimer();
  }
  function tickTimer() {
    const t = svc.timer();
    const tEl = clockBtn.querySelector('.st-clock-t');
    const sEl = clockBtn.querySelector('.st-clock-s');
    if (!t) { tEl.textContent = '0:00:00'; sEl.textContent = ''; return; }
    tEl.textContent = fmtClock(Date.now() - t.start);
    sEl.textContent = t.limit ? `осталось ${fmtClock(Math.max(0, t.start + t.limit - Date.now())).replace(/^0:/, '')}` : `с ${hhmm(t.start)}`;
  }

  /** Запустить таймер из окна (занятие не выбрано — сначала выбрать). */
  function startFromBar() {
    const aid = draftActivity();
    if (!aid) {
      activityPopover(actBtn, { svc, onPick: (id) => { S.draft.activity = id; startFromBar(); } });
      return;
    }
    svc.startTimer({ activity: aid, project: S.draft.project, note: noteIn.value || S.draft.note });
    S.draft.note = '';
  }
  function toggleTimer() {
    if (svc.timer()) svc.stopAnnounced(); else startFromBar();
  }

  timerEl.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const t = svc.timer();
    if (a.dataset.a === 'go') toggleTimer();
    else if (a.dataset.a === 'act') {
      activityPopover(actBtn, {
        svc, current: t ? t.activity : draftActivity(),
        onPick: (id) => { if (svc.timer()) svc.updateTimer({ activity: id }); else { S.draft.activity = id; renderTimer(); } },
      });
    } else if (a.dataset.a === 'proj') {
      projectPopover(projBtn, {
        svc, current: t ? t.project : S.draft.project,
        onPick: (id) => { if (svc.timer()) svc.updateTimer({ project: id }); else { S.draft.project = id; renderTimer(); } },
      });
    } else if (a.dataset.a === 'clock' && t) editEntry({ svc, ctx, running: true });
    else if (a.dataset.a === 'more') timerMenu(a);
  });
  noteIn.addEventListener('change', () => { if (svc.timer()) svc.updateTimer({ note: noteIn.value }); else S.draft.note = noteIn.value; });
  noteIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (svc.timer()) { svc.updateTimer({ note: noteIn.value }); noteIn.blur(); } else { S.draft.note = noteIn.value; startFromBar(); noteIn.blur(); } }
    else if (e.key === 'Escape') { noteIn.value = svc.timer() ? svc.timer().note || '' : S.draft.note; noteIn.blur(); }
  });

  function timerMenu(anchor) {
    const t = svc.timer();
    const last = svc.lastEntry();
    openMenu(anchor, [
      ...(t ? [
        { icon: 'clock', label: 'Изменить начало…', sub: `Сейчас — ${hhmm(t.start)}`, onSelect: () => editEntry({ svc, ctx, running: true }) },
        { icon: 'trash', label: 'Сбросить таймер', sub: 'Время не сохранится', onSelect: () => {
          const x = svc.discardTimer();
          if (x) ctx.toast(`Таймер «${svc.label(x)}» сброшен — ${fmtDur(Date.now() - x.start)} не сохранено`, { action: 'Вернуть', timeout: 8000, onAction: () => { if (!svc.timer()) store.setTimer(x); } });
        } },
        '-',
      ] : last ? [{ icon: 'play', label: 'Продолжить последнее', sub: svc.label(last), onSelect: () => svc.resume(last) }, '-'] : []),
      { icon: 'plus', label: 'Добавить забытую сессию…', onSelect: () => newSession() },
      { icon: 'pencil', label: 'Занятия и проекты…', onSelect: () => manageDialog({ svc, ctx }) },
    ], { placement: 'bottom', align: 'end' });
  }

  // ───────── недавние занятия ─────────
  function renderQuick() {
    const t = svc.timer();
    let combos = svc.recentCombos(6);
    if (!combos.length) combos = svc.recentActivities(6).map((a) => ({ activity: a.id, project: '', note: '' }));
    quickEl.hidden = !combos.length;
    quickEl.innerHTML = combos.map((c, i) => {
      const a = svc.activity(c.activity);
      if (!a) return '';
      const live = t && t.activity === c.activity && (t.project || '') === (c.project || '') && (t.note || '') === (c.note || '');
      const p = svc.project(c.project);
      return `<button type="button" class="st-qc${live ? ' live' : ''}" data-i="${i}" ${live ? 'disabled' : ''} data-tip="${live ? 'Идёт сейчас' : `Запустить${c.note ? ` — ${esc(c.note)}` : ''}`}">` +
        `${live ? '<span class="st-dot"></span>' : icon('play', 'i st-qc-play')}<span class="st-dotc" style="--c:${colorVar(a.color)}"></span>` +
        `<span class="st-qc-t">${esc(a.name)}${p ? `<i> · ${esc(p.name)}</i>` : ''}${c.note ? `<i> — ${esc(c.note)}</i>` : ''}</span></button>`;
    }).join('');
    quickEl._combos = combos;
  }
  quickEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-i]');
    if (!b || b.disabled) return;
    const c = quickEl._combos[+b.dataset.i];
    if (c) svc.startTimer({ activity: c.activity, project: c.project, note: c.note });
  });

  // ───────── строка вида ─────────
  function renderBar() {
    root.dataset.view = S.view;
    for (const b of bar.querySelectorAll('.st-seg-b[data-view]')) { const on = b.dataset.view === S.view; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); }
    for (const c of bar.querySelectorAll('.st-ctl')) c.hidden = c.dataset.for !== S.view;
    const now = new Date();
    if (S.view === 'overview') {
      for (const b of bar.querySelectorAll('[data-period]')) { const on = b.dataset.period === S.period; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); }
      const r = periodRange(S.period, S.anchor, { first: svc.firstStart() });
      const ctl = bar.querySelector('[data-for="overview"]');
      ctl.querySelector('.st-nav').hidden = S.period === 'all';
      ctl.querySelector('.st-nav-t').textContent = r.title;
      ctl.querySelector('[data-a="next"]').disabled = r.to > Date.now();
      const current = S.period === 'all' || (Date.now() >= r.from && Date.now() < r.to);
      ctl.querySelector('[data-a="today"]').hidden = current;
      const f = ctl.querySelector('[data-a="focus"]');
      const fa = svc.activity(S.focus.activity), fp = svc.project(S.focus.project);
      f.hidden = !(fa || fp);
      if (fa || fp) {
        f.querySelector('.st-dotc').style.setProperty('--c', fa ? colorVar(fa.color) : 'var(--text-3)');
        f.querySelector('.st-focus-t').textContent = fa ? fa.name : `Проект «${fp.name}»`;
        f.dataset.tip = 'Показать все занятия';
      }
      ctl.querySelector('.st-group-t').textContent = S.group === 'project' ? 'По проектам' : 'По занятиям';
      ctl.querySelector('[data-a="group"]').hidden = !!(fa || fp) || !store.projects().length;
      statEl.textContent = '';
    } else if (S.view === 'timeline') {
      const ctl = bar.querySelector('[data-for="timeline"]');
      ctl.querySelector('.st-nav-t').textContent = dayTitle(S.day, now);
      ctl.querySelector('[data-a="next"]').disabled = sameDay(S.day, now);
      ctl.querySelector('[data-a="today"]').hidden = sameDay(S.day, now);
      const total = sum(svc.entriesLive(), +S.day, +addDays(S.day, 1));
      statEl.textContent = total ? `Всего за день: ${fmtDur(total)}` : '';
    } else {
      const ctl = bar.querySelector('[data-for="journal"]');
      const a = svc.activity(S.jf.activity), p = svc.project(S.jf.project);
      const ab = ctl.querySelector('[data-a="jact"]');
      ab.querySelector('.st-dotc').style.setProperty('--c', a ? colorVar(a.color) : 'transparent');
      ab.querySelector('.st-dotc').hidden = !a;
      ab.querySelector('.st-jact-t').textContent = a ? a.name : 'Все занятия';
      ab.classList.toggle('on', !!a);
      const pb = ctl.querySelector('[data-a="jproj"]');
      pb.querySelector('.st-jproj-t').textContent = p ? p.name : S.jf.project === '-' ? 'Без проекта' : 'Все проекты';
      pb.classList.toggle('on', !!S.jf.project);
      pb.hidden = !store.projects().length;
    }
  }

  function renderHint() {
    const show = S.hint && !store.entries().length && !svc.timer();
    hintEl.hidden = !show;
    if (!show || hintEl.firstChild) return;
    hintEl.innerHTML = `<span class="st-hint-ic">${icon('spark')}</span><div class="st-hint-text"><b>Таймер можно запускать голосом или текстом в ИИ-панели внизу — из любого раздела</b>` +
      `<span class="st-hint-ex">${EXAMPLES.map((x) => `<button type="button" class="st-hint-q" data-ex="${esc(x)}">«${esc(x)}»</button>`).join('')}</span></div>` +
      `<button type="button" class="icon-btn" data-a="hint-x" aria-label="Скрыть подсказку">${icon('x')}</button>`;
  }
  hintEl.addEventListener('click', (e) => {
    const q = e.target.closest('[data-ex]');
    if (q) { ctx.composer.insertText(q.dataset.ex); return; }
    if (e.target.closest('[data-a="hint-x"]')) { S.hint = false; renderHint(); }
  });

  // ───────── отрисовка ─────────
  let timer = 0;
  function schedule() {
    if (!S.visible) { S.dirty = true; return; }
    clearTimeout(timer);
    timer = setTimeout(renderAll, 40);
  }
  function renderPane() {
    if (S.view === 'overview') dashboard.render({ period: S.period, anchor: S.anchor, group: S.group, focus: S.focus });
    else if (S.view === 'timeline') timeline.render(S.day);
    else journal.render(S.jf);
  }
  function renderAll() {
    clearTimeout(timer);
    S.dirty = false;
    measure();
    renderTimer();
    renderQuick();
    renderBar();
    renderHint();
    renderPane();
  }

  function setView(v) {
    if (!VIEWS.some((x) => x[0] === v)) return;
    S.view = v;
    prefs.set('stats.view', v);
    renderAll();
  }
  function setPeriod(p) {
    S.period = p;
    prefs.set('stats.period', p);
    renderAll();
  }
  function shift(dir) {
    if (S.view === 'overview') {
      if (S.period === 'all') return;
      const next = shiftAnchor(S.period, S.anchor, dir);
      if (dir > 0 && periodRange(S.period, next).from > Date.now()) return;
      S.anchor = next;
    } else if (S.view === 'timeline') {
      const next = addDays(S.day, dir);
      if (next > new Date()) return;
      S.day = next;
    } else return;
    renderAll();
  }
  function today() {
    S.anchor = startOfDay();
    S.day = startOfDay();
    renderAll();
  }

  bar.addEventListener('click', (e) => {
    // у корня раздела тоже есть data-view — ищем только кнопки строки
    const v = e.target.closest('.st-seg-b[data-view]');
    if (v) { setView(v.dataset.view); return; }
    const p = e.target.closest('.st-seg-b[data-period]');
    if (p) { setPeriod(p.dataset.period); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const act = a.dataset.a;
    if (act === 'prev') shift(-1);
    else if (act === 'next') shift(1);
    else if (act === 'today') today();
    else if (act === 'focus') { S.focus = { activity: '', project: '' }; renderAll(); }
    else if (act === 'group') {
      openMenu(a, [
        { label: 'По занятиям', checked: S.group === 'activity', onSelect: () => { S.group = 'activity'; prefs.set('stats.group', 'activity'); renderAll(); } },
        { label: 'По проектам', checked: S.group === 'project', onSelect: () => { S.group = 'project'; prefs.set('stats.group', 'project'); renderAll(); } },
      ], { placement: 'bottom', align: 'start' });
    } else if (act === 'jact') {
      openMenu(a, [
        { label: 'Все занятия', checked: !S.jf.activity, onSelect: () => { S.jf.activity = ''; renderAll(); } },
        ...store.activities().map((x) => ({ label: x.name + (x.hidden ? ' (скрыто)' : ''), checked: S.jf.activity === x.id, onSelect: () => { S.jf.activity = x.id; renderAll(); } })),
      ], { placement: 'bottom', align: 'start' });
    } else if (act === 'jproj') {
      openMenu(a, [
        { label: 'Все проекты', checked: !S.jf.project, onSelect: () => { S.jf.project = ''; renderAll(); } },
        ...store.projects().map((x) => ({ icon: 'layers', label: x.name, checked: S.jf.project === x.id, onSelect: () => { S.jf.project = x.id; renderAll(); } })),
        { icon: 'off', label: 'Без проекта', checked: S.jf.project === '-', onSelect: () => { S.jf.project = '-'; renderAll(); } },
      ], { placement: 'bottom', align: 'start' });
    }
  });
  let qTimer = 0;
  jSearch.addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(() => { S.jf.q = jSearch.value; renderAll(); }, 150); });
  jSearch.addEventListener('keydown', (e) => { if (e.key === 'Escape' && jSearch.value) { e.preventDefault(); jSearch.value = ''; S.jf.q = ''; renderAll(); } });

  // ───────── верхняя строка ─────────
  function newSession() {
    const day = S.view === 'timeline' ? S.day : startOfDay();
    const t = svc.timer();
    // по умолчанию — час перед текущим моментом (или перед таймером), в прошлом дне — после последней сессии
    let end = sameDay(day, new Date()) ? (t ? t.start : Date.now()) : +new Date(day.getFullYear(), day.getMonth(), day.getDate(), 18);
    if (!sameDay(day, new Date())) {
      const last = store.entries().filter((e) => e.start >= +day && e.start < +addDays(day, 1)).reduce((m, e) => Math.max(m, e.end), 0);
      if (last) end = Math.min(last + 3600e3, +addDays(day, 1) - 60e3);
    }
    end = Math.floor(end / 300e3) * 300e3;
    editEntry({ svc, ctx, defaults: { start: end - 3600e3, end, activity: draftActivity() || undefined } });
  }
  ctx.actions.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'add') newSession();
    else if (a.dataset.a === 'menu') {
      openMenu(a, [
        { icon: 'pencil', label: 'Занятия и проекты…', onSelect: () => manageDialog({ svc, ctx }) },
        { icon: 'download', label: 'Экспорт журнала в CSV', sub: 'Файл сохранится в Проводник', disabled: !store.entries().length, onSelect: () => svc.exportCsv() },
      ], { placement: 'bottom', align: 'end' });
    }
  });

  // ───────── клавиши ─────────
  document.addEventListener('keydown', (e) => {
    if (!ctx.canHandleKey(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'KeyS') { e.preventDefault(); toggleTimer(); }
    else if (e.code === 'KeyN') { e.preventDefault(); newSession(); }
    else if (e.code === 'KeyT') { e.preventDefault(); today(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); shift(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); shift(1); }
  });

  // ───────── изменения ─────────
  store.on(() => schedule());
  svc.on('timer', () => schedule());
  svc.on('app', () => { if (S.view === 'overview') schedule(); });
  let ticks = 0, todayKey = dayKey(new Date());
  svc.on('tick', () => {
    // полночь: открытые «сегодня» и текущий период сдвигаются на новый день
    const k = dayKey(new Date());
    if (k !== todayKey) {
      const prev = todayKey;
      todayKey = k;
      if (dayKey(S.day) === prev) S.day = startOfDay();
      if (dayKey(S.anchor) === prev) S.anchor = startOfDay();
      schedule();
    }
    if (!S.visible) return;
    tickTimer();
    ticks++;
    if (S.view === 'timeline') timeline.tick();
    // итоги с идущим таймером обновляются раз в полминуты
    if (svc.timer() && ticks % 30 === 0 && S.view !== 'timeline') renderPane();
  });
  // ширина области: графики перерисовываются, узкая — компактная раскладка (в скрытой панели превью
  // ResizeObserver молчит — меряем ещё и при отрисовке)
  let lastW = 0, rTimer = 0;
  function measure() {
    const w = root.clientWidth;
    if (!w) return;
    root.classList.toggle('narrow', w < 760);
  }
  new ResizeObserver(() => {
    measure();
    const w = root.clientWidth;
    if (!w || Math.abs(w - lastW) < 8) return;
    lastW = w;
    clearTimeout(rTimer);
    rTimer = setTimeout(() => { if (S.visible && S.view === 'overview') dashboard.resize(); }, 120);
  }).observe(root);
  window.addEventListener('resize', measure);

  renderAll();

  return {
    show() {
      S.visible = true;
      if (S.dirty) renderAll(); else { tickTimer(); if (S.view === 'timeline') timeline.tick(); }
    },
    hide() {
      S.visible = false;
      store.flush();
    },
    /** Показать: { view, period, anchor, day, activity, project, edit, flash }. */
    reveal(o = {}) {
      if (o.period && PERIODS.some((p) => p[0] === o.period)) { S.period = o.period; prefs.set('stats.period', o.period); }
      if (o.anchor) S.anchor = startOfDay(o.anchor);
      if (o.day) S.day = startOfDay(o.day);
      if (o.activity !== undefined || o.project !== undefined) S.focus = { activity: o.activity || '', project: o.project || '' };
      if (o.view) { S.view = o.view; prefs.set('stats.view', o.view); }
      else if (o.day) S.view = 'timeline';
      renderAll();
      if (o.flash) { timeline.flash(o.flash); journal.flash(o.flash); }
      if (o.edit && store.entry(o.edit)) setTimeout(() => editEntry({ svc, ctx, entry: store.entry(o.edit) }), 60);
    },
  };
}
