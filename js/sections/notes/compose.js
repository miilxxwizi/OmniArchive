/* OmniArchive · Заметки — страница из команды ИИ-панели, надиктованного текста и вложений.
 *
 * Без модели страница собирается правилами: тема → название, «список задач: …» → задачи,
 * «таблицу с колонками …» → таблица, перечисление «во-первых…, во-вторых…» → нумерованный
 * список, остальной текст — абзацами. Фото из вложений становятся картинками заметки, текст
 * документов извлекается тем же разбором, что «Кратко о файле» в Проводнике (explorer/brief.js).
 */
import { newBlock, newTable, tableBlock, textToBlocks, mdInline, blockText, sampleChart } from './model.js';
import { textToHtml, codeHtml } from './sanitize.js';
import { imageExt } from './store.js';
import { analyze } from '../explorer/brief.js';
import { extOf, categoryOf, typeLabel } from '../explorer/types.js';

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const MONTHS = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн'];
const DAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

/** Надиктованные мысли → блоки: перечисления — списком, остальное — абзацами по 2–3 фразы. */
export function blocksFromDictation(text) {
  const t = String(text || '').trim();
  if (!t) return [];
  if (/\n/.test(t) || /^\s*([-*•#>]|\d+[.)])\s/m.test(t)) return textToBlocks(t);
  const out = [];
  // «во-первых …, во-вторых …», «первое …, второе …»
  const marks = /(?:^|[\s,.;:])(во-?\s?первых|во-?\s?вторых|в-?\s?третьих|в-?\s?четв[её]ртых|в-?\s?пятых|в-?\s?шестых|первое|второе|третье|четв[её]ртое|пятое)[,:]?\s+/giu;
  const pieces = t.split(marks);
  if (pieces.length >= 5) {
    const intro = pieces[0].trim();
    if (intro) out.push(...paragraphs(intro));
    for (let i = 2; i < pieces.length; i += 2) {
      const item = pieces[i].trim().replace(/[,;.]+$/, '');
      if (item) out.push(newBlock('ol', { html: mdInline(cap(item)) }));
    }
    return out;
  }
  // «…: a, b, c» — короткие пункты после двоеточия становятся списком
  const colon = t.match(/^(.{3,200}?):\s*(.+)$/s);
  if (colon) {
    const items = colon[2].split(/[,;](?![^(]*\))/).map((x) => x.trim().replace(/\.$/, '')).filter(Boolean);
    if (items.length >= 3 && items.every((x) => x.split(/\s+/).length <= 8)) {
      out.push(newBlock('p', { html: mdInline(cap(colon[1].trim()) + ':') }));
      const todo = /(?:нужно|надо|сделать|задач|купить|успеть|не забыть)/i.test(colon[1]);
      for (const x of items) out.push(newBlock(todo ? 'todo' : 'ul', { html: mdInline(cap(x)) }));
      return out;
    }
  }
  // одно перечисление без вступления — тоже список: «a; b; c» (точка с запятой — явные пункты)
  // или «море, горы, палатка» (не меньше трёх коротких частей, без точек между фразами)
  const parts = (sep) => t.split(sep).map((x) => x.trim().replace(/\.$/, '')).filter(Boolean);
  const semi = parts(/;(?![^(]*\))/), comma = parts(/,(?![^(]*\))/);
  const list = semi.length >= 2 && semi.every((x) => x.split(/\s+/).length <= 12) ? semi
    : comma.length >= 3 && !/[.!?…]\s/.test(t) && comma.every((x) => x.split(/\s+/).length <= 3) ? comma : null;
  if (list) return list.map((x) => newBlock('ul', { html: mdInline(cap(x)) }));
  return paragraphs(t);
}

function paragraphs(t) {
  const sentences = t.match(/[^.!?…]+(?:[.!?…]+|$)/g) || [t];
  const out = [];
  for (let i = 0; i < sentences.length; i += 3) {
    const p = sentences.slice(i, i + 3).join(' ').replace(/\s+/g, ' ').trim();
    if (p) out.push(newBlock('p', { html: mdInline(cap(p)) }));
  }
  return out;
}

/** Блоки по описаниям из команды (intents.js). */
export function blocksFromSpecs(specs) {
  const out = [];
  for (const s of specs || []) {
    switch (s.type) {
      case 'todo': case 'ul': case 'ol': {
        const items = s.items && s.items.length ? s.items : [''];
        for (const it of items) out.push(newBlock(s.type, { html: mdInline(it) }));
        break;
      }
      case 'table': {
        const width = Math.max(1, s.cols && s.cols.length ? s.cols.length : s.width || 3);
        const rows = Math.max(2, (s.rows || 3) + (s.cols && s.cols.length ? 1 : 0));
        if (s.cols && s.cols.length) {
          const data = [s.cols, ...Array.from({ length: rows - 1 }, () => Array(width).fill(''))];
          out.push(tableBlock(data));
        } else out.push(newBlock('table', newTable(rows, width)));
        break;
      }
      case 'chart': {
        const c = sampleChart();
        c.title = s.title || '';
        if (s.period === 'days') { c.labels = DAYS.slice(0, 5); c.series[0].values = [8, 12, 7, 14, 10]; }
        else { c.labels = MONTHS.slice(0, 5); }
        c.series[0].name = s.title ? s.title.replace(/^График\s+/i, '') : 'Ряд 1';
        out.push(newBlock('chart', { chart: c }));
        break;
      }
      case 'quote': out.push(newBlock('quote', { html: '' })); break;
      case 'code': out.push(newBlock('code', { html: '' })); break;
      case 'callout': out.push(newBlock('callout', { html: '' })); break;
      case 'divider': out.push(newBlock('divider')); break;
      case 'text': out.push(...blocksFromDictation(s.text)); break;
      default:
    }
  }
  return out;
}

/** Страница по команде «создай заметку…». → { title, blocks } */
export function noteFromCommand(cmd) {
  const blocks = blocksFromSpecs(cmd.specs);
  // заголовок раздела перед списком задач — как в обычной заметке
  const firstList = blocks.findIndex((b) => b.type === 'todo');
  if (firstList === 0 && cmd.specs.some((s) => s.type === 'todo')) blocks.unshift(newBlock('h2', { html: 'Задачи' }));
  if (!blocks.length) blocks.push(newBlock('p'));
  if (blocks[blocks.length - 1].type !== 'p') blocks.push(newBlock('p'));
  return { title: cmd.title || '', blocks };
}

// ───────── вложения ─────────
/** Текст документа → блоки: пустые строки разделяют абзацы, короткие строки без точки — подзаголовки. */
function docBlocks(text, limit = 60000) {
  let t = String(text || '').replace(/\r\n?/g, '\n').trim();
  let cut = false;
  if (t.length > limit) { t = t.slice(0, limit); cut = true; }
  const out = [];
  const paras = t.split(/\n{2,}/);
  for (const p of paras) {
    const lines = p.split('\n').map((x) => x.trim()).filter(Boolean);
    if (!lines.length) continue;
    if (lines.length === 1 && lines[0].length <= 80 && !/[.!?:;,]$/.test(lines[0]) && lines[0].split(/\s+/).length <= 10 && paras.length > 2) {
      out.push(newBlock('h3', { html: textToHtml(lines[0]) }));
      continue;
    }
    const item = (l) => l.match(/^([-–•*]|\d{1,3}[.)])\s+(.+)/);
    lines.forEach((l, i) => {
      const m = item(l);
      if (m) { out.push(newBlock(/\d/.test(m[1]) ? 'ol' : 'ul', { html: textToHtml(m[2]) })); return; }
      // короткая строка без точки прямо перед списком — его заголовок («Задачи», «Итоги:»)
      const next = lines[i + 1];
      if (next && item(next) && l.length <= 60 && !/[.!?;,]$/.test(l)) { out.push(newBlock('h3', { html: textToHtml(l.replace(/:$/, '')) })); return; }
      out.push(newBlock('p', { html: textToHtml(l) }));
    });
    if (out.length > 1500) { cut = true; break; }
  }
  return { blocks: out, cut };
}

const stemName = (name) => String(name || '').replace(/\.[^.]{1,8}$/, '');

/**
 * Заметка из прикреплённых файлов. Фото — картинками, документы — их текстом.
 * → Promise<{ title, blocks, sources, text }> (text — извлечённое содержимое, для модели).
 */
export async function noteFromFiles(files, store) {
  const blocks = [];
  const sources = [];
  const texts = [];
  const images = files.filter((f) => imageExt(f));
  const docs = files.filter((f) => !imageExt(f));
  let title = '';
  for (const f of docs) {
    const ext = extOf(f.name), cat = categoryOf(f.name);
    const url = URL.createObjectURL(f);
    let b;
    try {
      b = await analyze({ name: f.name, size: f.size, ext, cat, url, read: (o, l) => f.slice(o, o + l).arrayBuffer() });
    } finally {
      URL.revokeObjectURL(url);
    }
    sources.push(f.name);
    // у единственного документа заголовок не нужен — его имя станет названием заметки
    if (docs.length > 1) blocks.push(newBlock('h2', { html: textToHtml(stemName(f.name)) }));
    const lead = `${typeLabel(f.name)} «${f.name}»${b.lead ? ` — ${b.lead.replace(/\.$/, '')}` : ''}.`;
    blocks.push(newBlock('callout', { html: textToHtml(lead) }));
    if (!title) title = (b.outline && b.outline.title === 'Заголовки' && b.outline.items && b.outline.items[0]) || stemName(f.name);
    if (b.text && b.text.trim()) {
      texts.push(b.text);
      if (cat === 'code' || /^(js|ts|py|json|css|html?|xml|sql|sh|ps1|rs|go|java|cs|cpp|c|h)$/i.test(ext)) {
        blocks.push(newBlock('code', { html: codeHtml(b.text.slice(0, 40000)), lang: ext }));
      } else {
        const d = docBlocks(b.text);
        blocks.push(...d.blocks);
        if (d.cut) blocks.push(newBlock('callout', { html: textToHtml('Документ длинный — в заметку вошло его начало.') }));
      }
    } else if (b.points && b.points.length) {
      for (const p of b.points) blocks.push(newBlock('ul', { html: textToHtml(p) }));
    } else if (b.warn) {
      blocks.push(newBlock('p', { html: textToHtml(b.warn) }));
    }
  }
  if (images.length) {
    if (docs.length) blocks.push(newBlock('h2', { html: images.length > 1 ? 'Фото' : 'Фото' }));
    for (const f of images) {
      try {
        const media = await store.putMedia(f);
        blocks.push(newBlock('image', { media, name: f.name || 'Фото', caption: textToHtml(stemName(f.name)) }));
        sources.push(f.name);
      } catch (e) {
        blocks.push(newBlock('p', { html: textToHtml(`Не удалось добавить «${f.name}»: ${(e && e.message) || e}`) }));
      }
    }
    if (!title) {
      const d = new Date();
      title = images.length === 1 ? cap(stemName(images[0].name)) || 'Фото' : `Фото от ${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}`;
      if (/^(img|dsc|photo|image|screenshot|снимок|изображение)[\s_-]*\d/i.test(title)) title = `Фото от ${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}`;
    }
  }
  blocks.push(newBlock('p'));
  return { title: String(title).slice(0, 100), blocks, sources, text: texts.join('\n\n') };
}

/** Короткая сводка для уведомления: что получилось. */
export function describeBlocks(blocks) {
  const n = { todo: 0, ul: 0, ol: 0, table: 0, chart: 0, image: 0, p: 0 };
  for (const b of blocks) if (b.type in n && (b.type !== 'p' || blockText(b).trim())) n[b.type]++;
  const parts = [];
  if (n.todo) parts.push(`задач: ${n.todo}`);
  if (n.ul + n.ol) parts.push(`пунктов списка: ${n.ul + n.ol}`);
  if (n.table) parts.push(n.table === 1 ? 'таблица' : `таблиц: ${n.table}`);
  if (n.chart) parts.push(n.chart === 1 ? 'график' : `графиков: ${n.chart}`);
  if (n.image) parts.push(n.image === 1 ? 'фото' : `фото: ${n.image}`);
  if (n.p) parts.push(`абзацев: ${n.p}`);
  return parts.join(', ');
}
