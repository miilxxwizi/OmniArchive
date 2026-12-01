/* OmniArchive · Статистика — «Журнал»: все сессии по дням, новые сверху (как список в Toggl Track).
 *
 * У дня — итог и полоса суток с его отрезками; у сессии — занятие, проект, описание, время и
 * длительность, «Продолжить» (тот же таймер ещё раз) и меню (изменить, дублировать, удалить).
 * Фильтры — по занятию, проекту и тексту описания. Дни подгружаются по две недели.
 */
import { esc } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openMenu } from '../../shell/ui.js';
import { fmtDur, hhmm, colorVar, startOfDay, addDays, dayKey, dayTitle, overlap, norm, sessionsWord, DAY } from './model.js';

const PAGE = 14;

export function createJournal(host, { svc, edit, editRunning, openDay }) {
  host.innerHTML = '<div class="st-jr"></div>';
  const root = host.firstElementChild;
  let shown = PAGE, flashId = '', lastKey = '';
  let items = [];

  function filtered(f) {
    let list = svc.entriesLive();
    if (f.activity) list = list.filter((e) => e.activity === f.activity);
    if (f.project === '-') list = list.filter((e) => !e.project || !svc.project(e.project));
    else if (f.project) list = list.filter((e) => e.project === f.project);
    const q = norm(f.q || '').trim();
    if (q) list = list.filter((e) => norm(`${e.note || ''} ${svc.actName(e.activity)} ${svc.projName(e.project)}`).includes(q));
    return list;
  }

  function render(f) {
    const key = `${f.activity}|${f.project}|${f.q}`;
    if (key !== lastKey) { lastKey = key; shown = PAGE; }
    const now = Date.now();
    const list = filtered(f).slice().sort((a, b) => (b.end || now) - (a.end || now) || b.start - a.start);
    items = list;
    // группы по дню начала
    const groups = [];
    const byKey = new Map();
    for (const e of list) {
      const k = dayKey(new Date(e.start));
      let g = byKey.get(k);
      if (!g) { g = { key: k, day: startOfDay(new Date(e.start)), list: [] }; byKey.set(k, g); groups.push(g); }
      g.list.push(e);
    }
    groups.sort((a, b) => b.day - a.day);
    if (!groups.length) {
      const any = svc.store.entries().length || svc.timer();
      root.innerHTML = `<div class="st-jr-empty">${icon('history')}<b>${any ? 'Ничего не нашлось' : 'Сессий пока нет'}</b><span>${any ? 'Измените фильтры или поиск' : 'Запустите таймер вверху или скажите в ИИ-панели «Я начал программировать» — сессии появятся здесь'}</span></div>`;
      return;
    }
    const total = list.reduce((s, e) => s + ((e.end || now) - e.start), 0);
    root.innerHTML = `<div class="st-jr-sum">${esc(sessionsWord(list.length))} · ${esc(fmtDur(total))}</div>` +
      groups.slice(0, shown).map((g) => dayHtml(g, now)).join('') +
      (groups.length > shown ? `<button type="button" class="btn btn-ghost st-jr-more" data-a="more">Показать ещё (${groups.length - shown} ${groups.length - shown === 1 ? 'день' : 'дн.'})</button>` : '');
  }

  function dayHtml(g, now) {
    const sumMs = g.list.reduce((s, e) => s + ((e.end || now) - e.start), 0);
    const from = +g.day, to = +addDays(g.day, 1);
    // полоса суток: отрезки этого дня (и заходящие в него из соседних)
    const strip = items.filter((e) => overlap(e, from, to, now) > 0)
      .map((e) => {
        const a = Math.max(e.start, from), b = Math.min(e.end || now, to);
        return `<i style="left:${(((a - from) / DAY) * 100).toFixed(2)}%;width:${Math.max(0.35, ((b - a) / DAY) * 100).toFixed(2)}%;background:${colorVar(svc.actColor(e.activity))}" title="${esc(svc.label(e))} ${hhmm(e.start)}–${e.end ? hhmm(e.end) : 'сейчас'}"></i>`;
      }).join('');
    return `<section class="st-jr-day">
      <div class="st-jr-h">
        <button type="button" class="st-jr-title" data-day="${g.key}" data-tip="Открыть на таймлайне">${esc(dayTitle(g.day))}</button>
        <span class="st-jr-strip" aria-hidden="true"><span class="st-jr-ticks"><b style="left:25%"></b><b style="left:50%"></b><b style="left:75%"></b></span>${strip}</span>
        <span class="st-jr-total">${esc(fmtDur(sumMs))}</span>
      </div>
      <div class="st-jr-rows">${g.list.map((e) => rowHtml(e, now)).join('')}</div>
    </section>`;
  }

  function rowHtml(e, now) {
    const a = svc.activity(e.activity);
    const p = svc.project(e.project);
    const end = e.end || now;
    const cross = new Date(end).getDate() !== new Date(e.start).getDate() && end - e.start > 0 && !(new Date(end).getHours() === 0 && new Date(end).getMinutes() === 0);
    return `<div class="st-jr-row${e.running ? ' running' : ''}${e.id === flashId ? ' flash' : ''}" data-id="${esc(e.id)}" tabindex="0" role="button" aria-label="${esc(svc.label(e))}">
      <span class="st-dotc" style="--c:${colorVar(a ? a.color : 0)}"></span>
      <span class="st-jr-main">
        <span class="st-jr-act">${esc(a ? a.name : 'Без занятия')}${p ? `<i>${esc(p.name)}</i>` : ''}</span>
        ${e.note ? `<span class="st-jr-note">${esc(e.note)}</span>` : ''}
      </span>
      <span class="st-jr-time">${e.running ? '<span class="st-dot"></span>' : ''}${hhmm(e.start)}–${e.running ? 'сейчас' : hhmm(end)}${cross ? '<sup>+1</sup>' : ''}</span>
      <span class="st-jr-dur">${esc(fmtDur(end - e.start))}</span>
      <span class="st-jr-acts">
        ${e.running ? `<button type="button" class="icon-btn" data-a="stop" data-tip="Остановить" aria-label="Остановить">${icon('stop')}</button>` : `<button type="button" class="icon-btn" data-a="go" data-tip="Продолжить — запустить таймер с тем же занятием" aria-label="Продолжить">${icon('play')}</button>`}
        <button type="button" class="icon-btn" data-a="menu" data-tip="Ещё" aria-label="Ещё" aria-haspopup="menu">${icon('more')}</button>
      </span>
    </div>`;
  }

  function flash(id) {
    flashId = id;
    const el = root.querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (el) { el.classList.add('flash'); el.scrollIntoView({ block: 'nearest' }); }
    setTimeout(() => { flashId = ''; for (const x of root.querySelectorAll('.flash')) x.classList.remove('flash'); }, 1800);
  }

  const find = (id) => items.find((e) => e.id === id) || null;
  const open = (e) => { if (e.running) editRunning(); else edit(e.id); };

  root.addEventListener('click', (ev) => {
    const more = ev.target.closest('[data-a="more"]');
    if (more) { shown += PAGE; render({ ...parse(lastKey) }); return; }
    const d = ev.target.closest('[data-day]');
    if (d) { openDay(new Date(d.dataset.day + 'T00:00:00')); return; }
    const row = ev.target.closest('.st-jr-row');
    if (!row) return;
    const e = find(row.dataset.id);
    if (!e) return;
    const a = ev.target.closest('[data-a]');
    if (!a) { open(e); return; }
    if (a.dataset.a === 'go') svc.resume(e);
    else if (a.dataset.a === 'stop') svc.stopAnnounced();
    else if (a.dataset.a === 'menu') {
      openMenu(a, [
        { icon: 'pencil', label: 'Изменить…', onSelect: () => open(e) },
        ...(e.running ? [] : [
          { icon: 'play', label: 'Продолжить', sub: 'Новый таймер с тем же занятием', onSelect: () => svc.resume(e) },
          { icon: 'copy', label: 'Дублировать', sub: 'Сразу после этой сессии', onSelect: () => { const c = svc.duplicateEntry(e.id); if (c) setTimeout(() => flash(c.id), 60); } },
          { icon: 'trash', label: 'Удалить', onSelect: () => svc.removeEntries([e.id]) },
        ]),
      ], { placement: 'bottom', align: 'end' });
    }
  });
  root.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || !ev.target.classList.contains('st-jr-row')) return;
    const e = find(ev.target.dataset.id);
    if (e) { ev.preventDefault(); open(e); }
  });
  const parse = (k) => { const [activity, project, ...q] = k.split('|'); return { activity, project, q: q.join('|') }; };

  return { render, flash };
}
