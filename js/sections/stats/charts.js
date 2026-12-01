/* OmniArchive · Статистика — графики в SVG: столбики по дням со слоями занятий, полоса долей, часы
 * суток, календарь активности за год, мини-столбики для плиток.
 *
 * Правила (как у графиков Заметок): цвет — только у меток данных и только из палитры --chart-N
 * (цвет закреплён за занятием, а не за местом в рейтинге); столбик не толще 24 px, верх скруглён на
 * 4 px, основание прямое; слои разделены зазором 2 px цвета фона; сетка — тонкие сплошные линии;
 * подписи — цветом текста. Наведение на столбик показывает все слои с числами (значение — главное,
 * название — второстепенное); всё, что в подсказке, есть и в таблице под графиком.
 */
import { esc } from '../../core/util.js';
import { fmtDur, fmtHours, HOUR, MIN, colorVar } from './model.js';

const NS = 'http://www.w3.org/2000/svg';
const BAR_MAX = 24, GAP = 2, R = 4;

/** Скруглённый сверху прямоугольник (основание прямое). */
function colPath(x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h));
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/** «Круглый» шаг сетки по часам: 15 мин, 30 мин, 1, 2, 5, 10, 20, 50… ч. */
function niceStep(maxMs, ticks = 4) {
  const raw = maxMs / ticks;
  const steps = [5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN, HOUR, 2 * HOUR, 3 * HOUR, 4 * HOUR, 6 * HOUR, 8 * HOUR, 12 * HOUR];
  for (const s of steps) if (raw <= s) return s;
  let s = 10 * HOUR;
  for (;;) {
    for (const k of [1, 2, 5]) if (raw <= s * k) return s * k;
    s *= 10;
  }
}
const tickLabel = (ms) => (ms === 0 ? '0' : ms < HOUR ? `${Math.round(ms / MIN)} мин` : fmtHours(ms));

/** Подсказка графика: одна на контейнер. */
function tooltip(host) {
  let tip = host.querySelector(':scope > .stx-tip');
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'stx-tip';
    tip.hidden = true;
    host.appendChild(tip);
  }
  return {
    show(htmlText, x, y) {
      tip.innerHTML = htmlText;
      tip.hidden = false;
      const hw = host.clientWidth;
      const w = tip.offsetWidth, h = tip.offsetHeight;
      let left = x + 14;
      if (left + w > hw - 4) left = x - w - 14;
      tip.style.left = `${Math.max(4, left)}px`;
      tip.style.top = `${Math.max(4, y - h - 10)}px`;
    },
    hide() { tip.hidden = true; },
  };
}

/**
 * Столбики со слоями: host — контейнер (ширина берётся из него).
 * buckets: [{ label, tick, title, total, parts: Map key → мс, now }]; series: [{ key, name, color }] —
 * порядок слоёв снизу вверх; onPick(i) — щелчок по столбику.
 */
export function stackedColumns(host, { buckets, series, height = 220, onPick = null, empty = 'Нет записанного времени' }) {
  const width = Math.max(260, host.clientWidth || 600);
  const padL = 46, padR = 6, padT = 10, padB = 24;
  const plotW = width - padL - padR, plotH = height - padT - padB;
  const max = Math.max(0, ...buckets.map((b) => b.total));
  const step = niceStep(max || HOUR);
  const top = Math.max(step, Math.ceil(max / step) * step);
  const y = (ms) => padT + plotH - (ms / top) * plotH;
  const band = plotW / buckets.length;
  const bw = Math.max(2, Math.min(BAR_MAX, band * 0.62));
  const thin = bw < 6;
  let s = `<svg class="stx-svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Время по ${buckets.length === 24 ? 'часам' : 'дням'}">`;
  // сетка и подписи оси
  for (let v = 0; v <= top + 1; v += step) {
    const yy = Math.round(y(v)) + 0.5;
    s += `<line class="${v === 0 ? 'stx-axis' : 'stx-grid'}" x1="${padL}" x2="${width - padR}" y1="${yy}" y2="${yy}"></line>`;
    s += `<text class="stx-tick" x="${padL - 8}" y="${yy + 4}" text-anchor="end">${esc(tickLabel(v))}</text>`;
  }
  buckets.forEach((b, i) => {
    const cx = padL + band * i + band / 2;
    const x = cx - bw / 2;
    s += `<g class="stx-col${b.now ? ' now' : ''}" data-i="${i}">`;
    s += `<rect class="stx-hit" x="${padL + band * i}" y="${padT}" width="${band}" height="${plotH + padB}"></rect>`;
    // слои снизу вверх; верхний — со скруглением
    const parts = series.map((se) => [se, b.parts.get(se.key) || 0]).filter(([, ms]) => ms > 0);
    let acc = 0;
    parts.forEach(([se, ms], k) => {
      const y0 = y(acc), y1 = y(acc + ms);
      acc += ms;
      let h = y0 - y1;
      const last = k === parts.length - 1;
      if (!last) h -= thin ? 1 : GAP;          // зазор цвета фона между слоями
      if (h <= 0.4) return;
      // нижние слои — прямые, с зазором сверху; верхний — со скруглением
      const d = last ? colPath(x, y1, bw, h, thin ? 1 : R) : `M${x},${y0 - h}h${bw}v${h}h${-bw}Z`;
      s += `<path class="stx-seg" d="${d}" style="fill:${se.color}"></path>`;
    });
    if (b.label && (b.tick !== false)) s += `<text class="stx-lab${b.now ? ' now' : ''}" x="${cx}" y="${height - 6}" text-anchor="middle">${esc(b.label)}</text>`;
    s += '</g>';
  });
  if (!max) s += `<text class="stx-empty" x="${padL + plotW / 2}" y="${padT + plotH / 2}" text-anchor="middle">${esc(empty)}</text>`;
  s += '</svg>';
  host.innerHTML = s;
  const tip = tooltip(host);
  const svg = host.querySelector('svg');
  let hot = null;
  const tipHtml = (b) => {
    const rows = series.map((se) => [se, b.parts.get(se.key) || 0]).filter(([, ms]) => ms > 0).reverse();
    return `<div class="stx-tip-h">${esc(b.title || b.label)}</div><div class="stx-tip-total">${esc(b.total ? fmtDur(b.total) : 'Нет времени')}</div>` +
      rows.map(([se, ms]) => `<div class="stx-tip-r"><i style="background:${se.color}"></i><b>${esc(fmtDur(ms))}</b><span>${esc(se.name)}</span></div>`).join('');
  };
  svg.addEventListener('pointermove', (e) => {
    const g = e.target.closest('.stx-col');
    if (!g) { tip.hide(); if (hot) hot.classList.remove('hot'); hot = null; return; }
    if (hot !== g) { if (hot) hot.classList.remove('hot'); hot = g; g.classList.add('hot'); }
    const r = host.getBoundingClientRect();
    tip.show(tipHtml(buckets[+g.dataset.i]), e.clientX - r.left, e.clientY - r.top);
  });
  svg.addEventListener('pointerleave', () => { tip.hide(); if (hot) hot.classList.remove('hot'); hot = null; });
  if (onPick) {
    svg.classList.add('pickable');
    svg.addEventListener('click', (e) => { const g = e.target.closest('.stx-col'); if (g) onPick(+g.dataset.i); });
  }
}

/** Тонкая полоса долей (8 px, без текста): parts — [{ ms, color, name }]. */
export function segmentBar(parts) {
  const total = parts.reduce((s, p) => s + p.ms, 0);
  if (!total) return '<div class="stx-seg-bar empty"></div>';
  return `<div class="stx-seg-bar" role="img" aria-label="${esc(parts.map((p) => `${p.name} ${Math.round((p.ms / total) * 100)}%`).join(', '))}">` +
    parts.filter((p) => p.ms > 0).map((p) => `<i style="flex:${p.ms} 1 0;background:${p.color}" title="${esc(p.name)} — ${esc(fmtDur(p.ms))}"></i>`).join('') + '</div>';
}

/** Часы суток: 24 столбика одной серии; самый «плотный» час — акцентом. */
export function hourColumns(host, values) {
  const width = Math.max(240, host.clientWidth || 400);
  const height = 120, padT = 6, padB = 20;
  const plotH = height - padT - padB;
  const max = Math.max(...values, 0);
  const band = width / 24;
  const bw = Math.max(2, Math.min(BAR_MAX, band * 0.6));
  const peak = max ? values.indexOf(max) : -1;
  let s = `<svg class="stx-svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Время по часам суток">`;
  s += `<line class="stx-axis" x1="0" x2="${width}" y1="${padT + plotH + 0.5}" y2="${padT + plotH + 0.5}"></line>`;
  values.forEach((v, h) => {
    const cx = band * h + band / 2;
    const bh = max ? (v / max) * plotH : 0;
    s += `<g class="stx-col" data-i="${h}"><rect class="stx-hit" x="${band * h}" y="0" width="${band}" height="${height}"></rect>`;
    if (bh > 0.5) s += `<path class="stx-mono${h === peak ? ' peak' : ''}" d="${colPath(cx - bw / 2, padT + plotH - bh, bw, bh, Math.min(R, bw / 2))}"></path>`;
    if (h % 3 === 0) s += `<text class="stx-lab" x="${cx}" y="${height - 5}" text-anchor="middle">${h}</text>`;
    s += '</g>';
  });
  s += '</svg>';
  host.innerHTML = s;
  const tip = tooltip(host);
  const svg = host.querySelector('svg');
  svg.addEventListener('pointermove', (e) => {
    const g = e.target.closest('.stx-col');
    if (!g) { tip.hide(); return; }
    const h = +g.dataset.i;
    const r = host.getBoundingClientRect();
    tip.show(`<div class="stx-tip-h">${String(h).padStart(2, '0')}:00–${String((h + 1) % 24).padStart(2, '0')}:00</div><div class="stx-tip-total">${esc(values[h] ? fmtDur(values[h]) : 'Нет времени')}</div>`, e.clientX - r.left, e.clientY - r.top);
  });
  svg.addEventListener('pointerleave', () => tip.hide());
}

/**
 * Календарь активности (столбцы — недели, строки — дни с понедельника): одна шкала яркости, пустой
 * день — на шаг светлее фона. days — Map 'ГГГГ-ММ-ДД' → мс; from, to — Date (начало и конец);
 * onPick(Date) — щелчок по дню.
 */
export function heatmap(host, { days, from, to, onPick = null }) {
  const width = Math.max(260, host.clientWidth || 700);
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate() - ((from.getDay() + 6) % 7));
  const weeks = Math.ceil(((to - start) / 864e5 + 1) / 7);
  const padL = 26, padT = 18;
  const cell = Math.max(8, Math.min(15, Math.floor((width - padL) / weeks) - 3));
  const gap = 3;
  const height = padT + 7 * (cell + gap) + 2;
  const vals = [...days.values()].filter((v) => v > 0).sort((a, b) => a - b);
  // уровни по квартилям ненулевых дней (устойчиво к одному очень длинному дню)
  const q = (p) => vals.length ? vals[Math.min(vals.length - 1, Math.floor(p * vals.length))] : 0;
  const cuts = [q(0.25), q(0.5), q(0.75)];
  const level = (v) => (!v ? 0 : v <= cuts[0] ? 1 : v <= cuts[1] ? 2 : v <= cuts[2] ? 3 : 4);
  const MONTHS = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  let s = `<svg class="stx-svg stx-heat" width="${Math.min(width, padL + weeks * (cell + gap))}" height="${height}" role="img" aria-label="Активность по дням">`;
  ['пн', '', 'ср', '', 'пт', '', ''].forEach((w, i) => { if (w) s += `<text class="stx-lab" x="0" y="${padT + i * (cell + gap) + cell - 2}">${w}</text>`; });
  let lastMonth = -1;
  const cells = [];
  for (let w = 0; w < weeks; w++) {
    for (let d = 0; d < 7; d++) {
      const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7 + d);
      if (day > to) continue;
      if (d === 0 && day.getMonth() !== lastMonth && day.getDate() <= 7) {
        lastMonth = day.getMonth();
        s += `<text class="stx-lab" x="${padL + w * (cell + gap)}" y="11">${MONTHS[lastMonth]}</text>`;
      }
      if (day < from) continue;
      const k = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
      const v = days.get(k) || 0;
      cells.push({ day, v });
      s += `<rect class="stx-cell l${level(v)}" data-c="${cells.length - 1}" x="${padL + w * (cell + gap)}" y="${padT + d * (cell + gap)}" width="${cell}" height="${cell}" rx="2.5"></rect>`;
    }
  }
  s += '</svg>';
  host.innerHTML = `${s}<div class="stx-heat-legend">Меньше${[0, 1, 2, 3, 4].map((l) => `<i class="stx-cell-k l${l}"></i>`).join('')}Больше</div>`;
  const tip = tooltip(host);
  const svg = host.querySelector('svg');
  const df = new Intl.DateTimeFormat('ru-RU', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
  svg.addEventListener('pointermove', (e) => {
    const c = e.target.closest('[data-c]');
    if (!c) { tip.hide(); return; }
    const it = cells[+c.dataset.c];
    const r = host.getBoundingClientRect();
    tip.show(`<div class="stx-tip-h">${esc(df.format(it.day).replace(/\s*г\.$/, ''))}</div><div class="stx-tip-total">${esc(it.v ? fmtDur(it.v) : 'Нет времени')}</div>`, e.clientX - r.left, e.clientY - r.top);
  });
  svg.addEventListener('pointerleave', () => tip.hide());
  if (onPick) {
    svg.classList.add('pickable');
    svg.addEventListener('click', (e) => { const c = e.target.closest('[data-c]'); if (c) onPick(cells[+c.dataset.c].day); });
  }
}

/** Мини-столбики для плитки: последний — акцентом. */
export function miniBars(values) {
  if (!values.length || !values.some((v) => v > 0)) return '<div class="stx-mini empty"></div>';
  const max = Math.max(...values);
  return `<div class="stx-mini" aria-hidden="true">${values.map((v, i) => `<i class="${i === values.length - 1 ? 'now' : ''}" style="height:${v ? Math.max(8, (v / max) * 100) : 0}%"></i>`).join('')}</div>`;
}

export { colorVar };
