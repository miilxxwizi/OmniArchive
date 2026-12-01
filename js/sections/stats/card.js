/* OmniArchive · Статистика — карточка над ИИ-панелью: ответ на «Сколько времени я сегодня потратил
 * на учёбу?» (итог, сравнение с неделей и месяцем, столбики по дням, разбивка по занятиям) и уточнение
 * «Для какого занятия запустить таймер?» (занятия — кнопками; ответить можно и голосом).
 * Живёт в ctx.composer.above рядом с быстрым ответом Чатов; Esc закрывает.
 */
import { esc, html } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { hasOverlay } from '../../shell/ui.js';
import { fmtDur } from './model.js';

export function createCard(ctx, { onOpen }) {
  const el = html(`<section class="stats-card" aria-label="Статистика" aria-live="polite" hidden>
    <div class="stc-head">
      <span class="stc-mark">${icon('stats')}</span>
      <span class="stc-title"></span>
      <span class="stc-acts">
        <button type="button" class="icon-btn" data-c="open" data-tip="Открыть статистику" aria-label="Открыть статистику">${icon('external')}</button>
        <button type="button" class="icon-btn" data-c="close" data-tip="Закрыть" data-kbd="Esc" aria-label="Закрыть">${icon('x')}</button>
      </span>
    </div>
    <div class="stc-body"></div>
  </section>`);
  ctx.composer.above.appendChild(el);
  const body = el.querySelector('.stc-body');
  const titleEl = el.querySelector('.stc-title');
  let state = null;          // { kind: 'report' | 'ask', open, onClose, picks }

  function show() {
    el.hidden = false;
    el.classList.remove('in');
    void el.offsetWidth;
    el.classList.add('in');
  }
  function hide() {
    if (el.hidden) return;
    el.hidden = true;
    const s = state;
    state = null;
    if (s && s.onClose) s.onClose();
  }

  /** Столбики по дням (одна серия, не толще 24 px): текущий день — акцентом, остальные — приглушённо. */
  function barsHtml(bars) {
    const max = Math.max(...bars.map((b) => b.ms), 1);
    const few = bars.length <= 7;
    return `<div class="stc-bars" role="img" aria-label="Время по дням">${bars.map((b) => {
      const tip = `${b.title || b.label}: ${b.ms ? fmtDur(b.ms) : 'нет времени'}`;
      return `<span class="stc-col${b.today ? ' now' : ''}" title="${esc(tip)}"><i style="height:${b.ms ? Math.max(4, (b.ms / max) * 100).toFixed(1) : 0}%"></i>${few ? `<em>${esc(b.label)}</em>` : ''}</span>`;
    }).join('')}</div>`;
  }

  /**
   * Ответ на вопрос о времени: { title, headline, sub, rows: [{ name, color, ms, share }],
   * extra: [{ label, ms }], bars: [{ label, title, ms, today }] | null, live — что идёт сейчас, open }.
   */
  function report(r) {
    const old = state;
    state = { kind: 'report', open: r.open };
    if (old && old.onClose) old.onClose();       // открытое уточнение отменяется
    titleEl.textContent = r.title;
    const rows = r.rows || [];
    const max = rows.length ? rows[0].ms : 0;
    body.innerHTML = `
      <div class="stc-hero"><b>${esc(r.headline)}</b><span>${esc(r.sub || '')}</span></div>
      ${r.live ? `<div class="stc-live"><span class="st-dot"></span>Сейчас идёт: ${esc(r.live)}</div>` : ''}
      ${r.extra && r.extra.length ? `<div class="stc-extra">${r.extra.map((x) => `<span><b>${esc(x.ms ? fmtDur(x.ms) : '0 мин')}</b>${esc(x.label)}</span>`).join('')}</div>` : ''}
      ${r.bars && r.bars.some((b) => b.ms) ? `<div class="stc-chart">${barsHtml(r.bars)}</div>` : ''}
      ${rows.length ? `<div class="stc-rows">${rows.map((x) => `<div class="stc-row">
          <span class="st-dotc" style="--c:${x.color}"></span><span class="stc-name">${esc(x.name)}</span>
          <span class="stc-meter"><i style="width:${max ? Math.max(2, (x.ms / max) * 100).toFixed(1) : 0}%"></i></span>
          <span class="stc-ms">${esc(fmtDur(x.ms))}</span><span class="stc-pc">${Math.round(x.share * 100)}%</span></div>`).join('')}</div>` : ''}`;
    el.querySelector('[data-c="open"]').hidden = false;
    show();
  }

  /** Уточнение: { title, text, options: [{ label, color, onPick }], proposal: { label, onPick }, more, onClose }. */
  function ask(a) {
    // прежнее уточнение служба уже заменила — его onClose не вызываем
    state = { kind: 'ask', onClose: a.onClose, picks: [...a.options, a.proposal, a.more].filter(Boolean) };
    titleEl.textContent = 'Уточните занятие';
    body.innerHTML = `
      <p class="stc-q">${esc(a.title)}</p>
      ${a.text ? `<p class="stc-text">${esc(a.text)}</p>` : ''}
      <div class="stc-chips">
        ${a.options.map((o, i) => `<button type="button" class="stc-chip" data-pick="${i}"><span class="st-dotc" style="--c:${o.color}"></span>${esc(o.label)}</button>`).join('')}
        ${a.proposal ? `<button type="button" class="stc-chip new" data-pick="${a.options.length}">${icon('plus')}${esc(a.proposal.label)}</button>` : ''}
        ${a.more ? `<button type="button" class="stc-chip more" data-pick="${a.options.length + (a.proposal ? 1 : 0)}">${icon('search')}${esc(a.more.label)}</button>` : ''}
      </div>
      <p class="stc-note">Можно ответить и в ИИ-панели: назовите занятие${a.proposal ? ' или скажите «да», чтобы создать новое' : ''}</p>`;
    el.querySelector('[data-c="open"]').hidden = true;
    show();
    const first = body.querySelector('.stc-chip');
    if (first) first.focus({ preventScroll: true });
  }

  el.addEventListener('click', (e) => {
    const c = e.target.closest('[data-c]');
    if (c) {
      if (c.dataset.c === 'close') hide();
      else if (c.dataset.c === 'open' && state && state.open) { const o = state.open; hide(); onOpen(o); }
      return;
    }
    const p = e.target.closest('[data-pick]');
    if (p && state && state.picks) {
      const it = state.picks[+p.dataset.pick];
      state.onClose = null;
      if (it) it.onPick();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || el.hidden || hasOverlay() || e.defaultPrevented) return;
    if (document.querySelector('.composer.recording')) return;   // Esc отменяет запись голоса
    hide();
  });

  return {
    report, ask, hide,
    get visible() { return !el.hidden; },
  };
}
