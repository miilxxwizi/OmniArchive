/* OmniArchive · Заметки — всплывающие элементы редактора: меню «/», панель оформления выделенного
 * текста, контекстное меню (Вырезать · Копировать · Вставить · Создать термин), карточка термина,
 * пояснение выделенного фрагмента и окна «Термин» и «Ссылка».
 * Меню и окна — из общего набора каркаса (shell/ui.js): Esc закрывает верхнее, горячие клавиши
 * разделов в это время не срабатывают.
 */
import { esc, html, clamp } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openPopover, openDialog, menuKeys } from '../../shell/ui.js';
import { TYPES } from './model.js';

/** Точка-якорь для всплывающих окон (у курсора или указателя). */
export function pointAnchor(rect) {
  const a = html('<span class="nb-point" aria-hidden="true"></span>');
  a.style.left = rect.left + 'px';
  a.style.top = rect.top + 'px';
  a.style.width = Math.max(1, rect.width || 0) + 'px';
  a.style.height = Math.max(1, rect.height || 0) + 'px';
  document.body.appendChild(a);
  return a;
}

// ───────── меню «/» ─────────
const SLASH = ['p', 'h1', 'h2', 'h3', 'todo', 'ul', 'ol', 'quote', 'callout', 'code', 'divider', 'image', 'table', 'chart'];

/** Меню блоков. onPick(type). Фокус остаётся в тексте: стрелки и Enter передаёт редактор (key). */
export function createSlashMenu() {
  let pop = null, anchor = null, items = [], index = 0, onPick = null, box = null;

  function filter(query) {
    const q = String(query || '').toLowerCase().replace(/ё/g, 'е').trim();
    return SLASH.filter((t) => !q || TYPES[t].label.toLowerCase().includes(q) || TYPES[t].keys.split(' ').some((k) => k.startsWith(q)));
  }

  function render() {
    if (!box) return;
    box.innerHTML = items.length
      ? '<div class="menu-head">Блоки</div>' + items.map((t, i) =>
        `<button type="button" class="menu-item nb-slash-item${i === index ? ' on' : ''}" data-type="${t}" tabindex="-1">` +
        `<span class="nb-slash-icon">${icon(TYPES[t].icon)}</span><span class="menu-text"><span class="menu-label">${esc(TYPES[t].label)}</span>` +
        `<span class="menu-sub">${esc(TYPES[t].hint)}</span></span></button>`).join('')
      : '<div class="nb-slash-empty">Нет такого блока</div>';
    const on = box.querySelector('.on');
    if (on) on.scrollIntoView({ block: 'nearest' });
    if (pop) pop.position();
  }

  const api = {
    get open() { return !!pop; },
    show(rect, query, pick) {
      onPick = pick;
      items = filter(query);
      index = 0;
      if (!pop) {
        box = html('<div class="menu nb-slash" role="listbox" aria-label="Блоки"></div>');
        box.addEventListener('pointerdown', (e) => e.preventDefault());
        box.addEventListener('click', (e) => {
          const b = e.target.closest('[data-type]');
          if (b) { const f = onPick; api.close(); if (f) f(b.dataset.type); }
        });
        anchor = pointAnchor(rect);
        pop = openPopover(anchor, box, { placement: 'bottom', className: 'pop-slash', onClose: () => { pop = null; if (anchor) anchor.remove(); anchor = null; box = null; } });
      }
      render();
    },
    update(query) {
      if (!pop) return;
      items = filter(query);
      index = Math.min(index, Math.max(0, items.length - 1));
      render();
      // долго нет совпадений — меню не нужно
      if (!items.length && String(query).length > 12) api.close();
    },
    /** Клавиша из текста. → true, если меню её обработало. */
    key(e) {
      if (!pop) return false;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (items.length) index = (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        render();
        return true;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        if (!items.length) { api.close(); return false; }
        const t = items[index], f = onPick;
        api.close();
        if (f) f(t);
        return true;
      }
      if (e.key === 'Escape') { api.close(); return true; }
      return false;
    },
    close() { if (pop) pop.close(); },
  };
  return api;
}

// ───────── панель оформления выделенного текста ─────────
const FORMATS = [
  { cmd: 'bold', icon: 'bold', tip: 'Жирный', kbd: 'Ctrl+B' },
  { cmd: 'italic', icon: 'italic', tip: 'Курсив', kbd: 'Ctrl+I' },
  { cmd: 'underline', icon: 'underline', tip: 'Подчёркнутый', kbd: 'Ctrl+U' },
  { cmd: 'strike', icon: 'strike', tip: 'Зачёркнутый', kbd: 'Ctrl+Shift+S' },
  { cmd: 'code', icon: 'code', tip: 'Код', kbd: 'Ctrl+E' },
  { cmd: 'mark', icon: 'pencil', tip: 'Выделить цветом', kbd: 'Ctrl+Shift+H' },
  { cmd: 'link', icon: 'link', tip: 'Ссылка', kbd: 'Ctrl+K' },
];

/** Плавающая панель над выделением. onAction(cmd). */
export function createToolbar(onAction) {
  const el = html(
    '<div class="nb-toolbar" role="toolbar" aria-label="Оформление" hidden>' +
    FORMATS.map((f) => `<button type="button" class="nb-tb-btn" data-cmd="${f.cmd}" data-tip="${esc(f.tip)}" data-kbd="${f.kbd}" aria-label="${esc(f.tip)}">${icon(f.icon)}</button>`).join('') +
    '<span class="nb-tb-sep"></span>' +
    `<button type="button" class="nb-tb-btn nb-tb-wide" data-cmd="term" data-tip="Сохранить в словарь терминов">${icon('book')}<span>Термин</span></button>` +
    `<button type="button" class="nb-tb-btn nb-tb-wide" data-cmd="explain">${icon('spark')}<span>Пояснить</span></button>` +
    '</div>');
  document.body.appendChild(el);
  // нажатие не должно снимать выделение текста
  el.addEventListener('pointerdown', (e) => e.preventDefault());
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cmd]');
    if (b && !b.disabled) onAction(b.dataset.cmd);
  });
  const explainBtn = el.querySelector('[data-cmd="explain"]');

  return {
    el,
    get shown() { return !el.hidden; },
    show(rect, { states = {}, aiReady = false, readOnly = false } = {}) {
      for (const b of el.querySelectorAll('[data-cmd]')) {
        const c = b.dataset.cmd;
        b.classList.toggle('on', !!states[c]);
        b.hidden = readOnly && c !== 'term' && c !== 'explain';
      }
      el.querySelector('.nb-tb-sep').hidden = readOnly;
      explainBtn.disabled = !aiReady;
      explainBtn.dataset.tip = aiReady ? 'Кратко пояснить фрагмент — локальная модель' : 'Пояснение работает с локальной моделью — её запуск ещё не встроен в приложение';
      el.hidden = false;
      const w = el.offsetWidth, h = el.offsetHeight;
      let top = rect.top - h - 10;
      if (top < 8) top = rect.bottom + 10;
      el.style.left = clamp(rect.left + rect.width / 2 - w / 2, 8, innerWidth - w - 8) + 'px';
      el.style.top = clamp(top, 8, innerHeight - h - 8) + 'px';
    },
    hide() { el.hidden = true; },
    destroy() { el.remove(); },
  };
}

// ───────── контекстное меню ─────────
/** Меню у точки: пункты { icon, label, kbd, disabled, onSelect }, '-' и { heading }. */
export function menuAt(x, y, items, { onClose } = {}) {
  const box = html('<div class="menu nb-ctx" role="menu"></div>');
  for (const it of items) {
    if (it === '-') { box.appendChild(html('<div class="menu-sep" role="separator"></div>')); continue; }
    if (it.heading) { box.appendChild(html(`<div class="menu-head">${esc(it.heading)}</div>`)); continue; }
    const b = html(`<button type="button" class="menu-item" role="menuitem">${it.icon ? icon(it.icon) : '<span class="i"></span>'}` +
      `<span class="menu-text"><span class="menu-label">${esc(it.label)}</span>${it.sub ? `<span class="menu-sub">${esc(it.sub)}</span>` : ''}</span>` +
      `${it.kbd ? `<kbd class="nb-kbd">${esc(it.kbd)}</kbd>` : ''}</button>`);
    b.disabled = !!it.disabled;
    b.addEventListener('pointerdown', (e) => e.preventDefault());
    b.addEventListener('click', () => { pop.close(); if (it.onSelect) it.onSelect(); });
    box.appendChild(b);
  }
  const anchor = pointAnchor({ left: x, top: y, width: 1, height: 1 });
  const pop = openPopover(anchor, box, { placement: 'bottom', className: 'pop-ctx', onClose: () => { anchor.remove(); if (onClose) onClose(); } });
  box.addEventListener('keydown', (e) => menuKeys(e, box));
  return pop;
}

// ───────── карточка термина и пояснение ─────────
/** Плавающая карточка у фрагмента текста (значение термина или пояснение модели). */
export function createCard() {
  const el = html('<div class="nb-card" role="dialog" hidden></div>');
  document.body.appendChild(el);
  let hideTimer = 0, onLeave = null;
  el.addEventListener('pointerenter', () => clearTimeout(hideTimer));
  el.addEventListener('pointerleave', () => { if (onLeave) onLeave(); });

  const api = {
    el,
    get shown() { return !el.hidden; },
    /** content — элемент; rect — прямоугольник фрагмента. */
    show(rect, content, { kind = '', leave = null } = {}) {
      clearTimeout(hideTimer);
      onLeave = leave;
      el.dataset.kind = kind;
      el.textContent = '';
      el.appendChild(content);
      el.hidden = false;
      api.place(rect);
    },
    place(rect) {
      const w = el.offsetWidth, h = el.offsetHeight;
      let top = rect.bottom + 8;
      if (top + h > innerHeight - 8) top = rect.top - h - 8;
      el.style.left = clamp(rect.left, 8, innerWidth - w - 8) + 'px';
      el.style.top = clamp(top, 8, innerHeight - h - 8) + 'px';
    },
    hideSoon(ms = 220) { clearTimeout(hideTimer); hideTimer = setTimeout(api.hide, ms); },
    hide() { clearTimeout(hideTimer); el.hidden = true; el.textContent = ''; onLeave = null; },
    destroy() { el.remove(); },
  };
  return api;
}

/** Содержимое карточки термина. */
export function termCardContent(t, { onEdit, onOpen, readOnly = false } = {}) {
  const c = html(
    `<div class="nb-term-card"><div class="nb-tc-head">${icon('book')}<b class="nb-tc-term"></b></div>` +
    '<p class="nb-tc-meaning"></p><p class="nb-tc-aliases" hidden></p>' +
    `<div class="nb-tc-actions">${readOnly ? '' : `<button type="button" class="btn btn-quiet btn-sm" data-a="edit">${icon('pencil')}Изменить</button>`}` +
    `<button type="button" class="btn btn-quiet btn-sm" data-a="open">${icon('search')}В словаре</button></div></div>`);
  c.querySelector('.nb-tc-term').textContent = t.term;
  c.querySelector('.nb-tc-meaning').textContent = t.meaning || 'Значение пока не задано.';
  c.querySelector('.nb-tc-meaning').classList.toggle('empty', !t.meaning);
  if (t.aliases && t.aliases.length) {
    const a = c.querySelector('.nb-tc-aliases');
    a.hidden = false;
    a.textContent = 'Также: ' + t.aliases.join(', ');
  }
  c.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    if (b.dataset.a === 'edit' && onEdit) onEdit();
    if (b.dataset.a === 'open' && onOpen) onOpen();
  });
  return c;
}

/** Содержимое пузыря пояснения. → { el, set(text), fail(text) } */
export function explainContent(fragment, { onSaveTerm, onCopy } = {}) {
  const c = html(
    `<div class="nb-explain"><div class="nb-tc-head">${icon('spark')}<span class="nb-ex-frag"></span></div>` +
    '<div class="nb-ex-body"><span class="spinner"></span><span>Модель думает…</span></div>' +
    `<div class="nb-tc-actions" hidden><button type="button" class="btn btn-quiet btn-sm" data-a="term">${icon('book')}В словарь</button>` +
    `<button type="button" class="btn btn-quiet btn-sm" data-a="copy">${icon('copy')}Копировать</button></div></div>`);
  c.querySelector('.nb-ex-frag').textContent = fragment.length > 60 ? fragment.slice(0, 59) + '…' : fragment;
  let text = '';
  c.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    if (b.dataset.a === 'term' && onSaveTerm) onSaveTerm(text);
    if (b.dataset.a === 'copy' && onCopy) onCopy(text);
  });
  return {
    el: c,
    set(t) {
      text = t;
      const body = c.querySelector('.nb-ex-body');
      body.textContent = t;
      c.querySelector('.nb-tc-actions').hidden = false;
    },
    fail(t) { c.querySelector('.nb-ex-body').textContent = t; },
  };
}

// ───────── окно «Термин» ─────────
/**
 * Создать или изменить термин. { term?, text, context, terms, ai } → Promise<термин | null>.
 * text — выделенный фрагмент (название по умолчанию), context — абзац для подсказки модели.
 */
export function termDialog({ term = null, text = '', context = '', meaning = '', terms, ai }) {
  return new Promise((resolve) => {
    let result = null;
    const body = html(
      '<div class="nb-term-form">' +
      '<label class="nb-field"><span>Термин</span><input class="nb-input" data-f="term" maxlength="120" autocomplete="off" spellcheck="false"></label>' +
      '<label class="nb-field"><span>Значение</span><textarea class="nb-input" data-f="meaning" rows="4" maxlength="4000" placeholder="Что означает этот термин"></textarea></label>' +
      '<label class="nb-field"><span>Другие формы и синонимы <em>через запятую, необязательно</em></span><input class="nb-input" data-f="aliases" maxlength="400" autocomplete="off"></label>' +
      '<p class="nb-form-note" hidden></p></div>');
    const foot = html(
      '<div>' +
      (ai && ai.ready ? `<button type="button" class="btn btn-quiet nb-suggest" data-a="ai">${icon('spark')}Предложить значение</button>` : '') +
      '<span class="nb-foot-gap"></span>' +
      '<button type="button" class="btn btn-quiet" data-a="cancel">Отмена</button>' +
      `<button type="button" class="btn btn-primary" data-a="save">${term ? 'Сохранить' : 'Создать термин'}</button></div>`);
    const $ = (f) => body.querySelector(`[data-f="${f}"]`);
    $('term').value = term ? term.term : text.trim().replace(/\s+/g, ' ').slice(0, 120);
    $('meaning').value = term ? term.meaning || '' : meaning;
    $('aliases').value = term ? (term.aliases || []).join(', ') : '';
    const note = body.querySelector('.nb-form-note');

    const dlg = openDialog({
      title: term ? 'Изменить термин' : 'Новый термин',
      subtitle: term ? '' : 'Слово будет подчёркнуто во всех заметках и при наведении покажет значение',
      body, footer: foot, width: 520, className: 'modal-term',
      onClose: () => resolve(result),
    });

    function check() {
      const t = $('term').value.trim();
      const twin = t && terms.find(t);
      if (!t) { note.hidden = false; note.textContent = 'Введите термин'; return false; }
      if (twin && (!term || twin.id !== term.id)) {
        note.hidden = false;
        note.textContent = `Термин «${twin.term}» уже есть в словаре — сохранение обновит его значение`;
        return true;
      }
      note.hidden = true;
      return true;
    }
    $('term').addEventListener('input', check);

    async function suggest(btn) {
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span>Модель думает…';
      const m = await ai.meaning($('term').value, context);
      btn.disabled = false;
      btn.innerHTML = `${icon('spark')}Предложить значение`;
      if (m) { $('meaning').value = m; $('meaning').focus(); }
      else { note.hidden = false; note.textContent = 'Модель не ответила — впишите значение сами'; }
    }

    function save() {
      if (!check()) { $('term').focus(); return; }
      const data = { term: $('term').value.trim(), meaning: $('meaning').value.trim(), aliases: $('aliases').value };
      if (term) {
        const twin = terms.find(data.term);
        if (twin && twin.id !== term.id) { terms.remove(term.id); result = terms.update(twin.id, data); }
        else result = terms.update(term.id, data);
      } else {
        result = terms.upsert(data).term;
      }
      dlg.close();
    }

    foot.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]');
      if (!b) return;
      if (b.dataset.a === 'cancel') dlg.close();
      if (b.dataset.a === 'save') save();
      if (b.dataset.a === 'ai') suggest(b);
    });
    body.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.target.tagName === 'INPUT')) { e.preventDefault(); save(); }
    });
    check();
    note.hidden = true;
    const focus = term || !$('term').value ? $(term ? 'meaning' : 'term') : $('meaning');
    setTimeout(() => { focus.focus(); if (focus.tagName === 'INPUT') focus.select(); }, 30);
  });
}

// ───────── окно «Ссылка» ─────────
/** Адрес ссылки. → Promise<string | null> ('' — убрать ссылку). */
export function linkDialog(current = '') {
  return new Promise((resolve) => {
    let result = null;
    const body = html('<div class="nb-term-form"><label class="nb-field"><span>Адрес</span><input class="nb-input" type="url" placeholder="https://" spellcheck="false" autocomplete="off"></label></div>');
    const foot = html(
      '<div>' + (current ? '<button type="button" class="btn btn-quiet" data-a="remove">Убрать ссылку</button>' : '') +
      '<span class="nb-foot-gap"></span><button type="button" class="btn btn-quiet" data-a="cancel">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-a="ok">Готово</button></div>');
    const input = body.querySelector('input');
    input.value = current;
    const dlg = openDialog({ title: current ? 'Изменить ссылку' : 'Добавить ссылку', body, footer: foot, width: 460, className: 'modal-term', onClose: () => resolve(result) });
    const ok = () => { result = input.value.trim(); dlg.close(); };
    foot.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]');
      if (!b) return;
      if (b.dataset.a === 'ok') ok();
      else if (b.dataset.a === 'remove') { result = ''; dlg.close(); }
      else dlg.close();
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}
