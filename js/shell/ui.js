/* OmniArchive — общие элементы интерфейса: уведомления, всплывающие меню, диалоги, подсказки.
 * Открытые меню и диалоги лежат в общем стеке: Esc закрывает верхний, а горячие клавиши
 * разделов в это время не срабатывают (см. hasOverlay).
 */
import { clamp, esc, html } from '../core/util.js';
import { icon } from '../core/icons.js';

const stack = [];
let toastHost = null;

export function initUI({ toasts }) {
  toastHost = toasts;
  initTooltips();
  // Esc закрывает верхнее меню или диалог
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !stack.length) return;
    e.preventDefault();
    e.stopPropagation();
    stack[stack.length - 1].close();
  }, true);
}

/** Открыто ли сейчас меню или диалог. */
export const hasOverlay = () => stack.length > 0;

// ───────── уведомления ─────────
/** Короткое уведомление сверху. Одинаковые сообщения не дублируются — таймер продлевается. */
export function toast(text, { action, onAction, timeout = 5000 } = {}) {
  if (!toastHost) return null;
  for (const t of toastHost.children) {
    if (t.dataset.text === text && !t.classList.contains('out')) { t.restart(); return null; }
  }
  const el = html('<div class="toast" role="status"><span class="toast-text"></span></div>');
  el.dataset.text = text;
  el.querySelector('.toast-text').textContent = text;
  if (action) {
    const b = html('<button type="button" class="toast-btn"></button>');
    b.textContent = action;
    b.addEventListener('click', () => { close(); if (onAction) onAction(); });
    el.appendChild(b);
  }
  const x = html(`<button type="button" class="toast-x" aria-label="Закрыть">${icon('x')}</button>`);
  x.addEventListener('click', close);
  el.appendChild(x);
  toastHost.appendChild(el);
  while (toastHost.children.length > 3) toastHost.firstElementChild.remove();

  let timer = 0;
  el.restart = () => { clearTimeout(timer); timer = setTimeout(close, timeout); };
  el.addEventListener('pointerenter', () => clearTimeout(timer));
  el.addEventListener('pointerleave', el.restart);
  el.restart();

  function close() {
    clearTimeout(timer);
    if (el.classList.contains('out')) return;
    el.classList.add('out');
    setTimeout(() => el.remove(), 180);
  }
  return { close };
}

// ───────── всплывающее окно у кнопки ─────────
/** Всплывающее окно возле anchor. placement: 'top' | 'bottom', align: 'start' | 'end'. */
export function openPopover(anchor, content, { placement = 'top', align = 'start', className = '', onClose } = {}) {
  closePopovers();
  const el = html(`<div class="pop ${className}"></div>`);
  el.appendChild(content);
  document.body.appendChild(el);
  anchor.setAttribute('aria-expanded', 'true');

  const entry = { kind: 'pop', close };
  stack.push(entry);

  function position() {
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight, gap = 8;
    let top = placement === 'top' ? r.top - h - gap : r.bottom + gap;
    if (placement === 'top' && top < gap) top = r.bottom + gap;
    if (placement === 'bottom' && top + h > innerHeight - gap) top = r.top - h - gap;
    const left = align === 'end' ? r.right - w : r.left;
    el.style.left = clamp(left, gap, innerWidth - w - gap) + 'px';
    el.style.top = clamp(top, gap, innerHeight - h - gap) + 'px';
  }
  position();

  const onDown = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) close(); };
  document.addEventListener('pointerdown', onDown, true);
  window.addEventListener('resize', close);
  window.addEventListener('blur', close);

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('resize', close);
    window.removeEventListener('blur', close);
    const i = stack.indexOf(entry);
    if (i >= 0) stack.splice(i, 1);
    anchor.setAttribute('aria-expanded', 'false');
    el.remove();
    if (onClose) onClose();
  }
  return { el, close, position };
}

function closePopovers() {
  for (const e of stack.filter((x) => x.kind === 'pop')) e.close();
}

// ───────── меню ─────────
/** Меню из пунктов { icon, label, sub, checked, disabled, onSelect } и разделителей '-'. */
export function openMenu(anchor, items, options = {}) {
  const list = html('<div class="menu" role="menu"></div>');
  for (const it of items) {
    if (it === '-') { list.appendChild(html('<div class="menu-sep" role="separator"></div>')); continue; }
    if (it.heading) { list.appendChild(html(`<div class="menu-head">${esc(it.heading)}</div>`)); continue; }
    const b = html(
      `<button type="button" class="menu-item" role="menuitem">${it.icon ? icon(it.icon) : ''}` +
      `<span class="menu-text"><span class="menu-label">${esc(it.label)}</span>` +
      `${it.sub ? `<span class="menu-sub">${esc(it.sub)}</span>` : ''}</span>` +
      `${it.checked ? icon('check', 'i menu-check') : ''}</button>`);
    b.disabled = !!it.disabled;
    b.addEventListener('click', () => { pop.close(); if (it.onSelect) it.onSelect(); });
    list.appendChild(b);
  }
  const pop = openPopover(anchor, list, options);
  list.addEventListener('keydown', (e) => menuKeys(e, list));
  const first = list.querySelector('.menu-item:not(:disabled)');
  if (first) first.focus({ preventScroll: true });
  return pop;
}

/** Стрелки вверх/вниз двигают фокус по пунктам меню. */
export function menuKeys(e, box) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const items = [...box.querySelectorAll('.menu-item:not(:disabled)')];
  if (!items.length) return;
  const i = items.indexOf(document.activeElement);
  const n = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
  items[n].focus();
}

// ───────── диалог ─────────
/** Модальное окно. body и footer — элементы. Возвращает { el, body, close }. */
export function openDialog({ title, subtitle = '', body, footer, width = 680, className = '', onClose }) {
  closePopovers();
  const id = 'dlg-' + Math.random().toString(36).slice(2, 8);
  const back = html(
    `<div class="modal-back"><div class="modal ${className}" role="dialog" aria-modal="true" aria-labelledby="${id}" tabindex="-1">` +
    `<div class="modal-head"><div class="modal-titles"><h2 class="modal-title" id="${id}"></h2>` +
    `<p class="modal-sub"></p></div>` +
    `<button type="button" class="icon-btn modal-x" aria-label="Закрыть">${icon('x')}</button></div>` +
    '<div class="modal-body"></div></div></div>');
  const modal = back.firstElementChild;
  modal.style.setProperty('--w', width + 'px');
  modal.querySelector('.modal-title').textContent = title;
  const sub = modal.querySelector('.modal-sub');
  sub.textContent = subtitle;
  sub.hidden = !subtitle;
  modal.querySelector('.modal-body').appendChild(body);
  if (footer) {
    footer.classList.add('modal-foot');
    modal.appendChild(footer);
  }
  modal.querySelector('.modal-x').addEventListener('click', () => close());
  back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });

  // Tab не выходит за пределы окна
  modal.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const f = [...modal.querySelectorAll('button:not(:disabled), [href], input:not(:disabled), textarea, select, [tabindex]:not([tabindex="-1"])')]
      .filter((x) => x.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  const prev = document.activeElement;
  document.body.appendChild(back);
  const entry = { kind: 'dialog', close };
  stack.push(entry);
  modal.focus({ preventScroll: true });

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    const i = stack.indexOf(entry);
    if (i >= 0) stack.splice(i, 1);
    back.classList.add('out');
    setTimeout(() => back.remove(), 140);
    if (prev && prev.isConnected) prev.focus({ preventScroll: true });
    if (onClose) onClose();
  }
  return { el: modal, body, close };
}

/** Окно подтверждения. Возвращает Promise<boolean>. */
export function confirmDialog({ title, text, ok = 'Подтвердить', cancel = 'Отмена' }) {
  return new Promise((resolve) => {
    let result = false;
    const body = html('<p class="confirm-text"></p>');
    body.textContent = text;
    const foot = html(
      `<div><button type="button" class="btn btn-quiet" data-a="no">${esc(cancel)}</button>` +
      `<button type="button" class="btn btn-primary" data-a="yes">${esc(ok)}</button></div>`);
    const dlg = openDialog({ title, body, footer: foot, width: 420, className: 'modal-confirm', onClose: () => resolve(result) });
    foot.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]');
      if (!b) return;
      result = b.dataset.a === 'yes';
      dlg.close();
    });
    foot.querySelector('[data-a="yes"]').focus();
  });
}

// ───────── подсказки ─────────
/* Подсказка у элемента с data-tip="Текст" (data-kbd — сочетание клавиш, data-tip-side — сторона).
 * data-tip-collapsed — показывать только при свёрнутой боковой панели. */
function initTooltips() {
  let tip = null, timer = 0, cur = null;

  function hide() {
    clearTimeout(timer);
    cur = null;
    if (tip) { tip.remove(); tip = null; }
  }

  function show(t) {
    if (!t.isConnected) return;
    tip = html('<div class="tip" role="tooltip"></div>');
    tip.textContent = t.dataset.tip;
    if (t.dataset.kbd) tip.appendChild(html(`<kbd>${esc(t.dataset.kbd)}</kbd>`));
    document.body.appendChild(tip);
    const r = t.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    const side = t.dataset.tipSide || 'top';
    let x, y;
    if (side === 'right') { x = r.right + 10; y = r.top + r.height / 2 - h / 2; }
    else if (side === 'bottom') { x = r.left + r.width / 2 - w / 2; y = r.bottom + 8; }
    else { x = r.left + r.width / 2 - w / 2; y = r.top - h - 8; if (y < 6) y = r.bottom + 8; }
    tip.style.left = clamp(x, 6, innerWidth - w - 6) + 'px';
    tip.style.top = clamp(y, 6, innerHeight - h - 6) + 'px';
  }

  document.addEventListener('pointerover', (e) => {
    const t = e.target.closest ? e.target.closest('[data-tip]') : null;
    if (t === cur) return;
    hide();
    if (!t || !t.dataset.tip) return;
    if ('tipCollapsed' in t.dataset && !document.querySelector('.app.side-collapsed')) return;
    if (t.getAttribute('aria-expanded') === 'true') return;
    cur = t;
    timer = setTimeout(() => show(t), 400);
  });
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
}
