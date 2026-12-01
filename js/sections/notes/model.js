/* OmniArchive · Заметки — модель страницы.
 *
 * Заметка: { id, title, titleAuto, autoTitle, blocks, created, updated, pinned, space }.
 * Блок: { id, type, … } — текстовые блоки хранят строчную разметку в html; картинка — media,
 * width, caption; таблица — table { cols, rows, head } и cells { 'строка:столбец': html };
 * график — chart { kind, title, labels, series }.
 * Правки описываются операциями (insert, delete, move, set, text) — их одинаково применяют
 * редактор, владелец командного пространства и копии заметок у участников.
 */
import { htmlToText, textToHtml, cleanInline, safeHref, codeHtml } from './sanitize.js';

export const TYPES = {
  p: { label: 'Текст', icon: 'text', hint: 'Обычный абзац', keys: 'текст абзац параграф paragraph text' },
  h1: { label: 'Заголовок 1', icon: 'h1', hint: 'Крупный заголовок раздела', keys: 'заголовок heading h1 большой' },
  h2: { label: 'Заголовок 2', icon: 'h2', hint: 'Подзаголовок', keys: 'заголовок подзаголовок heading h2 средний' },
  h3: { label: 'Заголовок 3', icon: 'h3', hint: 'Небольшой заголовок', keys: 'заголовок heading h3 маленький' },
  ul: { label: 'Маркированный список', icon: 'list', hint: 'Пункты с точками', keys: 'список маркированный пункты bullet list ul' },
  ol: { label: 'Нумерованный список', icon: 'listNum', hint: 'Пункты по порядку', keys: 'список нумерованный номера шаги numbered ol' },
  todo: { label: 'Список задач', icon: 'todo', hint: 'Задачи с отметками', keys: 'задачи задача чек-лист чеклист дела todo checkbox' },
  quote: { label: 'Цитата', icon: 'quote', hint: 'Выделенная цитата', keys: 'цитата quote' },
  callout: { label: 'Выноска', icon: 'info', hint: 'Важная мысль в рамке', keys: 'выноска важно примечание callout' },
  code: { label: 'Код', icon: 'code', hint: 'Фрагмент программы', keys: 'код программа скрипт code' },
  divider: { label: 'Разделитель', icon: 'divider', hint: 'Горизонтальная линия', keys: 'разделитель линия черта divider hr' },
  image: { label: 'Картинка', icon: 'image', hint: 'Фото или изображение', keys: 'картинка изображение фото рисунок скриншот image picture' },
  table: { label: 'Таблица', icon: 'sheet', hint: 'Строки и столбцы', keys: 'таблица table' },
  chart: { label: 'График', icon: 'stats', hint: 'Столбцы, линия или круг', keys: 'график диаграмма chart столбцы' },
};

/** Блоки с текстом в html (у кода — простой текст в той же строке). */
export const TEXTUAL = new Set(['p', 'h1', 'h2', 'h3', 'ul', 'ol', 'todo', 'quote', 'callout', 'code']);
export const LISTS = new Set(['ul', 'ol', 'todo']);
export const MAX_INDENT = 4;

let seq = 0;
export function uid(prefix = 'b') {
  const rnd = Math.random().toString(36).slice(2, 7);
  return prefix + Date.now().toString(36) + (seq++ % 1296).toString(36).padStart(2, '0') + rnd;
}

export function newTable(rows = 3, cols = 3) {
  return {
    table: { cols: Array.from({ length: cols }, () => uid('c')), rows: Array.from({ length: rows }, () => uid('r')), head: true },
    cells: {},
  };
}

export function sampleChart() {
  return {
    kind: 'bar',
    title: '',
    labels: ['Янв', 'Фев', 'Мар', 'Апр', 'Май'],
    series: [{ name: 'Ряд 1', values: [12, 19, 9, 15, 22] }],
  };
}

export function newBlock(type = 'p', extra = {}) {
  const b = { id: uid('b'), type };
  if (TEXTUAL.has(type)) b.html = '';
  if (type === 'todo') b.checked = false;
  if (LISTS.has(type)) b.indent = 0;
  if (type === 'code') b.lang = '';
  if (type === 'image') Object.assign(b, { media: '', name: '', width: 100, caption: '' });
  if (type === 'table') Object.assign(b, newTable(3, 3));
  if (type === 'chart') b.chart = sampleChart();
  return Object.assign(b, extra);
}

export function newNote(extra = {}) {
  const now = Date.now();
  return {
    id: uid('n'), title: '', titleAuto: true, autoTitle: '', autoBy: '',
    blocks: [newBlock('p')], created: now, updated: now, pinned: false, space: null,
    ...extra,
  };
}

/** Глубокая копия данных (блоки — простые объекты). */
export const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

/** Копия блока с новыми номерами (для «Дублировать» и вставки). */
export function cloneBlock(b) {
  const c = clone(b);
  c.id = uid('b');
  if (c.type === 'table' && c.table) {
    const cmap = new Map(c.table.cols.map((x) => [x, uid('c')]));
    const rmap = new Map(c.table.rows.map((x) => [x, uid('r')]));
    const cells = {};
    for (const [k, v] of Object.entries(c.cells || {})) {
      const [r, col] = k.split(':');
      if (rmap.has(r) && cmap.has(col)) cells[`${rmap.get(r)}:${cmap.get(col)}`] = v;
    }
    c.table = { ...c.table, cols: c.table.cols.map((x) => cmap.get(x)), rows: c.table.rows.map((x) => rmap.get(x)) };
    c.cells = cells;
  }
  delete c.rev;
  delete c.revs;
  return c;
}

// ───────── поля с текстом ─────────
/** Текстовые поля блока: 'html' (основной текст), 'caption' (подпись картинки), 'cell:r:c'. */
export function getField(b, field) {
  if (!b) return '';
  if (field === 'html') return b.html || '';
  if (field === 'caption') return b.caption || '';
  if (field.startsWith('cell:')) return (b.cells || {})[field.slice(5)] || '';
  return '';
}

export function setField(b, field, html) {
  if (field === 'html') b.html = html;
  else if (field === 'caption') b.caption = html;
  else if (field.startsWith('cell:')) {
    if (!b.cells) b.cells = {};
    if (html) b.cells[field.slice(5)] = html; else delete b.cells[field.slice(5)];
  }
}

// ───────── операции ─────────
export const indexOf = (note, id) => note.blocks.findIndex((b) => b.id === id);

/** Применить операцию к данным заметки. → true, если что-то изменилось. */
export function applyOp(note, op) {
  const list = note.blocks;
  switch (op.op) {
    case 'insert': {
      if (!op.block || indexOf(note, op.block.id) >= 0) return false;
      const at = op.after ? indexOf(note, op.after) : -1;
      const pos = op.after && at < 0 ? list.length : at + 1;
      list.splice(pos, 0, clone(op.block));
      return true;
    }
    case 'delete': {
      const i = indexOf(note, op.id);
      if (i < 0) return false;
      list.splice(i, 1);
      return true;
    }
    case 'move': {
      const i = indexOf(note, op.id);
      if (i < 0 || op.after === op.id) return false;
      const [b] = list.splice(i, 1);
      const at = op.after ? indexOf(note, op.after) : -1;
      list.splice(op.after && at < 0 ? i : at + 1, 0, b);
      return true;
    }
    case 'set': {
      const b = list[indexOf(note, op.id)];
      if (!b) return false;
      Object.assign(b, clone(op.props));
      return true;
    }
    case 'text': {
      const b = list[indexOf(note, op.id)];
      if (!b) return false;
      setField(b, op.field || 'html', op.html);
      return true;
    }
    case 'title': {
      note.title = op.title;
      note.titleAuto = !op.title;
      return true;
    }
    default:
      return false;
  }
}

/** Обратная операция (для отмены). note — состояние до применения op. */
export function inverseOf(note, op) {
  switch (op.op) {
    case 'insert': return { op: 'delete', id: op.block.id };
    case 'delete': {
      const i = indexOf(note, op.id);
      if (i < 0) return null;
      return { op: 'insert', block: clone(note.blocks[i]), after: i > 0 ? note.blocks[i - 1].id : null };
    }
    case 'move': {
      const i = indexOf(note, op.id);
      if (i < 0) return null;
      return { op: 'move', id: op.id, after: i > 0 ? note.blocks[i - 1].id : null };
    }
    case 'set': {
      const b = note.blocks[indexOf(note, op.id)];
      if (!b) return null;
      const prev = {};
      for (const k of Object.keys(op.props)) prev[k] = b[k] === undefined ? null : clone(b[k]);
      return { op: 'set', id: op.id, props: prev };
    }
    case 'text': {
      const b = note.blocks[indexOf(note, op.id)];
      if (!b) return null;
      return { op: 'text', id: op.id, field: op.field || 'html', html: getField(b, op.field || 'html') };
    }
    case 'title': return { op: 'title', title: note.titleAuto ? '' : note.title };
    default: return null;
  }
}

// ───────── текст заметки ─────────
export function blockText(b) {
  if (!b) return '';
  if (TEXTUAL.has(b.type)) return htmlToText(b.html);
  if (b.type === 'image') return htmlToText(b.caption) || '';
  if (b.type === 'table' && b.table) {
    return b.table.rows.map((r) => b.table.cols.map((c) => htmlToText((b.cells || {})[`${r}:${c}`])).join(' | ')).join('\n');
  }
  if (b.type === 'chart' && b.chart) {
    const c = b.chart;
    return [c.title, c.labels.join(', '), c.series.map((s) => s.name).join(', ')].filter(Boolean).join('\n');
  }
  return '';
}

/** Текст всех блоков. */
export const bodyText = (note) => note.blocks.map(blockText).filter(Boolean).join('\n');

/** Название и текст (для поиска и модели). */
export const noteText = (note) => [note.title || note.autoTitle || '', bodyText(note)].filter(Boolean).join('\n');

const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).replace(/[\s,.;:—-]+$/, '') + '…' : s);

/** Название по содержимому без ИИ: первый заголовок или начало первой фразы. */
export function deriveTitle(note) {
  const head = note.blocks.find((b) => /^h[123]$/.test(b.type) && htmlToText(b.html).trim());
  if (head) return clip(htmlToText(head.html).trim().replace(/\s+/g, ' '), 72);
  for (const b of note.blocks) {
    const t = blockText(b).trim();
    if (!t || b.type === 'code') continue;
    const line = t.split('\n')[0].replace(/\s+/g, ' ');
    const m = line.match(/^(.{6,80}?[.!?…])(\s|$)/);
    return clip((m ? m[1] : line).replace(/[.…]+$/, ''), 64);
  }
  const img = note.blocks.find((b) => b.type === 'image' && b.name);
  if (img) return clip(img.name.replace(/\.[a-z0-9]{1,5}$/i, ''), 64);
  return '';
}

/** Название для показа. */
export function displayTitle(note) {
  return (note.title || '').trim() || (note.autoTitle || '').trim() || deriveTitle(note) || 'Без названия';
}

/** Краткое описание для карточки: начало текста без повтора названия. */
export function excerpt(note, max = 190) {
  const title = displayTitle(note).replace(/…$/, '');
  const parts = [];
  // выноски (например, «Документ … — 28 слов») — в описание, только если другого текста нет
  const main = note.blocks.filter((b) => b.type !== 'callout');
  const list = main.some((b) => blockText(b).trim()) ? main : note.blocks;
  for (const b of list) {
    if (b.type === 'code' || b.type === 'divider') continue;
    let t = blockText(b).replace(/\s+/g, ' ').trim();
    if (!t) continue;
    if (!parts.length && (t === title || (title.length > 12 && t.startsWith(title)))) {
      t = t.slice(title.length).replace(/^[\s.,:;!?—-]+/, '');
      if (!t) continue;
    }
    if (b.type === 'todo') t = (b.checked ? '☑ ' : '☐ ') + t;
    parts.push(t);
    if (parts.join(' · ').length > max) break;
  }
  return clip(parts.join(' · '), max);
}

/** Сводка для карточки: задачи, картинки, таблицы, графики, слова. */
export function noteStats(note) {
  const s = { done: 0, todo: 0, images: 0, tables: 0, charts: 0, words: 0 };
  for (const b of note.blocks) {
    if (b.type === 'todo' && htmlToText(b.html).trim()) { s.todo++; if (b.checked) s.done++; }
    if (b.type === 'image' && b.media) s.images++;
    if (b.type === 'table') s.tables++;
    if (b.type === 'chart') s.charts++;
    const t = blockText(b);
    if (t) s.words += (t.match(/[\p{L}\d]+/gu) || []).length;
  }
  return s;
}

export const firstImage = (note) => (note.blocks.find((b) => b.type === 'image' && b.media) || {}).media || '';

export const isEmptyNote = (note) => !note.title && note.blocks.every((b) => !blockText(b).trim() && !(b.type === 'image' && b.media) && b.type !== 'table' && b.type !== 'chart' && b.type !== 'divider');

// ───────── текст → блоки ─────────
/** Простая разметка в строке: **жирный**, *курсив*, `код`, [текст](ссылка). */
export function mdInline(text) {
  let h = textToHtml(text);
  h = h.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, t, u) => { const href = safeHref(u); return href ? `<a href="${href.replace(/"/g, '&quot;')}">${t}</a>` : t; });
  h = h.replace(/`([^`]+)`/g, '<code>$1</code>');
  h = h.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/__([^_]+)__/g, '<b>$1</b>');
  h = h.replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,!?:;]|$)/g, '$1<i>$2</i>');
  h = h.replace(/~~([^~]+)~~/g, '<s>$1</s>');
  return cleanInline(h);
}

/** Строки текста (Markdown или надиктованное) → блоки. */
export function textToBlocks(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let code = null, table = null;
  const flushTable = () => {
    if (!table) return;
    const rows = table.filter((r) => !r.every((c) => /^:?-{2,}:?$/.test(c.trim())));
    if (rows.length) out.push(tableBlock(rows));
    table = null;
  };
  for (const raw of lines) {
    if (/^\s*```/.test(raw)) {
      if (code) { out.push(newBlock('code', { html: codeHtml(code.lines.join('\n')), lang: code.lang })); code = null; }
      else { flushTable(); code = { lang: raw.replace(/^\s*```/, '').trim().slice(0, 20), lines: [] }; }
      continue;
    }
    if (code) { code.lines.push(raw); continue; }
    const line = raw.replace(/\s+$/, '');
    if (/^\s*\|.*\|\s*$/.test(line)) {
      (table || (table = [])).push(line.trim().replace(/^\||\|$/g, '').split('|'));
      continue;
    }
    flushTable();
    const t = line.trim();
    if (!t) continue;
    const indent = Math.min(MAX_INDENT, Math.floor((line.match(/^\s*/)[0].replace(/\t/g, '  ').length) / 2));
    let m;
    if ((m = t.match(/^(#{1,3})\s+(.+)/))) out.push(newBlock('h' + m[1].length, { html: mdInline(m[2]) }));
    else if ((m = t.match(/^[-*+•]\s*\[( |x|х|X|Х)\]\s*(.*)/))) out.push(newBlock('todo', { html: mdInline(m[2]), checked: m[1] !== ' ', indent }));
    else if ((m = t.match(/^\[( |x|х|X|Х)?\]\s*(.*)/))) out.push(newBlock('todo', { html: mdInline(m[2]), checked: !!(m[1] && m[1] !== ' '), indent }));
    else if ((m = t.match(/^[-*+•–—]\s+(.*)/))) out.push(newBlock('ul', { html: mdInline(m[1]), indent }));
    else if ((m = t.match(/^\d{1,3}[.)]\s+(.*)/))) out.push(newBlock('ol', { html: mdInline(m[1]), indent }));
    else if ((m = t.match(/^>\s?(.*)/))) out.push(newBlock('quote', { html: mdInline(m[1]) }));
    else if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) out.push(newBlock('divider'));
    else out.push(newBlock('p', { html: mdInline(t) }));
  }
  if (code) out.push(newBlock('code', { html: codeHtml(code.lines.join('\n')), lang: code.lang }));
  flushTable();
  return out;
}

/** Блок таблицы из строк ячеек (разметка или простой текст в ячейках). */
export function tableBlock(rows, { head = true, html = false } = {}) {
  const width = Math.max(1, ...rows.map((r) => r.length));
  const t = newTable(rows.length, width);
  rows.forEach((r, i) => r.forEach((c, j) => {
    const v = html ? cleanInline(c, { pre: false }) : mdInline(String(c).trim());
    if (v) t.cells[`${t.table.rows[i]}:${t.table.cols[j]}`] = v;
  }));
  t.table.head = head;
  return newBlock('table', t);
}

/** Вставленная разметка HTML (из браузера, Word, Google Документов) → блоки. */
export function htmlToBlocks(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = String(html || '');
  const out = [];
  let para = '';
  const flush = () => {
    const h = cleanInline(para, { pre: false }).replace(/^(<br>)+|(<br>)+$/g, '');
    if (htmlToText(h).trim()) out.push(newBlock('p', { html: h }));
    para = '';
  };
  const inline = (el) => cleanInline(el.innerHTML, { pre: false }).replace(/^(<br>)+|(<br>)+$/g, '');
  const walk = (node, depth) => {
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { para += n.data.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); continue; }
      if (n.nodeType !== 1) continue;
      const tag = n.tagName;
      if (/^(SCRIPT|STYLE|META|LINK|TITLE|HEAD|TEMPLATE|NOSCRIPT)$/.test(tag)) continue;
      if (/^H[1-6]$/.test(tag)) { flush(); const lvl = Math.min(3, Number(tag[1])); const h = inline(n); if (h) out.push(newBlock('h' + lvl, { html: h })); continue; }
      if (tag === 'UL' || tag === 'OL') {
        flush();
        for (const li of n.children) {
          if (li.tagName !== 'LI') continue;
          const nested = [...li.children].filter((c) => c.tagName === 'UL' || c.tagName === 'OL');
          nested.forEach((c) => c.remove());
          const box = li.querySelector('input[type="checkbox"]');
          const h = inline(li);
          if (box) out.push(newBlock('todo', { html: h, checked: box.checked || box.hasAttribute('checked'), indent: Math.min(MAX_INDENT, depth) }));
          else if (htmlToText(h).trim()) out.push(newBlock(tag === 'OL' ? 'ol' : 'ul', { html: h, indent: Math.min(MAX_INDENT, depth) }));
          for (const c of nested) { const wrap = document.createElement('div'); wrap.appendChild(c); walk(wrap, depth + 1); }
        }
        continue;
      }
      if (tag === 'BLOCKQUOTE') { flush(); const h = inline(n); if (h) out.push(newBlock('quote', { html: h })); continue; }
      if (tag === 'PRE') { flush(); out.push(newBlock('code', { html: codeHtml(n.textContent.replace(/\n$/, '')) })); continue; }
      if (tag === 'HR') { flush(); out.push(newBlock('divider')); continue; }
      if (tag === 'TABLE') {
        flush();
        const rows = [...n.querySelectorAll('tr')].map((tr) => [...tr.children].filter((c) => /^T[DH]$/.test(c.tagName)).map((c) => c.innerHTML));
        if (rows.length) out.push(tableBlock(rows.slice(0, 200), { html: true, head: !!n.querySelector('th') || true }));
        continue;
      }
      if (tag === 'BR') { para += '<br>'; continue; }
      if (/^(P|DIV|SECTION|ARTICLE|HEADER|FOOTER|MAIN|ASIDE|FIGURE|FIGCAPTION|LI|DD|DT|CENTER)$/.test(tag)) {
        flush();
        // блок с вложенными блоками — разбираем глубже, иначе это абзац
        if (n.querySelector('p,div,h1,h2,h3,h4,h5,h6,ul,ol,table,pre,blockquote,hr')) walk(n, depth);
        else { para = n.innerHTML; flush(); }
        continue;
      }
      if (tag === 'IMG' || tag === 'SVG' || tag === 'VIDEO' || tag === 'IFRAME') continue;
      para += n.outerHTML;
    }
  };
  walk(tpl.content, 0);
  flush();
  return out;
}

// ───────── заметка → Markdown ─────────
function inlineMd(html) {
  if (!/[<&]/.test(html || '')) return html || '';         // без разметки и сущностей — как есть
  const tpl = document.createElement('template');
  tpl.innerHTML = html || '';
  const walk = (node) => [...node.childNodes].map((n) => {
    if (n.nodeType === 3) return n.data;
    if (n.nodeType !== 1) return '';
    const inner = walk(n);
    switch (n.tagName) {
      case 'B': return `**${inner}**`;
      case 'I': return `*${inner}*`;
      case 'S': return `~~${inner}~~`;
      case 'CODE': return '`' + inner + '`';
      case 'A': return `[${inner}](${n.getAttribute('href') || ''})`;
      case 'BR': return '\n';
      default: return inner;
    }
  }).join('');
  return walk(tpl.content);
}

export function toMarkdown(note) {
  const out = [`# ${displayTitle(note)}`, ''];
  let n = 0, prevType = '';
  for (const b of note.blocks) {
    const pad = '  '.repeat(b.indent || 0);
    if (b.type !== 'ol') n = 0;
    if (prevType && LISTS.has(prevType) && !LISTS.has(b.type)) out.push('');
    switch (b.type) {
      case 'h1': case 'h2': case 'h3': out.push(`${'#'.repeat(Number(b.type[1]) + 1)} ${inlineMd(b.html)}`, ''); break;
      case 'ul': out.push(`${pad}- ${inlineMd(b.html)}`); break;
      case 'ol': out.push(`${pad}${++n}. ${inlineMd(b.html)}`); break;
      case 'todo': out.push(`${pad}- [${b.checked ? 'x' : ' '}] ${inlineMd(b.html)}`); break;
      case 'quote': out.push(`> ${inlineMd(b.html)}`, ''); break;
      case 'callout': out.push(`> **Важно:** ${inlineMd(b.html)}`, ''); break;
      case 'code': out.push('```' + (b.lang || ''), htmlToText(b.html), '```', ''); break;
      case 'divider': out.push('---', ''); break;
      case 'image': out.push(`![${htmlToText(b.caption) || b.name || 'картинка'}](${b.name || b.media})`, ''); break;
      case 'table': {
        if (!b.table) break;
        const rows = b.table.rows.map((r) => '| ' + b.table.cols.map((c) => inlineMd((b.cells || {})[`${r}:${c}`]).replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ') + ' |');
        if (rows.length) rows.splice(1, 0, '| ' + b.table.cols.map(() => '---').join(' | ') + ' |');
        out.push(...rows, '');
        break;
      }
      case 'chart': {
        const c = b.chart;
        if (!c) break;
        out.push(`**${c.title || 'График'}**`, '', '| | ' + c.series.map((s) => s.name).join(' | ') + ' |', '| --- | ' + c.series.map(() => '---').join(' | ') + ' |');
        c.labels.forEach((l, i) => out.push(`| ${l} | ` + c.series.map((s) => s.values[i] ?? '').join(' | ') + ' |'));
        out.push('');
        break;
      }
      default: { const t = inlineMd(b.html); out.push(t, ''); }
    }
    prevType = b.type;
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
