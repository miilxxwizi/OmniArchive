/* OmniArchive · Чаты с ИИ — диалоги и сообщения: создание, названия, группы списка,
 * вложения и сборка запроса к модели с учётом размера её контекста.
 *
 * Диалог: { id, title, titleAuto, created, updated, pinned, temp, mode, think, messages }.
 * Сообщение: { id, role: 'user' | 'assistant', text, at, files?, reasoning?, model?,
 *              status?: 'streaming' | 'done' | 'stopped' | 'error', error?, stats? }.
 */
import { analyze } from '../explorer/brief.js';
import { extOf, categoryOf } from '../explorer/types.js';

export const uid = (prefix = 'c') => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

export function newChat({ temp = false, mode = null, think = false } = {}) {
  const now = Date.now();
  return { id: uid('c'), title: '', titleAuto: true, created: now, updated: now, pinned: false, temp, mode, think, messages: [] };
}

export function newMessage(role, extra = {}) {
  return { id: uid('m'), role, text: '', at: Date.now(), ...extra };
}

/** Для поиска: нижний регистр, ё → е. */
export const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');

/** Название по первому сообщению: первая фраза без Markdown, до ~50 знаков. */
export function titleFrom(text, max = 52) {
  // убираем только разметку: блоки кода, «#» и «>» в начале строк, **, __, ~~, `; «17 * 23» остаётся
  let t = String(text || '').replace(/```[\s\S]*?(```|$)/g, ' ').replace(/^[ \t]*[#>]+[ \t]*/gm, '')
    .replace(/\*\*|__|~~|`/g, '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  t = t[0].toUpperCase() + t.slice(1);
  if (t.length <= max) return t.replace(/[.,;:!?\s]+$/, '');
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.5 ? cut.slice(0, sp) : cut).replace(/[.,;:!?\s]+$/, '') + '…';
}

/** Название от модели → без кавычек, точки и служебных слов. */
export function cleanTitle(s) {
  // «Название: «Рецепт борща».» — сначала служебное слово, затем кавычки
  const t = String(s || '').split('\n')[0].trim().replace(/^(?:название|заголовок)\s*:\s*/i, '').replace(/^["«“'\s]+|["»”'\s.]+$/g, '').trim();
  return t && t.length <= 80 ? t : '';
}

export const chatTitle = (c) => (c && c.title) || (c && c.temp ? 'Временный чат' : 'Новый чат');

const DAY = 864e5;
/** Группы списка чатов: закреплённые, сегодня, вчера, 7 дней, 30 дней, раньше — по последней правке. */
export function groupChats(list, now = Date.now()) {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const t0 = start.getTime();
  const groups = [
    { id: 'pinned', title: 'Закреплённые', items: [] },
    { id: 'today', title: 'Сегодня', items: [] },
    { id: 'yesterday', title: 'Вчера', items: [] },
    { id: 'week', title: 'Последние 7 дней', items: [] },
    { id: 'month', title: 'Последние 30 дней', items: [] },
    { id: 'older', title: 'Раньше', items: [] },
  ];
  const by = Object.fromEntries(groups.map((g) => [g.id, g]));
  for (const c of [...list].sort((a, b) => b.updated - a.updated)) {
    const u = c.updated || c.created || 0;
    const g = c.pinned ? 'pinned' : u >= t0 ? 'today' : u >= t0 - DAY ? 'yesterday' : u >= t0 - 6 * DAY ? 'week' : u >= t0 - 29 * DAY ? 'month' : 'older';
    by[g].items.push(c);
  }
  return groups.filter((g) => g.items.length);
}

/** Рассуждения в тегах <think>…</think>, если движок их не отделил сам. */
export function splitThink(text) {
  const s = String(text || '');
  const a = s.indexOf('<think>');
  if (a < 0) return { answer: s, reasoning: '' };
  const b = s.indexOf('</think>', a);
  if (b < 0) return { answer: s.slice(0, a), reasoning: s.slice(a + 7), open: true };
  return { answer: (s.slice(0, a) + s.slice(b + 8)).replace(/^\s+/, ''), reasoning: s.slice(a + 7, b).trim() };
}

/** Ответ без рассуждений — для копирования, заметок и контекста. */
export const answerOf = (m) => splitThink(m && m.text).answer.trim();

// ───────── вложения ─────────
const TEXT_LIMIT = 40000;          // столько знаков одного файла уходит модели

/** Файл из ИИ-панели → { name, size, type, kind, text?, cut?, note? }. Текст достаёт «Кратко о файле»
 *  Проводника: документы Office, PDF, RTF, код и простой текст — прямо на этом компьютере. */
export async function readAttachment(file) {
  const meta = { name: file.name, size: file.size, type: file.type || '' };
  const cat = categoryOf(file.name);
  if (cat === 'image' || /^image\//.test(meta.type)) return { ...meta, kind: 'image' };
  if (cat === 'audio' || cat === 'video') return { ...meta, kind: cat, note: 'звук и видео модель не разбирает' };
  if (file.size > 64 << 20) return { ...meta, kind: cat, note: 'файл больше 64 МБ' };
  const url = URL.createObjectURL(file);
  try {
    const b = await analyze({ name: file.name, size: file.size, ext: extOf(file.name), cat, url, read: (o, l) => file.slice(o, o + l).arrayBuffer() });
    const text = String(b.text || '').trim();
    if (!text) return { ...meta, kind: cat, note: b.warn || b.lead || 'текста в файле не нашлось' };
    return { ...meta, kind: cat, text: text.slice(0, TEXT_LIMIT), cut: text.length > TEXT_LIMIT };
  } catch (e) {
    return { ...meta, kind: cat, note: 'файл не удалось прочитать' };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Текст сообщения пользователя вместе с содержимым вложений. */
export function userContent(m) {
  const text = String(m.text || '').trim();
  const files = m.files || [];
  if (!files.length) return text;
  const parts = files.map((f) => {
    if (f.text) return `--- Файл «${f.name}» ---\n${f.text}${f.cut ? '\n[…дальше файл обрезан…]' : ''}`;
    if (f.kind === 'image') return `[Картинка «${f.name}» — эта модель не видит изображения]`;
    return `[Файл «${f.name}»${f.note ? ` — ${f.note}` : ''}]`;
  });
  return `${text || 'Разбери прикреплённые файлы.'}\n\n${parts.join('\n\n')}`;
}

/**
 * Сообщения для модели: системная подсказка и столько последних реплик, сколько помещается в её
 * контекст (ctx токенов минус reserve на ответ; ~2,6 знака на токен с запасом для русского текста).
 * Подряд идущие реплики одной стороны склеиваются — некоторые шаблоны моделей требуют чередования.
 */
export function buildContext(messages, { system = '', ctx = 8192, reserve = 2048 } = {}) {
  const budget = Math.max(2400, (ctx - reserve) * 2.6);
  const out = [];
  let used = system.length;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    if (m.role === 'assistant' && (m.status === 'error' || m.status === 'streaming')) continue;
    let content = m.role === 'user' ? userContent(m) : answerOf(m);
    if (!content) continue;
    if (used + content.length > budget) {
      if (out.length) break;                                   // старое не помещается — отбрасываем
      content = content.slice(0, Math.max(800, budget - used)); // самое новое — обрезаем
    }
    used += content.length;
    out.unshift({ role: m.role, content });
  }
  const merged = [];
  for (const m of out) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) last.content += '\n\n' + m.content;
    else merged.push({ ...m });
  }
  while (merged.length && merged[0].role !== 'user') merged.shift();
  if (system) merged.unshift({ role: 'system', content: system });
  return merged;
}

/** Память быстрых ответов: окно растёт до MEMORY_PAIRS просьб, затем сразу укорачивается до
 *  MEMORY_KEEP последних; не старше MEMORY_AGE. */
export const MEMORY_PAIRS = 8;
export const MEMORY_KEEP = 4;
export const MEMORY_AGE = 3 * 3600e3;
const cut = (s, n) => { const t = String(s || '').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };

/**
 * Память разговора для модели: недавние записи «Истории» — просьбы из ИИ-панели во всех разделах
 * (команды, которые выполнили разделы, и ответы модели). Так «удали её», «перенеси это на завтра»
 * понятны и через несколько минут, и после закрытия карточки ответа.
 * Окно «липкое»: его начало сдвигается не с каждой просьбой, а сразу на несколько (до keep последних,
 * когда набралось max) — новые реплики только дописываются в конец, и начало промпта движок берёт
 * из кэша, а не читает заново.
 * items — записи «Истории» (свежие сверху) → [{ q, a, kind, by: [id раздела], at }], старые сначала.
 */
export function recentMemory(items, { now = Date.now(), maxAge = MEMORY_AGE, max = MEMORY_PAIRS, keep = MEMORY_KEEP, skip = null } = {}) {
  const all = [];
  for (const e of items || []) {
    if (all.length >= 64) break;
    if (!e || e.id === skip || e.pending || e.kind === 'error' || !e.q || !e.a) continue;
    if (now - (e.at || 0) > maxAge) break;              // дальше — только старее
    all.push({ q: cut(e.q, 300), a: cut(e.a, 400), kind: e.kind || 'ai', by: [].concat(e.by || []), at: e.at || 0 });
  }
  all.reverse();
  const n = all.length;
  if (n <= max) return all;
  const step = Math.max(1, max - Math.min(keep, max - 1));
  const len = max - step + 1 + ((n - max - 1) % step);   // keep+1 … max
  return all.slice(n - len);
}

/** Скорость ответа из сведений движка. */
export function statsOf(t) {
  if (!t) return null;
  const tps = Number(t.predicted_per_second);
  const n = Number(t.predicted_n);
  return Number.isFinite(tps) && tps > 0 ? { tps: Math.round(tps * 10) / 10, n: Number.isFinite(n) ? n : 0 } : null;
}

const pad = (n) => String(n).padStart(2, '0');
/** «14:32», «вчера, 14:32», «12 нояб., 14:32». */
export function timeLabel(at, now = Date.now()) {
  const d = new Date(at);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  if (at >= start.getTime()) return hm;
  if (at >= start.getTime() - DAY) return `вчера, ${hm}`;
  return `${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}, ${hm}`;
}

/** Имя файла из произвольного текста. */
export function fileName(base, ext) {
  const b = String(base || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '');
  return `${b || 'Ответ модели'}.${ext}`;
}

const EXT = {
  html: 'html', htm: 'html', xml: 'xml', svg: 'svg', css: 'css', scss: 'scss', js: 'js', javascript: 'js', jsx: 'jsx', mjs: 'js',
  ts: 'ts', typescript: 'ts', tsx: 'tsx', json: 'json', py: 'py', python: 'py', sh: 'sh', bash: 'sh', shell: 'sh', zsh: 'sh',
  ps1: 'ps1', powershell: 'ps1', bat: 'bat', cmd: 'bat', sql: 'sql', md: 'md', markdown: 'md', java: 'java', kotlin: 'kt', kt: 'kt',
  cs: 'cs', csharp: 'cs', 'c#': 'cs', cpp: 'cpp', 'c++': 'cpp', c: 'c', h: 'h', go: 'go', rust: 'rs', rs: 'rs', php: 'php', ruby: 'rb',
  rb: 'rb', swift: 'swift', yaml: 'yaml', yml: 'yaml', toml: 'toml', ini: 'ini', lua: 'lua', r: 'r', dart: 'dart', vue: 'vue', txt: 'txt',
};
/** Расширение файла для языка блока кода. */
export const extForLang = (lang) => EXT[String(lang || '').toLowerCase()] || 'txt';

/** Похоже ли на HTML-страницу (для «Запустить»). */
export const isHtmlCode = (lang, code) => /^(html|htm)$/i.test(lang || '') || /^\s*(<!doctype html|<html[\s>])/i.test(code || '');

/** <title> из HTML — имя файла для сохранения приложения. */
export function htmlTitle(code) {
  const m = /<title[^>]*>([^<]{1,80})<\/title>/i.exec(code || '');
  return m ? m[1].trim() : '';
}
