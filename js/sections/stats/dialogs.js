/* OmniArchive · Статистика — окна и всплывающие списки: выбор занятия и проекта, сессия (добавить
 * забытую или поправить время), «Занятия и проекты» (названия, цвета, скрытие, удаление, слияние).
 * Классы: .stats-dlg — окна, .stats-pop — всплывающие списки (они живут в body, вне раздела).
 */
import { esc, html } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openDialog, openPopover, confirmDialog } from '../../shell/ui.js';
import {
  norm, cleanName, colorVar, COLORS, fmtDur, fmtHM, parseDurInput, hhmm, dayKey, fromDayKey, addDays,
  periodRange, sum, DAY, MAX_ENTRY, stems, sameStem, dayTitle,
} from './model.js';

// ───────── список с поиском (занятия, проекты) ─────────
/**
 * items: [{ id, name, color, sub }]; current — id выбранного; create — подпись строки «создать» или null.
 * → { el, focus() }. onPick(id), onCreate(name).
 */
function searchList({ items, current = '', placeholder = 'Найти', create = 'Создать', none = null, onPick, onCreate }) {
  const el = html(`<div class="st-pick">
    <label class="st-pick-search">${icon('search')}<input type="search" placeholder="${esc(placeholder)}" spellcheck="false" aria-label="${esc(placeholder)}"></label>
    <div class="st-pick-list" role="listbox"></div>
  </div>`);
  const input = el.querySelector('input');
  const list = el.querySelector('.st-pick-list');
  let rows = [], active = 0;

  const match = (it, q) => {
    if (!q) return true;
    const n = norm(it.name);
    if (n.includes(norm(q).trim())) return true;
    const qs = stems(q), ns = stems(it.name);
    return qs.length && qs.every((w) => ns.some((x) => sameStem(x, w) || x.startsWith(w)));
  };
  function render() {
    const q = input.value.trim();
    const shown = items.filter((it) => match(it, q));
    rows = [];
    if (none && !q) rows.push({ id: '', name: none, none: true });
    rows.push(...shown);
    const exact = items.some((it) => norm(it.name) === norm(cleanName(q)));
    if (q && create && !exact) rows.push({ create: cleanName(q) });
    active = Math.min(active, Math.max(0, rows.length - 1));
    list.innerHTML = rows.length ? rows.map((r, i) => {
      if (r.create) return `<button type="button" class="st-pick-row create${i === active ? ' on' : ''}" data-i="${i}" role="option">${icon('plus')}<span class="st-pick-name">${esc(create)} «${esc(r.create)}»</span></button>`;
      const dot = r.none ? `<span class="st-pick-ic">${icon('off')}</span>` : `<span class="st-dotc" style="--c:${colorVar(r.color)}"></span>`;
      return `<button type="button" class="st-pick-row${i === active ? ' on' : ''}${r.id === current ? ' cur' : ''}" data-i="${i}" role="option" aria-selected="${r.id === current}">` +
        `${dot}<span class="st-pick-name">${esc(r.name)}</span>${r.sub ? `<span class="st-pick-sub">${esc(r.sub)}</span>` : ''}${r.id === current ? icon('check', 'i st-pick-check') : ''}</button>`;
    }).join('') : '<p class="st-pick-empty">Ничего не нашлось</p>';
  }
  function choose(i) {
    const r = rows[i];
    if (!r) return;
    if (r.create) onCreate(r.create); else onPick(r.id);
  }
  input.addEventListener('input', () => { active = 0; render(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!rows.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
      render();
      const on = list.querySelector('.on');
      if (on) on.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') { e.preventDefault(); choose(active); }
  });
  list.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) choose(+b.dataset.i); });
  list.addEventListener('pointermove', (e) => {
    const b = e.target.closest('[data-i]');
    if (b && +b.dataset.i !== active) { active = +b.dataset.i; for (const x of list.querySelectorAll('.st-pick-row')) x.classList.toggle('on', x === b); }
  });
  render();
  return { el, focus: () => setTimeout(() => input.focus(), 20) };
}

/** Занятия для списка: видимые, недельные итоги — подписью. */
function activityItems(svc) {
  const w = periodRange('week', new Date());
  const list = svc.entriesLive();
  return svc.store.activities().filter((a) => !a.hidden).map((a) => {
    const ms = sum(list.filter((e) => e.activity === a.id), w.from, w.to);
    return { id: a.id, name: a.name, color: a.color, sub: ms ? `${fmtDur(ms)} за неделю` : '' };
  });
}

/** Всплывающий список занятий у кнопки → onPick(id). */
export function activityPopover(anchor, { svc, current = '', onPick }) {
  let pop = null;
  const s = searchList({
    items: activityItems(svc), current, placeholder: 'Найти или создать занятие', create: 'Создать занятие',
    onPick: (id) => { pop.close(); onPick(id); },
    onCreate: (name) => { pop.close(); const a = svc.addActivity(name); if (a) onPick(a.id); },
  });
  pop = openPopover(anchor, s.el, { placement: 'bottom', align: 'start', className: 'stats-pop' });
  s.focus();
  return pop;
}

/** Всплывающий список проектов → onPick(id | ''). */
export function projectPopover(anchor, { svc, current = '', onPick }) {
  let pop = null;
  const s = searchList({
    items: svc.store.projects().map((p) => ({ id: p.id, name: p.name, color: p.color })), current, none: 'Без проекта',
    placeholder: 'Найти или создать проект', create: 'Создать проект',
    onPick: (id) => { pop.close(); onPick(id); },
    onCreate: (name) => { pop.close(); const p = svc.addProject(name); if (p) onPick(p.id); },
  });
  pop = openPopover(anchor, s.el, { placement: 'bottom', align: 'start', className: 'stats-pop' });
  s.focus();
  return pop;
}

/** Окно выбора занятия → Promise<id | null> (из уведомлений и карточки над ИИ-панелью). */
export function pickActivity({ svc, title = 'Занятие', current = '' }) {
  return new Promise((resolve) => {
    let result = null;
    let dlg = null;
    const s = searchList({
      items: activityItems(svc), current, placeholder: 'Найти или создать занятие', create: 'Создать занятие',
      onPick: (id) => { result = id; dlg.close(); },
      onCreate: (name) => { const a = svc.addActivity(name); result = a ? a.id : null; dlg.close(); },
    });
    dlg = openDialog({ title, body: s.el, width: 420, className: 'stats-dlg', onClose: () => resolve(result) });
    s.focus();
  });
}

// ───────── сессия: добавить или поправить ─────────
const timeOf = (ms) => hhmm(ms);
const parseTime = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '')); return m && +m[1] < 24 && +m[2] < 60 ? { h: +m[1], m: +m[2] } : null; };
const at = (day, t) => +new Date(day.getFullYear(), day.getMonth(), day.getDate(), t.h, t.m);

/**
 * Окно сессии. entry — существующая сессия; running — идущий таймер (меняются начало, занятие, проект,
 * описание); иначе — новая: defaults { start, end, activity, project, note }.
 */
export function editEntry({ svc, ctx, entry = null, running = false, defaults = {} }) {
  const src = running ? svc.timer() : entry;
  if ((running || entry) && !src) return;
  const now = Date.now();
  const lastAct = svc.store.setting('lastActivity', '');
  const st = {
    activity: src ? src.activity : defaults.activity || (svc.activity(lastAct) ? lastAct : (svc.recentActivities(1)[0] || {}).id || ''),
    project: src ? src.project || '' : defaults.project || '',
    note: src ? src.note || '' : defaults.note || '',
    start: src ? src.start : defaults.start || now - HOUR_DEF,
    end: running ? 0 : src ? src.end : defaults.end || now,
  };
  const title = running ? 'Идущий таймер' : entry ? 'Сессия' : 'Новая сессия';
  const body = html(`<form class="st-edit" novalidate>
    <div class="st-edit-row">
      <span class="st-edit-k">Занятие</span>
      <button type="button" class="st-field st-edit-act" data-a="act"><span class="st-dotc"></span><span class="st-edit-v"></span>${icon('chevron', 'i st-chev')}</button>
    </div>
    <div class="st-edit-row">
      <span class="st-edit-k">Проект</span>
      <button type="button" class="st-field st-edit-proj" data-a="proj">${icon('layers')}<span class="st-edit-v"></span>${icon('chevron', 'i st-chev')}</button>
    </div>
    <div class="st-edit-row">
      <span class="st-edit-k">Описание</span>
      <input class="st-field" name="note" maxlength="300" placeholder="Что именно делали (необязательно)" autocomplete="off">
    </div>
    <div class="st-edit-times">
      <label class="st-edit-f"><span>Дата</span><input class="st-field" type="date" name="day"></label>
      <label class="st-edit-f"><span>Начало</span><input class="st-field" type="time" name="from"></label>
      <label class="st-edit-f"><span>Конец</span><input class="st-field" type="time" name="to"></label>
      <label class="st-edit-f st-edit-dur"><span>Длительность</span><input class="st-field" name="dur" placeholder="1:30" autocomplete="off" inputmode="numeric"></label>
    </div>
    <p class="st-edit-hint" aria-live="polite"></p>
  </form>`);
  const foot = html(`<div>
    ${entry ? `<button type="button" class="btn btn-quiet st-edit-del" data-a="del">${icon('trash')}Удалить</button>` : running ? `<button type="button" class="btn btn-quiet st-edit-del" data-a="discard">${icon('trash')}Сбросить таймер</button>` : ''}
    <span class="st-sp"></span>
    <button type="button" class="btn btn-quiet" data-a="no">Отмена</button>
    <button type="button" class="btn btn-primary" data-a="ok">${entry || running ? 'Сохранить' : 'Добавить'}</button>
  </div>`);
  const dlg = openDialog({ title, subtitle: running ? 'Таймер идёт — можно поправить начало, занятие и проект' : entry ? '' : 'Забытая сессия: укажите занятие и время', body, footer: foot, width: 520, className: 'stats-dlg' });
  const f = body;
  const $ = (n) => f.querySelector(`[name="${n}"]`);
  const hint = f.querySelector('.st-edit-hint');
  const okBtn = foot.querySelector('[data-a="ok"]');
  $('note').value = st.note;
  $('day').value = dayKey(new Date(st.start));
  $('from').value = timeOf(st.start);
  if (running) {
    for (const n of ['to', 'dur']) { $(n).disabled = true; $(n).value = ''; $(n).placeholder = 'идёт'; }
  } else {
    $('to').value = timeOf(st.end);
    $('dur').value = fmtHM(st.end - st.start);
  }

  function paintAct() {
    const a = svc.activity(st.activity);
    const b = f.querySelector('.st-edit-act');
    b.querySelector('.st-dotc').style.setProperty('--c', a ? colorVar(a.color) : 'var(--text-3)');
    b.querySelector('.st-edit-v').textContent = a ? a.name : 'Выберите занятие';
    b.classList.toggle('empty', !a);
    const p = svc.project(st.project);
    f.querySelector('.st-edit-proj .st-edit-v').textContent = p ? p.name : 'Без проекта';
    f.querySelector('.st-edit-proj').classList.toggle('empty', !p);
  }

  /** Время из полей → { start, end } (конец раньше начала — следующий день) или ошибка. */
  function read() {
    const day = fromDayKey($('day').value);
    const a = parseTime($('from').value);
    if (!day || !a) return { error: 'Укажите дату и время начала' };
    const start = at(day, a);
    if (running) return { start, end: 0 };
    const b = parseTime($('to').value);
    if (!b) return { error: 'Укажите время конца' };
    let end = at(day, b);
    if (end <= start) end = at(addDays(day, 1), b);
    return { start, end };
  }
  function check() {
    const r = read();
    let msg = '', bad = !!r.error;
    if (r.error) msg = r.error;
    else if (running) {
      if (r.start > Date.now()) { msg = 'Начало ещё не наступило'; bad = true; } else msg = `Идёт ${fmtDur(Date.now() - r.start)}`;
    } else {
      const len = r.end - r.start;
      if (r.start > Date.now()) { msg = 'Это время ещё не наступило'; bad = true; }
      else if (len > MAX_ENTRY) { msg = 'Сессия длиннее недели — проверьте время'; bad = true; }
      else {
        const parts = [];
        if (!sameDate(r.start, r.end) && !(new Date(r.end).getHours() === 0 && new Date(r.end).getMinutes() === 0)) parts.push(`конец — ${dayTitle(new Date(r.end)).toLowerCase()}`);
        if (r.end > Date.now()) parts.push('конец позже текущего времени — сохранится до сейчас');
        const clash = svc.store.entries().filter((e) => (!entry || e.id !== entry.id) && e.start < r.end && e.end > r.start);
        if (clash.length) parts.push(`пересекается с ${clash.slice(0, 2).map((e) => `«${svc.actName(e.activity)}» ${hhmm(e.start)}–${hhmm(e.end)}`).join(', ')}`);
        if (len > 12 * 3600e3) parts.push('больше 12 часов');
        msg = parts.length ? cap1(parts.join('; ')) : '';
      }
    }
    if (!st.activity && !bad) { msg = msg || 'Выберите занятие'; bad = true; }
    hint.textContent = msg;
    hint.classList.toggle('bad', bad);
    okBtn.disabled = bad;
    return bad ? null : r;
  }
  const sameDate = (a, b) => dayKey(new Date(a)) === dayKey(new Date(b));
  const cap1 = (s) => s[0].toUpperCase() + s.slice(1);

  $('from').addEventListener('input', () => {
    // длительность сохраняется — конец сдвигается вместе с началом
    if (!running) {
      const d = parseDurInput($('dur').value);
      const r = read();
      if (d && !r.error) $('to').value = timeOf(r.start + d);
    }
    check();
  });
  $('to').addEventListener('input', () => { const r = read(); if (!r.error) $('dur').value = fmtHM(r.end - r.start); check(); });
  $('dur').addEventListener('input', () => {
    const d = parseDurInput($('dur').value);
    const r = read();
    if (d && !r.error && d < 7 * DAY) $('to').value = timeOf(r.start + d);
    check();
  });
  $('dur').addEventListener('blur', () => { const r = read(); if (!r.error) $('dur').value = fmtHM(r.end - r.start); });
  $('day').addEventListener('input', check);

  f.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    if (b.dataset.a === 'act') activityPopover(b, { svc, current: st.activity, onPick: (id) => { st.activity = id; paintAct(); check(); } });
    else if (b.dataset.a === 'proj') projectPopover(b, { svc, current: st.project, onPick: (id) => { st.project = id; paintAct(); } });
  });
  f.addEventListener('submit', (e) => { e.preventDefault(); save(); });

  function save() {
    const r = check();
    if (!r) return;
    const note = $('note').value;
    if (running) {
      svc.updateTimer({ activity: st.activity, project: st.project, note, start: Math.min(r.start, Date.now()) });
    } else if (entry) {
      svc.updateEntry(entry.id, { activity: st.activity, project: st.project, note, start: r.start, end: Math.min(r.end, Date.now()) });
    } else {
      const e = svc.addEntry({ activity: st.activity, project: st.project, note, start: r.start, end: Math.min(r.end, Date.now()), source: 'manual' });
      if (ctx) ctx.toast(`Сессия добавлена: «${svc.label(e)}» — ${fmtDur(e.end - e.start)}`);
    }
    dlg.close();
  }
  foot.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    if (b.dataset.a === 'no') dlg.close();
    else if (b.dataset.a === 'ok') save();
    else if (b.dataset.a === 'del') { dlg.close(); svc.removeEntries([entry.id]); }
    else if (b.dataset.a === 'discard') {
      dlg.close();
      const t = svc.discardTimer();
      if (t && ctx) ctx.toast(`Таймер «${svc.label(t)}» сброшен — время не сохранено`, { action: 'Вернуть', timeout: 8000, onAction: () => { if (!svc.timer()) { svc.store.setTimer(t); } } });
    }
  });
  paintAct();
  check();
  setTimeout(() => { if (!st.activity) f.querySelector('.st-edit-act').focus(); else $(running ? 'from' : 'note').focus(); }, 30);
}
const HOUR_DEF = 3600e3;

// ───────── занятия и проекты ─────────
export function manageDialog({ svc, ctx, tab = 'activities' }) {
  const body = html(`<div class="st-man">
    <div class="st-tabs" role="tablist">
      <button type="button" class="st-tab" data-tab="activities" role="tab">${icon('stats')}Занятия</button>
      <button type="button" class="st-tab" data-tab="projects" role="tab">${icon('layers')}Проекты</button>
    </div>
    <div class="st-man-list"></div>
  </div>`);
  const foot = html(`<div><button type="button" class="btn btn-quiet" data-a="add">${icon('plus')}<span></span></button><span class="st-sp"></span><button type="button" class="btn btn-primary" data-a="close">Готово</button></div>`);
  const dlg = openDialog({ title: 'Занятия и проекты', subtitle: 'Название меняется сразу; цвет занятия — его цвет на графиках', body, footer: foot, width: 560, className: 'stats-dlg' });
  const listEl = body.querySelector('.st-man-list');
  let cur = tab;

  const totals = () => {
    const m = new Map();
    for (const e of svc.entriesLive()) {
      const k = cur === 'activities' ? e.activity : e.project;
      if (!k) continue;
      m.set(k, (m.get(k) || 0) + ((e.end || Date.now()) - e.start));
    }
    return m;
  };
  function paint() {
    for (const b of body.querySelectorAll('.st-tab')) { const on = b.dataset.tab === cur; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); }
    foot.querySelector('[data-a="add"] span').textContent = cur === 'activities' ? 'Новое занятие' : 'Новый проект';
    const t = totals();
    const list = cur === 'activities' ? svc.store.activities() : svc.store.projects();
    listEl.innerHTML = list.length ? list.map((x) => `<div class="st-man-row${x.hidden ? ' hidden-act' : ''}" data-id="${x.id}">
      <button type="button" class="st-swatch" data-a="color" style="--c:${colorVar(x.color)}" data-tip="Цвет" aria-label="Цвет"></button>
      <input class="st-field" value="${esc(x.name)}" maxlength="60" aria-label="Название">
      <span class="st-man-n">${t.get(x.id) ? fmtDur(t.get(x.id)) : 'нет времени'}</span>
      ${cur === 'activities' ? `<button type="button" class="icon-btn" data-a="hide" data-tip="${x.hidden ? 'Показывать в списках' : 'Скрыть из списков (время останется в статистике)'}" aria-label="Скрыть">${icon(x.hidden ? 'off' : 'eye')}</button>` : ''}
      <button type="button" class="icon-btn" data-a="del" data-tip="Удалить" aria-label="Удалить">${icon('trash')}</button>
    </div>`).join('') : `<p class="st-pick-empty">${cur === 'activities' ? 'Занятий пока нет' : 'Проектов пока нет — их можно указывать у таймера и сессий'}</p>`;
  }
  body.querySelector('.st-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { cur = b.dataset.tab; paint(); } });
  listEl.addEventListener('change', async (e) => {
    const row = e.target.closest('.st-man-row');
    if (!row || e.target.tagName !== 'INPUT') return;
    const id = row.dataset.id;
    const name = cleanName(e.target.value);
    if (!name) { paint(); return; }
    if (cur === 'projects') { svc.renameProject(id, name); return; }
    // такое занятие уже есть — объединить
    const twin = svc.store.activities().find((a) => a.id !== id && norm(a.name) === norm(name));
    if (twin) {
      const ok = await confirmDialog({ title: `Объединить с «${twin.name}»?`, text: `Занятие «${name}» уже есть. Все сессии «${svc.actName(id)}» перейдут в него.`, ok: 'Объединить' });
      if (ok) svc.mergeActivities(id, twin.id);
      paint();
      return;
    }
    svc.updateActivity(id, { name });
  });
  listEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.target.blur(); });
  listEl.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const id = b.closest('.st-man-row').dataset.id;
    if (b.dataset.a === 'color') colorPopover(b, (c) => {
      if (cur === 'activities') svc.updateActivity(id, { color: c });
      else svc.store.setProjects(svc.store.projects().map((p) => (p.id === id ? { ...p, color: c } : p)));
      paint();
    });
    else if (b.dataset.a === 'hide') { const a = svc.activity(id); svc.updateActivity(id, { hidden: !a.hidden }); paint(); }
    else if (b.dataset.a === 'del') {
      if (cur === 'activities') await svc.removeActivity(id); else await svc.removeProject(id);
      paint();
    }
  });
  foot.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    if (b.dataset.a === 'close') { dlg.close(); return; }
    const base = cur === 'activities' ? 'Новое занятие' : 'Новый проект';
    const names = new Set((cur === 'activities' ? svc.store.activities() : svc.store.projects()).map((x) => norm(x.name)));
    let name = base;
    for (let i = 2; names.has(norm(name)); i++) name = `${base} ${i}`;
    if (cur === 'activities') svc.addActivity(name); else svc.addProject(name);
    paint();
    const inputs = listEl.querySelectorAll('input');
    const last = inputs[inputs.length - 1];
    if (last) { last.focus(); last.select(); }
  });
  paint();
  return dlg;
}

/** Восемь цветов палитры → onPick(номер). */
export function colorPopover(anchor, onPick) {
  const el = html(`<div class="st-colors">${Array.from({ length: COLORS }, (_, i) => `<button type="button" class="st-swatch" data-c="${i + 1}" style="--c:${colorVar(i + 1)}" aria-label="Цвет ${i + 1}"></button>`).join('')}</div>`);
  const pop = openPopover(anchor, el, { placement: 'bottom', align: 'start', className: 'stats-pop' });
  el.addEventListener('click', (e) => { const b = e.target.closest('[data-c]'); if (b) { pop.close(); onPick(+b.dataset.c); } });
  return pop;
}
