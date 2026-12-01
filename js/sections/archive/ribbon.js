/* OmniArchive · Архив — лента групп: папки на прозрачных листах в общей перспективе (параллакс),
 * шкала положения и неподвижный маркер (движение — по покадровым замерам видео-референса).
 *
 * Каждая папка — группа архива; на ней — плоская иконка папки, над ней — название, выше — число
 * элементов (при поиске — сколько найдено; группы без совпадений приглушены). Выбранной всегда
 * считается папка, ближайшая к маркеру: ленту листают колесом, перетаскиванием (с инерцией),
 * стрелками и щелчком. После последней группы — пунктирная папка «Новая группа». Шкала под
 * лентой — точка на каждую группу: пройденная часть залита, текущая отмечена, справа — «3 из 11».
 * Размеры — в единицах --u от области раздела: 1u = 1px исходного кадра 1040×480.
 */
import { clamp, esc } from '../../core/util.js';
import { icon } from '../../core/icons.js';

// Геометрия ленты в единицах u
const P = 24;          // шаг между листами
const LEAD = 46;       // пустые листы до первой группы
const TRAIL = 46;      // и после последней
const GAP_IN = 2;      // листы между разделителем группы и папкой
const GAP_OUT = 3;     // листы после папки
const MARK = 0.25;     // позиция маркера по ширине области

// Движение ленты
const SNAP_TAU = 0.042;   // с: экспоненциальный «доезд» до папки
const FLING_TAU = 0.29;   // с: затухание скорости после свайпа
const SNAP_SPEED = 110;   // u/с: ниже этой скорости инерция сменяется доездом
const MAX_SPEED = 6000;   // u/с: предел скорости свайпа
const DRAG_START = 6;     // px: сдвиг, после которого нажатие становится перетаскиванием

const MARKUP = `
  <div class="ribbon"><div class="track"></div></div>
  <div class="marker-tri-top" aria-hidden="true"></div>
  <div class="marker-line" aria-hidden="true"></div>
  <div class="scale" aria-hidden="true">
    <div class="scale-track"><div class="scale-line"></div><div class="scale-fill"></div><div class="scale-dots"></div><div class="scale-head"></div></div>
    <span class="scale-num"></span>
  </div>
  <div class="marker-tri" aria-hidden="true"></div>`;

const SHEET = '<div class="pb"></div><div class="pf"></div>';
/** Плоская иконка папки: задняя стенка с ярлычком и передняя стенка. */
const FOLDER_ICON =
  '<svg viewBox="0 0 24 22" aria-hidden="true" focusable="false">' +
  '<path class="fb" d="M3.4 2H9a1.3 1.3 0 0 1 .95.4L11.8 4.4h8.8A1.4 1.4 0 0 1 22 5.8v12.8a1.4 1.4 0 0 1-1.4 1.4H3.4A1.4 1.4 0 0 1 2 18.6V3.4A1.4 1.4 0 0 1 3.4 2z"/>' +
  '<path class="ff" d="M2 8.6a1.4 1.4 0 0 1 1.4-1.4h17.2A1.4 1.4 0 0 1 22 8.6v10A1.4 1.4 0 0 1 20.6 20H3.4A1.4 1.4 0 0 1 2 18.6z"/>' +
  '</svg>';

function mk(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}

/**
 * root — корневой элемент раздела (.archive): лента и шкала добавляются в его начало, --u ставится на нём.
 * onSelect(index) — к маркеру подъехала другая папка; onAdd() — щелчок по «Новой группе»;
 * onMenu(index, anchor) — правая кнопка на папке.
 */
export function createRibbon(root, { onSelect = () => {}, onAdd = () => {}, onMenu = () => {} } = {}) {
  root.insertAdjacentHTML('afterbegin', MARKUP);
  const $ = (s) => root.querySelector(s);
  const ribbon = $('.ribbon');
  const track = $('.track');
  const scale = $('.scale');
  const dots = $('.scale-dots');
  const fill = $('.scale-fill');
  const head = $('.scale-head');
  const num = $('.scale-num');

  let list = [];                 // [{ id, name, label, count, dim }]
  let cats = [], plates = [], heads = [], adder = null;
  let U = 1, markX = 0, cur = 0;
  const motion = { pos: 0, target: 0, vel: 0, mode: 'idle', goal: 0, raf: 0, last: 0 };

  // ───────── построение ─────────
  function build() {
    const frag = document.createDocumentFragment();
    track.textContent = '';
    cats = []; plates = []; heads = [];
    let slot = 0;
    const filler = (k) => {
      for (let i = 0; i < k; i++) {
        const el = mk('div', 'plate', SHEET);
        plates.push({ slot: slot++, el });
        frag.appendChild(el);
      }
    };
    const folder = (cls, label, ref, withIcon) => {
      let sheets = '';
      for (let k = 0; k < 4; k++) sheets += `<div class="plate k${k}" style="--o:${(k - 1.5) * P}"${ref}>${SHEET}</div>`;
      return mk('div', cls, sheets + (withIcon ? `<div class="cat-icon">${FOLDER_ICON}</div>` : '') + `<div class="cat-label"${ref}>${label}</div>`);
    };

    filler(LEAD);
    list.forEach((g, i) => {
      const h = { i, sep: slot + 0.5 };
      slot += 2;
      filler(GAP_IN);
      const cat = { i, center: slot + 1.5 };
      slot += 4;
      filler(GAP_OUT);
      h.end = slot + 0.5;
      cat.el = folder('cat', esc(g.name), ` data-ref="${i}"`, true);
      cat.el.title = g.name;
      frag.appendChild(cat.el);
      h.sepEl = mk('div', 'gsep');
      h.el = mk('div', 'ghead', '<span class="gtitle"></span><span class="gline"></span>');
      frag.appendChild(h.sepEl);
      frag.appendChild(h.el);
      cats.push(cat);
      heads.push(h);
    });
    // пунктирная папка «Новая группа» после последней
    const sep = slot + 0.5;
    slot += 2;
    filler(GAP_IN);
    adder = { center: slot + 1.5, sep, sepEl: mk('div', 'gsep') };
    slot += 4;
    adder.el = folder('cat add', `${icon('plus')}<span>Новая группа</span>`, ' data-add=""', false);
    frag.appendChild(adder.sepEl);
    frag.appendChild(adder.el);
    filler(TRAIL);
    track.appendChild(frag);
    paintLabels();
  }

  function paintLabels() {
    list.forEach((g, i) => {
      const h = heads[i], c = cats[i];
      if (!h || !c) return;
      h.el.querySelector('.gtitle').textContent = g.label || '';
      c.el.classList.toggle('dim', !!g.dim);
      h.el.classList.toggle('dim', !!g.dim);
      c.el.dataset.fill = Number(g.count) > 0 ? '1' : '0';
    });
  }

  /** Пересчёт масштаба под область раздела. false — раздел скрыт и измерить его нельзя. */
  function layout() {
    const W = root.clientWidth, H = root.clientHeight;
    if (!W || !H) return false;
    U = Math.min(W / 1040, H / 480);
    markX = W * MARK;
    root.style.setProperty('--u', U + 'px');
    const pu = P * U;
    for (const p of plates) p.el.style.left = p.slot * pu + 'px';
    for (const c of cats) c.el.style.left = c.center * pu + 'px';
    for (const h of heads) {
      h.sepEl.style.left = h.sep * pu + 'px';
      h.el.style.left = (h.sep * pu + 12 * U) + 'px';
      h.el.style.width = Math.max(0, (h.end - h.sep) * pu - 24 * U) + 'px';
    }
    if (adder) {
      adder.el.style.left = adder.center * pu + 'px';
      adder.sepEl.style.left = adder.sep * pu + 'px';
    }
    return true;
  }

  // ───────── движение ─────────
  // Выбранной всегда считается папка, ближайшая к маркеру.
  function posFor(i) {
    const c = cats[i];
    return markX - (c ? c.center : adder ? adder.center : LEAD + 3) * P * U;
  }

  function nearestIndex(pos) {
    const x = (markX - pos) / (P * U);
    let best = -1, bd = Infinity;
    cats.forEach((c, i) => {
      const d = Math.abs(c.center - x);
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }

  const bounds = () => [posFor(Math.max(0, cats.length - 1)), posFor(0)];

  function applyPos() {
    track.style.transform = `translate3d(${motion.pos}px,0,0)`;
    const n = nearestIndex(motion.pos);
    if (n >= 0 && n !== cur) {
      cur = n;
      markActive();
      updateScale();
      onSelect(n);
    }
  }

  function tick(now) {
    motion.raf = 0;
    const dt = clamp((now - motion.last) / 1000, 0, 0.05);
    motion.last = now;
    if (motion.mode === 'fling') {
      motion.pos += motion.vel * dt;
      motion.vel *= Math.exp(-dt / FLING_TAU);
      const [lo, hi] = bounds();
      if (motion.pos < lo || motion.pos > hi) {
        motion.pos = clamp(motion.pos, lo, hi);
        toSnap(nearestIndex(motion.pos));
      } else if (Math.abs(motion.vel) < SNAP_SPEED * U) {
        toSnap(nearestIndex(motion.pos));
      }
    } else if (motion.mode === 'snap') {
      motion.pos = motion.target + (motion.pos - motion.target) * Math.exp(-dt / SNAP_TAU);
      if (Math.abs(motion.pos - motion.target) < 0.1) {
        motion.pos = motion.target;
        motion.mode = 'idle';
      }
    }
    applyPos();
    if (motion.mode === 'snap' || motion.mode === 'fling') motion.raf = requestAnimationFrame(tick);
  }

  function run() {
    if (motion.raf) return;
    motion.last = performance.now();
    motion.raf = requestAnimationFrame(tick);
    // в скрытой панели браузера кадры не идут — доводим ленту таймером
    clearTimeout(run.t);
    run.t = setTimeout(() => {
      if (motion.mode === 'snap' && motion.raf) {
        cancelAnimationFrame(motion.raf);
        motion.raf = 0;
        motion.pos = motion.target;
        motion.mode = 'idle';
        applyPos();
      }
    }, 900);
  }

  function stopMotion() {
    if (motion.raf) cancelAnimationFrame(motion.raf);
    motion.raf = 0;
    motion.mode = 'idle';
  }

  function toSnap(i) {
    if (i < 0) return;
    motion.goal = i;
    motion.target = posFor(i);
    motion.mode = 'snap';
  }

  function snapTo(i) {
    if (!cats.length) return;
    toSnap(clamp(i, 0, cats.length - 1));
    run();
  }

  function jumpTo(i) {
    stopMotion();
    motion.goal = clamp(i, 0, Math.max(0, cats.length - 1));
    motion.pos = motion.target = posFor(motion.goal);
    track.style.transform = `translate3d(${motion.pos}px,0,0)`;
    if (cats.length && motion.goal !== cur) {
      cur = motion.goal;
      markActive();
      updateScale();
      onSelect(cur);
    }
  }

  function markActive() {
    cats.forEach((c, k) => c.el.classList.toggle('on', k === cur));
    heads.forEach((h, k) => h.el.classList.toggle('on', k === cur));
  }

  // ───────── шкала: точка на группу ─────────
  function renderDots() {
    const n = cats.length;
    scale.classList.toggle('empty', !n);
    dots.innerHTML = cats.map((_, i) => `<i style="left:${n > 1 ? (i / (n - 1) * 100).toFixed(3) : 0}%"></i>`).join('');
  }

  function updateScale() {
    const n = cats.length;
    const i = clamp(cur, 0, Math.max(0, n - 1));
    const p = n > 1 ? (i / (n - 1)) * 100 : 0;
    fill.style.width = p + '%';
    head.style.left = p + '%';
    dots.querySelectorAll('i').forEach((d, k) => d.classList.toggle('passed', k < i));
    num.innerHTML = n ? `<b>${i + 1}</b> из ${n}` : '';
  }

  // ───────── события ─────────
  let clickBlockUntil = 0;
  ribbon.addEventListener('click', (e) => {
    // щелчок, которым закончилось перетаскивание ленты, не выбирает папку
    if (performance.now() < clickBlockUntil) return;
    if (e.target.closest('[data-add]')) { onAdd(); return; }
    const pick = e.target.closest('[data-ref]');
    if (pick) snapTo(+pick.dataset.ref);
  });
  ribbon.addEventListener('contextmenu', (e) => {
    const pick = e.target.closest('[data-ref]');
    if (!pick) return;
    e.preventDefault();
    const i = +pick.dataset.ref;
    snapTo(i);
    onMenu(i, cats[i] ? cats[i].el.querySelector('.cat-label') : pick);
  });

  // колесо: одно деление — одна папка
  let wheelAcc = 0, wheelAt = 0, wheelStepAt = 0;
  ribbon.addEventListener('wheel', (e) => {
    e.preventDefault();
    const d = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    const now = performance.now();
    if (now - wheelAt > 250) wheelAcc = 0;
    wheelAt = now;
    wheelAcc += e.deltaMode === 1 ? d * 40 : d;
    if (Math.abs(wheelAcc) >= 50 && now - wheelStepAt > 90) {
      snapTo(motion.goal + (wheelAcc > 0 ? 1 : -1));
      wheelAcc = 0;
      wheelStepAt = now;
    }
  }, { passive: false });

  // перетаскивание: лента следует за указателем, после отпускания катится по инерции
  // и доезжает до ближайшей папки
  let press = null;
  ribbon.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !cats.length) return;
    const moving = motion.mode !== 'idle';
    stopMotion();
    press = { id: e.pointerId, x: e.clientX, pos0: motion.pos, dragging: false, moving, samples: [[e.timeStamp, e.clientX]] };
  });

  ribbon.addEventListener('pointermove', (e) => {
    if (!press || e.pointerId !== press.id) return;
    const dx = e.clientX - press.x;
    if (!press.dragging) {
      if (Math.abs(dx) < DRAG_START) return;
      press.dragging = true;
      motion.mode = 'drag';
      try { ribbon.setPointerCapture(e.pointerId); } catch (err) { /* указатель уже отпущен */ }
      ribbon.classList.add('dragging');
    }
    const [lo, hi] = bounds();
    let p = press.pos0 + dx;
    if (p > hi) p = hi + (p - hi) * 0.35;
    else if (p < lo) p = lo + (p - lo) * 0.35;
    motion.pos = p;
    const s = press.samples;
    s.push([e.timeStamp, e.clientX]);
    while (s.length > 2 && e.timeStamp - s[0][0] > 100) s.shift();
    applyPos();
  });

  function endPress(e) {
    if (!press || e.pointerId !== press.id) return;
    const p = press;
    press = null;
    if (!p.dragging) {
      if (p.moving) snapTo(nearestIndex(motion.pos));
      return;
    }
    ribbon.classList.remove('dragging');
    clickBlockUntil = performance.now() + 300;
    const s = p.samples, last = s[s.length - 1];
    let v = 0;
    if (e.timeStamp - last[0] < 60 && s.length > 1 && last[0] > s[0][0]) {
      v = (last[1] - s[0][1]) / ((last[0] - s[0][0]) / 1000);
    }
    v = clamp(v, -MAX_SPEED * U, MAX_SPEED * U);
    const [lo, hi] = bounds();
    if (Math.abs(v) < SNAP_SPEED * U || motion.pos < lo || motion.pos > hi) {
      snapTo(nearestIndex(motion.pos));
    } else {
      motion.vel = v;
      motion.mode = 'fling';
      run();
    }
  }
  ribbon.addEventListener('pointerup', endPress);
  ribbon.addEventListener('pointercancel', endPress);

  // Размер области меняется при смене размера окна, сворачивании боковой панели
  // и при возвращении в раздел (пока он скрыт, размер нулевой).
  let resizeT = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(resizeT);
    resizeT = requestAnimationFrame(() => {
      if (!layout()) return;
      jumpTo(cur);
      updateScale();
    });
  }).observe(root);

  const sameShape = (a, b) => a.length === b.length && a.every((g, i) => g.id === b[i].id && g.name === b[i].name);

  return {
    /** Группы ленты: [{ id, name, label — подпись над папкой, count — элементов в группе, dim — приглушить }].
     *  Состав или названия изменились (или instant) — лента строится заново и сразу встаёт на
     *  select; иначе меняются только подписи, а идущее движение ленты не прерывается. */
    set(next, { select = cur, instant = false } = {}) {
      const rebuild = !sameShape(list, next);
      list = next.map((g) => ({ ...g }));
      if (rebuild) {
        build();
        renderDots();
        layout();
      } else {
        paintLabels();
      }
      if (!rebuild && !instant) return;
      track.classList.add('instant');
      cur = -1;
      jumpTo(clamp(select, 0, Math.max(0, list.length - 1)));
      if (!list.length) { cur = 0; updateScale(); }
      void track.offsetWidth;
      track.classList.remove('instant');
    },
    get index() { return cur; },
    /** Плавно подвести папку к маркеру. */
    select: (i) => snapTo(i),
    step: (d) => snapTo(motion.goal + d),
    layout,
    stop: stopMotion,
  };
}
