/* OmniArchive · Заметки — обращения к локальной модели.
 *
 * Названия заметок, пояснение выделенного фрагмента, значение термина, страница новой заметки
 * (написать по просьбе или только оформить продиктованное — без добавлений от себя) и доработка
 * готовой заметки («сделай подробнее», «сократи», «исправь …»). Работает, когда модель может
 * отвечать (ctx.ai.ready); иначе методы возвращают null, и раздел обходится правилами (intents.js).
 * Страница и доработка приходят по частям (onPreview — текст виден по ходу); названия заметок —
 * фоновые запросы (уступают запросам пользователя).
 */
import { blockText, newBlock, tableBlock, mdInline, textToBlocks, toMarkdown, TYPES } from './model.js';
import { codeHtml } from './sanitize.js';

const SYSTEM = 'Ты встроенный помощник приложения заметок OmniArchive. Пиши по-русски, коротко и по делу, без вступлений и без Markdown, если не просят.';
// страница заметки: модель отвечает Markdown — длинный текст в нём надёжнее, чем в JSON; начало этих
// запросов движок читает заранее (index.js — ctx.models.registerPrefix)
export const NOTE_SYSTEM = 'Ты ведёшь заметки пользователя в приложении OmniArchive. Пиши по-русски, ясно и аккуратно. ' +
  'Оформление — Markdown: «## » — подзаголовки, «- » — списки, «1. » — шаги, «- [ ] » — задачи, «> » — цитаты, таблицы — через «|». ' +
  'Формулы пиши обычным текстом (например: f\'(x) = 2x), без LaTeX. Отвечай только текстом заметки — без пояснений до и после.';
// «подробно», «полностью», «всё о …» — пишем развёрнуто; иначе коротко
const DETAILED = /подробн|детальн|развернут|развёрнут|полност|полн(?:ое|ую|ый)|побольше|больше\s+(?:информац|подробност|детал|текст|пример|сведени|материал)|вс[её]\s+(?:о|об|про)(?![\p{L}])|расширь|углуби/iu;
const MARK = /^\[\[\s*объект\s+(\d+)\s*\]\]$/iu;

/** Заметка в Markdown для модели. Картинки и графики — строками-метками «[[объект N]]»
 *  (keep: N → исходный блок): модель их переносит, а мы ставим на место настоящие блоки. */
export function noteForModel(note) {
  const keep = new Map();
  let k = 0;
  const blocks = note.blocks.map((b) => {
    if (b.type !== 'image' && b.type !== 'chart') return b;
    keep.set(++k, b);
    return { id: b.id, type: 'p', html: `[[объект ${k}]]` };
  });
  return { text: toMarkdown({ ...note, blocks }).trim(), keep };
}

/** Ответ модели в Markdown → { title, blocks } или null. Метки «[[объект N]]» — исходные блоки
 *  из keep (те, что модель потеряла, — в конец: картинки и графики не пропадают). partial — ответ
 *  ещё пишется: потерянные пока не добавлять (модель до них, может быть, ещё не дошла). */
export function parseNoteMarkdown(text, keep = new Map(), { partial = false } = {}) {
  let s = String(text || '').replace(/\r\n?/g, '\n').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  // ответ целиком в ```markdown … ``` — снимаем обёртку
  const fence = s.match(/^```(?:markdown|md)?[ \t]*\n([\s\S]*?)\n```\s*$/i);
  if (fence) s = fence[1].trim();
  let title = '';
  const head = s.match(/^#[ \t]+(.+)(?:\n|$)/);
  if (head) { title = head[1].replace(/[*_`#]+/g, '').trim().slice(0, 120); s = s.slice(head[0].length).trim(); }
  const used = new Set();
  const blocks = [];
  for (const b of textToBlocks(s)) {
    const ref = b.type === 'p' && MARK.exec(blockText(b).trim());
    if (ref) {
      const n = Number(ref[1]);
      if (keep.has(n) && !used.has(n)) { blocks.push(keep.get(n)); used.add(n); }
      continue;
    }
    blocks.push(b.type === 'h1' ? { ...b, type: 'h2' } : b);
  }
  if (!partial) for (const [n, b] of keep) if (!used.has(n)) blocks.push(b);
  if (!blocks.some((b) => blockText(b).trim())) return null;
  return { title, blocks };
}

/** Показ по ходу записи: накопленный Markdown → onPreview({ title, blocks }) не чаще раза в 150 мс.
 *  → { push(text), stop() } — stop() после ответа: запоздалый показ не перекроет итог. */
export function notePreviewer(onPreview, keep = new Map(), { every = 150, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let last = -Infinity, timer = null, pending = '', stopped = false;
  const flush = () => {
    timer = null;
    if (stopped) return;
    last = now();
    const p = parseNoteMarkdown(pending, keep, { partial: true });
    if (p) onPreview(p);
  };
  return {
    push(text) {
      if (stopped || !onPreview) return;
      pending = String(text || '');
      if (timer != null) return;
      const wait = every - (now() - last);
      if (wait <= 0) flush(); else timer = setTimer(flush, wait);
    },
    stop() {
      stopped = true;
      if (timer != null) { clearTimer(timer); timer = null; }
    },
  };
}

export function createNotesAI(ctx) {
  const cache = new Map();
  const ready = () => !!(ctx.ai && ctx.ai.ready);

  async function gen(prompt, { system = SYSTEM, maxTokens = 220, temperature = 0.3, key = '', priority = 'user', label = '' } = {}) {
    if (!ready()) return null;
    if (key && cache.has(key)) return cache.get(key);
    try {
      const out = String((await ctx.ai.generate({ prompt, system, maxTokens, temperature, priority, label })) || '').trim();
      if (key && out) { if (cache.size > 300) cache.clear(); cache.set(key, out); }
      return out || null;
    } catch (e) {
      console.warn('заметки: модель', e);
      return null;
    }
  }

  /** Страница от модели по частям: onPreview — текст по ходу (см. notePreviewer). → { text, stopped } или null. */
  async function write(prompt, { maxTokens, temperature, signal, onPreview, keep, label }) {
    if (!ready()) return null;
    const view = notePreviewer(onPreview, keep);
    try {
      const r = await ctx.ai.chat({
        messages: [{ role: 'system', content: NOTE_SYSTEM }, { role: 'user', content: prompt }],
        maxTokens, temperature, think: false, signal, label,
        onDelta: onPreview ? ({ text }) => view.push(text) : undefined,
      });
      return { text: String(r.text || '').trim(), stopped: !!r.stopped };
    } catch (e) {
      console.warn('заметки: модель', e);
      return null;
    } finally {
      view.stop();
    }
  }

  const oneLine = (s) => String(s || '').replace(/^["«“'\s]+|["»”'\s.]+$/g, '').replace(/^(название|заголовок)\s*:\s*/i, '').split('\n')[0].trim();

  return {
    get ready() { return ready(); },
    onChange: (fn) => (ctx.ai && ctx.ai.onChange ? ctx.ai.onChange(fn) : () => {}),

    /** Короткое название заметки по содержимому (2–6 слов). В фоне: уступает запросам пользователя;
     *  хватает начала заметки — короткий запрос читается быстро и быстро уступает. */
    async title(text) {
      const body = String(text || '').trim().slice(0, 1200);
      if (body.length < 24) return null;
      const r = await gen(`Придумай короткое название (2–6 слов) для заметки. Ответь только названием, без кавычек и точки.\n\nЗаметка:\n${body}`,
        { maxTokens: 24, key: 't:' + body.slice(0, 600), priority: 'background', label: 'название заметки' });
      const t = oneLine(r);
      return t && t.length <= 90 ? t : null;
    },

    /** Описание заметки в одно предложение (для карточки) — в фоне. */
    async summary(text) {
      const body = String(text || '').trim().slice(0, 2000);
      if (body.length < 120) return null;
      const r = await gen(`Опиши содержание заметки одним предложением до 20 слов.\n\nЗаметка:\n${body}`,
        { maxTokens: 60, key: 's:' + body.slice(0, 600), priority: 'background', label: 'описание заметки' });
      return r ? r.split('\n')[0].trim() : null;
    },

    /** Краткое пояснение выделенного фрагмента в контексте абзаца. */
    async explain(fragment, context = '') {
      const f = String(fragment || '').trim().slice(0, 400);
      if (!f) return null;
      const c = String(context || '').trim().slice(0, 1200);
      return gen(`Кратко (1–3 предложения) поясни, что означает фрагмент «${f}»${c && c !== f ? ` в этом контексте:\n${c}` : '.'}`, { maxTokens: 160, key: `e:${f}|${c.slice(0, 200)}` });
    },

    /** Значение термина для словаря (1–2 предложения). */
    async meaning(term, context = '') {
      const t = String(term || '').trim().slice(0, 120);
      if (!t) return null;
      const c = String(context || '').trim().slice(0, 800);
      return gen(`Дай определение термина «${t}» для личного словаря — 1–2 предложения, без повтора термина в начале.${c ? `\nКонтекст, где он встретился:\n${c}` : ''}`, { maxTokens: 140, key: `m:${t}|${c.slice(0, 200)}` });
    },

    /** Термины словаря, связанные с темой (по смыслу). → id или null. */
    async relatedTerms(topic, terms) {
      if (!terms.length) return [];
      const list = terms.slice(0, 200).map((t, i) => `${i + 1}. ${t.term} — ${String(t.meaning || '').slice(0, 120)}`).join('\n');
      const r = await gen(`Тема: «${topic}». Ниже словарь. Перечисли через запятую только номера терминов, которые связаны с темой. Если таких нет — ответь «нет».\n\n${list}`, { maxTokens: 80, temperature: 0 });
      if (!r) return null;
      const nums = [...r.matchAll(/\d+/g)].map((m) => Number(m[0]) - 1).filter((i) => i >= 0 && i < terms.length);
      return [...new Set(nums)].map((i) => terms[i].id);
    },

    /**
     * Страница новой заметки. mode: 'write' — пользователь просит написать содержание («опиши»,
     * «что такое …», «подробно»): модель пишет сама, коротко или подробно — как просят;
     * 'format' — только разложить продиктованное и материалы вложений: ничего не добавлять от себя.
     * title — название, которое назвал пользователь; onPreview({ title, blocks }) — текст по ходу
     * записи, signal — остановить. → { title, blocks, stopped } (остановленная — с тем, что успела)
     * или null.
     */
    async compose(request, material = '', { mode = 'format', title = '', onPreview, signal } = {}) {
      const ask = String(request || '').slice(0, 2000);
      let prompt, maxTokens, temperature;
      if (mode === 'write') {
        const detailed = DETAILED.test(ask);
        prompt = `Пользователь попросил: «${ask}».\nНапиши эту заметку${title ? `, её название — «${title}»` : ''}. ` +
          (detailed
            ? 'Пиши подробно и полно: подзаголовки, объяснения, примеры, где уместно — списки и таблицы.'
            : 'Пиши кратко и по сути: 2–4 предложения или короткий список, без лишних разделов.') +
          (material ? `\n\nМатериалы:\n${String(material).slice(0, 7000)}` : '') +
          `\nПервая строка ответа — «# » и ${title ? 'это название' : 'короткое название заметки'}.`;
        maxTokens = detailed ? 2400 : 700;
        temperature = 0.4;
      } else {
        prompt = `Пользователь надиктовал заметку: «${ask}».` + (material ? `\n\nМатериалы из вложений:\n${String(material).slice(0, 7000)}` : '') +
          '\n\nОформи это аккуратной заметкой: разложи по абзацам, спискам, задачам и подзаголовкам. Ничего не добавляй от себя — ' +
          'ни фактов, ни описаний, ни вступлений и выводов: только то, что сказал пользователь и что есть в материалах. ' +
          (title ? `Первая строка ответа — «# ${title}».` : 'Первая строка ответа — «# » и короткое название заметки.');
        maxTokens = 1600;
        temperature = 0.2;
      }
      const r = await write(prompt, { maxTokens, temperature, signal, onPreview, label: mode === 'write' ? 'заметка' : 'оформление заметки' });
      if (!r || !r.text) return null;
      const out = readAnswer(r.text);
      return out ? { ...out, stopped: r.stopped } : null;
    },

    /**
     * Доработать готовую заметку по просьбе («сделай подробнее», «добавь примеры», «сократи»,
     * «исправь определение: …»): модель возвращает заметку целиком. Картинки и графики остаются.
     * onPreview, signal — как у compose. → { title, blocks } или null (не ответила или остановили).
     */
    async refine(note, request, { onPreview, signal } = {}) {
      const ask = String(request || '').slice(0, 2000);
      const { text, keep } = noteForModel(note);
      const detailed = DETAILED.test(ask);
      const prompt = `Вот заметка пользователя в Markdown:\n\n${text.slice(0, 7000)}\n\nПросьба пользователя: «${ask}».\n` +
        'Перепиши заметку целиком с учётом просьбы. Сохрани название и всё, что в ней уже есть, если просьба не требует это изменить или убрать. ' +
        (detailed ? 'Дополни подробно и по делу: объяснения, примеры, где уместно — подзаголовки, списки и таблицы. ' : '') +
        (keep.size ? 'Строки вида [[объект N]] — картинки и графики: оставь каждую отдельной строкой на подходящем месте. ' : '') +
        'Первая строка ответа — «# » и название заметки.';
      const r = await write(prompt, { maxTokens: detailed ? 2600 : 1600, temperature: 0.3, signal, onPreview, keep, label: 'доработка заметки' });
      // остановленная доработка не применяется: половина переписанной заметки потеряла бы остальное
      if (!r || !r.text || r.stopped) return null;
      return readAnswer(r.text, keep);
    },
  };
}

/** Ответ модели о странице: Markdown (как просим) или JSON (старый формат). Шаблонное
 *  «Название» вместо названия не берём. → { title, blocks } или null. */
function readAnswer(text, keep = new Map()) {
  const r = /^\s*(?:```(?:json)?\s*)?\{[\s\S]*"blocks"\s*:/.test(text) ? parseComposed(text) : parseNoteMarkdown(text, keep);
  if (r && /^(?:короткое\s+)?название(?:\s+заметки)?$/iu.test(r.title)) r.title = '';
  return r;
}

/** Ответ модели (JSON, возможно в обрамлении текста) → { title, blocks } или null. */
export function parseComposed(text) {
  const s = String(text || '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let data;
  try { data = JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
  if (!data || !Array.isArray(data.blocks)) return null;
  const blocks = [];
  for (const x of data.blocks.slice(0, 200)) {
    if (!x || typeof x !== 'object') continue;
    const type = String(x.type || 'p');
    if (type === 'table' && Array.isArray(x.rows)) {
      const rows = x.rows.filter(Array.isArray).slice(0, 100).map((r) => r.slice(0, 12).map((c) => String(c == null ? '' : c)));
      if (rows.length) blocks.push(tableBlock(rows));
      continue;
    }
    const t = String(x.text == null ? '' : x.text).trim();
    if (!t) continue;
    if (type === 'code') { blocks.push(newBlock('code', { html: codeHtml(t) })); continue; }
    const kind = TYPES[type] && type !== 'image' && type !== 'chart' && type !== 'divider' && type !== 'table' ? type : 'p';
    blocks.push(newBlock(kind === 'h1' ? 'h2' : kind, { html: mdInline(t) }));
  }
  if (!blocks.length) return null;
  const title = String(data.title || '').trim().slice(0, 90) || blockText(blocks[0]).slice(0, 60);
  return { title, blocks };
}
