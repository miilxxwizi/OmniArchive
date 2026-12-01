/* OmniArchive · Статистика — «Таймлайн»: рабочий день по часам (как календарь в Toggl Track).
 *
 * Отрезки стоят по времени; пересекающиеся — рядом. Мышью: протянуть по пустому месту — новая сессия
 * (щелчок — получас), перетащить отрезок — сдвинуть, потянуть за верх или низ — изменить начало или
 * конец (шаг 5 минут, Esc — отмена); щелчок по отрезку — окно сессии. Идущий таймер растёт вместе с
 * линией «сейчас». Справа — итоги дня и список сессий.
 */
import { esc, html } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { fmtDur, hhmm, colorVar, startOfDay, addDays, sameDay, sum, totalsBy, MIN, pad } from './model.js';

const HOUR_PX = 52;
const SNAP = 5 * MIN;
const PX_PER_MS = HOUR_PX / 3600e3;

export function createTimeline(host, { svc, edit, editRunning, create }) {
  host.innerHTML = `<div class="st-tl">
    <div class="st-tl-cal">
      <div class="st-tl-grid" style="height:${24 * HOUR_PX}px">
        ${Array.from({ length: 24 }, (_, h) => `<div class="st-tl-h" style="top:${h * HOUR_PX}px"><span>${pad(h)}:00</span></div>`).join('')}
        <div class="st-tl-lane"></div>
        <div class="st-tl-now" hidden><i></i></div>
      </div>
    </div>
    <aside class="st-tl-side"></aside>
  </div>`;
  const cal = host.querySelector('.st-tl-cal');
  const grid = host.querySelector('.st-tl-grid');
  const lane = host.querySelector('.st-tl-lane');
  const nowEl = host.querySelector('.st-tl-now');
  const side = host.querySelector('.st-tl-side');
  let day = startOfDay(), shownKey = '', blocks = [], drag = null, flashId = '';

  const dayStart = () => +day;
  const dayEnd = () => +addDays(day, 1);
  const yOf = (ms) => (ms - dayStart()) * PX_PER_MS;
  const snap = (ms) => Math.round(ms / SNAP) * SNAP;

  /** Отрезки дня (с идущим таймером), обрезанные по краям дня, с колонками для пересечений. */
  function layout() {
    const now = Date.now();
    const list = svc.entriesLive().filter((e) => (e.end || now) > dayStart() && e.start < dayEnd())
      .map((e) => ({ e, a: Math.max(e.start, dayStart()), b: Math.min(e.end || now, dayEnd()) }))
      .filter((x) => x.b > x.a)
      .sort((x, y) => x.a - y.a || y.b - x.b);
    // группы пересекающихся отрезков → колонки
    let group = [], groupEnd = -Infinity;
    const flush = () => {
      const colsEnd = [];
      for (const x of group) {
        let c = colsEnd.findIndex((end) => end <= x.a);
        if (c < 0) { c = colsEnd.length; colsEnd.push(0); }
        colsEnd[c] = x.b;
        x.col = c;
      }
      for (const x of group) x.cols = colsEnd.length;
      group = [];
    };
    for (const x of list) {
      if (x.a >= groupEnd) { flush(); groupEnd = -Infinity; }
      group.push(x);
      groupEnd = Math.max(groupEnd, x.b);
    }
    flush();
    return list;
  }

  function blockHtml(x) {
    const e = x.e;
    const top = yOf(x.a), h = Math.max(3, (x.b - x.a) * PX_PER_MS - 2);
    const a = svc.activity(e.activity);
    const p = svc.project(e.project);
    const size = h < 20 ? 'xs' : h < 38 ? 's' : h < 56 ? 'm' : 'l';
    const range = `${hhmm(e.start)}–${e.running ? 'сейчас' : hhmm(e.end)}`;
    const dur = fmtDur((e.end || Date.now()) - e.start);
    const tip = `${svc.label(e)} · ${range} · ${dur}${e.note ? ` — ${e.note}` : ''}`;
    return `<div class="st-tl-b ${size}${e.running ? ' running' : ''}${e.id === flashId ? ' flash' : ''}" data-id="${esc(e.id)}" tabindex="0" role="button"
      style="top:${top}px;height:${h}px;left:calc(${(x.col / x.cols) * 100}% + 2px);width:calc(${100 / x.cols}% - 4px);--c:${colorVar(a ? a.color : 0)}"
      data-tip="${esc(tip)}" aria-label="${esc(tip)}">
      <span class="st-tl-grip top" data-edge="start"></span>
      <span class="st-tl-name">${e.running ? '<span class="st-dot"></span>' : ''}${esc(a ? a.name : 'Без занятия')}${size === 'xs' || size === 's' ? `<i>${esc(dur)}</i>` : ''}</span>
      ${size === 'm' || size === 'l' ? `<span class="st-tl-time">${esc(range)} · ${esc(dur)}</span>` : ''}
      ${size === 'l' && (p || e.note) ? `<span class="st-tl-note">${esc([p && p.name, e.note].filter(Boolean).join(' · '))}</span>` : ''}
      ${e.running ? '' : '<span class="st-tl-grip bottom" data-edge="end"></span>'}
    </div>`;
  }

  function renderSide(list) {
    const now = Date.now();
    const all = svc.entriesLive();
    const total = sum(all, dayStart(), dayEnd(), now);
    const byAct = [...totalsBy(all, dayStart(), dayEnd(), (e) => e.activity, now)].sort((a, b) => b[1] - a[1]);
    side.innerHTML = `
      <div class="st-tl-sum"><b>${esc(total ? fmtDur(total) : '0 мин')}</b><span>${sameDay(day, new Date()) ? 'сегодня' : 'за день'}</span></div>
      ${byAct.length ? `<div class="st-tl-acts">${byAct.map(([id, ms]) => `<div class="st-tl-act"><span class="st-dotc" style="--c:${colorVar(svc.actColor(id))}"></span><span>${esc(svc.actName(id))}</span><b>${esc(fmtDur(ms))}</b></div>`).join('')}</div>` : ''}
      <div class="st-tl-list">
        ${list.length ? list.map((x) => `<button type="button" class="st-tl-li${x.e.running ? ' running' : ''}" data-id="${esc(x.e.id)}">
          <span class="st-tl-li-t">${hhmm(x.e.start)}–${x.e.running ? 'сейчас' : hhmm(x.e.end)}</span>
          <span class="st-dotc" style="--c:${colorVar(svc.actColor(x.e.activity))}"></span>
          <span class="st-tl-li-n">${esc(svc.label(x.e))}${x.e.note ? `<i>${esc(x.e.note)}</i>` : ''}</span>
          <span class="st-tl-li-d">${esc(fmtDur((x.e.end || now) - x.e.start))}</span></button>`).join('') : '<p class="st-empty-s">В этот день сессий нет. Протяните мышью по шкале слева, чтобы добавить забытую</p>'}
      </div>
      <button type="button" class="btn btn-ghost btn-sm st-tl-add" data-a="add">${icon('plus')}Добавить сессию</button>`;
  }

  function placeNow() {
    const now = Date.now();
    const on = now >= dayStart() && now < dayEnd();
    nowEl.hidden = !on;
    if (on) nowEl.style.top = `${yOf(now)}px`;
  }

  function render(d) {
    day = startOfDay(d || day);
    if (drag) return;
    blocks = layout();
    lane.innerHTML = blocks.map(blockHtml).join('');
    placeNow();
    renderSide(blocks);
    const key = String(+day);
    if (key !== shownKey) {
      shownKey = key;
      // прокрутка: к первому отрезку, к «сейчас» или к утру
      const now = Date.now();
      let at = 8;
      if (blocks.length) at = new Date(blocks[0].a).getHours() - 1;
      else if (sameDay(day, new Date())) at = new Date(now).getHours() - 3;
      requestAnimationFrame(() => { cal.scrollTop = Math.max(0, at) * HOUR_PX; });
      cal.scrollTop = Math.max(0, at) * HOUR_PX;
    }
  }

  /** Раз в секунду: растёт идущий отрезок, сдвигается линия «сейчас». */
  let n = 0;
  function tick() {
    placeNow();
    if (drag || ++n % 10) return;
    const t = svc.timer();
    if (t && Date.now() >= dayStart() && t.start < dayEnd()) render(day);
  }

  function flash(id) {
    flashId = id;
    const el = lane.querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (el) { el.classList.add('flash'); el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    setTimeout(() => { flashId = ''; const x = lane.querySelector('.flash'); if (x) x.classList.remove('flash'); }, 1800);
  }

  // ───────── мышь ─────────
  const msAt = (clientY) => dayStart() + (clientY - grid.getBoundingClientRect().top) / PX_PER_MS;
  function ghost() {
    let g = grid.querySelector('.st-tl-ghost');
    if (!g) { g = html('<div class="st-tl-ghost"><span></span></div>'); grid.appendChild(g); }
    return g;
  }

  grid.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const b = e.target.closest('.st-tl-b');
    const t0 = msAt(e.clientY);
    if (b) {
      const x = blocks.find((k) => k.e.id === b.dataset.id);
      if (!x) return;
      const edge = e.target.closest('[data-edge]');
      drag = { kind: edge ? edge.dataset.edge : 'move', x, el: b, y0: e.clientY, t0, start: x.e.start, end: x.e.end || Date.now(), moved: false };
      if (x.e.running && drag.kind === 'move') drag.kind = 'click';
    } else if (e.target.closest('.st-tl-lane') || e.target === grid || e.target.closest('.st-tl-h')) {
      const s = Math.min(snap(t0), dayEnd() - SNAP);
      drag = { kind: 'create', y0: e.clientY, from: s, to: s + SNAP, moved: false };
    } else return;
    e.preventDefault();
    grid.setPointerCapture(e.pointerId);
    document.documentElement.classList.add('st-dragging');
  });

  grid.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!drag.moved && Math.abs(e.clientY - drag.y0) < 4) return;
    drag.moved = true;
    const t = msAt(e.clientY);
    const now = Date.now();
    if (drag.kind === 'create') {
      const a = snap(Math.min(t, drag.from)), b = snap(Math.max(t, drag.from + SNAP));
      drag.a = Math.max(dayStart(), a);
      drag.b = Math.min(dayEnd(), Math.max(b, drag.a + SNAP), Math.max(now, drag.a + SNAP));
      const g = ghost();
      g.style.top = `${yOf(drag.a)}px`;
      g.style.height = `${(drag.b - drag.a) * PX_PER_MS}px`;
      g.querySelector('span').textContent = `${hhmm(drag.a)}–${hhmm(drag.b)} · ${fmtDur(drag.b - drag.a)}`;
      return;
    }
    if (drag.kind === 'click') return;
    const delta = snap(t - drag.t0);
    let s = drag.start, en = drag.end;
    if (drag.kind === 'move') { s += delta; en += delta; if (en > now) { s -= en - now; en = now; } }
    else if (drag.kind === 'start') s = Math.min(snap(drag.start + delta), en - SNAP);
    else if (drag.kind === 'end') en = Math.min(Math.max(snap(drag.end + delta), s + SNAP), now);
    drag.s = s;
    drag.en = en;
    const a = Math.max(s, dayStart()), b = Math.min(en, dayEnd());
    drag.el.style.top = `${yOf(a)}px`;
    drag.el.style.height = `${Math.max(3, (b - a) * PX_PER_MS - 2)}px`;
    drag.el.classList.add('dragging');
    let lab = drag.el.querySelector('.st-tl-time');
    if (!lab) { lab = html('<span class="st-tl-time"></span>'); drag.el.appendChild(lab); }
    lab.textContent = `${hhmm(s)}–${drag.x.e.running ? 'сейчас' : hhmm(en)} · ${fmtDur(en - s)}`;
  });

  function endDrag(e, cancel = false) {
    if (!drag) return;
    const d = drag;
    drag = null;
    document.documentElement.classList.remove('st-dragging');
    const g = grid.querySelector('.st-tl-ghost');
    if (g) g.remove();
    if (cancel) { render(day); return; }
    if (d.kind === 'create') {
      if (!d.moved) {
        // щелчок по пустому месту — получасовая сессия с этого времени
        const a = Math.max(dayStart(), Math.min(d.from, dayEnd() - 30 * MIN));
        const b = Math.min(a + 30 * MIN, Date.now());
        render(day);
        if (b - a >= SNAP) create(a, b);
        return;
      }
      render(day);
      create(d.a, d.b);
      return;
    }
    if (!d.moved || d.kind === 'click' || d.s == null) {
      render(day);
      if (d.x.e.running) editRunning(); else edit(d.x.e.id);
      return;
    }
    if (d.x.e.running) svc.updateTimer({ start: Math.min(d.s, Date.now() - 1000) });
    else svc.updateEntry(d.x.e.id, { start: d.s, end: d.en });
    render(day);
  }
  grid.addEventListener('pointerup', (e) => endDrag(e));
  grid.addEventListener('pointercancel', (e) => endDrag(e, true));
  document.addEventListener('keydown', (e) => { if (drag && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endDrag(e, true); } }, true);
  // клавиатура: Enter на отрезке — окно сессии
  lane.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const b = e.target.closest('.st-tl-b');
    if (!b) return;
    e.preventDefault();
    const x = blocks.find((k) => k.e.id === b.dataset.id);
    if (x) { if (x.e.running) editRunning(); else edit(x.e.id); }
  });

  side.addEventListener('click', (e) => {
    const li = e.target.closest('.st-tl-li');
    if (li) {
      const x = blocks.find((k) => k.e.id === li.dataset.id);
      if (x) { if (x.e.running) editRunning(); else edit(x.e.id); }
      return;
    }
    if (e.target.closest('[data-a="add"]')) {
      const last = blocks.filter((x) => !x.e.running).reduce((m, x) => Math.max(m, x.b), 0);
      let a = last || +new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9);
      a = Math.min(snap(a), dayEnd() - 3600e3);
      let b = Math.min(a + 3600e3, Date.now());
      if (b - a < SNAP) { b = Date.now(); a = b - 3600e3; }
      create(a, b);
    }
  });

  return { render, tick, flash };
}
