/* OmniArchive · Заметки — графики: столбцы, линия и доли целого (сегментированная полоса).
 *
 * Рисуются в SVG без библиотек. Цвет ряда — токен --chart-N по порядку ряда (цвет следует за
 * рядом, а не за его местом), подписи и значения — цветом текста. Тонкие метки: столбцы не шире
 * 24 px со скруглённым концом, линии 2 px, точки с кольцом цвета фона, сетка — сплошные линии
 * в 1 px. Значение любой точки видно в подсказке (наведение или фокус) и всегда — в таблице данных.
 */
import { icon } from '../../core/icons.js';

export const KINDS = [
  { id: 'bar', label: 'Столбцы', icon: 'stats' },
  { id: 'line', label: 'Линия', icon: 'chartLine' },
  { id: 'share', label: 'Доли', icon: 'segments' },
];
export const MAX_SERIES = 8;        // столько различимых цветов в палитре — девятого нет
const MAX_ROWS = 60;
const MAX_PARTS = 6;                // долей больше — хвост складывается в «Другое»
const SVGNS = 'http://www.w3.org/2000/svg';

const nf = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const nfc = new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 });
const pf = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 0 });
export const fmt = (v) => (v == null || !Number.isFinite(v) ? '—' : nf.format(v));

/** «1 234,5» → 1234.5; пустое или не число → null. */
export function parseNum(s) {
  const t = String(s == null ? '' : s).replace(/[\s ]/g, '').replace(',', '.');
  if (!t) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

/** Данные графика в порядке: подписи, ряды той же длины, числа или null. */
export function normalizeChart(c) {
  const kind = KINDS.some((k) => k.id === (c && c.kind)) ? c.kind : 'bar';
  const labels = (Array.isArray(c && c.labels) ? c.labels : []).slice(0, MAX_ROWS).map((x) => String(x == null ? '' : x).slice(0, 60));
  const series = (Array.isArray(c && c.series) ? c.series : []).slice(0, MAX_SERIES).map((s, i) => ({
    name: String((s && s.name) || `Ряд ${i + 1}`).slice(0, 60),
    values: labels.map((_, j) => { const v = s && Array.isArray(s.values) ? s.values[j] : null; return typeof v === 'number' && Number.isFinite(v) ? v : parseNum(v); }),
  }));
  if (!series.length) series.push({ name: 'Ряд 1', values: labels.map(() => null) });
  return { kind, title: String((c && c.title) || '').slice(0, 120), labels, series };
}

function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}

function niceScale(min, max, count = 4) {
  if (min === max) { if (max === 0) max = 1; else if (max > 0) min = 0; else max = 0; }
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw * 0.999) || 10 * mag;
  const lo = Math.floor(min / step + 1e-9) * step, hi = Math.ceil(max / step - 1e-9) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v / step) * step);
  return { lo, hi: hi === lo ? lo + step : hi, ticks };
}

const tickText = (v, big) => (big ? nfc.format(v) : nf.format(v));
const textWidth = (s, px = 11) => [...String(s)].length * px * 0.56;

/** Колонка со скруглённым концом данных и прямым углом у базовой линии. */
function barPath(x, base, w, end, r = 4) {
  const h = Math.abs(base - end);
  const rr = Math.min(r, w / 2, h);
  if (h < 0.5) return '';
  if (end < base) return `M${x},${base}V${end + rr}Q${x},${end} ${x + rr},${end}H${x + w - rr}Q${x + w},${end} ${x + w},${end + rr}V${base}Z`;
  return `M${x},${base}V${end - rr}Q${x},${end} ${x + rr},${end}H${x + w - rr}Q${x + w},${end} ${x + w},${end - rr}V${base}Z`;
}

/**
 * Нарисовать график в host. → { update(chart), destroy() }.
 * Размер берётся от ширины host (ResizeObserver), высота фиксирована с полосой подписей оси.
 */
export function mountChart(host, chart) {
  let data = normalizeChart(chart);
  host.classList.add('nc');
  host.innerHTML = '<div class="nc-legend" hidden></div><div class="nc-plot"></div><div class="nc-tip" role="status" hidden></div>';
  const legend = host.querySelector('.nc-legend');
  const plot = host.querySelector('.nc-plot');
  const tip = host.querySelector('.nc-tip');
  let width = 0;

  const ro = new ResizeObserver(() => {
    const w = Math.round(plot.clientWidth);
    if (w && Math.abs(w - width) > 1) { width = w; draw(); }
  });
  ro.observe(plot);

  function showTip(x, y, title, rows) {
    tip.textContent = '';
    if (title) { const t = document.createElement('div'); t.className = 'nc-tip-title'; t.textContent = title; tip.appendChild(t); }
    for (const r of rows) {
      const row = document.createElement('div');
      row.className = 'nc-tip-row';
      const key = document.createElement('i');
      key.className = 'nc-tip-key';
      key.style.background = r.color;
      const val = document.createElement('b');
      val.textContent = r.value;
      const name = document.createElement('span');
      name.textContent = r.name;
      row.append(key, val, name);
      tip.appendChild(row);
    }
    tip.hidden = false;
    const W = host.clientWidth, tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = x + 14;
    if (left + tw > W - 4) left = x - tw - 14;
    tip.style.left = Math.max(4, left) + 'px';
    tip.style.top = Math.max(0, y - th / 2) + 'px';
  }
  const hideTip = () => { tip.hidden = true; };

  function renderLegend(items, shape) {
    legend.hidden = items.length < 2;
    legend.textContent = '';
    for (const it of items) {
      const k = document.createElement('span');
      k.className = 'nc-key';
      const sw = document.createElement('i');
      sw.className = shape === 'line' ? 'nc-sw line' : 'nc-sw';
      sw.style.background = it.color;
      const t = document.createElement('span');
      t.textContent = it.name;
      k.append(sw, t);
      legend.appendChild(k);
    }
  }

  function empty(text) {
    plot.innerHTML = `<div class="nc-empty">${icon('stats')}<span></span></div>`;
    plot.querySelector('span').textContent = text;
    legend.hidden = true;
  }

  function draw() {
    hideTip();
    if (!width) return;
    const d = data;
    const has = d.labels.length && d.series.some((s) => s.values.some((v) => v != null));
    if (!has) { empty('Нет данных — откройте «Данные» и заполните таблицу'); return; }
    if (d.kind === 'share') drawShare(d);
    else drawXY(d);
  }

  // ───────── столбцы и линия ─────────
  function drawXY(d) {
    const line = d.kind === 'line';
    const color = (i) => `var(--chart-${i + 1})`;
    renderLegend(d.series.map((s, i) => ({ name: s.name, color: color(i) })), line ? 'line' : 'rect');
    const vals = d.series.flatMap((s) => s.values).filter((v) => v != null);
    let min = Math.min(...vals), max = Math.max(...vals);
    if (!line) { min = Math.min(0, min); max = Math.max(0, max); }
    const sc = niceScale(min, max, 4);
    const big = Math.max(Math.abs(sc.lo), Math.abs(sc.hi)) >= 10000;
    const H = 230, top = 14, bottom = 30;
    const left = Math.ceil(Math.max(...sc.ticks.map((t) => textWidth(tickText(t, big))))) + 14;
    // подписи у концов линий (не больше четырёх рядов) — справа нужно место
    const endLabels = line && d.series.length >= 2 && d.series.length <= 4;
    const right = endLabels ? Math.min(120, Math.ceil(Math.max(...d.series.map((s) => textWidth(s.name)))) + 18) : 12;
    const pw = Math.max(40, width - left - right), ph = H - top - bottom;
    const y = (v) => top + ph - ((v - sc.lo) / (sc.hi - sc.lo)) * ph;
    const n = d.labels.length, band = pw / n;
    const cx = (i) => left + band * (i + 0.5);

    const svg = el('svg', { viewBox: `0 0 ${width} ${H}`, width, height: H, class: 'nc-svg', role: 'img' });
    el('title', {}, svg).textContent = `${d.title || 'График'}: ${d.series.map((s) => s.name).join(', ')}`;
    const grid = el('g', { class: 'nc-grid' }, svg);
    for (const t of sc.ticks) {
      const yy = Math.round(y(t)) + 0.5;
      el('line', { x1: left, x2: left + pw, y1: yy, y2: yy, class: t === 0 && !line ? 'nc-base' : '' }, grid);
      const lab = el('text', { x: left - 8, y: yy + 4, 'text-anchor': 'end', class: 'nc-tick' }, grid);
      lab.textContent = tickText(t, big);
    }
    // подписи оси X: пропускаем через одну, если не помещаются
    const maxLab = Math.max(...d.labels.map((l) => textWidth(l)));
    const every = Math.max(1, Math.ceil((maxLab + 8) / band));
    d.labels.forEach((l, i) => {
      if (i % every) return;
      const t = el('text', { x: cx(i), y: H - 10, 'text-anchor': 'middle', class: 'nc-xlab' }, svg);
      t.textContent = l.length > 18 ? l.slice(0, 17) + '…' : l;
    });

    const marks = el('g', {}, svg);
    const groups = [];
    if (!line) {
      const ns = d.series.length;
      const bw = Math.max(3, Math.min(24, (band * 0.72 - (ns - 1) * 2) / ns));
      const gw = ns * bw + (ns - 1) * 2;
      const base = y(Math.max(sc.lo, Math.min(0, sc.hi)));
      // значение у самого высокого столбца — выборочная подпись (одного ряда)
      let peak = null;
      if (ns === 1) d.series[0].values.forEach((v, i) => { if (v != null && (peak == null || Math.abs(v) > Math.abs(d.series[0].values[peak]))) peak = i; });
      for (let i = 0; i < n; i++) {
        const g = el('g', { class: 'nc-group' }, marks);
        d.series.forEach((s, k) => {
          const v = s.values[i];
          if (v == null) return;
          const x = cx(i) - gw / 2 + k * (bw + 2);
          const p = barPath(x, base, bw, y(v));
          if (p) el('path', { d: p, fill: color(k), class: 'nc-bar' }, g);
          if (peak === i) {
            const ty = v >= 0 ? y(v) - 6 : y(v) + 14;
            const t = el('text', { x: x + bw / 2, y: ty, 'text-anchor': 'middle', class: 'nc-val' }, svg);
            t.textContent = fmt(v);
          }
        });
        groups.push(g);
      }
    } else {
      d.series.forEach((s, k) => {
        let path = '', pen = false;
        s.values.forEach((v, i) => {
          if (v == null) { pen = false; return; }
          path += `${pen ? 'L' : 'M'}${cx(i).toFixed(1)},${y(v).toFixed(1)}`;
          pen = true;
        });
        if (path) el('path', { d: path, stroke: color(k), class: 'nc-line' }, marks);
        // точка на конце ряда
        for (let i = s.values.length - 1; i >= 0; i--) {
          if (s.values[i] == null) continue;
          el('circle', { cx: cx(i), cy: y(s.values[i]), r: 4, fill: color(k), class: 'nc-dot' }, marks);
          break;
        }
      });
      // подписи у концов линий — если не налезают друг на друга
      if (endLabels) {
        const ends = d.series.map((s, k) => {
          for (let i = s.values.length - 1; i >= 0; i--) if (s.values[i] != null) return { k, i, y: y(s.values[i]) };
          return null;
        }).filter(Boolean).sort((a, b) => a.y - b.y);
        const clash = ends.some((e, j) => j && e.y - ends[j - 1].y < 13);
        if (!clash) for (const e of ends) {
          const t = el('text', { x: cx(e.i) + 9, y: e.y + 4, class: 'nc-end' }, svg);
          t.textContent = d.series[e.k].name;
        }
      }
    }

    // перекрестие (линия) и слой наведения: колонка на каждую подпись — больше самой метки
    const cross = el('line', { class: 'nc-cross', y1: top, y2: top + ph, x1: 0, x2: 0, visibility: 'hidden' }, svg);
    const hover = el('g', { class: 'nc-hover' }, svg);
    const hotDots = el('g', {}, svg);
    for (let i = 0; i < n; i++) {
      const r = el('rect', { x: left + band * i, y: top, width: band, height: ph, fill: 'transparent', tabindex: '0', class: 'nc-hit' }, hover);
      const label = d.labels[i] || `Точка ${i + 1}`;
      r.setAttribute('aria-label', `${label}: ${d.series.map((s) => `${s.name} — ${fmt(s.values[i])}`).join('; ')}`);
      const on = () => {
        groups.forEach((g, j) => g.classList.toggle('on', j === i));
        hotDots.textContent = '';
        if (line) {
          cross.setAttribute('x1', cx(i)); cross.setAttribute('x2', cx(i)); cross.setAttribute('visibility', 'visible');
          d.series.forEach((s, k) => { if (s.values[i] != null) el('circle', { cx: cx(i), cy: y(s.values[i]), r: 4, fill: color(k), class: 'nc-dot' }, hotDots); });
        }
        const vs = d.series.map((s) => s.values[i]).filter((v) => v != null);
        const yy = vs.length ? y(Math.max(...vs)) : top + ph / 2;
        showTip(cx(i), Math.max(top + 20, yy), label, d.series.map((s, k) => ({ color: color(k), name: s.name, value: fmt(s.values[i]) })));
      };
      const off = () => { groups.forEach((g) => g.classList.remove('on')); cross.setAttribute('visibility', 'hidden'); hotDots.textContent = ''; hideTip(); };
      r.addEventListener('pointerenter', on);
      r.addEventListener('focus', on);
      r.addEventListener('pointerleave', off);
      r.addEventListener('blur', off);
    }
    plot.textContent = '';
    plot.appendChild(svg);
  }

  // ───────── доли целого: высокая сегментированная полоса ─────────
  function drawShare(d) {
    const s = d.series[0];
    let parts = d.labels.map((l, i) => ({ name: l || `Часть ${i + 1}`, v: s.values[i], slot: i })).filter((p) => p.v != null && p.v > 0);
    if (!parts.length) { empty('Для долей нужны положительные числа в первом ряду'); return; }
    if (parts.length > MAX_PARTS) {
      // хвост, который не нужно читать по отдельности, — в «Другое» (цвета первых частей не меняются)
      const keep = parts.slice(0, MAX_PARTS - 1);
      const rest = parts.slice(MAX_PARTS - 1);
      keep.push({ name: 'Другое', v: rest.reduce((a, p) => a + p.v, 0), slot: MAX_PARTS - 1, other: rest.length });
      parts = keep;
    }
    const total = parts.reduce((a, p) => a + p.v, 0);
    renderLegend(parts.map((p) => ({ name: p.name, color: `var(--chart-${p.slot + 1})` })), 'rect');
    legend.hidden = false;
    const H = 64, top = 16, bh = 28, gap = 2;
    const usable = width - gap * (parts.length - 1);
    const svg = el('svg', { viewBox: `0 0 ${width} ${H}`, width, height: H, class: 'nc-svg', role: 'img' });
    el('title', {}, svg).textContent = `${d.title || 'Доли'}: ${parts.map((p) => `${p.name} ${pf.format(p.v / total)}`).join(', ')}`;
    let x = 0;
    parts.forEach((p) => {
      const w = Math.max(1, (p.v / total) * usable);
      const g = el('g', { class: 'nc-group', tabindex: '0' }, svg);
      g.setAttribute('aria-label', `${p.name}: ${fmt(p.v)}, ${pf.format(p.v / total)}`);
      el('rect', { x, y: top, width: w, height: bh, rx: Math.min(4, w / 2), fill: `var(--chart-${p.slot + 1})`, class: 'nc-bar' }, g);
      const share = pf.format(p.v / total);
      if (textWidth(share, 12) + 16 <= w) {
        const t = el('text', { x: x + 8, y: top + bh / 2 + 4, class: 'nc-in' }, g);
        t.textContent = share;
      }
      const cxp = x + w / 2;
      const on = () => { g.classList.add('on'); showTip(cxp, top + bh / 2, p.name, [{ color: `var(--chart-${p.slot + 1})`, name: p.other ? `ещё ${p.other} ${p.other === 1 ? 'часть' : 'частей'}` : 'доля', value: `${fmt(p.v)} · ${share}` }]); };
      const off = () => { g.classList.remove('on'); hideTip(); };
      g.addEventListener('pointerenter', on);
      g.addEventListener('focus', on);
      g.addEventListener('pointerleave', off);
      g.addEventListener('blur', off);
      x += w + gap;
    });
    const sum = el('text', { x: 0, y: H - 6, class: 'nc-tick' }, svg);
    sum.textContent = `Всего: ${fmt(total)}`;
    plot.textContent = '';
    plot.appendChild(svg);
  }

  return {
    update(c) { data = normalizeChart(c); draw(); },
    destroy() { ro.disconnect(); },
  };
}

/**
 * Таблица данных графика (она же — табличный вид значений). onChange(chart) — после правки.
 * → элемент.
 */
export function chartDataEditor(chart, onChange) {
  let d = normalizeChart(chart);
  const box = document.createElement('div');
  box.className = 'nc-data';

  function render() {
    const s = d.series;
    box.innerHTML =
      '<div class="nc-data-scroll"><table class="nc-table"><thead><tr><th class="nc-th-label">Подпись</th>' +
      s.map((x, k) => `<th><span class="nc-th"><i class="nc-sw" style="background:var(--chart-${k + 1})"></i>` +
        `<input class="nc-in-name" data-s="${k}" aria-label="Название ряда ${k + 1}" maxlength="60">` +
        (s.length > 1 ? `<button type="button" class="nc-x" data-del-s="${k}" aria-label="Удалить ряд" data-tip="Удалить ряд">${icon('x')}</button>` : '') +
        '</span></th>').join('') +
      `<th class="nc-th-add"><button type="button" class="nc-add" data-add-s${s.length >= MAX_SERIES ? ' disabled' : ''} data-tip="${s.length >= MAX_SERIES ? 'Не больше 8 рядов — у палитры 8 различимых цветов' : 'Добавить ряд'}" aria-label="Добавить ряд">${icon('plus')}</button></th></tr></thead><tbody>` +
      d.labels.map((l, i) => `<tr><td><input class="nc-in-label" data-r="${i}" aria-label="Подпись ${i + 1}" maxlength="60"></td>` +
        s.map((x, k) => `<td><input class="nc-in-val" data-r="${i}" data-s="${k}" inputmode="decimal" aria-label="${k + 1}-й ряд, строка ${i + 1}"></td>`).join('') +
        `<td><button type="button" class="nc-x" data-del-r="${i}" aria-label="Удалить строку" data-tip="Удалить строку">${icon('x')}</button></td></tr>`).join('') +
      '</tbody></table></div>' +
      `<button type="button" class="nc-add-row" data-add-r${d.labels.length >= MAX_ROWS ? ' disabled' : ''}>${icon('plus')}Строка</button>`;
    // значения — через value, не через разметку
    box.querySelectorAll('.nc-in-name').forEach((inp) => { inp.value = s[inp.dataset.s].name; });
    box.querySelectorAll('.nc-in-label').forEach((inp) => { inp.value = d.labels[inp.dataset.r]; });
    box.querySelectorAll('.nc-in-val').forEach((inp) => { const v = s[inp.dataset.s].values[inp.dataset.r]; inp.value = v == null ? '' : String(v).replace('.', ','); });
  }

  box.addEventListener('input', (e) => {
    const t = e.target;
    if (t.classList.contains('nc-in-name')) d.series[t.dataset.s].name = t.value;
    else if (t.classList.contains('nc-in-label')) d.labels[t.dataset.r] = t.value;
    else if (t.classList.contains('nc-in-val')) {
      const v = parseNum(t.value);
      t.classList.toggle('bad', t.value.trim() !== '' && v == null);
      d.series[t.dataset.s].values[t.dataset.r] = v;
    } else return;
    onChange(clone(d), { typing: true });
  });
  box.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if ('addS' in b.dataset && d.series.length < MAX_SERIES) d.series.push({ name: `Ряд ${d.series.length + 1}`, values: d.labels.map(() => null) });
    else if ('addR' in b.dataset && d.labels.length < MAX_ROWS) { d.labels.push(''); d.series.forEach((s) => s.values.push(null)); }
    else if (b.dataset.delS != null) d.series.splice(Number(b.dataset.delS), 1);
    else if (b.dataset.delR != null) { const i = Number(b.dataset.delR); d.labels.splice(i, 1); d.series.forEach((s) => s.values.splice(i, 1)); }
    else return;
    render();
    onChange(clone(d), { typing: false });
    if ('addR' in b.dataset) { const inp = box.querySelector(`.nc-in-label[data-r="${d.labels.length - 1}"]`); if (inp) inp.focus(); }
  });
  // Enter — к той же колонке следующей строки
  box.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    const r = Number(e.target.dataset.r);
    if (Number.isNaN(r)) return;
    const sel = e.target.classList.contains('nc-in-label') ? `.nc-in-label[data-r="${r + 1}"]` : `.nc-in-val[data-r="${r + 1}"][data-s="${e.target.dataset.s}"]`;
    const next = box.querySelector(sel);
    if (next) next.focus();
  });

  render();
  return {
    el: box,
    /** Данные пришли извне (правка участника) — перерисовать, если поле не в фокусе. */
    set(c) { d = normalizeChart(c); if (!box.contains(document.activeElement)) render(); },
  };
}

const clone = (v) => JSON.parse(JSON.stringify(v));
