/* OmniArchive · Архив — группы и элементы: виды, создание, поиск по содержимому и тегам,
 * выжимки и теги без модели, язык кода, импорт архива старого формата (.omniarchive.json).
 *
 * Группа: { id, name, summary, summaryBy: '' | 'user' | 'ai', summaryAt, summarySig, created, updated }.
 * Элемент: { id, group, kind, title, titleBy, url, site, author, published, description, text, lang,
 *            model, origin, media, mime, cover, files, page, offline, tags, summary, summaryBy,
 *            source, created, updated }.
 *   kind: 'article' — статья с офлайн-копией, 'link' — закладка, 'code', 'prompt', 'quote',
 *         'note' — текст, 'image' — картинка/скриншот, 'file' — PDF, видео, звук.
 *   text — основной текст (для статьи — чистый текст копии: по нему поиск и выжимка);
 *   files — все файлы media элемента (картинки статьи, обложка) — по ним чистятся ненужные.
 */
import { plural } from '../../core/util.js';
import { keySentences, keywords } from '../explorer/brief.js';
import { stemWord } from '../explorer/intents.js';

export const uid = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
export const TEXT_LIMIT = 120000;        // столько знаков текста элемента хранится (поиск, выжимка)

/** Виды элементов: подпись, иконка и формы для счёта («7 статей»). */
export const KINDS = {
  article: { label: 'Статья', icon: 'doc', forms: ['статья', 'статьи', 'статей'] },
  link: { label: 'Ссылка', icon: 'link', forms: ['ссылка', 'ссылки', 'ссылок'] },
  code: { label: 'Код', icon: 'code', forms: ['сниппет', 'сниппета', 'сниппетов'] },
  prompt: { label: 'Промпт', icon: 'wand', forms: ['промпт', 'промпта', 'промптов'] },
  quote: { label: 'Цитата', icon: 'quote', forms: ['цитата', 'цитаты', 'цитат'] },
  note: { label: 'Текст', icon: 'text', forms: ['текст', 'текста', 'текстов'] },
  image: { label: 'Картинка', icon: 'image', forms: ['картинка', 'картинки', 'картинок'] },
  file: { label: 'Файл', icon: 'file', forms: ['файл', 'файла', 'файлов'] },
};
export const KIND_ORDER = ['article', 'link', 'code', 'prompt', 'quote', 'note', 'image', 'file'];
export const countOf = (n, kind) => `${n} ${plural(n, ...KINDS[kind].forms)}`;
export const itemsWord = (n) => `${n} ${plural(n, 'элемент', 'элемента', 'элементов')}`;

/** Иконка элемента (для файлов — по типу). */
export function kindIcon(it) {
  if (it.kind === 'file') {
    if (/pdf/.test(it.mime || '')) return 'pdf';
    if (/^video\//.test(it.mime || '')) return 'video';
    if (/^audio\//.test(it.mime || '')) return 'music';
  }
  return (KINDS[it.kind] || KINDS.note).icon;
}

export function kindLabel(it) {
  if (it.kind === 'file') {
    if (/pdf/.test(it.mime || '')) return 'PDF';
    if (/^video\//.test(it.mime || '')) return 'Видео';
    if (/^audio\//.test(it.mime || '')) return 'Звук';
  }
  if (it.kind === 'code' && it.lang && it.lang !== 'text') return langName(it.lang);
  return (KINDS[it.kind] || KINDS.note).label;
}

export function newGroup(name) {
  const now = Date.now();
  return { id: uid('g'), name: cleanName(name), summary: '', summaryBy: '', summaryAt: 0, summarySig: '', created: now, updated: now };
}

export function newItem(kind, fields = {}) {
  const now = Date.now();
  return {
    id: uid('i'), group: '', kind, title: '', titleBy: '', url: '', site: '', author: '', published: '', description: '',
    text: '', lang: '', model: '', origin: '', media: '', mime: '', cover: '', files: [], page: false, offline: null,
    tags: [], summary: '', summaryBy: '', source: 'manual', created: now, updated: now, ...fields,
  };
}

/** Название группы: без лишних пробелов и кавычек, с большой буквы, до 40 знаков. */
export function cleanName(s) {
  const t = String(s || '').replace(/[«»"“”„]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40).trim();
  return t ? t[0].toUpperCase() + t.slice(1) : '';
}

export const displayTitle = (it) => (it && it.title) || (it && it.site) || 'Без названия';

/** Для сравнения и поиска: нижний регистр, ё → е. */
export const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');

// ───────── теги ─────────
/** «#Машинное обучение» → «машинное-обучение» (буква «ё» сохраняется; сравнение — через norm). */
export function normTag(t) {
  return String(t || '').toLowerCase().replace(/^#+/, '').replace(/[«»"“”'`]/g, '').trim().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}+#._-]/gu, '').slice(0, 32);
}

/** Теги из строки ввода: через запятую, «#» или пробелы. */
export function parseTags(s) {
  const t = String(s || '').trim();
  if (!t) return [];
  const parts = /[,;#\n]/.test(t) ? t.split(/[,;#\n]+/) : t.split(/\s+/);
  return mergeTags([], parts);
}

export function mergeTags(a, b, max = 10) {
  const out = [];
  for (const x of [...(a || []), ...(b || [])]) {
    const t = normTag(x);
    if (t && t.length >= 2 && !out.some((o) => norm(o) === norm(t))) out.push(t);
  }
  return out.slice(0, max);
}

// ───────── поиск ─────────
/** Запрос поиска: слова и #теги. → { words, tags, empty } */
export function parseQuery(q) {
  const tags = [], words = [];
  for (const m of String(q || '').matchAll(/#([^\s#,]+)|[^\s#,]+/g)) {
    if (m[1]) { const t = norm(normTag(m[1])); if (t) tags.push(t); continue; }
    const w = norm(m[0]).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}+#]+$/gu, '');
    if (w) words.push({ w, stem: /[а-я]/.test(w) && w.length >= 5 ? stemWord(w) : w });
  }
  return { words, tags, empty: !words.length && !tags.length };
}

function hay(it) {
  if (it._hay && it._hayAt === it.updated) return it._hay;
  it._hay = norm([it.title, it.summary, it.description, it.site, it.url, it.author, it.origin, it.model, it.lang && langName(it.lang),
    (it.tags || []).join(' '), kindLabel(it), it.text].filter(Boolean).join('\n'));
  it._hayAt = it.updated;
  return it._hay;
}

/** Подходит ли элемент под запрос: все #теги и все слова (с русскими окончаниями). */
export function matchItem(it, q) {
  if (!q || q.empty) return true;
  for (const t of q.tags) if (!(it.tags || []).some((x) => norm(x).startsWith(t))) return false;
  if (!q.words.length) return true;
  const h = hay(it);
  return q.words.every(({ w, stem }) => h.includes(stem) || h.includes(w));
}

/** Подпись группы для выжимки: состав (номера и названия). Правка текста выжимку не устаревает. */
export function groupSig(items) {
  const s = items.map((i) => `${i.id}:${i.title}`).sort().join('|');
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return `${items.length}:${(h >>> 0).toString(36)}`;
}

// ───────── выжимки и теги без модели ─────────
const clip = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : t;
};
const joinRu = (list) => (list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')} и ${list[list.length - 1]}`);

/** Популярные теги элементов: [[тег, сколько]]. */
export function topTags(items, n = 8) {
  const freq = new Map();
  for (const it of items) for (const t of it.tags || []) freq.set(t, (freq.get(t) || 0) + 1);
  return [...freq].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n);
}

/** Состав по видам: [[вид, сколько]] в постоянном порядке. */
export function kindCounts(items) {
  const m = new Map();
  for (const it of items) m.set(it.kind, (m.get(it.kind) || 0) + 1);
  return KIND_ORDER.filter((k) => m.has(k)).map((k) => [k, m.get(k)]);
}

/** Сводка группы по составу, темам и последнему добавленному — когда модели нет. */
export function autoOverview(items) {
  if (!items.length) return '';
  const kinds = kindCounts(items).map(([k, n]) => countOf(n, k));
  const tags = topTags(items, 5).filter(([, n]) => n >= 1).map(([t]) => t);
  const last = [...items].sort((a, b) => b.created - a.created)[0];
  let s = `В группе ${itemsWord(items.length)}: ${joinRu(kinds)}.`;
  if (tags.length) s += ` Чаще всего встречаются темы: ${tags.join(', ')}.`;
  if (last) s += ` Последнее добавлено: «${clip(displayTitle(last), 70)}».`;
  return s;
}

/** Первая строка комментария в начале кода. */
function codeComment(code) {
  const m = /^\s*(?:\/\/+|#+(?!!)|--|;+|\/\*+|<!--|""")\s*(.+?)\s*(?:\*\/|-->|""")?\s*$/m.exec(String(code || '').split('\n').slice(0, 6).join('\n'));
  const t = m ? m[1].replace(/^\*+\s*/, '').trim() : '';
  return t.length >= 6 && !/^(eslint|@ts-|prettier|use strict|coding[:=]|!\/)/i.test(t) ? t : '';
}

/** Имена функций и классов из кода. */
function codeNames(code) {
  const out = [];
  for (const m of String(code || '').matchAll(/(?:function\s+|def\s+|fn\s+|func\s+|class\s+|const\s+(?=\w+\s*=\s*(?:async\s*)?\(|\w+\s*=\s*(?:async\s+)?function))([A-Za-z_$][\w$]*)/g)) {
    if (!out.includes(m[1])) out.push(m[1]);
    if (out.length >= 4) break;
  }
  return out;
}

/** Краткое описание элемента правилами (без модели). */
export function autoSummary(it) {
  const text = String(it.text || '');
  switch (it.kind) {
    case 'article': {
      if (it.description && it.description.length >= 40) return clip(it.description, 320);
      const s = keySentences(text, 2).join(' ');
      return s ? clip(s, 360) : clip(it.description, 320);
    }
    case 'link': return clip(it.description || keySentences(text, 2).join(' '), 320);
    case 'code': {
      const lines = text.split('\n').filter((l) => l.trim()).length;
      const names = codeNames(text);
      const head = codeComment(text);
      let s = `${langName(it.lang || 'text') === 'Текст' ? 'Код' : `Код на ${langName(it.lang)}`}, ${lines} ${plural(lines, 'строка', 'строки', 'строк')}`;
      if (names.length) s += `: ${names.join(', ')}`;
      return head ? `${clip(head, 200)}. ${s}.` : `${s}.`;
    }
    case 'note': case 'file': case 'image': {
      if (text.length < 160) return '';
      const s = keySentences(text, 2).join(' ');
      return clip(s || text, 320);
    }
    default: return '';
  }
}

/** Теги правилами: язык кода и самые частые слова длинного текста. */
export function autoTags(it) {
  const out = [];
  if (it.kind === 'code' && it.lang && it.lang !== 'text') out.push(it.lang);
  if (it.kind === 'prompt' && it.model) out.push(it.model);
  const text = `${it.title || ''}\n${it.text || ''}`;
  if (text.length >= 400 && it.kind !== 'code') out.push(...keywords(text, 3).filter((w) => w.length <= 24));
  return mergeTags([], out, 4);
}

/** Текст элемента для модели и поиска: описание, содержимое, подпись. */
export function materialText(it) {
  const parts = [];
  if (it.kind === 'quote') parts.push(`«${it.text}»${it.author ? ` — ${it.author}` : ''}${it.origin ? `, ${it.origin}` : ''}`);
  else if (it.text) parts.push(it.text);
  if (!it.text && it.description) parts.push(it.description);
  return parts.join('\n\n');
}

// ───────── код ─────────
export const LANGS = [
  ['javascript', 'JavaScript'], ['typescript', 'TypeScript'], ['python', 'Python'], ['rust', 'Rust'], ['html', 'HTML'],
  ['css', 'CSS'], ['sql', 'SQL'], ['bash', 'Bash'], ['powershell', 'PowerShell'], ['json', 'JSON'], ['csharp', 'C#'],
  ['cpp', 'C++'], ['c', 'C'], ['go', 'Go'], ['java', 'Java'], ['kotlin', 'Kotlin'], ['php', 'PHP'], ['ruby', 'Ruby'],
  ['swift', 'Swift'], ['yaml', 'YAML'], ['xml', 'XML'], ['markdown', 'Markdown'], ['text', 'Текст'],
];
const LANG_NAME = Object.fromEntries(LANGS);
export const langName = (id) => LANG_NAME[id] || (id ? String(id) : 'Текст');

const EXT_LANG = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', mts: 'typescript',
  py: 'python', pyw: 'python', rs: 'rust', html: 'html', htm: 'html', vue: 'html', svelte: 'html', css: 'css', scss: 'css', less: 'css',
  sql: 'sql', sh: 'bash', bash: 'bash', zsh: 'bash', ps1: 'powershell', psm1: 'powershell', json: 'json', jsonc: 'json',
  cs: 'csharp', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', h: 'c', c: 'c', go: 'go', java: 'java', kt: 'kotlin', kts: 'kotlin',
  php: 'php', rb: 'ruby', swift: 'swift', yml: 'yaml', yaml: 'yaml', xml: 'xml', svg: 'xml', md: 'markdown', markdown: 'markdown',
};
export const langFromExt = (ext) => EXT_LANG[String(ext || '').toLowerCase()] || '';

/** Язык фрагмента кода по признакам в тексте. */
export function detectLang(code) {
  const s = String(code || '').slice(0, 8000);
  const t = s.trim();
  if (!t) return 'text';
  if (/^[{[]/.test(t) && /[}\]]$/.test(t)) { try { JSON.parse(t); return 'json'; } catch (e) { /* не JSON */ } }
  if (/^<\?xml/.test(t)) return 'xml';
  if (/^<!doctype html|<(html|head|body|div|span|script|style|p|a|section)[\s>]/i.test(t)) return 'html';
  if (/^\s*(fn |pub fn |use [\w:]+;|impl |let mut |#\[derive)/m.test(s) || /->\s*Result</.test(s)) return 'rust';
  if (/^\s*(def |class \w+(\(.*\))?:|import \w+|from [\w.]+ import|elif |print\()/m.test(s) && !/[;{}]\s*$/m.test(s)) return 'python';
  if (/^\s*(SELECT|INSERT INTO|UPDATE \w+ SET|DELETE FROM|CREATE (TABLE|INDEX|VIEW)|ALTER TABLE|WITH \w+ AS)\b/im.test(s)) return 'sql';
  if (/^\s*(Get|Set|New|Remove|Write|Invoke)-\w+|\$env:|\[CmdletBinding/m.test(s)) return 'powershell';
  if (/^#!\/(usr\/)?bin\/(env )?(ba|z)?sh|^\s*(echo |export \w+=|sudo |apt(-get)? |npm |git |cd |fi$|done$)/m.test(s)) return 'bash';
  if (/^\s*using System|namespace \w+|public (sealed |static )?class \w+|Console\.Write/m.test(s)) return 'csharp';
  if (/^\s*#include\s*[<"]|std::|cout\s*<</m.test(s)) return 'cpp';
  if (/^\s*package main|func \w+\(.*\)\s*\{|:= /m.test(s)) return 'go';
  if (/public static void main|System\.out\.print/.test(s)) return 'java';
  if (/^\s*(fun |val |var \w+: )/m.test(s)) return 'kotlin';
  if (/^<\?php|\$\w+\s*=.*;\s*$/m.test(s) && /<\?php|function \w+\(\$/.test(s)) return 'php';
  if (/^\s*[.#]?[\w-]+(\s*[,>+~]\s*[.#]?[\w-]+)*\s*\{[^}]*:[^}]*;?\s*\}/m.test(s) && !/function|=>/.test(s)) return 'css';
  if (/^\s*[\w-]+:\s*(\S.*)?$/m.test(s) && /^\s*-\s+\w/m.test(s) && !/[;{}()]/.test(s)) return 'yaml';
  if (/\binterface \w+\s*\{|:\s*(string|number|boolean)\b|\btype \w+\s*=/.test(s)) return 'typescript';
  if (/\b(function|const|let|var)\b|=>|console\.|document\.|require\(|import .* from ['"]/.test(s)) return 'javascript';
  if (/^#{1,6} \S|^\s*[-*] \S|\[.+\]\(https?:/m.test(s)) return 'markdown';
  return 'text';
}

/** Похоже ли на код: блок ``` или строки с типичным для кода оформлением. */
export function looksLikeCode(text) {
  const s = String(text || '').trim();
  if (/^```/.test(s)) return true;
  const lines = s.split('\n').filter((l) => l.trim());
  if (lines.length < 2) return /^(SELECT|import|from \w+ import|def |function |const |let |#include|<\?php|<!doctype)/i.test(s) && /[;:(){}=]/.test(s);
  let codey = 0;
  for (const l of lines) {
    if (/[;{}]\s*$|^\s*(\/\/|#include|import |from \S+ import|def |class |return\b|if\s*\(|for\s*\(|while\s*\(|const |let |var |fn |pub |func |public |private |SELECT |<\/?\w+[^>]*>)|=>|::|\)\s*\{/.test(l)) codey++;
  }
  const indented = lines.filter((l) => /^( {2,}|\t)/.test(l)).length;
  return codey / lines.length >= 0.4 || (codey >= 2 && indented >= lines.length * 0.3);
}

/** Блок ```lang …``` → { lang, code } (без блока — null). */
export function fencedCode(text) {
  const m = /```([\w+#-]*)[^\n]*\n([\s\S]*?)(?:```|$)/.exec(String(text || ''));
  if (!m) return null;
  const tag = m[1].toLowerCase();
  const alias = { js: 'javascript', ts: 'typescript', py: 'python', rs: 'rust', sh: 'bash', shell: 'bash', ps: 'powershell', ps1: 'powershell', 'c#': 'csharp', cs: 'csharp', 'c++': 'cpp', yml: 'yaml', md: 'markdown', htm: 'html' };
  const lang = alias[tag] || (LANG_NAME[tag] ? tag : '');
  return { lang, code: m[2].replace(/\s+$/, '') };
}

// ───────── названия ─────────
const firstLine = (s) => String(s || '').split('\n').map((l) => l.trim()).find(Boolean) || '';

/** Название по содержимому, если пользователь не задал своё. */
export function titleFor(it) {
  const text = String(it.text || '');
  switch (it.kind) {
    case 'code': {
      const head = codeComment(text);
      if (head) return clip(head, 70);
      const names = codeNames(text);
      if (names.length) return `${/class\s+/.test(text) && !/function|def |fn /.test(text) ? 'Класс' : 'Функция'} ${names[0]}`;
      return it.lang && it.lang !== 'text' ? `Код на ${langName(it.lang)}` : 'Фрагмент кода';
    }
    case 'prompt': return clip(firstLine(text).replace(/^(ты|you are)\s*[—–-]?\s*/i, (m) => m), 64) || 'Промпт';
    case 'quote': {
      const w = firstLine(text).replace(/^[«"“„]+|[»"”]+$/g, '').split(/\s+/);
      const q = w.slice(0, 7).join(' ') + (w.length > 7 ? '…' : '');
      return q ? `«${q.replace(/[.,;:!?]+…$/, '…')}»${it.author ? ` — ${clip(it.author, 30)}` : ''}` : 'Цитата';
    }
    case 'note': return clip(firstLine(text).replace(/^#+\s*/, ''), 70) || 'Текст';
    default: return clip(firstLine(text), 70);
  }
}

/** «IMG_2041 экран-входа.png» → «IMG 2041 экран входа». */
export function titleFromFileName(name) {
  const base = String(name || '').replace(/\.[^.]{1,6}$/, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!base || /^(image|изображение|screenshot|снимок экрана|без имени|clipboard)$/i.test(base)) return '';
  return clip(base, 80);
}

// ───────── даты ─────────
const DAY = 864e5;
/** «сегодня», «вчера», «3 дня назад», «12 нояб.», «12 нояб. 2024». */
export function ago(at, now = Date.now()) {
  if (!at) return '';
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const t0 = start.getTime();
  if (at >= t0) return 'сегодня';
  if (at >= t0 - DAY) return 'вчера';
  const days = Math.ceil((t0 - at) / DAY);
  if (days < 7) return `${days} ${plural(days, 'день', 'дня', 'дней')} назад`;
  const d = new Date(at);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString('ru-RU', sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Дата публикации из ISO-строки → «12 ноября 2026». */
export function pubDate(s) {
  if (!s) return '';
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}

// ───────── импорт старого формата ─────────
/** Архив первой версии приложения ({ format: 'omniarchive', groups: [{ name, categories: [{ name, overview,
 *  tags, materials: [{ title, content, tags }] }] }] }) → { groups: [{ name, summary, items: [черновики] }] }.
 *  Каждая категория становится группой ленты, материалы — текстами. */
export function fromLegacy(data) {
  if (!data || !Array.isArray(data.groups)) throw new Error('это не файл архива OmniArchive');
  const out = [];
  for (const g of data.groups) {
    for (const c of (g && g.categories) || []) {
      const name = cleanName(c.name || g.name);
      if (!name) continue;
      const items = ((c && c.materials) || []).filter((m) => m && (m.title || m.content)).map((m) => ({
        kind: looksLikeCode(m.content) ? 'code' : 'note',
        title: String(m.title || '').trim().slice(0, 120),
        text: String(m.content || '').replace(/\*\*([^*\n]+)\*\*/g, '$1').slice(0, TEXT_LIMIT),
        tags: Array.isArray(m.tags) ? m.tags : [],
      }));
      out.push({ name, summary: String(c.overview || '').replace(/\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g, '$1$2').trim(), items });
    }
  }
  return { groups: out };
}
