/* OmniArchive · Архив — запросы к локальной модели: выжимка, теги и название элемента, общая
 * выжимка группы (печатается по частям прямо в панели слева).
 *
 * Модели одновременно отвечает один запрос — запросы раздела идут очередью. Без модели
 * (ctx.ai.ready === false) раздел составляет описания правилами (model.js: autoSummary, autoTags,
 * autoOverview), а эти функции не вызываются.
 */
import { plural } from '../../core/util.js';
import { kindLabel, langName, materialText, displayTitle } from './model.js';

const SYSTEM = 'Ты помогаешь вести личный архив пользователя в приложении OmniArchive: ссылки, статьи, фрагменты кода, ' +
  'промпты для нейросетей, картинки-референсы и цитаты. Отвечай по-русски, кратко и точно, без вступлений и без Markdown.';

const ITEM_TEXT = 6000;       // столько знаков материала получает модель
const GROUP_BUDGET = 12000;   // и столько — список элементов группы (контекст модели — 8192 токена)

const clip = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : t;
};

/** Рассуждения в тегах <think>, если шаблон модели их не отключил. */
const stripThink = (s) => String(s || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();

/** Ответ на запрос описания → { title, summary, tags } (пусто — модель ответила не по форме). */
export function parseDescribe(out) {
  const res = { title: '', summary: '', tags: [] };
  let cur = null;
  for (const raw of stripThink(out).split('\n')) {
    const line = raw.replace(/^\s*[-*•]\s*/, '').replace(/\*\*/g, '').trim();
    if (!line) continue;
    const m = /^(название|заголовок|выжимка|кратко|описание|суть|теги|метки|ключевые слова|title|summary|tags)\s*[:：—-]\s*(.*)$/i.exec(line);
    if (m) {
      const key = m[1].toLowerCase();
      cur = /назв|загол|title/.test(key) ? 'title' : /тег|метк|ключ|tags/.test(key) ? 'tags' : 'summary';
      if (cur === 'tags') res.tags.push(...m[2].split(/[,;#]+/));
      else res[cur] = m[2].trim();
    } else if (cur === 'summary') {
      res.summary += (res.summary ? ' ' : '') + line;
    } else if (!cur && !res.summary) {
      res.summary = line;           // ответ без меток — считаем выжимкой
      cur = 'summary';
    }
  }
  res.title = res.title.replace(/^[«"“]+|[»"”.]+$/g, '').trim().slice(0, 90);
  res.summary = res.summary.replace(/^[«"“]+|[»"”]+$/g, '').trim().slice(0, 700);
  res.tags = res.tags.map((t) => t.trim().replace(/^[«"“]+|[»"”.]+$/g, '')).filter((t) => t && t.length <= 32 && t.split(/\s+/).length <= 3).slice(0, 8);
  return res;
}

/** Выжимка группы из ответа модели: без меток, кавычек и рассуждений. */
export function cleanSummary(s) {
  return stripThink(s).replace(/^\s*(выжимка|общая выжимка|сводка)[^:\n]{0,30}:\s*/i, '').replace(/\*\*/g, '').replace(/^[«"]|[»"]$/g, '').trim();
}

export function describePrompt(it, needTitle) {
  const head = [`Вид: ${kindLabel(it).toLowerCase()}`];
  if (it.title && !needTitle) head.push(`Название: ${it.title}`);
  if (it.url) head.push(`Адрес: ${it.url}`);
  if (it.kind === 'code' && it.lang) head.push(`Язык: ${langName(it.lang)}`);
  if (it.author) head.push(`Автор: ${it.author}`);
  if (it.model) head.push(`Для модели: ${it.model}`);
  const body = clip(materialText(it), ITEM_TEXT) || '(текста нет)';
  const want = [];
  if (needTitle) want.push('Название: короткое название материала, 2–6 слов');
  want.push('Выжимка: 1–3 предложения — о чём материал и чем он полезен');
  want.push('Теги: 3–6 коротких тегов через запятую, в нижнем регистре');
  return `Материал для архива.\n${head.join('\n')}\n\nСодержимое:\n"""\n${body}\n"""\n\n` +
    `Ответь строго ${want.length === 3 ? 'тремя строками' : 'двумя строками'}:\n${want.join('\n')}`;
}

export function groupPrompt(group, items) {
  const list = [...items].sort((a, b) => b.created - a.created);
  const lines = [];
  let used = 0, rest = 0;
  for (const it of list) {
    const about = clip(it.summary || it.description || materialText(it), 260);
    const line = `${lines.length + 1}. [${kindLabel(it).toLowerCase()}] «${clip(displayTitle(it), 90)}»${it.site ? ` (${it.site})` : ''}` +
      `${about ? ` — ${about}` : ''}${(it.tags || []).length ? ` Теги: ${it.tags.slice(0, 5).join(', ')}.` : ''}`;
    if (used + line.length > GROUP_BUDGET) { rest++; continue; }
    used += line.length;
    lines.push(line);
  }
  const n = items.length;
  const prev = group.summaryBy === 'user' && group.summary ? `\nПрежняя выжимка, которую написал пользователь (учти её смысл):\n${clip(group.summary, 1200)}\n` : '';
  return `Группа архива «${group.name}», в ней ${n} ${plural(n, 'элемент', 'элемента', 'элементов')}:\n${lines.join('\n')}` +
    `${rest ? `\n…и ещё ${rest} ${plural(rest, 'элемент', 'элемента', 'элементов')}.` : ''}\n${prev}\n` +
    'Напиши общую выжимку этой группы: о чём она, какие в ней главные темы и что в ней самое полезное. ' +
    '3–6 предложений связным текстом, без заголовка, без списка и без перечисления всех элементов подряд.';
}

export function createArchiveAI(ctx) {
  let queue = Promise.resolve();
  let waiting = 0;
  const run = (fn) => {
    waiting++;
    const p = queue.then(fn, fn).finally(() => { waiting--; });
    queue = p.catch(() => {});
    return p;
  };

  return {
    get ready() { return ctx.ai.ready; },
    /** Сколько запросов ждут или выполняются. */
    get busy() { return waiting; },

    /** Выжимка, теги и (если нужно) название элемента → { title, summary, tags }. priority:
     *  'background' — при сохранении (уступает запросам пользователя), 'user' — по его просьбе. */
    describe(it, { needTitle = false, priority = 'background' } = {}) {
      return run(async () => {
        const out = await ctx.ai.generate({ prompt: describePrompt(it, needTitle), system: SYSTEM, maxTokens: 360, temperature: 0.2, priority, label: 'выжимка элемента архива' });
        return parseDescribe(out);
      });
    },

    /** Общая выжимка группы, по частям: onDelta(текст) → { text, stopped }. priority — как у describe. */
    groupSummary(group, items, { onDelta = () => {}, onStart = () => {}, signal, priority = 'user' } = {}) {
      return run(async () => {
        if (signal && signal.aborted) return { text: '', stopped: true };
        onStart();
        const r = await ctx.ai.chat({
          messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: groupPrompt(group, items) }],
          maxTokens: 600, temperature: 0.3, think: false, signal, priority, label: 'выжимка группы архива',
          onDelta: ({ text }) => onDelta(cleanSummary(text)),
        });
        return { text: cleanSummary(r.text), stopped: !!r.stopped };
      });
    },
  };
}

