/* OmniArchive · Заметки — блочный редактор страницы (как в Notion, без лишнего).
 *
 * Страница — название и блоки: текст, заголовки, списки (маркированный, нумерованный, задачи),
 * цитата, выноска, код, разделитель, картинка, таблица, график. «/» открывает меню блоков,
 * «# », «- », «1. », «[] », «> », «```», «---» в начале строки превращают абзац в нужный блок.
 * Выделенный текст оформляется с панели над ним; ПКМ — меню «Вырезать · Копировать · Вставить ·
 * Создать термин». Термины словаря подчёркнуты пунктиром и показывают значение.
 *
 * Все правки — операции модели (model.js): их получает onOps (сохранение и командная работа),
 * отмена (Ctrl+Z) возвращает только свои правки, не задевая чужих. Правки участников приходят
 * через apply(ops) — курсор при этом остаётся на месте в тексте.
 */
import { esc, html, clamp } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openMenu } from '../../shell/ui.js';
import {
  TYPES, TEXTUAL, LISTS, MAX_INDENT, newBlock, uid, clone, cloneBlock, getField, setField, indexOf,
  applyOp, inverseOf, blockText, deriveTitle, textToBlocks, htmlToBlocks,
} from './model.js';
import { cleanInline, htmlToText, codeHtml, safeHref, textToHtml } from './sanitize.js';
import { getCaret, setCaret, textLength, splitAt, caretRect, onEdgeLine, positionAt, placeAt } from './caret.js';
import { mapOffset, merge3 } from './merge.js';
import { mountChart, chartDataEditor, KINDS } from './chart.js';
import { imageExt } from './store.js';
import {
  createSlashMenu, createToolbar, createCard, menuAt, termCardContent, explainContent, termDialog, linkDialog,
} from './popups.js';

const BLOCKS_MIME = 'application/x-omni-blocks';
const DRAG_MIME = 'application/x-omni-block';
const PH = {
  p: 'Введите текст или «/» для выбора блока', h1: 'Заголовок 1', h2: 'Заголовок 2', h3: 'Заголовок 3',
  ul: 'Пункт списка', ol: 'Пункт списка', todo: 'Задача', quote: 'Цитата', callout: 'Важная мысль', code: 'Код',
};
const ALWAYS_PH = new Set(['h1', 'h2', 'h3', 'ul', 'ol', 'todo', 'quote', 'callout']);
// начало абзаца → тип блока (длинные — раньше коротких)
const MD = [
  [/^###\s/, 'h3'], [/^##\s/, 'h2'], [/^#\s/, 'h1'], [/^[-*•]\s/, 'ul'], [/^1[.)]\s/, 'ol'],
  [/^\[\s?\]\s/, 'todo'], [/^\[[xхXХ]\]\s/, 'todo-done'], [/^>\s/, 'quote'], [/^!\s/, 'callout'],
];
const LIST_MARKS = ['•', '◦', '▪'];
const roman = (n) => ['', 'i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'][n] || String(n);
const numMark = (n, lvl) => (lvl % 3 === 0 ? `${n}.` : lvl % 3 === 1 ? `${String.fromCharCode(96 + ((n - 1) % 26) + 1)}.` : `${roman(n)}.`);

const keyOf = (id, field = 'html') => `${id}/${field}`;
function parseKey(key) {
  const i = String(key).indexOf('/');
  return i < 0 ? { id: key, field: '' } : { id: key.slice(0, i), field: key.slice(i + 1) };
}

/** Текст элемента с «\n» вместо <br> — смещения совпадают с caret.js. */
function plainText(el) {
  let s = '';
  const walk = (n) => {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) s += c.data;
      else if (c.nodeName === 'BR') s += '\n';
      else if (c.nodeType === 1) walk(c);
    }
  };
  walk(el);
  return s;
}

function blocksToHtml(blocks) {
  let out = '', list = '';
  const close = () => { if (list) { out += `</${list}>`; list = ''; } };
  for (const b of blocks) {
    const tag = b.type === 'ol' ? 'ol' : b.type === 'ul' || b.type === 'todo' ? 'ul' : '';
    if (tag !== list) { close(); if (tag) { out += `<${tag}>`; list = tag; } }
    const h = b.html || '';
    switch (b.type) {
      case 'h1': case 'h2': case 'h3': out += `<${b.type}>${h}</${b.type}>`; break;
      case 'ul': case 'ol': out += `<li>${h}</li>`; break;
      case 'todo': out += `<li>${b.checked ? '☑' : '☐'} ${h}</li>`; break;
      case 'quote': case 'callout': out += `<blockquote>${h}</blockquote>`; break;
      case 'code': out += `<pre>${h}</pre>`; break;
      case 'divider': out += '<hr>'; break;
      case 'table': {
        if (!b.table) break;
        out += '<table>' + b.table.rows.map((r) => '<tr>' + b.table.cols.map((c) => `<td>${(b.cells || {})[`${r}:${c}`] || ''}</td>`).join('') + '</tr>').join('') + '</table>';
        break;
      }
      case 'image': case 'chart': out += `<p>${esc(blockText(b))}</p>`; break;
      default: out += `<p>${h}</p>`;
    }
  }
  close();
  return out;
}

/**
 * Редактор в host.
 * opts: { note, store, terms, layer, ai, readOnly, toast, onOps(ops, meta), onCaret(pos),
 *         onOpenTerms(termId), onTermsChanged() }
 */
export function createEditor(host, opts) {
  const { note, store, terms, layer, ai, toast = () => {} } = opts;
  let readOnly = !!opts.readOnly;
  const els = new Map();                 // id блока → элемент
  const charts = new Map();              // id блока → график
  const chartData = new Map();           // id блока → таблица данных графика
  const undoStack = [], redoStack = [];
  const selected = new Set();            // выделенные блоки (режим выделения блоков)
  let slash = null, pendingCaret = null, peers = [], destroyed = false;
  let previewing = null;                 // модель пишет: { readOnly } до показа (см. preview)

  host.innerHTML = `
    <div class="nb-page" tabindex="-1" data-dropzone>
      <div class="nb-head">
        <div class="nb-title" data-key="title" role="textbox" aria-label="Название заметки" spellcheck="true"></div>
        <div class="nb-auto" hidden>${icon('spark')}<span></span></div>
      </div>
      <div class="nb-blocks" role="document" aria-label="Содержимое заметки"></div>
      <div class="nb-tail" aria-hidden="true"></div>
      <div class="nb-drop-line" hidden></div>
      <div class="nb-peers" aria-hidden="true"></div>
      <input type="file" accept="image/*" multiple hidden class="nb-pick">
    </div>`;
  const page = host.querySelector('.nb-page');
  const titleEl = page.querySelector('.nb-title');
  const autoEl = page.querySelector('.nb-auto');
  const blocksEl = page.querySelector('.nb-blocks');
  const tail = page.querySelector('.nb-tail');
  const dropLine = page.querySelector('.nb-drop-line');
  const overlay = page.querySelector('.nb-peers');
  const picker = page.querySelector('.nb-pick');

  const slashMenu = createSlashMenu();
  const toolbar = createToolbar((cmd) => formatCmd(cmd));
  const card = createCard();

  const blockOf = (id) => note.blocks[indexOf(note, id)] || null;
  const elByKey = (key) => page.querySelector(`[data-key="${CSS.escape(key)}"]`);
  const isCode = (b) => b && b.type === 'code';

  // ───────── отрисовка ─────────
  function markEmpty(e) {
    if (e.textContent.length === 0) e.dataset.empty = ''; else delete e.dataset.empty;
  }

  function textEl(tag, b, field, ph = '', cls = 'nb-text') {
    const e = document.createElement(tag);
    e.className = cls;
    e.dataset.key = keyOf(b.id, field);
    if (ph) e.dataset.ph = ph;
    if (field === 'html' && ALWAYS_PH.has(b.type)) e.dataset.phAlways = '';
    e.spellcheck = !isCode(b);
    if (!readOnly) e.contentEditable = isCode(b) && field === 'html' ? 'plaintext-only' : 'true';
    const h = getField(b, field);
    if (isCode(b) && field === 'html') e.textContent = htmlToText(h); else e.innerHTML = h;
    markEmpty(e);
    return e;
  }

  function readField(e, b, field) {
    if (isCode(b) && field === 'html') return codeHtml(plainText(e));
    return cleanInline(e.innerHTML);
  }

  function renderBlock(b) {
    const el = document.createElement('div');
    el.className = 'nb-block';
    el.dataset.id = b.id;
    el.dataset.type = b.type;
    if (b.indent) el.dataset.indent = String(b.indent);
    if (b.type === 'todo' && b.checked) el.classList.add('checked');
    if (!readOnly) {
      el.innerHTML = `<div class="nb-gutter"><button type="button" class="nb-plus" tabindex="-1" data-tip="Добавить блок ниже" aria-label="Добавить блок">${icon('plus')}</button>` +
        `<button type="button" class="nb-grip" tabindex="-1" draggable="true" data-tip="Перетащите, чтобы переместить · нажмите — меню" aria-label="Меню блока">${icon('grip')}</button></div>`;
    }
    const body = document.createElement('div');
    body.className = 'nb-body';
    el.appendChild(body);
    switch (b.type) {
      case 'ul': {
        body.appendChild(html(`<span class="nb-marker" aria-hidden="true">${LIST_MARKS[(b.indent || 0) % 3]}</span>`));
        body.appendChild(textEl('div', b, 'html', PH.ul));
        break;
      }
      case 'ol':
        body.appendChild(html('<span class="nb-marker nb-num" aria-hidden="true"></span>'));
        body.appendChild(textEl('div', b, 'html', PH.ol));
        break;
      case 'todo': {
        const c = html(`<button type="button" class="nb-check" role="checkbox" aria-checked="${!!b.checked}" aria-label="Отметить задачу"${readOnly ? ' disabled' : ''}>${icon('check')}</button>`);
        body.append(c, textEl('div', b, 'html', PH.todo));
        break;
      }
      case 'callout':
        body.append(html(`<span class="nb-callout-icon" aria-hidden="true">${icon('info')}</span>`), textEl('div', b, 'html', PH.callout));
        break;
      case 'code': {
        const head = html(`<div class="nb-code-head"><input class="nb-lang" maxlength="20" placeholder="язык" aria-label="Язык кода" spellcheck="false"${readOnly ? ' readonly' : ''}>` +
          `<button type="button" class="nb-code-copy" data-a="copy-code" data-tip="Копировать код" aria-label="Копировать код">${icon('copy')}</button></div>`);
        head.querySelector('input').value = b.lang || '';
        body.append(head, textEl('pre', b, 'html', PH.code, 'nb-text nb-code'));
        break;
      }
      case 'divider':
        body.appendChild(html('<div class="nb-hr" role="separator"></div>'));
        break;
      case 'image': renderImage(b, body); break;
      case 'table': renderTable(b, body); break;
      case 'chart': renderChart(b, body); break;
      default: {
        const tag = /^h[123]$/.test(b.type) ? b.type : b.type === 'quote' ? 'blockquote' : 'div';
        body.appendChild(textEl(tag, b, 'html', PH[b.type] || PH.p));
      }
    }
    return el;
  }

  function renderImage(b, body) {
    if (!b.media) {
      body.appendChild(html(`<button type="button" class="nb-img-empty" data-a="pick-image"${readOnly ? ' disabled' : ''}>${icon('image')}<span>Выбрать картинку</span></button>`));
      return;
    }
    const fig = html(`<figure class="nb-figure"><div class="nb-img"><img alt="" draggable="false"><span class="nb-img-miss">${icon('image')}Картинка ещё не получена</span>` +
      `${readOnly ? '' : '<span class="nb-img-resize" data-tip="Потяните, чтобы изменить размер"></span>'}</div></figure>`);
    const wrap = fig.querySelector('.nb-img');
    wrap.style.width = clamp(Number(b.width) || 100, 15, 100) + '%';
    const img = fig.querySelector('img');
    img.dataset.media = b.media;
    img.alt = htmlToText(b.caption) || b.name || 'Картинка';
    img.addEventListener('error', () => wrap.classList.add('missing'));
    img.addEventListener('load', () => wrap.classList.remove('missing'));
    const url = store.mediaUrl(b.media);
    if (url) img.src = url;
    fig.appendChild(textEl('figcaption', b, 'caption', 'Подпись', 'nb-text nb-caption'));
    body.appendChild(fig);
  }

  function renderTable(b, body) {
    const t = b.table || { cols: [], rows: [], head: true };
    const wrap = html(`<div class="nb-table-wrap"><div class="nb-table-scroll"><table class="nb-table${t.head ? ' head' : ''}"><tbody></tbody></table></div>` +
      (readOnly ? '' : `<button type="button" class="nb-tadd col" data-tadd="col" data-tip="Добавить столбец" aria-label="Добавить столбец">${icon('plus')}</button>` +
        `<button type="button" class="nb-tadd row" data-tadd="row" data-tip="Добавить строку" aria-label="Добавить строку">${icon('plus')}</button>`) + '</div>');
    const tbody = wrap.querySelector('tbody');
    t.rows.forEach((r, ri) => {
      const tr = document.createElement('tr');
      tr.dataset.row = r;
      for (const c of t.cols) {
        const td = document.createElement(ri === 0 && t.head ? 'th' : 'td');
        td.dataset.col = c;
        td.appendChild(textEl('div', b, `cell:${r}:${c}`, '', 'nb-text nb-cell'));
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    });
    body.appendChild(wrap);
  }

  function renderChart(b, body) {
    const box = html(`<div class="nb-chart"><div class="nb-chart-head">` +
      `<input class="nb-chart-title" maxlength="120" placeholder="Название графика" aria-label="Название графика"${readOnly ? ' readonly' : ''}>` +
      `<div class="nb-seg" role="group" aria-label="Вид графика">${KINDS.map((k) => `<button type="button" data-kind="${k.id}" data-tip="${k.label}" aria-label="${k.label}"${readOnly ? ' disabled' : ''}>${icon(k.icon)}</button>`).join('')}</div>` +
      `<button type="button" class="btn btn-quiet btn-sm nb-chart-data" data-a="chart-data" aria-expanded="false">${icon('sheet')}Данные</button></div>` +
      '<div class="nb-chart-view"></div><div class="nb-chart-table" hidden></div></div>');
    box.querySelector('.nb-chart-title').value = (b.chart && b.chart.title) || '';
    markKind(box, b.chart);
    charts.set(b.id, mountChart(box.querySelector('.nb-chart-view'), b.chart));
    body.appendChild(box);
  }

  function markKind(box, chart) {
    for (const k of box.querySelectorAll('[data-kind]')) k.classList.toggle('on', k.dataset.kind === ((chart && chart.kind) || 'bar'));
  }

  function cleanupBlock(id) {
    const c = charts.get(id);
    if (c) { c.destroy(); charts.delete(id); }
    chartData.delete(id);
    const el = els.get(id);
    if (el) for (const t of el.querySelectorAll('[data-key]')) layer.clear(t);
  }

  function renumber() {
    let counters = [];
    for (const b of note.blocks) {
      const lvl = b.indent || 0;
      if (b.type === 'ol') {
        counters = counters.slice(0, lvl + 1);
        counters[lvl] = (counters[lvl] || 0) + 1;
        const m = els.get(b.id) && els.get(b.id).querySelector('.nb-num');
        if (m) m.textContent = numMark(counters[lvl], lvl);
      } else if (LISTS.has(b.type)) counters = counters.slice(0, lvl);
      else counters = [];
    }
  }

  function renderTitle() {
    const want = note.title || '';
    if (titleEl.textContent !== want) {
      const focused = document.activeElement === titleEl;
      const c = focused ? getCaret(titleEl) : null;
      titleEl.textContent = want;
      if (c) setCaret(titleEl, Math.min(c.start, want.length));
    }
    const auto = (note.autoTitle || '').trim();
    titleEl.dataset.ph = auto || deriveTitle(note) || 'Без названия';
    markEmpty(titleEl);
    const showAuto = !note.title && !!auto && note.autoBy === 'ai';
    autoEl.hidden = !showAuto;
    if (showAuto) autoEl.querySelector('span').textContent = 'Название придумано локальной моделью — нажмите, чтобы изменить';
  }

  function renderAll() {
    for (const id of [...charts.keys()]) cleanupBlock(id);
    for (const t of page.querySelectorAll('[data-key]')) layer.clear(t);
    blocksEl.textContent = '';
    els.clear();
    if (!note.blocks.length) note.blocks.push(newBlock('p'));
    for (const b of note.blocks) {
      const el = renderBlock(b);
      els.set(b.id, el);
      blocksEl.appendChild(el);
    }
    renumber();
    titleEl.contentEditable = readOnly ? 'false' : 'true';
    page.classList.toggle('readonly', readOnly);
    renderTitle();
    scanAll();
    schedulePeers();
  }

  // ───────── пометки терминов ─────────
  const scanTimers = new Map();
  function scheduleScan(e) {
    clearTimeout(scanTimers.get(e));
    scanTimers.set(e, setTimeout(() => { scanTimers.delete(e); if (e.isConnected) layer.scan(e); }, 160));
  }
  function scanAll() {
    layer.prune();
    for (const e of blocksEl.querySelectorAll('[data-key]')) {
      const { id } = parseKey(e.dataset.key);
      if (!isCode(blockOf(id))) layer.scan(e);
    }
  }

  // ───────── применение операций ─────────
  function placeEl(id) {
    const el = els.get(id);
    const i = indexOf(note, id);
    if (!el || i < 0) return;
    const prev = i > 0 ? els.get(note.blocks[i - 1].id) : null;
    if (prev) { if (prev.nextSibling !== el) prev.after(el); } else if (blocksEl.firstChild !== el) blocksEl.prepend(el);
  }

  function caretNow() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const node = sel.getRangeAt(0).startContainer;
    const e = (node.nodeType === 1 ? node : node.parentElement);
    const t = e && e.closest && e.closest('[data-key]');
    if (!t || !page.contains(t)) return null;
    const c = getCaret(t);
    return c ? { key: t.dataset.key, start: c.start, end: c.end } : null;
  }

  function focusAt(pos) {
    if (!pos) return;
    const e = elByKey(pos.key);
    if (!e || readOnly) return;
    e.focus({ preventScroll: true });
    const len = textLength(e);
    const s = pos.start === 'end' ? len : clamp(pos.start || 0, 0, len);
    const en = pos.end == null || pos.end === 'end' ? (pos.end === 'end' ? len : s) : clamp(pos.end, 0, len);
    setCaret(e, s, en);
    const blk = e.closest('.nb-block');
    (blk || e).scrollIntoView({ block: 'nearest' });
  }

  function updateBlock(id, props) {
    const b = blockOf(id), el = els.get(id);
    if (!b || !el) return;
    const keys = Object.keys(props);
    const only = (...k) => keys.every((x) => k.includes(x));
    if (only('checked')) {
      el.classList.toggle('checked', !!b.checked);
      const c = el.querySelector('.nb-check');
      if (c) c.setAttribute('aria-checked', String(!!b.checked));
      return;
    }
    if (only('indent') && LISTS.has(b.type)) {
      if (b.indent) el.dataset.indent = String(b.indent); else delete el.dataset.indent;
      const m = el.querySelector('.nb-marker:not(.nb-num)');
      if (m) m.textContent = LIST_MARKS[(b.indent || 0) % 3];
      renumber();
      return;
    }
    if (only('width')) { const w = el.querySelector('.nb-img'); if (w) w.style.width = clamp(Number(b.width) || 100, 15, 100) + '%'; return; }
    if (only('lang')) { const i = el.querySelector('.nb-lang'); if (i && document.activeElement !== i) i.value = b.lang || ''; return; }
    if (only('chart')) {
      const c = charts.get(id);
      if (c) c.update(b.chart);
      const d = chartData.get(id);
      if (d) d.set(b.chart);
      const t = el.querySelector('.nb-chart-title');
      if (t && document.activeElement !== t) t.value = (b.chart && b.chart.title) || '';
      const box = el.querySelector('.nb-chart');
      if (box) markKind(box, b.chart);
      return;
    }
    const caret = caretNow();
    const inside = caret && parseKey(caret.key).id === id;
    const openData = !!chartData.get(id);
    cleanupBlock(id);
    const fresh = renderBlock(b);
    el.replaceWith(fresh);
    els.set(id, fresh);
    if (selected.has(id)) fresh.classList.add('nb-sel');
    if (openData) toggleChartData(fresh, b, true);
    if (inside) focusAt(caret);
    for (const t of fresh.querySelectorAll('[data-key]')) if (!isCode(b)) scheduleScan(t);
    renumber();
  }

  function setTextDom(id, field) {
    const b = blockOf(id);
    const e = elByKey(keyOf(id, field));
    if (!b || !e) return;
    const htmlNew = getField(b, field);
    const old = readField(e, b, field);
    if (old === htmlNew) return;
    const focused = e === document.activeElement || e.contains(document.activeElement);
    const c = focused ? getCaret(e) : null;
    if (isCode(b) && field === 'html') e.textContent = htmlToText(htmlNew); else e.innerHTML = htmlNew;
    markEmpty(e);
    if (c) {
      const s = mapOffset(old, htmlNew, c.start);
      const en = c.end === c.start ? s : mapOffset(old, htmlNew, c.end);
      setCaret(e, s, en);
    }
    if (!isCode(b)) scheduleScan(e);
  }

  function domApply(op) {
    switch (op.op) {
      case 'insert': {
        const b = blockOf(op.block.id);
        if (!b) return;
        const el = renderBlock(b);
        els.set(b.id, el);
        placeEl(b.id);
        if (!isCode(b)) for (const t of el.querySelectorAll('[data-key]')) scheduleScan(t);
        break;
      }
      case 'delete': {
        const el = els.get(op.id);
        if (el) { cleanupBlock(op.id); el.remove(); els.delete(op.id); }
        selected.delete(op.id);
        break;
      }
      case 'move': placeEl(op.id); break;
      case 'set': updateBlock(op.id, op.props); break;
      case 'text': setTextDom(op.id, op.field || 'html'); break;
      case 'title': renderTitle(); break;
      default: break;
    }
  }

  /** Правки снаружи (участники командного пространства). */
  function applyRemote(ops) {
    let changed = false;
    for (const op of ops) {
      if (!applyOp(note, op)) continue;
      domApply(op);
      changed = true;
    }
    if (!changed) return;
    if (!note.blocks.length) { const b = newBlock('p'); note.blocks.push(b); domApply({ op: 'insert', block: b, after: null }); }
    renumber();
    renderTitle();
    schedulePeers();
  }

  function emit(ops, meta) {
    note.updated = Date.now();
    renderTitle();
    if (opts.onOps) opts.onOps(ops, { origin: 'local', ...meta });
    schedulePeers();
  }

  /** Действие редактора: применить операции, запомнить для отмены, сообщить наружу. */
  function act(ops, focus = null, { merge = '' } = {}) {
    if (readOnly || !ops.length) return;
    const before = pendingCaret || caretNow();
    pendingCaret = null;
    const done = [], inv = [];
    for (const op of ops) {
      const i = inverseOf(note, op);
      if (!applyOp(note, op)) continue;
      domApply(op);
      done.push(op);
      if (i) inv.unshift(i);
    }
    if (!done.length) return;
    if (!note.blocks.length) {
      const b = newBlock('p');
      const op = { op: 'insert', block: b, after: null };
      applyOp(note, op); domApply(op); done.push(op); inv.unshift({ op: 'delete', id: b.id });
    }
    renumber();
    if (focus) focusAt(focus);
    record(done, inv, before, merge);
    emit(done, { typing: !!merge });
  }

  function record(ops, inv, before, merge) {
    const now = Date.now();
    const top = undoStack[undoStack.length - 1];
    if (merge && top && top.merge === merge && now - top.at < 1600) {
      top.ops = ops;
      top.at = now;
      top.after = caretNow();
    } else {
      undoStack.push({ ops, inv, merge, at: now, before, after: caretNow() });
      if (undoStack.length > 300) undoStack.shift();
    }
    redoStack.length = 0;
  }

  /** Набор текста уже в DOM — запоминаем его в модели. */
  function commitText(b, field, htmlNew, typed = true) {
    if (getField(b, field) === htmlNew) return;
    const op = { op: 'text', id: b.id, field, html: htmlNew };
    const inv = { op: 'text', id: b.id, field, html: getField(b, field) };
    const before = pendingCaret || caretNow();
    pendingCaret = null;
    setField(b, field, htmlNew);
    record([op], [inv], before, typed ? keyOf(b.id, field) : '');
    emit([op], { typing: true });
  }

  // отмена своих правок: текст возвращается слиянием, чтобы чужие правки того же поля остались.
  // Отмена: основа — текст после своей правки, «чужое» — текущий, «своё» — до правки; повтор — наоборот.
  function selective(op, entry, dir) {
    if (op.op !== 'text') return op;
    const field = op.field || 'html';
    const same = (o) => o.op === 'text' && o.id === op.id && (o.field || 'html') === field;
    const fwd = [...entry.ops].reverse().find(same);
    const inv = [...entry.inv].reverse().find(same);
    const b = blockOf(op.id);
    if (!fwd || !inv || !b) return op;
    const cur = getField(b, field);
    const [base, mine] = dir === 'undo' ? [fwd.html, inv.html] : [inv.html, fwd.html];
    return { ...op, html: cleanMerged(merge3(base, cur, mine), b) };
  }
  const cleanMerged = (h, b) => (isCode(b) ? h : cleanInline(h));

  function replay(entry, dir) {
    const list = dir === 'undo' ? entry.inv : entry.ops;
    const ops = list.map((op) => selective(op, entry, dir));
    const applied = [];
    for (const op of ops) {
      if (!applyOp(note, op)) continue;
      domApply(op);
      applied.push(op);
    }
    renumber();
    focusAt(dir === 'undo' ? entry.before : entry.after);
    if (applied.length) emit(applied, { origin: dir, typing: false });
  }

  function undo() {
    if (readOnly) return;
    const e = undoStack.pop();
    if (!e) return;
    redoStack.push(e);
    replay(e, 'undo');
  }
  function redo() {
    if (readOnly) return;
    const e = redoStack.pop();
    if (!e) return;
    undoStack.push(e);
    replay(e, 'redo');
  }

  // ───────── ввод текста ─────────
  function handleInput(t, e) {
    const { id, field } = parseKey(t.dataset.key);
    const b = blockOf(id);
    if (!b) return;
    if (!(isCode(b) && field === 'html')) {
      const raw = t.innerHTML;
      const clean = cleanInline(raw);
      if (clean !== raw) {
        const c = getCaret(t);
        t.innerHTML = clean;
        if (c) setCaret(t, c.start, c.end);
      }
    }
    markEmpty(t);
    if (field === 'html' && e && !e.isComposing && b.type === 'p' && markdown(t, b, e)) return;
    if (field === 'html' && e && b.type !== 'code') slashCheck(t, b, e);
    else if (slashMenu.open) slashMenu.close();
    commitText(b, field, readField(t, b, field));
    if (!isCode(b)) scheduleScan(t);
  }

  // Ярлык срабатывает, когда начало абзаца только что стало «## », «- », «[] »… — и при наборе
  // по буквам, и когда строка пришла целиком (голосовой ввод, вставка из IME).
  function markdown(t, b, e) {
    if (e.inputType !== 'insertText' && e.inputType !== 'insertReplacementText') return false;
    const text = plainText(t);
    const was = htmlToText(b.html);
    const c = getCaret(t);
    if (!c || c.start !== c.end) return false;
    const after = (n) => cleanInline(splitAt(t, n)[1]);
    if (text.startsWith('```') && !was.startsWith('```') && c.start >= 3) {
      act([{ op: 'set', id: b.id, props: { type: 'code', html: codeHtml(htmlToText(after(3))), lang: '' } }], { key: keyOf(b.id), start: Math.max(0, c.start - 3) });
      return true;
    }
    if (text === '---' && was !== '---') {
      const p = newBlock('p');
      act([{ op: 'set', id: b.id, props: { type: 'divider', html: '' } }, { op: 'insert', block: p, after: b.id }], { key: keyOf(p.id), start: 0 });
      return true;
    }
    for (const [re, type] of MD) {
      const m = text.match(re);
      if (!m || re.test(was) || c.start < m[0].length) continue;
      const real = type === 'todo-done' ? 'todo' : type;
      const props = { type: real, html: after(m[0].length) };
      if (LISTS.has(real)) props.indent = 0;
      if (real === 'todo') props.checked = type === 'todo-done';
      act([{ op: 'set', id: b.id, props }], { key: keyOf(b.id), start: c.start - m[0].length });
      return true;
    }
    return false;
  }

  // ───────── меню «/» ─────────
  function slashCheck(t, b, e) {
    if (!slashMenu.open && e.inputType !== 'insertText') return;
    const c = getCaret(t);
    if (!c || c.start !== c.end) { slashMenu.close(); slash = null; return; }
    const before = plainText(t).slice(0, c.start);
    const m = /(^|[\s ])\/([\p{L}\d-]{0,24})$/u.exec(before);
    if (!m) { if (slashMenu.open) slashMenu.close(); slash = null; return; }
    slash = { key: t.dataset.key, id: b.id, start: c.start - m[2].length - 1 };
    if (slashMenu.open) slashMenu.update(m[2]);
    else slashMenu.show(caretRect() || t.getBoundingClientRect(), m[2], chooseBlock);
  }

  function chooseBlock(type) {
    const s = slash;
    slash = null;
    if (!s) return;
    const t = elByKey(s.key), b = blockOf(s.id);
    if (!t || !b) return;
    const c = getCaret(t) || { start: textLength(t) };
    t.focus({ preventScroll: true });
    setCaret(t, s.start, Math.max(s.start, c.start));
    document.execCommand('delete');
    handleInput(t, null);
    pickBlock(b, type);
  }

  /** Превратить текстовый блок в другой текстовый (текст сохраняется). */
  function convertBlock(b, type) {
    if (b.type === type) return;
    const props = { type };
    if (LISTS.has(type)) props.indent = LISTS.has(b.type) ? b.indent || 0 : 0;
    if (type === 'todo') props.checked = b.type === 'todo' && !!b.checked;
    if (type === 'code' && b.type !== 'code') { props.html = codeHtml(htmlToText(b.html)); props.lang = ''; }
    if (b.type === 'code' && type !== 'code') props.html = textToHtml(htmlToText(b.html));
    act([{ op: 'set', id: b.id, props }], { key: keyOf(b.id), start: 'end' });
  }

  /** Превратить пустой блок или вставить новый ниже. */
  function pickBlock(b, type) {
    const empty = TEXTUAL.has(b.type) && !htmlToText(b.html).trim();
    const lastAfter = (id) => indexOf(note, id) === note.blocks.length - 1;
    if (TEXTUAL.has(type)) {
      if (empty || b.type === 'p') {
        convertBlock(b, type);
      } else {
        const nb = newBlock(type);
        act([{ op: 'insert', block: nb, after: b.id }], { key: keyOf(nb.id), start: 0 });
      }
      return;
    }
    if (type === 'image') { pickImages(b.id, empty); return; }
    const nb = newBlock(type);
    const ops = [{ op: 'insert', block: nb, after: b.id }];
    if (empty) ops.push({ op: 'delete', id: b.id });
    let focus = null;
    if (lastAfter(b.id) || type === 'divider') {
      const p = newBlock('p');
      ops.push({ op: 'insert', block: p, after: nb.id });
      focus = { key: keyOf(p.id), start: 0 };
    }
    if (type === 'table') focus = { key: keyOf(nb.id, `cell:${nb.table.rows[0]}:${nb.table.cols[0]}`), start: 0 };
    act(ops, focus);
    if (type === 'chart') { const el = els.get(nb.id); if (el) toggleChartData(el, nb, true); }
  }

  // ───────── картинки ─────────
  let pickTarget = null;
  function pickImages(afterId, replace) {
    pickTarget = { afterId, replace };
    picker.click();
  }
  picker.addEventListener('change', () => {
    const files = [...picker.files];
    picker.value = '';
    const t = pickTarget;
    pickTarget = null;
    if (files.length && t) insertImages(files, t.afterId, t.replace);
  });

  async function insertImages(files, afterId, replace = false) {
    const list = files.filter((f) => imageExt(f));
    if (!list.length) { toast('В заметку можно вставить картинки PNG, JPEG, GIF, WebP, BMP, SVG или AVIF'); return; }
    const made = [];
    for (const f of list) {
      try {
        const media = await store.putMedia(f);
        made.push(newBlock('image', { media, name: f.name || 'Картинка' }));
      } catch (e) {
        toast(`Не удалось добавить «${f.name || 'картинку'}»: ${(e && e.message) || e}`);
      }
    }
    if (!made.length || destroyed) return;
    const target = blockOf(afterId);
    const ti = target ? indexOf(note, afterId) : -1;
    const replaceEmpty = replace && target && TEXTUAL.has(target.type) && !htmlToText(target.html).trim();
    const at = target ? (replaceEmpty ? (ti > 0 ? note.blocks[ti - 1].id : null) : afterId) : (note.blocks.length ? note.blocks[note.blocks.length - 1].id : null);
    const ops = made.map((nb, i) => ({ op: 'insert', block: nb, after: i ? made[i - 1].id : at }));
    if (replaceEmpty) ops.push({ op: 'delete', id: afterId });
    const last = made[made.length - 1];
    let focus = null;
    // картинки встают в конец заметки — ниже нужен абзац, чтобы продолжить текст
    if (!target || ti === note.blocks.length - 1) {
      const p = newBlock('p');
      ops.push({ op: 'insert', block: p, after: last.id });
      focus = { key: keyOf(p.id), start: 0 };
    }
    act(ops, focus);
  }

  /** Картинка из командного пространства получена — показать. */
  function refreshMedia(name) {
    for (const img of page.querySelectorAll(`img[data-media="${CSS.escape(name)}"]`)) {
      const u = store.mediaUrl(name);
      if (u) img.src = u + (u.includes('?') ? '&' : '?') + 't=' + Date.now();
    }
  }

  // ───────── таблицы ─────────
  function tableAct(b, mutate, focus) {
    const table = clone(b.table);
    mutate(table);
    act([{ op: 'set', id: b.id, props: { table } }], focus);
  }
  const cellKey = (b, r, c) => keyOf(b.id, `cell:${r}:${c}`);
  function cellPos(b, field) {
    const [, r, c] = field.split(':');
    return { ri: b.table.rows.indexOf(r), ci: b.table.cols.indexOf(c), r, c };
  }
  function focusCell(b, ri, ci, where = 0) {
    const r = b.table.rows[ri], c = b.table.cols[ci];
    if (r && c) focusAt({ key: cellKey(b, r, c), start: where });
  }
  function addRow(b, after) {
    const id = uid('r');
    tableAct(b, (t) => t.rows.splice(after + 1, 0, id), null);
    const nb = blockOf(b.id);
    if (nb) focusCell(nb, after + 1, 0);
  }
  function addCol(b, after) {
    const id = uid('c');
    tableAct(b, (t) => t.cols.splice(after + 1, 0, id), null);
    const nb = blockOf(b.id);
    if (nb) focusCell(nb, 0, after + 1);
  }

  function tableKeys(e, t, b, field) {
    const p = cellPos(b, field);
    const nr = b.table.rows.length, nc = b.table.cols.length;
    if (e.key === 'Tab') {
      e.preventDefault();
      let i = p.ri * nc + p.ci + (e.shiftKey ? -1 : 1);
      if (i < 0) return;
      if (i >= nr * nc) { addRow(b, nr - 1); return; }
      focusCell(b, Math.floor(i / nc), i % nc, 'end');
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (p.ri + 1 >= nr) addRow(b, p.ri); else focusCell(b, p.ri + 1, p.ci, 'end');
      return;
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && onEdgeLine(t, e.key === 'ArrowUp' ? 'first' : 'last')) {
      const ri = p.ri + (e.key === 'ArrowUp' ? -1 : 1);
      if (ri >= 0 && ri < nr) { e.preventDefault(); focusCell(b, ri, p.ci, e.key === 'ArrowUp' ? 'end' : 0); return; }
      e.preventDefault();
      jump(b.id, e.key === 'ArrowUp' ? -1 : 1);
    }
  }

  function tableMenuItems(b, field) {
    const p = cellPos(b, field);
    const many = (n) => n > 1;
    return [
      { heading: 'Таблица' },
      { icon: 'plus', label: 'Строка выше', onSelect: () => addRow(b, p.ri - 1) },
      { icon: 'plus', label: 'Строка ниже', onSelect: () => addRow(b, p.ri) },
      { icon: 'plus', label: 'Столбец слева', onSelect: () => addCol(b, p.ci - 1) },
      { icon: 'plus', label: 'Столбец справа', onSelect: () => addCol(b, p.ci) },
      { icon: 'trash', label: 'Удалить строку', disabled: !many(b.table.rows.length), onSelect: () => tableAct(b, (t) => t.rows.splice(p.ri, 1)) },
      { icon: 'trash', label: 'Удалить столбец', disabled: !many(b.table.cols.length), onSelect: () => tableAct(b, (t) => t.cols.splice(p.ci, 1)) },
      { icon: 'check', label: b.table.head ? 'Первая строка — обычная' : 'Первая строка — заголовок', onSelect: () => tableAct(b, (t) => { t.head = !t.head; }) },
    ];
  }

  // ───────── графики ─────────
  // правка графика сразу попадает в модель (набор в таблице данных — один шаг отмены)
  function chartAct(b, chart, typing) {
    act([{ op: 'set', id: b.id, props: { chart } }], null, { merge: typing ? `chart:${b.id}` : '' });
  }

  function toggleChartData(el, b, open) {
    const box = el.querySelector('.nb-chart-table');
    const btn = el.querySelector('[data-a="chart-data"]');
    if (!box) return;
    const show = open == null ? box.hidden : open;
    box.hidden = !show;
    if (btn) btn.setAttribute('aria-expanded', String(show));
    if (show && !chartData.get(b.id)) {
      // таблица меняет подписи и ряды; название и вид берём из модели — их правят отдельно
      const ed = chartDataEditor(b.chart, (chart, meta) => {
        const cur = blockOf(b.id);
        if (cur) chartAct(cur, { ...chart, title: (cur.chart && cur.chart.title) || '', kind: (cur.chart && cur.chart.kind) || chart.kind }, meta.typing);
      });
      if (readOnly) ed.el.querySelectorAll('input,button').forEach((x) => { x.disabled = true; });
      box.textContent = '';
      box.appendChild(ed.el);
      chartData.set(b.id, ed);
    }
    if (!show) { chartData.delete(b.id); box.textContent = ''; }
  }

  // ───────── переходы между блоками ─────────
  function editables() { return [...page.querySelectorAll('[data-key]')].filter((x) => x.isContentEditable || x === titleEl); }

  function jump(fromId, dir) {
    const i = indexOf(note, fromId);
    for (let k = i + dir; k >= 0 && k < note.blocks.length; k += dir) {
      const b = note.blocks[k];
      if (TEXTUAL.has(b.type)) { focusAt({ key: keyOf(b.id), start: dir < 0 ? 'end' : 0 }); return true; }
      if (b.type === 'table' && b.table && b.table.rows.length) {
        focusCell(b, dir < 0 ? b.table.rows.length - 1 : 0, 0, dir < 0 ? 'end' : 0);
        return true;
      }
      selectBlocks([b.id]);
      return true;
    }
    if (dir < 0) { titleEl.focus(); placeAt(titleEl, 'end'); return true; }
    return false;
  }

  function stepEditable(t, dir) {
    const list = editables();
    const i = list.indexOf(t);
    const n = list[i + dir];
    if (!n) return false;
    n.focus({ preventScroll: true });
    placeAt(n, dir < 0 ? 'end' : 'start');
    n.scrollIntoView({ block: 'nearest' });
    return true;
  }

  // ───────── клавиши в тексте ─────────
  blocksEl.addEventListener('keydown', (e) => {
    const t = e.target.closest && e.target.closest('[data-key]');
    if (!t || readOnly) return;
    if (slashMenu.open && slashMenu.key(e)) { e.preventDefault(); return; }
    if (e.key === 'Escape' && card.shown) { card.hide(); e.preventDefault(); return; }
    const { id, field } = parseKey(t.dataset.key);
    const b = blockOf(id);
    if (!b) return;
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    if (mod && hotkey(e, t, b)) { e.preventDefault(); return; }
    if (field.startsWith('cell:')) { tableKeys(e, t, b, field); if (e.defaultPrevented) return; }
    if (field === 'caption' && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const p = newBlock('p');
      act([{ op: 'insert', block: p, after: b.id }], { key: keyOf(p.id), start: 0 });
      return;
    }
    if (field !== 'html') {
      if (e.key === 'Escape') { e.preventDefault(); selectBlocks([b.id]); }
      return;
    }
    const c = getCaret(t);
    const collapsed = c && c.start === c.end;
    switch (e.key) {
      case 'Enter': {
        if (e.isComposing) return;
        if (isCode(b)) {
          if (e.shiftKey || mod) { e.preventDefault(); const p = newBlock('p'); act([{ op: 'insert', block: p, after: b.id }], { key: keyOf(p.id), start: 0 }); }
          return;
        }
        if (e.shiftKey) return;
        e.preventDefault();
        splitBlock(t, b);
        return;
      }
      case 'Backspace': {
        if (!collapsed || c.start !== 0) return;
        if (b.type !== 'p' && !(isCode(b) && textLength(t))) {
          e.preventDefault();
          if (LISTS.has(b.type) && b.indent > 0) act([{ op: 'set', id: b.id, props: { indent: b.indent - 1 } }], { key: t.dataset.key, start: 0 });
          else act([{ op: 'set', id: b.id, props: { type: 'p', html: isCode(b) ? cleanInline(b.html) : b.html } }], { key: t.dataset.key, start: 0 });
          return;
        }
        if (isCode(b)) return;
        const i = indexOf(note, b.id);
        const prev = note.blocks[i - 1];
        if (!prev) return;
        e.preventDefault();
        if (TEXTUAL.has(prev.type) && !isCode(prev)) {
          const pe = elByKey(keyOf(prev.id));
          const len = pe ? textLength(pe) : 0;
          act([{ op: 'text', id: prev.id, field: 'html', html: cleanInline((prev.html || '') + (b.html || '')) }, { op: 'delete', id: b.id }], { key: keyOf(prev.id), start: len });
        } else if (!textLength(t)) {
          act([{ op: 'delete', id: b.id }]);
          if (prev.type === 'table' && prev.table) focusCell(prev, prev.table.rows.length - 1, prev.table.cols.length - 1, 'end');
          else selectBlocks([prev.id]);
        } else selectBlocks([prev.id]);
        return;
      }
      case 'Delete': {
        if (!collapsed || c.start !== textLength(t) || isCode(b)) return;
        const next = note.blocks[indexOf(note, b.id) + 1];
        if (!next) return;
        e.preventDefault();
        if (TEXTUAL.has(next.type) && !isCode(next)) {
          act([{ op: 'text', id: b.id, field: 'html', html: cleanInline((b.html || '') + (next.html || '')) }, { op: 'delete', id: next.id }], { key: keyOf(b.id), start: c.start });
        } else selectBlocks([next.id]);
        return;
      }
      case 'Tab': {
        e.preventDefault();
        if (isCode(b)) { document.execCommand('insertText', false, '  '); return; }
        if (LISTS.has(b.type)) {
          const indent = clamp((b.indent || 0) + (e.shiftKey ? -1 : 1), 0, MAX_INDENT);
          if (indent !== (b.indent || 0)) act([{ op: 'set', id: b.id, props: { indent } }], { key: t.dataset.key, start: c ? c.start : 0, end: c ? c.end : 0 });
        }
        return;
      }
      case 'ArrowUp':
        if (!e.shiftKey && onEdgeLine(t, 'first')) { e.preventDefault(); jump(b.id, -1); }
        return;
      case 'ArrowDown':
        if (!e.shiftKey && onEdgeLine(t, 'last')) { e.preventDefault(); jump(b.id, 1); }
        return;
      case 'ArrowLeft':
        if (collapsed && c.start === 0 && !e.shiftKey && stepEditable(t, -1)) e.preventDefault();
        return;
      case 'ArrowRight':
        if (collapsed && c.start === textLength(t) && !e.shiftKey && stepEditable(t, 1)) e.preventDefault();
        return;
      case 'Escape':
        e.preventDefault();
        selectBlocks([b.id]);
        return;
      default:
    }
  });

  function hotkey(e, t, b) {
    switch (e.code) {
      case 'KeyZ': if (e.shiftKey) redo(); else undo(); return true;
      case 'KeyY': redo(); return true;
      case 'KeyB': if (!isCode(b)) { document.execCommand('bold'); } return true;
      case 'KeyI': if (!isCode(b)) { document.execCommand('italic'); } return true;
      case 'KeyU': if (!isCode(b)) { document.execCommand('underline'); } return true;
      case 'KeyK': formatCmd('link'); return true;
      case 'KeyE': formatCmd('code'); return true;
      case 'KeyS': if (e.shiftKey) { formatCmd('strike'); return true; } return false;
      case 'KeyH': if (e.shiftKey) { formatCmd('mark'); return true; } return false;
      case 'KeyD': duplicate([b.id]); return true;
      case 'KeyA': {
        const c = getCaret(t);
        if (c && c.start === 0 && c.end === textLength(t) && textLength(t)) { selectBlocks(note.blocks.map((x) => x.id)); return true; }
        return false;
      }
      case 'ArrowUp': case 'ArrowDown':
        if (e.shiftKey) { moveBlocks([b.id], e.code === 'ArrowUp' ? -1 : 1); return true; }
        return false;
      default: return false;
    }
  }

  function splitBlock(t, b) {
    let c = getCaret(t) || { start: 0, end: 0 };
    if (c.end > c.start) { document.execCommand('delete'); handleInput(t, null); c = getCaret(t) || c; }
    const len = textLength(t);
    if (!len && LISTS.has(b.type)) {
      if (b.indent > 0) act([{ op: 'set', id: b.id, props: { indent: b.indent - 1 } }], { key: t.dataset.key, start: 0 });
      else act([{ op: 'set', id: b.id, props: { type: 'p' } }], { key: t.dataset.key, start: 0 });
      return;
    }
    if (!len && (b.type === 'quote' || b.type === 'callout')) {
      act([{ op: 'set', id: b.id, props: { type: 'p' } }], { key: t.dataset.key, start: 0 });
      return;
    }
    const sameType = LISTS.has(b.type);
    const extra = sameType ? { indent: b.indent || 0 } : {};
    if (c.start === 0 && len) {
      const nb = newBlock(sameType ? b.type : 'p', extra);
      const i = indexOf(note, b.id);
      act([{ op: 'insert', block: nb, after: i > 0 ? note.blocks[i - 1].id : null }], { key: t.dataset.key, start: 0 });
      return;
    }
    const [before, after] = splitAt(t, c.start).map((h) => cleanInline(h));
    const nb = newBlock(sameType ? b.type : 'p', { ...extra, html: after });
    act([{ op: 'text', id: b.id, field: 'html', html: before }, { op: 'insert', block: nb, after: b.id }], { key: keyOf(nb.id), start: 0 });
  }

  // ───────── ввод и вставка ─────────
  page.addEventListener('beforeinput', (e) => {
    if (e.inputType === 'historyUndo') { e.preventDefault(); undo(); return; }
    if (e.inputType === 'historyRedo') { e.preventDefault(); redo(); return; }
    if (readOnly) { e.preventDefault(); return; }
    if (!pendingCaret) pendingCaret = caretNow();
  });

  blocksEl.addEventListener('input', (e) => {
    const t = e.target.closest && e.target.closest('[data-key]');
    if (t) handleInput(t, e);
  });

  blocksEl.addEventListener('paste', (e) => {
    const t = e.target.closest && e.target.closest('[data-key]');
    if (!t || readOnly || !e.clipboardData) return;
    e.preventDefault();
    const cd = e.clipboardData;
    doPaste(t, { own: cd.getData(BLOCKS_MIME), html: cd.getData('text/html'), text: cd.getData('text/plain'), files: [...cd.files] });
  });

  function doPaste(t, data) {
    const { id, field } = parseKey(t.dataset.key);
    const b = blockOf(id);
    if (!b) return;
    const text = data.text || (data.html ? htmlToText(cleanInline(data.html, { pre: false })) : '');
    if (field !== 'html' || isCode(b)) {
      if (text) document.execCommand('insertText', false, field.startsWith('cell:') || field === 'caption' ? text.replace(/\s*\n\s*/g, ' ') : text);
      return;
    }
    const imgs = (data.files || []).filter((f) => imageExt(f));
    if (imgs.length) { insertImages(imgs, b.id, true); return; }
    let blocks = null;
    if (data.own) {
      try { blocks = JSON.parse(data.own).map(cloneBlock); } catch (err) { blocks = null; }
    }
    if (!blocks && data.html) blocks = htmlToBlocks(data.html);
    if (!blocks && text && /\n/.test(text.trim())) blocks = textToBlocks(text);
    // одна ссылка поверх выделения — ссылка на выделенный текст
    const sel = window.getSelection();
    const url = text && /^https?:\/\/\S+$/i.test(text.trim()) ? safeHref(text.trim()) : '';
    if (url && sel && !sel.isCollapsed) { document.execCommand('createLink', false, url); return; }
    if (blocks && (blocks.length > 1 || (blocks.length === 1 && blocks[0].type !== 'p'))) { pasteBlocks(t, b, blocks); return; }
    if (blocks && blocks.length === 1) document.execCommand('insertHTML', false, blocks[0].html);
    else if (text) document.execCommand('insertText', false, text);
  }

  function pasteBlocks(t, b, blocks) {
    let c = getCaret(t) || { start: textLength(t), end: textLength(t) };
    if (c.end > c.start) { document.execCommand('delete'); handleInput(t, null); c = getCaret(t) || c; }
    const ops = [];
    const len = textLength(t);
    let after = b.id;
    if (!len) {
      const i = indexOf(note, b.id);
      after = i > 0 ? note.blocks[i - 1].id : null;
      ops.push({ op: 'delete', id: b.id });
    } else {
      const [before, rest] = splitAt(t, c.start).map((h) => cleanInline(h));
      ops.push({ op: 'text', id: b.id, field: 'html', html: before });
      if (htmlToText(rest).trim()) blocks = [...blocks, newBlock(b.type === 'p' || !TEXTUAL.has(b.type) ? 'p' : b.type, { html: rest })];
    }
    for (const nb of blocks) { ops.push({ op: 'insert', block: nb, after }); after = nb.id; }
    const last = blocks[blocks.length - 1];
    act(ops, TEXTUAL.has(last.type) ? { key: keyOf(last.id), start: 'end' } : null);
  }

  // ───────── название ─────────
  titleEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || (e.key === 'ArrowDown' && onEdgeLine(titleEl, 'last'))) {
      e.preventDefault();
      const first = note.blocks[0];
      if (first && TEXTUAL.has(first.type)) focusAt({ key: keyOf(first.id), start: 0 });
      else {
        const p = newBlock('p');
        act([{ op: 'insert', block: p, after: null }], { key: keyOf(p.id), start: 0 });
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
  });
  titleEl.addEventListener('input', () => {
    const text = titleEl.textContent.replace(/[\r\n]+/g, ' ');
    if (/[\r\n]/.test(titleEl.textContent) || titleEl.children.length) {
      const c = getCaret(titleEl);
      titleEl.textContent = text;
      if (c) setCaret(titleEl, Math.min(c.start, text.length));
    }
    markEmpty(titleEl);
    const title = text.trim() ? text.slice(0, 200) : '';
    if (title === (note.title || '')) return;
    act([{ op: 'title', title }], null, { merge: 'title' });
  });
  titleEl.addEventListener('paste', (e) => {
    e.preventDefault();
    const t = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
    document.execCommand('insertText', false, t.replace(/\s+/g, ' ').trim());
  });
  titleEl.addEventListener('blur', () => renderTitle());
  autoEl.addEventListener('click', () => { titleEl.focus(); placeAt(titleEl, 'end'); });

  // ───────── оформление выделенного ─────────
  function activeText() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const n = sel.getRangeAt(0).commonAncestorContainer;
    const e = n.nodeType === 1 ? n : n.parentElement;
    const t = e && e.closest('[data-key]');
    return t && page.contains(t) && t !== titleEl ? t : null;
  }

  function insideTag(t, tag) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    let n = sel.getRangeAt(0).startContainer;
    for (; n && n !== t; n = n.parentNode) if (n.nodeType === 1 && n.tagName === tag) return n;
    return null;
  }

  /** Обернуть выделение в <code> или <mark> (или снять, если оно уже внутри). */
  function toggleWrap(t, tag) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const own = insideTag(t, tag.toUpperCase());
    const c = getCaret(t);
    if (own) {
      const parent = own.parentNode;
      while (own.firstChild) parent.insertBefore(own.firstChild, own);
      own.remove();
    } else {
      const r = sel.getRangeAt(0);
      if (r.collapsed) return;
      const frag = r.extractContents();
      for (const x of frag.querySelectorAll(tag)) x.replaceWith(...x.childNodes);
      const w = document.createElement(tag);
      w.appendChild(frag);
      r.insertNode(w);
    }
    t.normalize();
    handleInput(t, null);
    if (c) setCaret(t, c.start, c.end);
  }

  async function linkCmd(t) {
    const c = getCaret(t);
    const a = insideTag(t, 'A');
    if (!a && (!c || c.start === c.end)) { toast('Выделите текст, чтобы сделать его ссылкой'); return; }
    const url = await linkDialog(a ? a.getAttribute('href') || '' : '');
    if (url == null || destroyed) return;
    t.focus({ preventScroll: true });
    if (a) {
      const r = document.createRange();
      r.selectNodeContents(a);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
    } else if (c) setCaret(t, c.start, c.end);
    if (!url) document.execCommand('unlink');
    else {
      const href = safeHref(url);
      if (!href) { toast('Ссылка должна начинаться с https://, http:// или mailto:'); return; }
      document.execCommand('createLink', false, href);
    }
    handleInput(t, null);
  }

  function formatCmd(cmd) {
    const t = activeText();
    if (cmd === 'term') { termFromSelection(); return; }
    if (cmd === 'explain') { explainSelection(true); return; }
    if (!t || readOnly) return;
    const b = blockOf(parseKey(t.dataset.key).id);
    if (isCode(b)) return;
    if (cmd === 'bold' || cmd === 'italic' || cmd === 'underline') document.execCommand(cmd);
    else if (cmd === 'strike') document.execCommand('strikeThrough');
    else if (cmd === 'code') toggleWrap(t, 'code');
    else if (cmd === 'mark') toggleWrap(t, 'mark');
    else if (cmd === 'link') linkCmd(t);
    updateToolbar();
  }

  function formatStates(t) {
    const q = (c) => { try { return document.queryCommandState(c); } catch (e) { return false; } };
    return { bold: q('bold'), italic: q('italic'), underline: q('underline'), strike: q('strikeThrough'), code: !!insideTag(t, 'CODE'), mark: !!insideTag(t, 'MARK'), link: !!insideTag(t, 'A') };
  }

  let selRaf = 0, ctxOpen = false;
  function updateToolbar() {
    cancelAnimationFrame(selRaf);
    selRaf = requestAnimationFrame(() => {
      if (destroyed || ctxOpen || !page.isConnected || !page.offsetParent) { toolbar.hide(); return; }
      const sel = window.getSelection();
      const t = activeText();
      if (!t || !sel || sel.isCollapsed) { toolbar.hide(); return; }
      const r = sel.getRangeAt(0);
      const rect = r.getBoundingClientRect();
      if (!rect.width && !rect.height) { toolbar.hide(); return; }
      const b = blockOf(parseKey(t.dataset.key).id);
      toolbar.show(rect, { states: formatStates(t), aiReady: ai.ready, readOnly: readOnly || isCode(b) });
    });
  }
  const onSelChange = () => {
    if (destroyed) return;
    updateToolbar();
    const pos = caretNow();
    if (opts.onCaret) opts.onCaret(pos ? { key: pos.key, offset: pos.end } : null);
  };
  document.addEventListener('selectionchange', onSelChange);

  // ───────── термины и пояснения ─────────
  function selectionInfo() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
    const t = activeText();
    if (!t) return null;
    const range = sel.getRangeAt(0).cloneRange();
    const text = range.toString().replace(/\s+/g, ' ').trim();
    if (!text) return null;
    const b = blockOf(parseKey(t.dataset.key).id);
    return { t, b, range, text, context: b ? blockText(b) : '' };
  }

  async function termFromSelection(info = selectionInfo()) {
    if (!info) { toast('Выделите слово или фразу, чтобы сделать из неё термин'); return; }
    if (info.text.length > 120) { toast('Термин — это слово или короткая фраза, до 120 символов'); return; }
    toolbar.hide();
    card.hide();
    const existing = terms.find(info.text);
    const saved = await termDialog({ term: existing, text: info.text, context: info.context, terms, ai });
    if (saved) toast(existing ? `Термин «${saved.term}» обновлён` : `Термин «${saved.term}» добавлен в словарь`);
  }

  function editTerm(term) {
    card.hide();
    termDialog({ term, text: term.term, terms, ai }).then((saved) => { if (saved) toast(`Термин «${saved.term}» обновлён`); });
  }

  function showTermCard(id, rect, pinned) {
    const term = terms.get(id);
    if (!term) return;
    const content = termCardContent(term, {
      readOnly,
      onEdit: () => editTerm(term),
      onOpen: () => { card.hide(); if (opts.onOpenTerms) opts.onOpenTerms(term.id); },
    });
    card.show(rect, content, { kind: pinned ? 'term pinned' : 'term', leave: pinned ? null : () => card.hideSoon() });
    card.termId = id;
  }

  let explainSeq = 0;
  async function explainSelection(manual, info = selectionInfo()) {
    if (!info) { if (manual) toast('Выделите фрагмент, который нужно пояснить'); return; }
    const hit = layer.inRange(info.range);
    if (hit && !manual) { showTermCard(hit.id, info.range.getBoundingClientRect(), true); return; }
    if (!ai.ready) {
      if (manual) toast('Пояснение работает с локальной моделью, а её запуск ещё не встроен в приложение');
      return;
    }
    if (info.text.length > 400) { if (manual) toast('Выделите фрагмент покороче — до 400 символов'); return; }
    const seq = ++explainSeq;
    const box = explainContent(info.text, {
      onSaveTerm: (meaning) => { card.hide(); termDialog({ text: info.text, meaning, context: info.context, terms, ai }); },
      onCopy: (text) => { navigator.clipboard.writeText(text).then(() => toast('Пояснение скопировано')).catch(() => {}); },
    });
    const rect = info.range.getBoundingClientRect();
    card.show(rect, box.el, { kind: 'explain pinned' });
    const r = await ai.explain(info.text, info.context);
    if (seq !== explainSeq || destroyed) return;
    if (r) box.set(r); else box.fail('Модель не ответила. Попробуйте ещё раз чуть позже.');
    card.place(rect);
  }

  // наведение на термин — карточка через полсекунды; щелчок — сразу
  let hoverRaf = 0, hoverTimer = 0, hoverId = null, lastMove = null;
  page.addEventListener('pointermove', (e) => {
    if (e.buttons) return;
    lastMove = e;
    if (hoverRaf) return;
    hoverRaf = requestAnimationFrame(() => {
      hoverRaf = 0;
      const ev = lastMove;
      if (!ev || destroyed) return;
      const hit = layer.hit(ev.clientX, ev.clientY);
      const id = hit ? hit.id : null;
      if (id === hoverId) return;
      hoverId = id;
      clearTimeout(hoverTimer);
      page.classList.toggle('on-term', !!id);
      if (!id) { if (card.shown && card.el.dataset.kind === 'term') card.hideSoon(); return; }
      const rects = hit.range.getClientRects();
      const rect = [...rects].find((r) => ev.clientY >= r.top - 2 && ev.clientY <= r.bottom + 2) || hit.range.getBoundingClientRect();
      hoverTimer = setTimeout(() => { if (hoverId === id && !(card.shown && card.el.dataset.kind.includes('pinned'))) showTermCard(id, rect, false); }, 380);
    });
  });
  page.addEventListener('pointerleave', () => { hoverId = null; clearTimeout(hoverTimer); page.classList.remove('on-term'); if (card.shown && card.el.dataset.kind === 'term') card.hideSoon(); });

  // ───────── выделение блоков ─────────
  function clearSelected() {
    for (const id of selected) { const el = els.get(id); if (el) el.classList.remove('nb-sel'); }
    selected.clear();
  }
  function selectBlocks(ids, { focus = true } = {}) {
    clearSelected();
    for (const id of ids) { const el = els.get(id); if (el) { el.classList.add('nb-sel'); selected.add(id); } }
    if (focus && selected.size) {
      const s = window.getSelection();
      if (s) s.removeAllRanges();
      page.focus({ preventScroll: true });
      const el = els.get(ids[ids.length - 1]);
      if (el) el.scrollIntoView({ block: 'nearest' });
    }
    toolbar.hide();
  }
  const selectedIds = () => note.blocks.filter((b) => selected.has(b.id)).map((b) => b.id);

  function deleteBlocks(ids) {
    if (!ids.length) return;
    const first = indexOf(note, ids[0]);
    const ops = ids.map((id) => ({ op: 'delete', id }));
    clearSelected();
    act(ops);
    const next = note.blocks[Math.min(first, note.blocks.length - 1)];
    if (next && TEXTUAL.has(next.type)) focusAt({ key: keyOf(next.id), start: 0 });
  }

  function duplicate(ids) {
    const ops = [];
    let after = ids[ids.length - 1];
    const copies = [];
    for (const id of ids) { const b = blockOf(id); if (!b) continue; const c = cloneBlock(b); ops.push({ op: 'insert', block: c, after }); after = c.id; copies.push(c.id); }
    act(ops);
    if (copies.length) selectBlocks(copies);
  }

  function moveBlocks(ids, dir) {
    const list = ids.map((id) => indexOf(note, id)).filter((i) => i >= 0).sort((a, b) => a - b);
    if (!list.length) return;
    const caret = caretNow();
    if (dir < 0) {
      if (list[0] === 0) return;
      const anchor = list[0] - 2 >= 0 ? note.blocks[list[0] - 2].id : null;
      let after = anchor;
      const ops = list.map((i) => { const id = note.blocks[i].id; const op = { op: 'move', id, after }; after = id; return op; });
      act(ops, caret);
    } else {
      const last = list[list.length - 1];
      if (last >= note.blocks.length - 1) return;
      let after = note.blocks[last + 1].id;
      const ops = list.map((i) => { const id = note.blocks[i].id; const op = { op: 'move', id, after }; after = id; return op; });
      act(ops, caret);
    }
    if (!caret) selectBlocks(ids);
  }

  function copyBlocks(e, ids) {
    const blocks = ids.map(blockOf).filter(Boolean);
    e.clipboardData.setData('text/plain', blocks.map(blockText).join('\n'));
    e.clipboardData.setData('text/html', blocksToHtml(blocks));
    e.clipboardData.setData(BLOCKS_MIME, JSON.stringify(blocks));
  }

  page.addEventListener('keydown', (e) => {
    if (e.target !== page || !selected.size) return;
    const ids = selectedIds();
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    if (e.key === 'Escape') { e.preventDefault(); clearSelected(); return; }
    if (readOnly) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteBlocks(ids); return; }
    if (e.key === 'Enter') {
      e.preventDefault();
      const b = blockOf(ids[ids.length - 1]);
      clearSelected();
      if (b && TEXTUAL.has(b.type)) focusAt({ key: keyOf(b.id), start: 'end' });
      else if (b) { const p = newBlock('p'); act([{ op: 'insert', block: p, after: b.id }], { key: keyOf(p.id), start: 0 }); }
      return;
    }
    if (mod && e.code === 'KeyD') { e.preventDefault(); duplicate(ids); return; }
    if (mod && e.code === 'KeyA') { e.preventDefault(); selectBlocks(note.blocks.map((b) => b.id)); return; }
    if (mod && e.code === 'KeyZ') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && e.code === 'KeyY') { e.preventDefault(); redo(); return; }
    if (mod && e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); moveBlocks(ids, e.key === 'ArrowUp' ? -1 : 1); return; }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const dir = e.key === 'ArrowUp' ? -1 : 1;
      const edge = indexOf(note, dir < 0 ? ids[0] : ids[ids.length - 1]);
      const n = note.blocks[edge + dir];
      if (!n) return;
      selectBlocks(e.shiftKey ? (dir < 0 ? [n.id, ...ids] : [...ids, n.id]) : [n.id]);
    }
  });
  page.addEventListener('copy', (e) => { if (e.target === page && selected.size) { e.preventDefault(); copyBlocks(e, selectedIds()); } });
  page.addEventListener('cut', (e) => {
    if (e.target !== page || !selected.size || readOnly) return;
    e.preventDefault();
    const ids = selectedIds();
    copyBlocks(e, ids);
    deleteBlocks(ids);
  });
  page.addEventListener('paste', (e) => {
    if (e.target !== page || !selected.size || readOnly || !e.clipboardData) return;
    e.preventDefault();
    const ids = selectedIds();
    const cd = e.clipboardData;
    let blocks = null;
    try { blocks = cd.getData(BLOCKS_MIME) ? JSON.parse(cd.getData(BLOCKS_MIME)).map(cloneBlock) : null; } catch (err) { blocks = null; }
    if (!blocks && cd.getData('text/html')) blocks = htmlToBlocks(cd.getData('text/html'));
    if (!blocks && cd.getData('text/plain')) blocks = textToBlocks(cd.getData('text/plain'));
    if (!blocks || !blocks.length) return;
    let after = ids[ids.length - 1];
    const ops = blocks.map((nb) => { const op = { op: 'insert', block: nb, after }; after = nb.id; return op; });
    ops.push(...ids.map((id) => ({ op: 'delete', id })));
    clearSelected();
    act(ops);
  });

  // протягивание мышью через несколько блоков — выделение блоков целиком
  let drag = null;
  page.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    card.hide();
    const blockEl = e.target.closest('.nb-block');
    const onText = e.target.closest('[data-key]');
    if (!e.target.closest('.nb-gutter')) clearSelected();
    if (blockEl && !e.target.closest('.nb-gutter, button, input')) drag = { from: blockEl.dataset.id, x: e.clientX, y: e.clientY, blocks: false };
    // щелчок по картинке, графику или разделителю выделяет блок
    if (blockEl && !onText && !e.target.closest('button, input, .nb-chart-table, .nb-img-resize, .nb-gutter')) {
      const type = blockEl.dataset.type;
      if (type === 'divider' || type === 'image' || (type === 'chart' && e.target.closest('.nb-chart-view'))) {
        e.preventDefault();
        selectBlocks([blockEl.dataset.id]);
        drag = null;
      }
    }
  });
  page.addEventListener('pointermove', (e) => {
    if (!drag || !(e.buttons & 1)) return;
    const under = document.elementFromPoint(e.clientX, e.clientY);
    const blk = under && under.closest && under.closest('.nb-block');
    if (!blk || !page.contains(blk)) return;
    if (blk.dataset.id === drag.from && !drag.blocks) return;
    const a = indexOf(note, drag.from), b = indexOf(note, blk.dataset.id);
    if (a < 0 || b < 0) return;
    drag.blocks = true;
    const ids = note.blocks.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.id);
    selectBlocks(ids);
  });
  const endDrag = () => {
    const d = drag;
    drag = null;
    if (!d || d.blocks) return;
    // мышью выделили фрагмент — термин покажет значение, модель — пояснение
    setTimeout(() => {
      const info = selectionInfo();
      if (!info || destroyed) return;
      if (info.text.length < 2 || info.text.length > 300 || isCode(info.b)) return;
      const hit = layer.inRange(info.range);
      if (hit) showTermCard(hit.id, info.range.getBoundingClientRect(), true);
      else if (ai.ready) explainSelection(false, info);
    }, 320);
  };
  page.addEventListener('pointerup', endDrag);

  // ───────── щелчки ─────────
  page.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (a && page.contains(a)) {
      if (e.ctrlKey || e.metaKey || readOnly) {
        e.preventDefault();
        store.openUrl(a.getAttribute('href')).catch(() => toast('Не удалось открыть ссылку'));
      } else if (!e.target.closest('[contenteditable="true"]')) e.preventDefault();
    }
    const blockEl = e.target.closest('.nb-block');
    const b = blockEl ? blockOf(blockEl.dataset.id) : null;
    // термин под указателем — карточка сразу
    if (!e.target.closest('button, input')) {
      const sel = window.getSelection();
      if (sel && sel.isCollapsed) {
        const hit = layer.hit(e.clientX, e.clientY);
        if (hit) showTermCard(hit.id, hit.range.getBoundingClientRect(), true);
      }
    }
    if (!b) return;
    if (e.target.closest('.nb-check') && !readOnly) { act([{ op: 'set', id: b.id, props: { checked: !b.checked } }]); return; }
    if (e.target.closest('.nb-plus')) {
      if (TEXTUAL.has(b.type) && b.type === 'p' && !htmlToText(b.html).trim()) { focusAt({ key: keyOf(b.id), start: 0 }); document.execCommand('insertText', false, '/'); return; }
      const p = newBlock('p');
      act([{ op: 'insert', block: p, after: b.id }], { key: keyOf(p.id), start: 0 });
      document.execCommand('insertText', false, '/');
      return;
    }
    if (e.target.closest('.nb-grip')) { blockMenu(e.target.closest('.nb-grip'), b); return; }
    const act2 = e.target.closest('[data-a]');
    if (act2) {
      const k = act2.dataset.a;
      if (k === 'pick-image') pickImages(b.id, false);
      else if (k === 'chart-data') toggleChartData(blockEl, b);
      else if (k === 'copy-code') navigator.clipboard.writeText(htmlToText(b.html)).then(() => toast('Код скопирован')).catch(() => toast('Не удалось скопировать'));
      return;
    }
    const kind = e.target.closest('[data-kind]');
    if (kind && b.type === 'chart' && !readOnly) { if (kind.dataset.kind !== b.chart.kind) chartAct(b, { ...b.chart, kind: kind.dataset.kind }, false); return; }
    const tadd = e.target.closest('[data-tadd]');
    if (tadd && b.type === 'table') {
      if (tadd.dataset.tadd === 'row') addRow(b, b.table.rows.length - 1); else addCol(b, b.table.cols.length - 1);
    }
  });

  tail.addEventListener('click', () => {
    if (readOnly) return;
    const last = note.blocks[note.blocks.length - 1];
    if (last && last.type === 'p' && !htmlToText(last.html).trim()) { focusAt({ key: keyOf(last.id), start: 0 }); return; }
    const p = newBlock('p');
    act([{ op: 'insert', block: p, after: last ? last.id : null }], { key: keyOf(p.id), start: 0 });
  });

  // поля графика и кода
  page.addEventListener('input', (e) => {
    const inp = e.target;
    if (!(inp instanceof HTMLInputElement)) return;
    const blockEl = inp.closest('.nb-block');
    const b = blockEl && blockOf(blockEl.dataset.id);
    if (!b || readOnly) return;
    if (inp.classList.contains('nb-chart-title')) chartAct(b, { ...b.chart, title: inp.value }, true);
    else if (inp.classList.contains('nb-lang')) act([{ op: 'set', id: b.id, props: { lang: inp.value.trim().slice(0, 20) } }], null, { merge: `lang:${b.id}` });
  });

  function blockMenu(anchor, b) {
    const items = [];
    if (TEXTUAL.has(b.type)) {
      items.push({ heading: 'Превратить в' });
      for (const t of ['p', 'h1', 'h2', 'h3', 'todo', 'ul', 'ol', 'quote', 'callout', 'code']) {
        items.push({ icon: TYPES[t].icon, label: TYPES[t].label, checked: b.type === t, onSelect: () => convertBlock(b, t) });
      }
      items.push('-');
    }
    const ids = selected.has(b.id) ? selectedIds() : [b.id];
    items.push(
      { icon: 'copy', label: 'Дублировать', sub: 'Ctrl+D', onSelect: () => duplicate(ids) },
      { icon: 'send', label: 'Выше', sub: 'Ctrl+Shift+↑', onSelect: () => moveBlocks(ids, -1) },
      { icon: 'download', label: 'Ниже', sub: 'Ctrl+Shift+↓', onSelect: () => moveBlocks(ids, 1) },
      '-',
      { icon: 'trash', label: ids.length > 1 ? `Удалить блоки (${ids.length})` : 'Удалить', sub: 'Delete', onSelect: () => deleteBlocks(ids) },
    );
    openMenu(anchor, items, { placement: 'bottom', align: 'start' });
  }

  // ───────── перетаскивание блоков и картинок ─────────
  let dragIds = null;
  blocksEl.addEventListener('dragstart', (e) => {
    const grip = e.target.closest && e.target.closest('.nb-grip');
    if (!grip || readOnly) { if (!e.target.closest || !e.target.closest('[data-key]')) e.preventDefault(); return; }
    const blk = grip.closest('.nb-block');
    dragIds = selected.has(blk.dataset.id) ? selectedIds() : [blk.dataset.id];
    e.dataTransfer.setData(DRAG_MIME, dragIds.join(','));
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setDragImage(blk, 20, 16);
    for (const id of dragIds) { const el = els.get(id); if (el) el.classList.add('dragging'); }
  });
  const dropTarget = (e) => {
    const blk = e.target.closest && e.target.closest('.nb-block');
    if (!blk) {
      const last = note.blocks[note.blocks.length - 1];
      return last ? { id: last.id, after: true, el: els.get(last.id) } : null;
    }
    const r = blk.getBoundingClientRect();
    return { id: blk.dataset.id, after: e.clientY > r.top + r.height / 2, el: blk };
  };
  page.addEventListener('dragover', (e) => {
    const types = [...e.dataTransfer.types];
    const files = types.includes('Files');
    if (!dragIds && !files) return;
    if (readOnly) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = dragIds ? 'move' : 'copy';
    const t = dropTarget(e);
    if (!t || !t.el) { dropLine.hidden = true; return; }
    const pr = page.getBoundingClientRect(), r = t.el.getBoundingClientRect();
    dropLine.hidden = false;
    dropLine.style.top = (t.after ? r.bottom : r.top) - pr.top - 1 + 'px';
  });
  page.addEventListener('dragleave', (e) => { if (!page.contains(e.relatedTarget)) dropLine.hidden = true; });
  page.addEventListener('drop', (e) => {
    dropLine.hidden = true;
    if (readOnly) return;
    const t = dropTarget(e);
    const ids = dragIds;
    if (ids) {
      e.preventDefault();
      if (!t || ids.includes(t.id)) return;
      const i = indexOf(note, t.id);
      let after = t.after ? t.id : (i > 0 ? note.blocks[i - 1].id : null);
      if (after && ids.includes(after)) return;
      const ops = ids.map((id) => { const op = { op: 'move', id, after }; after = id; return op; });
      act(ops);
      selectBlocks(ids);
      return;
    }
    const files = [...(e.dataTransfer.files || [])];
    if (!files.length) return;
    e.preventDefault();
    const at = t ? (t.after ? t.id : (indexOf(note, t.id) > 0 ? note.blocks[indexOf(note, t.id) - 1].id : null)) : null;
    const imgs = files.filter((f) => imageExt(f));
    const docs = files.filter((f) => !imageExt(f));
    if (imgs.length) insertImages(imgs, at || (note.blocks[0] && note.blocks[0].id), false);
    // документы разбирает раздел: их текст добавляется в заметку
    if (docs.length && opts.onFiles) opts.onFiles(docs);
    else if (docs.length) toast('В заметку можно перетащить картинки');
  });
  blocksEl.addEventListener('dragend', () => {
    for (const id of dragIds || []) { const el = els.get(id); if (el) el.classList.remove('dragging'); }
    dragIds = null;
    dropLine.hidden = true;
  });

  // изменение размера картинки
  page.addEventListener('pointerdown', (e) => {
    const h = e.target.closest('.nb-img-resize');
    if (!h || readOnly || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const blk = h.closest('.nb-block');
    const b = blockOf(blk.dataset.id);
    const wrap = h.closest('.nb-img');
    const body = blk.querySelector('.nb-body');
    const box = body.getBoundingClientRect();
    h.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const left = wrap.getBoundingClientRect().left;
      const w = clamp(((ev.clientX - left) / box.width) * 100, 15, 100);
      wrap.style.width = w.toFixed(1) + '%';
    };
    const up = () => {
      h.removeEventListener('pointermove', move);
      h.removeEventListener('pointerup', up);
      const w = Math.round(parseFloat(wrap.style.width));
      if (b && w !== Math.round(b.width || 100)) act([{ op: 'set', id: b.id, props: { width: w } }]);
    };
    h.addEventListener('pointermove', move);
    h.addEventListener('pointerup', up);
  }, true);

  // ───────── контекстное меню ─────────
  function wordAt(x, y) {
    let node = null, offset = 0;
    if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); if (p) { node = p.offsetNode; offset = p.offset; } }
    else if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(x, y); if (r) { node = r.startContainer; offset = r.startOffset; } }
    if (!node || node.nodeType !== 3) return null;
    const s = node.data;
    let a = offset, b = offset;
    const isW = (ch) => /[\p{L}\d_-]/u.test(ch);
    while (a > 0 && isW(s[a - 1])) a--;
    while (b < s.length && isW(s[b])) b++;
    if (a === b) return null;
    const r = document.createRange();
    r.setStart(node, a);
    r.setEnd(node, b);
    return r;
  }

  async function readClipboard() {
    try {
      if (navigator.clipboard.read) {
        const items = await navigator.clipboard.read();
        const out = { html: '', text: '', files: [], own: '' };
        for (const it of items) {
          for (const type of it.types) {
            if (type === 'text/html') out.html = await (await it.getType(type)).text();
            else if (type === 'text/plain') out.text = await (await it.getType(type)).text();
            else if (/^image\//.test(type)) { const blob = await it.getType(type); out.files.push(new File([blob], 'Картинка.' + (type.split('/')[1] || 'png'), { type })); }
          }
        }
        return out;
      }
      return { text: await navigator.clipboard.readText(), html: '', files: [], own: '' };
    } catch (e) {
      return null;
    }
  }

  page.addEventListener('contextmenu', (e) => {
    const t = e.target.closest('[data-key]');
    if (!t || !page.contains(t)) { if (selected.size) e.preventDefault(); return; }
    e.preventDefault();
    toolbar.hide();
    const sel = window.getSelection();
    let range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    const insideSel = range && !range.collapsed && t.contains(range.commonAncestorContainer) && [...range.getClientRects()].some((r) => e.clientX >= r.left - 2 && e.clientX <= r.right + 2 && e.clientY >= r.top - 2 && e.clientY <= r.bottom + 2);
    // ПКМ по слову без выделения — выделяем это слово (как в текстовых редакторах)
    if (!insideSel) {
      const w = wordAt(e.clientX, e.clientY);
      if (w && t.contains(w.startContainer)) {
        if (t.isContentEditable) t.focus({ preventScroll: true });
        sel.removeAllRanges();
        sel.addRange(w);
        range = w;
      } else range = null;
    }
    const saved = range ? range.cloneRange() : null;
    const text = saved ? saved.toString().replace(/\s+/g, ' ').trim() : '';
    const { id, field } = parseKey(t.dataset.key);
    const b = blockOf(id);
    const editable = !readOnly && t.isContentEditable;
    const hit = (saved && layer.inRange(saved)) || layer.hit(e.clientX, e.clientY);
    const hitTerm = hit ? terms.get(hit.id) : null;
    const restore = () => {
      if (!saved) return;
      if (t.isContentEditable) t.focus({ preventScroll: true });
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(saved);
    };
    const info = saved ? { t, b, range: saved, text, context: b ? blockText(b) : '' } : null;
    const short = (s) => (s.length > 28 ? s.slice(0, 27) + '…' : s);
    const items = [
      { icon: 'cut', label: 'Вырезать', kbd: 'Ctrl+X', disabled: !text || !editable, onSelect: () => { restore(); document.execCommand('cut'); } },
      { icon: 'copy', label: 'Копировать', kbd: 'Ctrl+C', disabled: !text, onSelect: () => { restore(); document.execCommand('copy'); } },
      {
        icon: 'paste', label: 'Вставить', kbd: 'Ctrl+V', disabled: !editable,
        onSelect: async () => {
          const data = await readClipboard();
          if (!data) { toast('Нет доступа к буферу обмена — вставьте сочетанием Ctrl+V'); return; }
          restore();
          if (!saved) t.focus();
          doPaste(t, data);
        },
      },
      '-',
    ];
    if (hitTerm) items.push({ icon: 'book', label: `Термин «${short(hitTerm.term)}»`, sub: hitTerm.meaning ? short(hitTerm.meaning) : 'Значение не задано', onSelect: () => editTerm(hitTerm) });
    if (!hitTerm || (text && terms.find(text) !== hitTerm)) {
      items.push({
        icon: 'book', label: 'Создать термин', sub: text ? `«${short(text)}»` : 'Выделите слово или фразу',
        disabled: !text || text.length > 120,
        onSelect: () => termFromSelection(info),
      });
    }
    if (text && ai.ready) items.push({ icon: 'spark', label: 'Пояснить', sub: 'Локальная модель', onSelect: () => { restore(); explainSelection(true, info); } });
    if (b && b.type === 'table' && field.startsWith('cell:') && editable) items.push('-', ...tableMenuItems(b, field));
    ctxOpen = true;
    toolbar.hide();
    menuAt(e.clientX, e.clientY, items, { onClose: () => { ctxOpen = false; } });
  });

  // ───────── участники ─────────
  let peersTimer = 0;
  function schedulePeers() { clearTimeout(peersTimer); peersTimer = setTimeout(drawPeers, 40); }
  function drawPeers() {
    if (destroyed) return;
    overlay.textContent = '';
    for (const el of els.values()) { if (el.dataset.peer) { delete el.dataset.peer; el.style.removeProperty('--peer'); } }
    if (!peers.length) return;
    const pr = page.getBoundingClientRect();
    for (const p of peers) {
      const e = p.key && elByKey(p.key);
      if (!e) continue;
      const blk = e.closest('.nb-block');
      if (blk) { blk.dataset.peer = p.name; blk.style.setProperty('--peer', `var(--peer-${p.color})`); }
      let rect = null;
      try {
        const pos = positionAt(e, clamp(p.offset || 0, 0, textLength(e)));
        const r = document.createRange();
        r.setStart(pos.node, pos.offset);
        r.collapse(true);
        rect = r.getClientRects()[0] || null;
      } catch (err) { rect = null; }
      if (!rect) {
        const box = e.getBoundingClientRect();
        rect = { left: box.left + 2, top: box.top, height: Math.min(22, box.height || 20) };
      }
      const c = html(`<div class="nb-peer" style="--peer: var(--peer-${p.color})"><span class="nb-peer-name"></span></div>`);
      c.querySelector('.nb-peer-name').textContent = p.name;
      c.style.left = rect.left - pr.left + 'px';
      c.style.top = rect.top - pr.top + 'px';
      c.style.height = (rect.height || 20) + 'px';
      overlay.appendChild(c);
    }
  }
  const ro = new ResizeObserver(() => schedulePeers());
  ro.observe(page);

  renderAll();

  // ───────── снаружи ─────────
  return {
    el: page,
    get note() { return note; },
    /** Правки участников командного пространства (и прочие внешние). */
    apply: applyRemote,
    /** Текущая разметка текстового поля (то, что видит пользователь). */
    getText(id, field = 'html') {
      const b = blockOf(id);
      const e = elByKey(keyOf(id, field));
      return b && e ? readField(e, b, field) : getField(b, field);
    },
    /** Порядок блоков по владельцу пространства. */
    reorder(order) {
      const pos = new Map(order.map((id, i) => [id, i]));
      const caret = caretNow();
      note.blocks.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 1e9) - (pos.has(b.id) ? pos.get(b.id) : 1e9));
      for (const b of note.blocks) { const el = els.get(b.id); if (el) blocksEl.appendChild(el); }
      renumber();
      if (caret) focusAt(caret);
    },
    /** Заметка заменена целиком (повторная синхронизация). */
    rerender() {
      const caret = caretNow();
      renderAll();
      if (caret) focusAt(caret);
    },
    renderTitle,
    refreshTerms: scanAll,
    refreshMedia,
    setPeers(list) { peers = list || []; schedulePeers(); },
    setReadOnly(v) {
      if (readOnly === !!v) return;
      readOnly = !!v;
      renderAll();
    },
    get readOnly() { return readOnly; },
    /** Вставить блоки после текущего (или в конец) — для команд ИИ-панели. */
    insertBlocks(blocks) {
      if (readOnly || !blocks.length) return;
      const pos = caretNow();
      const cur = pos && pos.key !== 'title' ? parseKey(pos.key).id : null;
      let after = cur && blockOf(cur) ? cur : (note.blocks.length ? note.blocks[note.blocks.length - 1].id : null);
      const lastB = blockOf(after);
      const ops = [];
      if (lastB && TEXTUAL.has(lastB.type) && !htmlToText(lastB.html).trim() && lastB.type === 'p') {
        const i = indexOf(note, lastB.id);
        ops.push({ op: 'delete', id: lastB.id });
        after = i > 0 ? note.blocks[i - 1].id : null;
      }
      for (const nb of blocks) { ops.push({ op: 'insert', block: nb, after }); after = nb.id; }
      const last = blocks[blocks.length - 1];
      act(ops, TEXTUAL.has(last.type) ? { key: keyOf(last.id), start: 'end' } : null);
    },
    /** Заменить всё содержимое (доработка заметки моделью) одним шагом: Ctrl+Z вернёт прежнее,
     *  в командном пространстве правка уйдёт участникам. Блоки с прежними id (картинки, графики)
     *  остаются теми же. title — заодно и название (тем же шагом). → удалось ли. */
    replaceAll(blocks, { title } = {}) {
      if (readOnly || !blocks || !blocks.length) return false;
      const ops = title && title !== note.title ? [{ op: 'title', title: String(title).slice(0, 200) }] : [];
      for (const b of note.blocks) ops.push({ op: 'delete', id: b.id });
      let after = null;
      for (const nb of blocks) { ops.push({ op: 'insert', block: nb, after }); after = nb.id; }
      act(ops, null);
      page.scrollIntoView({ block: 'start' });
      return true;
    },
    /** Модель пишет: показать её текст блоками по ходу — без истории, операций и сохранения
     *  (сама заметка не меняется), править на это время нельзя. title — название в показе.
     *  preview(null) — снова показать заметку; итог кладётся replaceAll одним шагом отмены. */
    preview(blocks, title = '') {
      if (destroyed) return;
      if (blocks && blocks.length) {
        if (!previewing) { previewing = { readOnly }; readOnly = true; page.classList.add('nb-writing'); }
        const real = note.blocks, realTitle = note.title;
        note.blocks = blocks;
        if (title) note.title = title;
        try { renderAll(); } finally { note.blocks = real; note.title = realTitle; }
        const last = blocksEl.lastElementChild;
        if (last) last.scrollIntoView({ block: 'nearest' });
      } else if (previewing) {
        readOnly = previewing.readOnly;
        previewing = null;
        page.classList.remove('nb-writing');
        renderAll();
      }
    },
    get previewing() { return !!previewing; },
    focusStart() {
      const first = note.blocks.find((b) => TEXTUAL.has(b.type));
      if (!note.title && !note.blocks.some((b) => blockText(b).trim())) { titleEl.focus(); return; }
      if (first) focusAt({ key: keyOf(first.id), start: 'end' });
    },
    focusTitle() { titleEl.focus(); placeAt(titleEl, 'end'); },
    hidePopups() { toolbar.hide(); card.hide(); slashMenu.close(); },
    undo, redo,
    destroy() {
      destroyed = true;
      document.removeEventListener('selectionchange', onSelChange);
      ro.disconnect();
      for (const id of [...charts.keys()]) cleanupBlock(id);
      for (const t of page.querySelectorAll('[data-key]')) layer.clear(t);
      toolbar.destroy();
      card.destroy();
      slashMenu.close();
      host.textContent = '';
    },
  };
}
