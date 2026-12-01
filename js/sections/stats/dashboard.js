/* OmniArchive · Статистика — «Обзор»: дашборд за день, неделю, месяц или всё время.
 *
 * Сверху — плитки (всего, в среднем за день, главное занятие, серия дней), ниже — столбики по часам,
 * дням или месяцам со слоями занятий (или проектов) и таблицей тех же чисел, доли занятий и проектов
 * (тонкая полоса и список), время суток, активность в самом приложении (заметки, файлы, архив, чаты,
 * задачи) и — за всё время — календарь активности. Занятий больше семи — остальные в «Другое».
 */
import { esc, plural } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { stackedColumns, segmentBar, hourColumns, heatmap, miniBars } from './charts.js';
import {
  periodRange, bucketize, totalsBy, sum, streak, byHourOfDay, fmtDur, colorVar, startOfDay, addDays, dayKey, DAY, MIN,
  overlap, sessionsWord, daysWord, shiftAnchor, hhmm,
} from './model.js';

const MAX_SERIES = 7;
const OTHER = { key: '__other', name: 'Другое', color: 'var(--text-3)' };
const PREV = { day: 'Вчера', week: 'Прошлая неделя', month: 'Прошлый месяц' };
const PREV_OF = { day: 'Предыдущий день', week: 'Предыдущая неделя', month: 'Предыдущий месяц' };

export function createDashboard(host, { svc, openDay, openActivity, openProject }) {
  host.innerHTML = '<div class="st-dash"></div>';
  const root = host.firstElementChild;
  let state = null, table = false;

  function render(s) { state = s; paint(); }
  function resize() { if (state) paint(); }

  function paint() {
    const { period, anchor, group, focus } = state;
    const now = Date.now();
    const first = svc.firstStart();
    const r = periodRange(period, anchor, { first });
    let list = svc.entriesLive();
    if (focus.activity) list = list.filter((e) => e.activity === focus.activity);
    if (focus.project) list = list.filter((e) => e.project === focus.project);
    const byProject = group === 'project' && !focus.activity && !focus.project;
    const keyOf = byProject ? (e) => e.project || '' : (e) => e.activity;
    const nameOf = (k) => (byProject ? (k ? svc.projName(k) || 'Удалённый проект' : 'Без проекта') : svc.actName(k));
    const colorOf = (k) => (byProject ? (k && svc.project(k) ? colorVar(svc.project(k).color) : 'var(--text-3)') : colorVar(svc.actColor(k)));

    // итоги периода
    const totals = [...totalsBy(list, r.from, r.to, keyOf, now)].sort((a, b) => b[1] - a[1]);
    const total = totals.reduce((s, [, ms]) => s + ms, 0);
    const sessions = list.filter((e) => overlap(e, r.from, r.to, now) > 0);
    const running = list.some((e) => e.running && overlap(e, r.from, r.to, now) > 0);

    // слои графика: первые семь, остальное — «Другое» (цвет закреплён за занятием)
    const top = totals.slice(0, MAX_SERIES).map(([k]) => k);
    const series = top.map((k) => ({ key: k, name: nameOf(k), color: colorOf(k) }));
    const folded = totals.length > MAX_SERIES;
    if (folded) series.push(OTHER);
    const keyFolded = (e) => { const k = keyOf(e); return top.includes(k) ? k : OTHER.key; };
    const cols = bucketize(list, r.buckets, keyFolded, now).map((b) => ({
      label: b.bucket.label, tick: b.bucket.tick, title: b.bucket.title, total: b.total, parts: b.parts,
      now: b.bucket.from <= now && now < b.bucket.to, day: b.bucket.day || null,
    }));

    // плитки
    const elapsedTo = Math.min(r.to, +addDays(startOfDay(), 1));
    const days = period === 'day' ? 1 : Math.max(1, Math.round((elapsedTo - (period === 'all' ? (first || r.from) : r.from)) / DAY));
    const activeDays = new Set();
    for (const e of list) {
      const a = Math.max(e.start, r.from), b = Math.min(e.end || now, r.to);
      for (let d = startOfDay(new Date(a)); +d < b; d = addDays(d, 1)) if (overlap(e, +d, +addDays(d, 1), now) >= MIN) activeDays.add(dayKey(d));
    }
    let prevLine = '';
    if (period !== 'all') {
      const pr = periodRange(period, shiftAnchor(period, anchor, -1));
      const prevTotal = sum(list, pr.from, pr.to, now);
      const isCur = now >= r.from && now < r.to;
      prevLine = `${isCur ? PREV[period] : PREV_OF[period]} — ${prevTotal ? fmtDur(prevTotal) : 'нет времени'}`;
    }
    const lead = totals[0];
    const daySpan = period === 'day' && sessions.length
      ? `с ${hhmm(Math.max(r.from, Math.min(...sessions.map((e) => e.start))))} до ${hhmm(Math.min(r.to, Math.max(...sessions.map((e) => e.end || now))))}` : '';
    const st = streak(svc.entriesLive());
    const tiles = [
      { label: 'Всего', value: total ? fmtDur(total) : '0 мин', sub: prevLine || (first ? `с ${new Date(first).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }).replace(/\s*г\.$/, '')}` : ''), live: running, hero: true },
      period === 'day'
        ? { label: 'Сессий', value: String(sessions.length), sub: daySpan || 'Пока ни одной' }
        : { label: 'В среднем за день', value: total ? fmtDur(total / days) : '0 мин', sub: `${daysWord(activeDays.size)} с записями из ${days}` },
      lead
        ? { label: byProject ? 'Главный проект' : 'Главное занятие', value: nameOf(lead[0]), sub: `${fmtDur(lead[1])} · ${Math.round((lead[1] / total) * 100)}%`, color: colorOf(lead[0]), text: true }
        : { label: byProject ? 'Главный проект' : 'Главное занятие', value: '—', sub: 'Нет записанного времени', text: true },
      { label: 'Серия', value: st ? daysWord(st) : '0 дней', sub: st ? 'подряд с записанным временем' : 'Запишите время сегодня, чтобы начать' },
    ];

    const chartTitle = r.unit === 'hour' ? 'По часам' : r.unit === 'month' ? 'По месяцам' : 'По дням';
    const showProjects = !byProject && !focus.project;
    const projTotals = showProjects ? [...totalsBy(list, r.from, r.to, (e) => e.project || '', now)].filter(([k]) => k).sort((a, b) => b[1] - a[1]) : [];
    const hours = byHourOfDay(list, r.from, r.to, now);
    const peak = Math.max(...hours);
    const peakH = peak ? hours.indexOf(peak) : -1;

    root.innerHTML = `
      <div class="st-tiles">${tiles.map((t) => `<div class="st-tile${t.hero ? ' hero' : ''}">
        <span class="st-tile-l">${esc(t.label)}${t.live ? '<span class="st-dot" data-tip="Таймер идёт"></span>' : ''}</span>
        <span class="st-tile-v${t.text ? ' txt' : ''}">${t.color ? `<span class="st-dotc" style="--c:${t.color}"></span>` : ''}<span>${esc(t.value)}</span></span>
        <span class="st-tile-s">${esc(t.sub)}</span></div>`).join('')}</div>
      <section class="st-card st-main">
        <div class="st-card-h">
          <h3>${chartTitle}</h3>
          ${series.length > 1 ? `<div class="st-legend">${series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>` : ''}
          <span class="st-sp"></span>
          <button type="button" class="st-link" data-a="table">${table ? 'График' : 'Таблица'}</button>
        </div>
        <div class="st-chart"${table ? ' hidden' : ''}></div>
        ${table ? tableHtml(cols, series) : ''}
      </section>
      <div class="st-grid">
        <section class="st-card">
          <div class="st-card-h"><h3>${byProject ? 'Проекты' : 'Занятия'}</h3><span class="st-sp"></span><span class="st-card-n">${esc(total ? fmtDur(total) : '')}</span></div>
          ${rowsHtml(totals, total, nameOf, colorOf, byProject ? 'project' : 'activity', sessions, keyOf)}
        </section>
        ${projTotals.length ? `<section class="st-card">
          <div class="st-card-h"><h3>Проекты</h3><span class="st-sp"></span><span class="st-card-n">${esc(fmtDur(projTotals.reduce((s, [, ms]) => s + ms, 0)))}</span></div>
          ${rowsHtml(projTotals, total, (k) => svc.projName(k) || 'Удалённый проект', (k) => (svc.project(k) ? colorVar(svc.project(k).color) : 'var(--text-3)'), 'project', sessions, (e) => e.project || '')}
        </section>` : ''}
        <section class="st-card">
          <div class="st-card-h"><h3>Время суток</h3><span class="st-sp"></span><span class="st-card-n">${peakH >= 0 ? `чаще всего ${peakH}:00–${(peakH + 1) % 24}:00` : ''}</span></div>
          <div class="st-hours"></div>
        </section>
      </div>
      <section class="st-card st-app">
        <div class="st-card-h"><h3>Активность в приложении</h3><span class="st-sp"></span><span class="st-card-n">${esc(r.short)}</span></div>
        <div class="st-app-tiles"></div>
      </section>
      ${period === 'all' ? `<section class="st-card st-heat-card">
        <div class="st-card-h"><h3>Календарь активности</h3><span class="st-sp"></span><span class="st-card-n">последние 12 месяцев</span></div>
        <div class="st-heat"></div>
      </section>` : ''}`;

    // графики (ширина — от карточки)
    const chartEl = root.querySelector('.st-chart');
    if (!table) {
      stackedColumns(chartEl, {
        buckets: cols, series, height: 230,
        onPick: r.unit === 'day' ? (i) => { const d = cols[i].day; if (d && +d <= now) openDay(d); } : null,
        empty: svc.store.entries().length || svc.timer() ? 'Нет записанного времени за этот период' : 'Здесь появятся столбики — запустите таймер',
      });
    }
    hourColumns(root.querySelector('.st-hours'), hours);
    renderApp(root.querySelector('.st-app-tiles'), r);
    if (period === 'all') {
      const to = startOfDay();
      const from = addDays(to, -364);
      const dayMap = new Map();
      for (const e of svc.entriesLive()) {
        const end = e.end || now;
        if (end < +from) continue;
        for (let d = startOfDay(new Date(Math.max(e.start, +from))); +d < end; d = addDays(d, 1)) {
          const ms = overlap(e, +d, +addDays(d, 1), now);
          if (ms) dayMap.set(dayKey(d), (dayMap.get(dayKey(d)) || 0) + ms);
        }
      }
      heatmap(root.querySelector('.st-heat'), { days: dayMap, from, to, onPick: (d) => openDay(d) });
    }
  }

  /** Список долей: тонкая полоса и строки (цвет — у метки, полоса — одним тоном). */
  function rowsHtml(totals, total, nameOf, colorOf, kind, sessions, keyOf) {
    if (!totals.length) return '<p class="st-empty-s">Нет записанного времени за этот период</p>';
    const parts = totals.slice(0, MAX_SERIES).map(([k, ms]) => ({ ms, color: colorOf(k), name: nameOf(k) }));
    const rest = totals.slice(MAX_SERIES).reduce((s, [, ms]) => s + ms, 0);
    if (rest) parts.push({ ms: rest, color: OTHER.color, name: OTHER.name });
    const max = totals[0][1];
    const count = new Map();
    for (const e of sessions) { const k = keyOf(e); count.set(k, (count.get(k) || 0) + 1); }
    return segmentBar(parts) + `<div class="st-rows">${totals.map(([k, ms]) => `<button type="button" class="st-row" data-${kind}="${esc(k)}" ${k ? '' : 'disabled'}>
        <span class="st-dotc" style="--c:${colorOf(k)}"></span>
        <span class="st-row-name">${esc(nameOf(k))}</span>
        <span class="st-row-n">${esc(sessionsWord(count.get(k) || 0))}</span>
        <span class="st-meter"><i style="width:${Math.max(1.5, (ms / max) * 100).toFixed(1)}%"></i></span>
        <span class="st-row-ms">${esc(fmtDur(ms))}</span>
        <span class="st-row-pc">${total ? Math.round((ms / total) * 100) : 0}%</span>
      </button>`).join('')}</div>`;
  }

  /** Таблица чисел графика (тот же срез). */
  function tableHtml(cols, series) {
    const rows = cols.filter((c) => c.total > 0);
    if (!rows.length) return '<p class="st-empty-s">Нет записанного времени за этот период</p>';
    return `<div class="st-table-wrap"><table class="st-table"><thead><tr><th>Период</th><th>Всего</th>${series.map((s) => `<th><i style="background:${s.color}"></i>${esc(s.name)}</th>`).join('')}</tr></thead><tbody>` +
      rows.map((c) => `<tr><td>${esc(c.title || c.label)}</td><td>${esc(fmtDur(c.total))}</td>${series.map((s) => `<td>${c.parts.get(s.key) ? esc(fmtDur(c.parts.get(s.key))) : '—'}</td>`).join('')}</tr>`).join('') +
      '</tbody></table></div>';
  }

  /** Плитки активности разделов за период (с мини-столбиками по дням или месяцам). */
  function renderApp(el, r) {
    const buckets = r.unit === 'hour' ? [] : r.buckets.slice(-31);
    const list = svc.appActivity(r.from, r.to, buckets);
    el.innerHTML = list.map((s) => {
      if (!s.available) return `<div class="st-app-t off"><span class="st-app-ic">${icon(s.icon)}</span><span class="st-app-title">${esc(s.title)}</span><span class="st-app-v">—</span><span class="st-app-s">раздел не подключён</span></div>`;
      // число — само подлежащее: «Заметки · 3 · создано за неделю» (без согласования с числом)
      const verb = s.id === 'notes' ? 'создано' : s.id === 'explorer' ? 'сохранено' : s.id === 'archive' ? 'добавлено' : s.id === 'chats' ? 'начато' : 'выполнено';
      const tot = s.id === 'planner'
        ? `всего ${s.created} ${plural(s.created, ...s.forms)} · выполнено ${s.total}`
        : `всего ${s.total} ${plural(s.total, ...s.forms)}`;
      return `<button type="button" class="st-app-t" data-open="${s.id}" data-tip="Открыть раздел «${esc(s.title)}»">
        <span class="st-app-ic">${icon(s.icon)}</span><span class="st-app-title">${esc(s.title)}</span>
        <span class="st-app-v">${s.count}</span><span class="st-app-s">${esc(verb)}</span>
        ${miniBars(s.days)}<span class="st-app-tot">${esc(s.loaded === false ? 'загружается…' : tot)}</span></button>`;
    }).join('');
  }

  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a="table"]');
    if (a) { table = !table; paint(); return; }
    const act = e.target.closest('[data-activity]');
    if (act && act.dataset.activity) { openActivity(act.dataset.activity); return; }
    const pr = e.target.closest('[data-project]');
    if (pr && pr.dataset.project) { openProject(pr.dataset.project); return; }
    const o = e.target.closest('[data-open]');
    if (o) location.hash = `#/${o.dataset.open}`;
  });

  return { render, resize };
}
