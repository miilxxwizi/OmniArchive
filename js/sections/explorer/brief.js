/* OmniArchive · Проводник — «Кратко о файле»: разбор содержимого прямо на этом компьютере, без ИИ.
 *
 * Тип и свойства, структура (заголовки, функции, листы, слайды), главные фразы и ключевые слова.
 * Источник src: { name, size, ext, cat, read(offset, length) → Promise<ArrayBuffer>, url }.
 * Результат: { kind, lead, facts: [[название, значение]], outline: { title, items, mono },
 *              points, tags: { title, items, mono }, warn, text }.
 * text — извлечённый текст: его получит локальная модель, когда в приложении появится её запуск.
 */
import { formatBytes, plural } from '../../core/util.js';
import { typeLabel, canPlay, extOf, categoryOf, category } from './types.js';
import { decode, isBinary, latin, entities, inflate, openZip } from './fmt-core.js';

const TEXT_LIMIT = 768 << 10;      // столько читаем у текстовых файлов
const nf = new Intl.NumberFormat('ru-RU');
const num = (n) => nf.format(n);
const cnt = (n, one, few, many) => `${num(n)} ${plural(n, one, few, many)}`;
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const uniq = (a) => [...new Set(a.filter(Boolean))];
const list = (a, n = 4) => a.slice(0, n).join(', ') + (a.length > n ? ` и ещё ${a.length - n}` : '');

export async function analyze(src) {
  let b;
  try {
    b = (await route(src)) || {};
  } catch (err) {
    console.error('разбор файла', src.name, err);
    b = { warn: 'Не удалось разобрать содержимое — файл повреждён или в незнакомом формате' };
  }
  b.kind = b.kind || typeLabel(src.name);
  b.facts = (b.facts || []).filter((f) => f && f[1] !== '0');      // «Классов: 0» — лишний шум
  b.lead = b.lead || `${b.kind}, ${formatBytes(src.size)}.`;
  return b;
}

const OFFICE = new Set(['docx', 'docm', 'dotx', 'odt', 'pptx', 'ppsx', 'odp', 'xlsx', 'xlsm', 'ods', 'epub']);
const ZIPS = new Set(['zip', 'jar', 'apk', 'xapk', 'aab', 'nupkg', 'vsix', 'whl', 'appx', 'msix', 'appxbundle', 'msixbundle']);

async function route(src) {
  const { ext, cat } = src;
  if (!src.size) return { lead: 'Пустой файл — в нём нет содержимого.' };
  if (cat === 'image') return image(src);
  if (cat === 'audio' || cat === 'video') return media(src);
  if (OFFICE.has(ext)) return office(src);
  if (ext === 'pdf') return pdf(src);
  if (ext === 'rtf') return rtf(src);
  if (['doc', 'dot', 'xls', 'ppt', 'pps', 'msi'].includes(ext)) return legacy(src);
  if (['exe', 'dll', 'scr', 'sys', 'ocx', 'cpl', 'efi'].includes(ext)) return (await pe(src)) || binary(src);
  if (ZIPS.has(ext)) return zipList(src);
  if (ext === 'ttf' || ext === 'otf') return font(src);
  if (cat === 'archive' || cat === 'font' || cat === 'app') return binary(src);
  return text(src);      // код, разметка, простой текст и незнакомое: text() сам распознает двоичный файл
}

// ───────── текст: кодировка, язык, главные фразы ─────────
const words = (t) => (t.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;

const LANGS = {
  ru: ['на русском', 'Русский'], kk: ['на казахском', 'Казахский'], uk: ['на украинском', 'Украинский'],
  en: ['на английском', 'Английский'], lat: ['латиницей', 'Латиница'], mix: ['на русском и английском', 'Русский и английский'],
};
function language(text) {
  const s = text.slice(0, 30000);
  const cyr = (s.match(/[Ѐ-ӿ]/g) || []).length;
  const lat = (s.match(/[A-Za-z]/g) || []).length;
  let code = '';
  if (cyr + lat < 40) code = '';
  else if (cyr > lat * 3) {
    if ((s.match(/[әғқңөұүһӘҒҚҢӨҰҮҺ]/g) || []).length > cyr * 0.01) code = 'kk';
    else if ((s.match(/[іїєґІЇЄҐ]/g) || []).length > cyr * 0.01) code = 'uk';
    else code = 'ru';
  } else if (lat > cyr * 3) code = /\b(the|and|of|to|is)\b/i.test(s) ? 'en' : 'lat';
  else code = 'mix';
  return { code, phrase: code ? LANGS[code][0] : '', name: code ? LANGS[code][1] : '' };
}

const stem = (w) => (w.length > 6 ? w.slice(0, 6) : w);
const STOP = new Set((
  'только было теперь когда даже вдруг если быть него нибудь опять ведь потом себя ничего может надо тебя была ' +
  'чтоб будто чего тоже себе будет тогда этот того потому этого какой совсем здесь этом один почти чтобы сейчас ' +
  'были куда зачем всех никогда можно наконец другой после больше через всего какая много разве впрочем хорошо ' +
  'свою этой перед иногда лучше нельзя такой более всегда конечно между также которые который которая которых ' +
  'которой котором является очень свой своя свои своих весь этих этим тому такие такая такое каждый однако именно ' +
  'например кроме около пока будут есть нужно должен должны либо поэтому лишь всем всеми этому этими самый самая ' +
  'that this with from have they will would there their what about which when your been were them then than into ' +
  'more some could other only also over such after most these very just like make made does each those because ' +
  'while where here http https www html'
).split(' ').map(stem));

function tokens(text) {
  const out = [];
  for (const m of text.toLowerCase().replace(/ё/g, 'е').matchAll(/\p{L}{4,}/gu)) {
    const st = stem(m[0]);
    if (!STOP.has(st)) out.push(st);
  }
  return out;
}

function sentencesOf(text) {
  const out = [];
  for (const para of text.split(/\n\s*\n/)) {
    const flat = para.replace(/\s+/g, ' ').trim();
    if (flat) for (const s of flat.split(/(?<=[.!?…])\s+(?=[«"„(\[A-ZА-ЯЁ0-9])/u)) out.push(s.trim());
  }
  return out;
}

/** Главные фразы: предложения с самыми частыми в тексте словами (первые немного важнее). */
export function keySentences(text, n = 3) {
  const t = text.slice(0, 300000);
  const cand = sentencesOf(t).map((s, i) => ({ s, i })).filter(({ s }) =>
    s.length >= 30 && s.length <= 420 && s.split(' ').length >= 5 &&
    (s.match(/\p{L}/gu) || []).length > s.length * 0.55);
  if (!cand.length) return [];
  const freq = new Map();
  for (const tk of tokens(t)) freq.set(tk, (freq.get(tk) || 0) + 1);
  for (const c of cand) {
    const ts = [...new Set(tokens(c.s))];
    c.score = (ts.reduce((a, tk) => a + (freq.get(tk) || 0), 0) / Math.sqrt(ts.length + 1)) * (c.i < 3 ? 1.25 : 1);
  }
  return cand.sort((a, b) => b.score - a.score).slice(0, n).sort((a, b) => a.i - b.i).map(({ s }) => clip(s, 260));
}

/** Ключевые слова: самые частые значимые слова (в самой частой форме). */
export function keywords(text, k = 7) {
  const freq = new Map(), forms = new Map();
  for (const m of text.slice(0, 300000).toLowerCase().replace(/ё/g, 'е').matchAll(/\p{L}{4,}/gu)) {
    const st = stem(m[0]);
    if (STOP.has(st)) continue;
    freq.set(st, (freq.get(st) || 0) + 1);
    const f = forms.get(st) || new Map();
    f.set(m[0], (f.get(m[0]) || 0) + 1);
    forms.set(st, f);
  }
  return [...freq].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).slice(0, k)
    .map(([st]) => [...forms.get(st)].sort((a, b) => b[1] - a[1])[0][0]);
}


/** Описание из комментария в начале файла кода. */
function headerComment(text) {
  const t = text.replace(/^﻿/, '').replace(/^#![^\n]*\n/, '');
  let m;
  const pick = (raw, prefix) => raw.split('\n').map((l) => l.replace(prefix, '').trim())
    .filter((l) => l && !/^[-=*#_~/]{3,}$/.test(l) && !/^(eslint|@ts-|prettier|jshint|global |use strict|coding[:=]|-\*-|@\w+)/i.test(l))
    .join(' ').replace(/\s+/g, ' ').trim();
  if ((m = t.match(/^\s*\/\*+([\s\S]*?)\*\//))) return pick(m[1], /^\s*\*+ ?/);
  if ((m = t.match(/^\s*((?:\/\/[^\n]*\n\s*)+)/))) return pick(m[1], /^\s*\/\/[/!]? ?/);
  if ((m = t.match(/^\s*(?:[rubf]{0,2})("""|''')([\s\S]*?)\1/i))) return pick(m[2], /^/);
  if ((m = t.match(/^\s*((?:#[^\n]*\n\s*)+)/))) return pick(m[1], /^\s*#+ ?/);
  if ((m = t.match(/^\s*<!--([\s\S]*?)-->/))) return pick(m[1], /^/);
  if ((m = t.match(/^\s*((?:(?:--|;|rem )[^\n]*\n\s*)+)/i))) return pick(m[1], /^\s*(?:--|;|rem ) ?/i);
  return '';
}

async function text(src) {
  const u8 = new Uint8Array(await src.read(0, TEXT_LIMIT));
  if (isBinary(u8)) return binary(src, u8);
  const t = decode(u8);
  const cut = src.size > TEXT_LIMIT;
  const lines = t.split(/\r\n|\r|\n/);
  const ctx = { src, t, lines, cut, approx: cut ? '≈' : '', nLines: cut ? Math.round((lines.length * src.size) / TEXT_LIMIT) : lines.length };
  const ext = src.ext;
  let b;
  if (['html', 'htm', 'xhtml', 'shtml'].includes(ext)) b = html(ctx);
  else if (['css', 'scss', 'sass', 'less', 'styl'].includes(ext)) b = css(ctx);
  else if (['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts', 'vue', 'svelte', 'astro'].includes(ext)) b = js(ctx);
  else if (ext === 'py' || ext === 'pyw') b = python(ctx);
  else if (['json', 'jsonc', 'json5', 'ipynb'].includes(ext)) b = json(ctx);
  else if (ext === 'md' || ext === 'markdown') b = markdown(ctx);
  else if (ext === 'csv' || ext === 'tsv') b = csv(ctx);
  else if (ext === 'fb2') b = fb2(ctx);
  else if (ext === 'svg' || ext === 'xml') b = xml(ctx);
  else if (ext === 'log') b = log(ctx);
  else if (categoryOf(src.name) === 'code-other') b = code(ctx);
  else b = prose(ctx);
  b.text = b.text || t.slice(0, 200000);
  if (cut && !b.warn) b.warn = `Разобрано начало файла — ${formatBytes(TEXT_LIMIT)} из ${formatBytes(src.size)}`;
  return b;
}

function prose({ t, nLines, approx }, kind = 'Текст') {
  const w = words(t), lang = language(t);
  const paras = t.split(/\n\s*\n/).filter((p) => p.trim()).length;
  return {
    lead: `${kind}: ${approx}${cnt(w, 'слово', 'слова', 'слов')}, ${cnt(paras, 'абзац', 'абзаца', 'абзацев')}${lang.phrase ? `, ${lang.phrase}` : ''}.`,
    facts: [['Слов', approx + num(w)], ['Строк', approx + num(nLines)], lang.name && ['Язык', lang.name]],
    points: keySentences(t),
    tags: { title: 'Ключевые слова', items: keywords(t) },
  };
}

function log(ctx) {
  const b = prose(ctx, 'Журнал');
  const { t, approx, nLines } = ctx;
  const errors = (t.match(/\b(error|fatal|exception|ошибка|критическ)/gi) || []).length;
  const warns = (t.match(/\b(warn(ing)?|предупрежд)/gi) || []).length;
  const dates = t.match(/\b(19|20)\d\d[-./](0[1-9]|1[0-2])[-./](0[1-9]|[12]\d|3[01])\b/g) || [];
  b.lead = `Журнал на ${approx}${cnt(nLines, 'строку', 'строки', 'строк')}: ${cnt(errors, 'упоминание ошибки', 'упоминания ошибок', 'упоминаний ошибок')}, ` +
    `${cnt(warns, 'предупреждение', 'предупреждения', 'предупреждений')}${dates.length ? `, записи с ${dates[0]} по ${dates[dates.length - 1]}` : ''}.`;
  const firstErr = ctx.lines.find((l) => /\b(error|fatal|exception|ошибка)/i.test(l));
  b.points = firstErr ? [`Первая ошибка: ${clip(firstErr.trim(), 240)}`] : b.points;
  return b;
}

function html({ t, nLines, approx }) {
  const strip = (s) => entities(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  const title = strip((t.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
  const lang = (t.match(/<html[^>]*\blang=["']?([\w-]+)/i) || [])[1] || '';
  const meta = [...t.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]).find((m) => /\bname=["']?description\b/i.test(m));
  const desc = meta ? entities((meta.match(/\bcontent=["']([^"']*)["']/i) || [])[1] || '').trim() : '';
  const heads = [...t.matchAll(/<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].map((m) => strip(m[2])).filter(Boolean);
  const count = (re) => (t.match(re) || []).length;
  const scripts = count(/<script\b/gi), styles = count(/<link\b[^>]*rel=["']?stylesheet/gi) + count(/<style\b/gi);
  const imgs = count(/<img\b/gi), links = count(/<a\b[^>]*\bhref/gi), forms = count(/<form\b/gi);
  const body = entities(t.replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|h[1-6]|li|tr|td|th|section|article|header|footer|blockquote)>|<br\s*\/?>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ')).replace(/[ \t]+/g, ' ');
  const parts = [
    scripts && cnt(scripts, 'скрипт', 'скрипта', 'скриптов'),
    styles && cnt(styles, 'подключение стилей', 'подключения стилей', 'подключений стилей'),
    imgs && cnt(imgs, 'изображение', 'изображения', 'изображений'),
    forms && cnt(forms, 'форма', 'формы', 'форм'),
  ].filter(Boolean);
  return {
    lead: `Веб-страница ${title ? `«${clip(title, 80)}»` : 'без заголовка'}${parts.length ? `: ${parts.join(', ')}` : ''}.`,
    facts: [['Заголовок', title || '—'], lang && ['Язык страницы', lang], ['Строк', approx + num(nLines)], ['Ссылок', num(links)], ['Заголовков', num(heads.length)]],
    outline: heads.length ? { title: 'Заголовки страницы', items: heads.slice(0, 12).map((h) => clip(h, 90)) } : null,
    points: [desc && clip(desc, 300), ...keySentences(body, desc ? 2 : 3)].filter(Boolean),
    tags: { title: 'Ключевые слова', items: keywords(`${title} ${body}`) },
    text: `${title}\n\n${body}`,
  };
}

function css({ t, nLines, approx }) {
  const c = t.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = (c.match(/\{/g) || []).length;
  const sels = [];
  for (const m of c.matchAll(/(?:^|[{};])\s*([^{};@\s][^{};]*?)\s*\{/g)) {
    for (const s of m[1].split(',')) {
      const v = s.trim().replace(/\s+/g, ' ');
      if (v && !/^(from|to|\d+(\.\d+)?%)$/.test(v) && !sels.includes(v)) sels.push(v);
    }
    if (sels.length > 60) break;
  }
  const media = (c.match(/@media\b/g) || []).length;
  const frames = uniq([...c.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]));
  const vars = new Set([...c.matchAll(/(?:^|[;{\s])(--[\w-]+)\s*:/g)].map((m) => m[1]));
  const colors = new Map();
  for (const m of c.matchAll(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/gi)) {
    const k = m[0].toLowerCase().replace(/\s+/g, '');
    colors.set(k, (colors.get(k) || 0) + 1);
  }
  const fonts = uniq([...c.matchAll(/font-family\s*:\s*([^;}]+)/g)].map((m) => m[1].split(',')[0].trim().replace(/["']/g, '')).filter((f) => !f.startsWith('var(')));
  const desc = headerComment(t);
  const parts = [
    cnt(rules, 'правило', 'правила', 'правил'),
    media && cnt(media, 'медиазапрос', 'медиазапроса', 'медиазапросов'),
    vars.size && cnt(vars.size, 'CSS-переменная', 'CSS-переменные', 'CSS-переменных'),
    frames.length && cnt(frames.length, 'анимация', 'анимации', 'анимаций'),
  ].filter(Boolean);
  return {
    lead: `Таблица стилей: ${parts.join(', ')}.`,
    facts: [['Строк', approx + num(nLines)], ['Правил', num(rules)], ['Медиазапросов', num(media)], ['Переменных', num(vars.size)],
      ['Разных цветов', num(colors.size)], fonts.length && ['Шрифты', list(fonts, 3)], frames.length && ['Анимации', list(frames, 3)]],
    points: desc ? [clip(desc, 400)] : [],
    outline: sels.length ? { title: 'Селекторы', items: sels.slice(0, 14), mono: true } : null,
    tags: colors.size ? { title: 'Частые цвета', items: [...colors].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k]) => k), mono: true } : null,
  };
}

function js({ t, nLines, approx, src }) {
  const all = (re) => [...t.matchAll(re)].map((m) => m[1]);
  const imports = uniq([
    ...all(/\bimport\s+(?:[\w$*{}\s,]+\s+from\s+)?["']([^"']+)["']/g),
    ...all(/\brequire\(\s*["']([^"']+)["']\s*\)/g),
    ...all(/\bimport\(\s*["']([^"']+)["']\s*\)/g),
  ]);
  const exports = all(/\bexport\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum)\s+([\w$]+)/g);
  for (const m of t.matchAll(/\bexport\s*\{([^}]*)\}/g)) for (const p of m[1].split(',')) exports.push(p.trim().split(/\s+as\s+/).pop());
  const fns = uniq([
    ...all(/(?:^|[^\w$.])function\*?\s+([\w$]+)\s*[(<]/g),
    ...all(/(?:^|[^\w$.])(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]+)?=\s*(?:async\s+)?(?:function\b|\([^()]*\)\s*(?::[^=;{]+)?=>|[\w$]+\s*=>)/g),
  ]);
  const classes = uniq(all(/(?:^|[^\w$.])class\s+([\w$]+)/g));
  const ext = src.ext;
  const label = ext === 'vue' ? 'Компонент Vue' : ext === 'svelte' ? 'Компонент Svelte' : ext === 'astro' ? 'Компонент Astro'
    : /^(ts|tsx|mts|cts)$/.test(ext) ? 'Модуль TypeScript' : 'Модуль JavaScript';
  const desc = headerComment(t);
  const ex = uniq(exports);
  const parts = [fns.length && cnt(fns.length, 'функция', 'функции', 'функций'), classes.length && cnt(classes.length, 'класс', 'класса', 'классов')].filter(Boolean);
  return {
    lead: `${label} на ${approx}${cnt(nLines, 'строку', 'строки', 'строк')}${parts.length ? `: ${parts.join(', ')}` : ''}.` +
      (ex.length ? ` Экспортирует ${list(ex)}.` : /\bexport\s+default\b/.test(t) ? ' Есть экспорт по умолчанию.' : '') +
      (imports.length ? ` Подключает ${cnt(imports.length, 'модуль', 'модуля', 'модулей')}.` : ''),
    facts: [['Строк', approx + num(nLines)], ['Функций', num(fns.length)], ['Классов', num(classes.length)], ['Импортов', num(imports.length)], ['Экспортов', num(ex.length)]],
    points: desc ? [clip(desc, 420)] : [],
    outline: fns.length || classes.length ? { title: 'Функции и классы', items: [...classes.map((c) => `class ${c}`), ...fns].slice(0, 16), mono: true } : null,
    tags: imports.length ? { title: 'Подключает', items: imports.slice(0, 10), mono: true } : null,
  };
}

function python({ t, nLines, approx }) {
  const all = (re) => uniq([...t.matchAll(re)].map((m) => m[1]));
  const fns = all(/^def\s+(\w+)\s*\(/gm), methods = all(/^\s+def\s+(\w+)\s*\(/gm), classes = all(/^class\s+(\w+)/gm);
  const imports = uniq([...t.matchAll(/^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/gm)].map((m) => m[1] || m[2]));
  const desc = headerComment(t);
  const main = /if\s+__name__\s*==\s*["']__main__["']/.test(t);
  const parts = [fns.length && cnt(fns.length, 'функция', 'функции', 'функций'), classes.length && cnt(classes.length, 'класс', 'класса', 'классов'),
    methods.length && cnt(methods.length, 'метод', 'метода', 'методов')].filter(Boolean);
  return {
    lead: `Скрипт Python на ${approx}${cnt(nLines, 'строку', 'строки', 'строк')}${parts.length ? `: ${parts.join(', ')}` : ''}.` +
      (main ? ' Запускается как программа (есть блок __main__).' : '') + (imports.length ? ` Использует ${list(imports, 5)}.` : ''),
    facts: [['Строк', approx + num(nLines)], ['Функций', num(fns.length)], ['Классов', num(classes.length)], ['Методов', num(methods.length)], ['Импортов', num(imports.length)]],
    points: desc ? [clip(desc, 420)] : [],
    outline: fns.length || classes.length ? { title: 'Функции и классы', items: [...classes.map((c) => `class ${c}`), ...fns].slice(0, 16), mono: true } : null,
    tags: imports.length ? { title: 'Импорты', items: imports.slice(0, 10), mono: true } : null,
  };
}

function typeName(v) {
  if (v === null) return 'пусто';
  if (Array.isArray(v)) return `список (${num(v.length)})`;
  if (typeof v === 'object') return `объект (${cnt(Object.keys(v).length, 'поле', 'поля', 'полей')})`;
  return { string: 'текст', number: 'число', boolean: 'да/нет' }[typeof v] || typeof v;
}

function json({ t, cut, src, nLines, approx }) {
  const facts = [['Строк', approx + num(nLines)]];
  if (cut) return { lead: `Данные JSON на ${approx}${cnt(nLines, 'строку', 'строки', 'строк')} — файл слишком большой для полного разбора.`, facts };
  let v;
  const raw = t.replace(/^﻿/, '');
  try {
    v = JSON.parse(raw);
  } catch (e) {
    try { v = JSON.parse(raw.replace(/\/\*[\s\S]*?\*\/|(^|[^:"'])\/\/[^\n]*/g, '$1').replace(/,\s*([}\]])/g, '$1')); }
    catch (e2) { return { lead: 'Данные JSON с ошибкой разметки — разобрать не удалось.', facts, warn: String(e.message || e) }; }
  }
  if (src.ext === 'ipynb' && v && Array.isArray(v.cells)) {
    const codeCells = v.cells.filter((c) => c.cell_type === 'code').length;
    const md = v.cells.filter((c) => c.cell_type === 'markdown').map((c) => [].concat(c.source || []).join('')).join('\n\n');
    const lang = (v.metadata && (v.metadata.language_info || {}).name) || (v.metadata && (v.metadata.kernelspec || {}).language) || '';
    const heads = [...md.matchAll(/^#{1,3}\s+(.+)$/gm)].map((m) => m[1].trim());
    return {
      kind: 'Блокнот Jupyter',
      lead: `Блокнот Jupyter${lang ? ` (${lang})` : ''}: ${cnt(v.cells.length, 'ячейка', 'ячейки', 'ячеек')}, из них с кодом — ${num(codeCells)}.`,
      facts: [['Ячеек', num(v.cells.length)], ['С кодом', num(codeCells)], lang && ['Язык', lang]],
      outline: heads.length ? { title: 'Разделы', items: heads.slice(0, 12) } : null,
      points: keySentences(md), tags: { title: 'Ключевые слова', items: keywords(md) }, text: md,
    };
  }
  if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.name === 'string' && (v.dependencies || v.devDependencies || v.scripts)) {
    const deps = Object.keys(v.dependencies || {}), dev = Object.keys(v.devDependencies || {}), scripts = Object.keys(v.scripts || {});
    return {
      kind: 'Описание пакета npm',
      lead: `Пакет «${v.name}»${v.version ? ` версии ${v.version}` : ''}${v.description ? ` — ${clip(String(v.description), 160)}` : ''}. ` +
        `${cnt(deps.length, 'зависимость', 'зависимости', 'зависимостей')}${dev.length ? ` и ${num(dev.length)} для разработки` : ''}.`,
      facts: [['Пакет', v.name], v.version && ['Версия', v.version], ['Зависимостей', num(deps.length)], ['Для разработки', num(dev.length)], v.license && ['Лицензия', String(v.license)]],
      outline: scripts.length ? { title: 'Команды (scripts)', items: scripts.slice(0, 12).map((s) => `${s}: ${clip(String(v.scripts[s]), 60)}`), mono: true } : null,
      tags: deps.length || dev.length ? { title: 'Зависимости', items: [...deps, ...dev].slice(0, 12), mono: true } : null,
    };
  }
  if (Array.isArray(v)) {
    const first = v.find((x) => x && typeof x === 'object' && !Array.isArray(x));
    const keys = first ? Object.keys(first) : [];
    return {
      lead: `Данные JSON: список из ${cnt(v.length, 'элемента', 'элементов', 'элементов')}${keys.length ? `, у элементов поля ${list(keys, 5)}` : ''}.`,
      facts: [...facts, ['Элементов', num(v.length)]],
      outline: keys.length ? { title: 'Поля элементов', items: keys.slice(0, 16).map((k) => `${k} — ${typeName(first[k])}`), mono: true } : null,
    };
  }
  if (v && typeof v === 'object') {
    const keys = Object.keys(v);
    return {
      lead: `Данные JSON: объект с ${cnt(keys.length, 'полем', 'полями', 'полями')} — ${list(keys, 5)}.`,
      facts: [...facts, ['Полей', num(keys.length)]],
      outline: { title: 'Поля', items: keys.slice(0, 16).map((k) => `${k} — ${typeName(v[k])}`), mono: true },
    };
  }
  return { lead: `Данные JSON: ${typeName(v)}.`, facts };
}

function markdown({ t, approx }) {
  const clean = (s) => s.replace(/[*_`~]+/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim();
  const heads = [...t.matchAll(/^(#{1,3})\s+(.+?)\s*#*\s*$/gm)].map((m) => clean(m[2])).filter(Boolean);
  const blocks = (t.match(/^```/gm) || []).length >> 1;
  const links = (t.match(/\]\([^)]+\)/g) || []).length;
  const body = t.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^#{1,6}\s+.*$/gm, '\n').replace(/^\s*[-*+>]\s+/gm, '').replace(/[*_~|]+/g, ' ');
  const w = words(body), lang = language(body);
  return {
    lead: `Документ Markdown${heads[0] ? ` «${clip(heads[0], 80)}»` : ''}: ${approx}${cnt(w, 'слово', 'слова', 'слов')}` +
      `${heads.length > 1 ? `, ${cnt(heads.length, 'раздел', 'раздела', 'разделов')}` : ''}${lang.phrase ? `, ${lang.phrase}` : ''}.`,
    facts: [['Слов', approx + num(w)], ['Разделов', num(heads.length)], ['Блоков кода', num(blocks)], ['Ссылок', num(links)], lang.name && ['Язык', lang.name]],
    outline: heads.length ? { title: 'Разделы', items: heads.slice(0, 14).map((h) => clip(h, 90)) } : null,
    points: keySentences(body),
    tags: { title: 'Ключевые слова', items: keywords(body) },
    text: body,
  };
}

function csvCells(line, d) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === d) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function csv({ lines, cut, approx, nLines }) {
  const rows = lines.filter((l) => l.trim());
  const first = rows[0] || '';
  const d = [';', ',', '\t', '|'].map((x) => [x, first.split(x).length]).sort((a, b) => b[1] - a[1])[0][0];
  const head = csvCells(first, d);
  const n = (cut ? Math.round((nLines * rows.length) / lines.length) : rows.length) - 1;
  const names = { ';': 'точка с запятой', ',': 'запятая', '\t': 'табуляция', '|': 'вертикальная черта' };
  return {
    lead: `Таблица: ${approx}${cnt(Math.max(0, n), 'строка', 'строки', 'строк')} данных × ${cnt(head.length, 'столбец', 'столбца', 'столбцов')}. Столбцы: ${list(head.map((h) => h || '(без названия)'), 5)}.`,
    facts: [['Строк', approx + num(Math.max(0, n))], ['Столбцов', num(head.length)], ['Разделитель', names[d]]],
    outline: { title: 'Столбцы', items: head.slice(0, 16).map((h) => h || '(без названия)') },
    points: rows[1] ? [`Первая строка: ${clip(csvCells(rows[1], d).join(' · '), 240)}`] : [],
  };
}

function fb2({ t }) {
  const tag = (name) => entities(((t.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`)) || [])[1] || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  const info = (t.match(/<title-info>([\s\S]*?)<\/title-info>/) || [])[1] || '';
  const title = tag('book-title');
  const author = [((info.match(/<first-name>([^<]*)/) || [])[1] || ''), ((info.match(/<last-name>([^<]*)/) || [])[1] || '')].join(' ').trim();
  const body = entities(((t.match(/<body[^>]*>([\s\S]*)<\/body>/) || [])[1] || '').replace(/<\/p>/g, '\n\n').replace(/<[^>]+>/g, ' '));
  const sections = (t.match(/<section\b/g) || []).length;
  return {
    kind: 'Книга FB2',
    lead: `Книга${title ? ` «${clip(title, 90)}»` : ''}${author ? ` — ${author}` : ''}: ${cnt(sections, 'глава', 'главы', 'глав')}, ≈${cnt(words(body), 'слово', 'слова', 'слов')}.`,
    facts: [title && ['Название', title], author && ['Автор', author], ['Глав', num(sections)]],
    points: keySentences(body), tags: { title: 'Ключевые слова', items: keywords(body) }, text: body,
  };
}

function xml({ t, src }) {
  const root = (t.replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>/gi, '').match(/<([\w:.-]+)/) || [])[1] || '';
  if (src.ext === 'svg' || root === 'svg') {
    const vb = (t.match(/viewBox=["']([^"']+)["']/) || [])[1];
    const w = (t.match(/<svg[^>]*\bwidth=["']([\d.]+)/) || [])[1], h = (t.match(/<svg[^>]*\bheight=["']([\d.]+)/) || [])[1];
    const shapes = (t.match(/<(path|rect|circle|ellipse|line|polyline|polygon)\b/g) || []).length;
    const title = entities((t.match(/<title[^>]*>([^<]*)/) || [])[1] || '').trim();
    const size = w && h ? `${w}×${h}` : vb ? vb.split(/[\s,]+/).slice(2).join('×') : '';
    return {
      kind: 'Векторное изображение SVG',
      lead: `Векторное изображение${title ? ` «${title}»` : ''}${size ? ` ${size}` : ''}: ${cnt(shapes, 'фигура', 'фигуры', 'фигур')}.`,
      facts: [size && ['Размер', size], ['Фигур', num(shapes)], (t.match(/<text\b/g) || []).length && ['Текстовых блоков', num((t.match(/<text\b/g) || []).length)]],
    };
  }
  const elements = (t.match(/<[\w:.-]+[\s/>]/g) || []).length;
  const kids = uniq([...t.matchAll(/<([\w:.-]+)[\s/>]/g)].map((m) => m[1]).filter((n) => n !== root)).slice(0, 14);
  return {
    lead: `Документ XML с корнем <${root}>: ${cnt(elements, 'элемент', 'элемента', 'элементов')}.`,
    facts: [['Корневой элемент', root], ['Элементов', num(elements)]],
    outline: kids.length ? { title: 'Встречаются элементы', items: kids, mono: true } : null,
  };
}

function code({ t, src, nLines, approx }) {
  const ext = src.ext;
  let items = [], title = 'Функции', what = ['функция', 'функции', 'функций'];
  if (ext === 'yaml' || ext === 'yml') { items = uniq([...t.matchAll(/^([\w.-]+)\s*:/gm)].map((m) => m[1])); title = 'Ключи верхнего уровня'; what = ['ключ', 'ключа', 'ключей']; }
  else if (['toml', 'ini', 'cfg', 'conf', 'properties', 'env'].includes(ext)) {
    items = uniq([...t.matchAll(/^\s*\[+([^\]]+)\]+/gm)].map((m) => m[1]));
    title = 'Разделы'; what = ['раздел', 'раздела', 'разделов'];
    if (!items.length) { items = uniq([...t.matchAll(/^\s*([\w.-]+)\s*[=:]/gm)].map((m) => m[1])); title = 'Параметры'; what = ['параметр', 'параметра', 'параметров']; }
  } else if (ext === 'sql') {
    items = [...t.matchAll(/\bcreate\s+(?:or\s+replace\s+)?(table|view|function|procedure|index|trigger)\s+(?:if\s+not\s+exists\s+)?([\w."`[\]]+)/gi)]
      .map((m) => `${m[1].toUpperCase()} ${m[2].replace(/[`"[\]]/g, '')}`);
    title = 'Объекты базы'; what = ['объект', 'объекта', 'объектов'];
  } else if (ext === 'bat' || ext === 'cmd') { items = uniq([...t.matchAll(/^:(\w+)/gm)].map((m) => m[1])); title = 'Метки'; what = ['метка', 'метки', 'меток']; }
  else {
    const KW = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'else', 'do', 'sizeof', 'new', 'delete', 'using', 'lock']);
    for (const re of [
      /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+|const\s+|unsafe\s+)*fn\s+(\w+)/gm,
      /^func\s+(?:\([^)]*\)\s*)?(\w+)/gm,
      /^\s*def\s+([\w.?!]+)/gm,
      /\bfunction\s+&?([\w-]+)\s*[({]/g,
      /^\s*(?:fun|func)\s+(?:<[^>]+>\s*)?(?:[\w.]+\.)?(\w+)\s*\(/gm,
      /^\s*(?:(?:public|private|protected|internal|static|virtual|override|abstract|final|async|inline|extern|unsigned|signed)\s+)*[\w:<>[\],*&]+\s+\**(\w+)\s*\([^;{)]*\)\s*(?:const\s*)?(?:throws\s+[\w., ]+)?\s*\{/gm,
      /^\s*([\w-]+)\s*\(\)\s*\{/gm,
    ]) for (const m of t.matchAll(re)) if (!KW.has(m[1])) items.push(m[1]);
    items = uniq(items);
    const types = uniq([...t.matchAll(/\b(?:class|struct|interface|enum|trait)\s+(\w+)/g)].map((m) => m[1]));
    if (types.length) items = [...types.map((x) => `type ${x}`), ...items];
  }
  const desc = headerComment(t);
  return {
    lead: `${typeLabel(src.name)} на ${approx}${cnt(nLines, 'строку', 'строки', 'строк')}${items.length ? `: ${cnt(items.length, ...what)}` : ''}.`,
    facts: [['Строк', approx + num(nLines)], items.length && [title, num(items.length)]],
    points: desc ? [clip(desc, 420)] : [],
    outline: items.length ? { title, items: items.slice(0, 16), mono: true } : null,
  };
}

// ───────── изображения, звук и видео ─────────
function imageSize(url) {
  return new Promise((ok, fail) => {
    const img = new Image();
    const timer = setTimeout(() => fail(new Error('timeout')), 10000);
    img.onload = () => { clearTimeout(timer); ok([img.naturalWidth, img.naturalHeight]); };
    img.onerror = () => { clearTimeout(timer); fail(new Error('decode')); };
    img.src = url;
  });
}

/** EXIF из JPEG: камера, дата съёмки, есть ли геометка. */
function exif(u8) {
  try {
    let p = 2;
    while (p + 10 < u8.length && u8[p] === 0xFF) {
      const marker = u8[p + 1], len = (u8[p + 2] << 8) | u8[p + 3];
      if (marker === 0xE1 && String.fromCharCode(u8[p + 4], u8[p + 5], u8[p + 6], u8[p + 7]) === 'Exif') {
        const base = p + 10;
        const dv = new DataView(u8.buffer, u8.byteOffset + base);
        const le = dv.getUint16(0) === 0x4949;
        const u16 = (o) => dv.getUint16(o, le), u32 = (o) => dv.getUint32(o, le);
        const ifd = (off) => {
          const tags = {};
          for (let i = 0, n = u16(off); i < n; i++) {
            const e = off + 2 + i * 12;
            tags[u16(e)] = { type: u16(e + 2), count: u32(e + 4), at: e + 8 };
          }
          return tags;
        };
        const str = (tg) => {
          if (!tg || tg.type !== 2) return '';
          const at = tg.count > 4 ? u32(tg.at) : tg.at;
          let s = '';
          for (let i = 0; i < tg.count - 1 && base + at + i < u8.length; i++) s += String.fromCharCode(u8[base + at + i]);
          return s.replace(/\0/g, '').trim();
        };
        const t0 = ifd(u32(4));
        const ex = t0[0x8769] ? ifd(u32(t0[0x8769].at)) : {};
        return { make: str(t0[0x010F]), model: str(t0[0x0110]), date: str(ex[0x9003]) || str(t0[0x0132]), gps: !!t0[0x8825] };
      }
      if (marker === 0xDA) break;
      p += 2 + len;
    }
  } catch (e) { /* повреждённый EXIF */ }
  return null;
}

async function image(src) {
  const head = new Uint8Array(await src.read(0, Math.min(src.size, 256 << 10)));
  if (src.ext === 'svg') return xml({ t: decode(head), src });
  let w = 0, h = 0;
  if (src.ext === 'psd' && head[0] === 0x38 && head[1] === 0x42) {
    const dv = new DataView(head.buffer);
    h = dv.getUint32(14); w = dv.getUint32(18);
  } else if (src.url) {
    try { [w, h] = await imageSize(src.url); } catch (e) { /* формат не показывается */ }
  }
  const ex = /^(jpe?g|jfif)$/.test(src.ext) ? exif(head) : null;
  const facts = [];
  let lead = typeLabel(src.name);
  if (w && h) {
    const mp = (w * h) / 1e6;
    const orient = w > h * 1.05 ? 'альбомная' : h > w * 1.05 ? 'портретная' : 'квадратная';
    facts.push(['Размер', `${num(w)} × ${num(h)} пикс.`]);
    if (mp >= 0.1) facts.push(['Мегапикселей', mp.toFixed(1).replace('.', ',')]);
    facts.push(['Ориентация', orient]);
    lead += ` ${num(w)}×${num(h)}${mp >= 0.1 ? ` (${mp.toFixed(1).replace('.', ',')} Мп)` : ''}, ${orient} ориентация`;
  } else {
    lead += ' — формат не показывается в приложении, откройте файл программой';
  }
  if (ex) {
    const cam = ex.model && ex.make && !ex.model.toLowerCase().startsWith(ex.make.toLowerCase().split(' ')[0]) ? `${ex.make} ${ex.model}` : ex.model || ex.make;
    const m = ex.date && ex.date.match(/^(\d{4}):(\d\d):(\d\d)[ T](\d\d):(\d\d)/);
    const date = m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    if (date) { facts.push(['Снято', date]); lead += `, снято ${date}`; }
    if (cam) { facts.push(['Камера', cam]); lead += ` на ${cam}`; }
    if (ex.gps) facts.push(['Геометка', 'есть']);
  }
  return { lead: lead + '.', facts };
}

function mediaInfo(url, kind) {
  return new Promise((ok, fail) => {
    const el = document.createElement(kind);
    el.preload = 'metadata';
    el.muted = true;
    const finish = (err) => {
      clearTimeout(timer);
      const r = { dur: el.duration, w: el.videoWidth || 0, h: el.videoHeight || 0 };
      el.removeAttribute('src');
      el.load();
      if (err) fail(err); else ok(r);
    };
    const timer = setTimeout(() => finish(new Error('timeout')), 10000);
    el.onloadedmetadata = () => finish();
    el.onerror = () => finish(new Error('media'));
    el.src = url;
  });
}

const duration = (s) => {
  if (!Number.isFinite(s) || s <= 0) return '';
  const t = Math.round(s), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

/** Теги ID3v2 из MP3: название, исполнитель, альбом, год. */
function id3(u8) {
  if (u8[0] !== 0x49 || u8[1] !== 0x44 || u8[2] !== 0x33) return null;
  const ver = u8[3];
  const safe = (o) => (u8[o] << 21) | (u8[o + 1] << 14) | (u8[o + 2] << 7) | u8[o + 3];
  const end = Math.min(u8.length, 10 + safe(6));
  const txt = (b) => {
    const enc = b[0], body = b.subarray(1);
    let s;
    if (enc === 1) s = new TextDecoder(body[0] === 0xFE ? 'utf-16be' : 'utf-16le').decode(body);
    else if (enc === 2) s = new TextDecoder('utf-16be').decode(body);
    else if (enc === 3) s = new TextDecoder('utf-8').decode(body);
    else s = new TextDecoder(body.some((c) => c > 0x7F) ? 'windows-1251' : 'windows-1252').decode(body);
    return s.replace(/^﻿/, '').replace(/\0+$/g, '').replace(/\0/g, ' ').trim();
  };
  const out = {};
  let p = 10;
  if (u8[5] & 0x40) p += ver === 4 ? safe(10) : ((u8[10] << 24) | (u8[11] << 16) | (u8[12] << 8) | u8[13]) + 4;
  while (p + 10 < end && ver >= 3) {
    const id = String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]);
    const size = ver === 4 ? safe(p + 4) : ((u8[p + 4] << 24) | (u8[p + 5] << 16) | (u8[p + 6] << 8) | u8[p + 7]) >>> 0;
    if (!/^[A-Z0-9]{4}$/.test(id) || size <= 0) break;
    if (['TIT2', 'TPE1', 'TALB', 'TYER', 'TDRC', 'TCON'].includes(id)) out[id] = txt(u8.subarray(p + 10, p + 10 + size));
    p += 10 + size;
  }
  return out;
}

async function media(src) {
  const kind = canPlay(src.name);
  let info = { dur: 0, w: 0, h: 0 };
  if (kind && src.url) { try { info = await mediaInfo(src.url, kind); } catch (e) { /* формат не воспроизводится */ } }
  const dur = duration(info.dur);
  const facts = [dur && ['Длительность', dur], info.w && ['Кадр', `${num(info.w)} × ${num(info.h)}`]];
  if (src.cat === 'video') {
    const q = info.h >= 2000 ? '4K' : info.h >= 1000 ? 'Full HD' : info.h >= 700 ? 'HD' : '';
    return {
      lead: kind && (dur || info.w) ? `Видео${dur ? ` длительностью ${dur}` : ''}${info.w ? `, кадр ${info.w}×${info.h}${q ? ` (${q})` : ''}` : ''}.`
        : `${typeLabel(src.name)}, ${formatBytes(src.size)} — формат не воспроизводится в приложении, откройте файл программой.`,
      facts,
    };
  }
  const tags = src.ext === 'mp3' ? id3(new Uint8Array(await src.read(0, Math.min(src.size, 512 << 10)))) || {} : {};
  const year = (tags.TYER || tags.TDRC || '').slice(0, 4);
  facts.push(tags.TIT2 && ['Название', tags.TIT2], tags.TPE1 && ['Исполнитель', tags.TPE1], tags.TALB && ['Альбом', tags.TALB], year && ['Год', year], tags.TCON && ['Жанр', tags.TCON]);
  return {
    lead: tags.TIT2
      ? `Трек «${tags.TIT2}»${tags.TPE1 ? ` — ${tags.TPE1}` : ''}${tags.TALB ? `, альбом «${tags.TALB}»` : ''}${year ? `, ${year}` : ''}${dur ? `, ${dur}` : ''}.`
      : kind && dur ? `Аудиозапись длительностью ${dur}.` : `${typeLabel(src.name)}, ${formatBytes(src.size)}.`,
    facts,
  };
}

// ───────── ZIP и документы Office ─────────
const xmlTag = (x, name) => entities(((x || '').match(new RegExp(`<${name}\\b[^>]*>([^<]*)</${name}>`)) || [])[1] || '').trim();

async function office(src) {
  const z = await openZip(src);
  const ext = src.ext;
  if (ext === 'epub') return epub(z);
  if (ext === 'odt' || ext === 'odp' || ext === 'ods') return odf(z, ext);
  const core = await z.text('docProps/core.xml'), app = await z.text('docProps/app.xml');
  const meta = { title: xmlTag(core, 'dc:title'), author: xmlTag(core, 'dc:creator'), editor: xmlTag(core, 'cp:lastModifiedBy'), app: xmlTag(app, 'Application') };
  const metaFacts = [meta.author && ['Автор', meta.author], meta.editor && meta.editor !== meta.author && ['Изменил', meta.editor], meta.app && ['Программа', meta.app]];
  if (ext.startsWith('ppt') || ext === 'ppsx') return pptx(z, meta, metaFacts);
  if (ext.startsWith('xls')) return xlsx(z, meta, metaFacts);
  return docx(z, meta, metaFacts, app);
}

async function docx(z, meta, metaFacts, app) {
  const x = await z.text('word/document.xml');
  if (!x) return { warn: 'Документ повреждён: нет основного текста' };
  const paras = [], heads = [];
  for (const m of x.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) {
    const p = m[0];
    const txt = entities([...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:(tab|br)\b[^>]*\/>/g)]
      .map((r) => (r[1] !== undefined ? r[1] : r[2] === 'tab' ? '\t' : '\n')).join('')).trim();
    if (!txt) continue;
    const style = (p.match(/<w:pStyle w:val="([^"]+)"/) || [])[1] || '';
    if (/heading|title|заголов|^[1-3]$/i.test(style) && txt.length < 160) heads.push(txt);
    paras.push(txt);
  }
  const body = paras.join('\n\n');
  const pages = Number(xmlTag(app, 'Pages')) || 0;
  const w = Number(xmlTag(app, 'Words')) || words(body);
  const tables = (x.match(/<w:tbl>/g) || []).length;
  const pics = z.entries.filter((e) => e.name.startsWith('word/media/')).length;
  const lang = language(body);
  const inside = [tables && cnt(tables, 'таблица', 'таблицы', 'таблиц'), pics && cnt(pics, 'рисунок', 'рисунка', 'рисунков')].filter(Boolean);
  return {
    lead: `Документ${meta.title ? ` «${clip(meta.title, 80)}»` : ''}${pages ? ` на ${cnt(pages, 'страницу', 'страницы', 'страниц')}` : ''}: ` +
      `≈${cnt(w, 'слово', 'слова', 'слов')}${lang.phrase ? `, ${lang.phrase}` : ''}.${inside.length ? ` Внутри ${inside.join(' и ')}.` : ''}`,
    facts: [pages && ['Страниц', num(pages)], ['Слов', '≈' + num(w)], heads.length && ['Разделов', num(heads.length)], lang.name && ['Язык', lang.name], ...metaFacts],
    outline: heads.length ? { title: 'Разделы', items: heads.slice(0, 14).map((h) => clip(h, 90)) } : null,
    points: keySentences(body),
    tags: { title: 'Ключевые слова', items: keywords(body) },
    text: body,
  };
}

async function pptx(z, meta, metaFacts) {
  const slides = z.entries.filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.name))
    .sort((a, b) => Number(a.name.match(/\d+/)[0]) - Number(b.name.match(/\d+/)[0]));
  const titles = [], texts = [];
  for (const e of slides.slice(0, 120)) {
    const x = await z.text(e);
    const paras = [...x.matchAll(/<a:p>[\s\S]*?<\/a:p>/g)].map((m) => entities([...m[0].matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((r) => r[1]).join('')).trim()).filter(Boolean);
    const shape = [...x.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)].map((m) => m[0]).find((s) => /<p:ph[^>]*type="(ctrTitle|title)"/.test(s));
    const title = shape ? entities([...shape.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((r) => r[1]).join(' ')).trim() : paras[0] || '';
    titles.push(clip(title || '(без заголовка)', 90));
    texts.push(paras.join('\n'));
  }
  const body = texts.join('\n\n');
  const lang = language(body);
  return {
    lead: `Презентация${meta.title ? ` «${clip(meta.title, 80)}»` : ''} из ${cnt(slides.length, 'слайда', 'слайдов', 'слайдов')}` +
      `${lang.phrase ? `, ${lang.phrase}` : ''}.${titles[0] ? ` Начинается со слайда «${titles[0]}».` : ''}`,
    facts: [['Слайдов', num(slides.length)], ['Слов', '≈' + num(words(body))], lang.name && ['Язык', lang.name], ...metaFacts],
    outline: titles.length ? { title: 'Слайды', items: titles.slice(0, 14).map((t, i) => `${i + 1}. ${t}`) } : null,
    points: keySentences(body),
    tags: { title: 'Ключевые слова', items: keywords(body) },
    text: body,
  };
}

const colNum = (s) => [...s].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0);

async function xlsx(z, meta, metaFacts) {
  const wb = await z.text('xl/workbook.xml');
  const sheets = [...wb.matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)].map((m) => entities(m[1]));
  const files = z.entries.filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name))
    .sort((a, b) => Number(a.name.match(/\d+/)[0]) - Number(b.name.match(/\d+/)[0]));
  const dims = [];
  for (const e of files.slice(0, 8)) {
    const head = await z.text(e, 4096);
    const ref = (head.match(/<dimension ref="([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?"/) || []);
    dims.push(ref[3] ? { rows: Number(ref[4]) - Number(ref[2]) + 1, cols: colNum(ref[3]) - colNum(ref[1]) + 1 } : null);
  }
  const ss = await z.text('xl/sharedStrings.xml', 2 << 20);
  const strings = uniq([...ss.matchAll(/<t(?:\s[^>]*)?>([^<]+)<\/t>/g)].map((m) => entities(m[1]).trim())).filter((s) => s.length > 1 && s.length < 60);
  const d0 = dims[0];
  return {
    lead: `Таблица из ${cnt(sheets.length || files.length, 'листа', 'листов', 'листов')}${d0 ? `; на первом — ${cnt(d0.rows, 'строка', 'строки', 'строк')} × ${cnt(d0.cols, 'столбец', 'столбца', 'столбцов')}` : ''}.` +
      (strings.length ? ` Встречаются подписи: ${list(strings, 4)}.` : ''),
    facts: [['Листов', num(sheets.length || files.length)], d0 && ['Первый лист', `${num(d0.rows)} × ${num(d0.cols)}`], ...metaFacts],
    outline: sheets.length ? { title: 'Листы', items: sheets.slice(0, 14).map((s, i) => (dims[i] ? `${s} — ${num(dims[i].rows)} × ${num(dims[i].cols)}` : s)) } : null,
    tags: strings.length ? { title: 'Подписи в ячейках', items: strings.slice(0, 10) } : null,
    text: strings.join('\n'),
  };
}

async function odf(z, ext) {
  const x = await z.text('content.xml');
  const m = await z.text('meta.xml');
  const title = xmlTag(m, 'dc:title');
  const stat = (name) => Number(((m.match(new RegExp(`meta:${name}="(\\d+)"`)) || [])[1]) || 0);
  if (ext === 'ods') {
    const sheets = [...x.matchAll(/<table:table\b[^>]*table:name="([^"]*)"/g)].map((r) => entities(r[1]));
    return { lead: `Таблица OpenDocument из ${cnt(sheets.length, 'листа', 'листов', 'листов')}.`, facts: [['Листов', num(sheets.length)]], outline: sheets.length ? { title: 'Листы', items: sheets.slice(0, 14) } : null };
  }
  if (ext === 'odp') {
    const pages = [...x.matchAll(/<draw:page\b[^>]*draw:name="([^"]*)"/g)].map((r) => entities(r[1]));
    const body = entities(x.replace(/<\/text:p>/g, '\n').replace(/<[^>]+>/g, ' '));
    return { lead: `Презентация OpenDocument из ${cnt(pages.length, 'слайда', 'слайдов', 'слайдов')}.`, facts: [['Слайдов', num(pages.length)]], points: keySentences(body), text: body };
  }
  const heads = [...x.matchAll(/<text:h\b[^>]*>([\s\S]*?)<\/text:h>/g)].map((r) => entities(r[1].replace(/<[^>]+>/g, '')).trim()).filter(Boolean);
  const body = entities(x.replace(/<\/text:(p|h)>/g, '\n\n').replace(/<text:(tab|line-break)\/>/g, ' ').replace(/<[^>]+>/g, ''));
  const pages = stat('page-count'), w = stat('word-count') || words(body), lang = language(body);
  return {
    lead: `Документ${title ? ` «${clip(title, 80)}»` : ''}${pages ? ` на ${cnt(pages, 'страницу', 'страницы', 'страниц')}` : ''}: ≈${cnt(w, 'слово', 'слова', 'слов')}${lang.phrase ? `, ${lang.phrase}` : ''}.`,
    facts: [pages && ['Страниц', num(pages)], ['Слов', '≈' + num(w)], lang.name && ['Язык', lang.name]],
    outline: heads.length ? { title: 'Разделы', items: heads.slice(0, 14) } : null,
    points: keySentences(body), tags: { title: 'Ключевые слова', items: keywords(body) }, text: body,
  };
}

async function epub(z) {
  const container = await z.text('META-INF/container.xml');
  const opfPath = (container.match(/full-path="([^"]+)"/) || [])[1];
  const opf = opfPath ? await z.text(opfPath) : '';
  const title = xmlTag(opf, 'dc:title'), author = xmlTag(opf, 'dc:creator'), lang = xmlTag(opf, 'dc:language');
  const chapters = (opf.match(/<itemref\b/g) || []).length;
  return {
    kind: 'Книга EPUB',
    lead: `Книга${title ? ` «${clip(title, 90)}»` : ''}${author ? ` — ${author}` : ''}${chapters ? `: ${cnt(chapters, 'часть', 'части', 'частей')}` : ''}.`,
    facts: [title && ['Название', title], author && ['Автор', author], lang && ['Язык', lang], chapters && ['Частей', num(chapters)]],
  };
}

async function zipList(src) {
  const z = await openZip(src);
  const files = z.entries.filter((e) => !e.name.endsWith('/'));
  const total = files.reduce((a, e) => a + e.usize, 0);
  const top = uniq(files.map((e) => (e.name.includes('/') ? e.name.split('/')[0] + '/' : e.name)));
  const names = new Set(files.map((e) => e.name.split('/').pop().toLowerCase()));
  const kinds = [
    ['package.json', 'проект Node.js'], ['cargo.toml', 'проект Rust'], ['pyproject.toml', 'проект Python'], ['requirements.txt', 'проект Python'],
    ['pom.xml', 'проект Java'], ['build.gradle', 'проект Java/Android'], ['androidmanifest.xml', 'приложение Android'], ['manifest.mf', 'программу Java'],
    ['index.html', 'сайт'], ['appxmanifest.xml', 'пакет приложения Windows'],
  ];
  const kind = (kinds.find(([n]) => names.has(n)) || [])[1] || (files.some((e) => e.name.endsWith('.sln') || e.name.endsWith('.csproj')) ? 'проект .NET' : '');
  const byCat = new Map();
  for (const e of files) { const c = categoryOf(e.name); byCat.set(c, (byCat.get(c) || 0) + 1); }
  const mostly = [...byCat].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c, n]) => `${category(c).title.toLowerCase()} — ${num(n)}`);
  const locked = files.some((e) => e.flags & 1);
  return {
    lead: `Архив: ${cnt(files.length, 'файл', 'файла', 'файлов')}, после распаковки ${formatBytes(total)}${kind ? ` — похоже на ${kind}` : ''}.` +
      (locked ? ' Защищён паролем.' : ''),
    facts: [['Файлов', num(files.length)], ['После распаковки', formatBytes(total)], ['Сжатие', total ? `${Math.max(0, Math.round((1 - src.size / total) * 100))} %` : '—'], locked && ['Пароль', 'есть']],
    outline: { title: 'В корне архива', items: top.slice(0, 16), mono: true },
    tags: mostly.length ? { title: 'Состав', items: mostly } : null,
  };
}

// ───────── PDF ─────────

function pdfString(s) {
  // литерал (…) или шестнадцатеричная строка <…>; UTF-16 с меткой FEFF
  let bytes = [];
  if (s[0] === '<') {
    const hex = s.slice(1, -1).replace(/\s+/g, '');
    for (let i = 0; i + 1 < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  } else {
    const body = s.slice(1, -1);
    for (let i = 0; i < body.length; i++) {
      let c = body[i];
      if (c === '\\') {
        const n = body[++i];
        const map = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 };
        if (n in map) bytes.push(map[n]);
        else if (/[0-7]/.test(n)) { let o = n; while (o.length < 3 && /[0-7]/.test(body[i + 1])) o += body[++i]; bytes.push(parseInt(o, 8) & 255); }
        continue;
      }
      bytes.push(c.charCodeAt(0) & 255);
    }
  }
  const u8 = new Uint8Array(bytes);
  if (u8[0] === 0xFE && u8[1] === 0xFF) return new TextDecoder('utf-16be').decode(u8.subarray(2));
  return new TextDecoder('windows-1252').decode(u8);         // WinAnsiEncoding
}

/** Таблицы ToUnicode из PDF: код глифа → текст. map.bytes — длина кода (1 или 2 байта). */
function cmapOf(text) {
  const map = new Map();
  map.bytes = 2;
  const hexStr = (h) => { let s = ''; for (let i = 0; i + 3 < h.length; i += 4) s += String.fromCharCode(parseInt(h.slice(i, i + 4), 16)); return s; };
  const range = text.match(/begincodespacerange\s*<([0-9a-fA-F]+)>/);
  if (range && range[1].length <= 2) map.bytes = 1;
  for (const blk of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) if (!map.has(parseInt(m[1], 16))) map.set(parseInt(m[1], 16), hexStr(m[2]));
  }
  for (const blk of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<([0-9a-fA-F]+)>|\[([^\]]*)\])/g)) {
      const a = parseInt(m[1], 16), b = parseInt(m[2], 16);
      if (b - a > 5000) continue;
      if (m[4]) { const base = parseInt(m[4], 16); for (let c = a; c <= b; c++) if (!map.has(c)) map.set(c, String.fromCharCode(base + c - a)); }
      else { const arr = [...m[5].matchAll(/<([0-9a-fA-F]+)>/g)].map((x) => hexStr(x[1])); for (let c = a; c <= b; c++) if (!map.has(c) && arr[c - a]) map.set(c, arr[c - a]); }
    }
  }
  return map;
}

function pdfText(s, cmap) {
  let out = '';
  for (const bt of s.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
    let arr = null, last = [], nums = [];
    for (const m of bt[1].matchAll(/\((?:\\[\s\S]|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[|\]|-?\d*\.?\d+|\/[^\s/<>[\]()]+|[A-Za-z'"*]+/g)) {
      const v = m[0];
      if (v === '[') { arr = []; continue; }
      if (v === ']') { last = arr || []; arr = null; continue; }
      if (v[0] === '(' || v[0] === '<') {
        let str;
        if (v[0] === '<' && cmap.size) {
          const hex = v.slice(1, -1).replace(/\s+/g, '');
          const step = cmap.bytes * 2;
          str = '';
          for (let i = 0; i + step - 1 < hex.length; i += step) str += cmap.get(parseInt(hex.slice(i, i + step), 16)) || '';
        } else str = pdfString(v);
        if (arr) arr.push(str); else last = [str];
        continue;
      }
      if (/^-?\d*\.?\d+$/.test(v)) { if (arr) { if (parseFloat(v) < -180) arr.push(' '); } else nums.push(parseFloat(v)); continue; }
      if (v[0] === '/') continue;                       // имя ресурса (шрифт и т. п.)
      const shows = v === 'Tj' || v === 'TJ' || v === "'" || v === '"';
      if (v === "'" || v === '"') out += '\n';
      if (shows) out += last.join('');
      else if (v === 'T*' || v === 'Tm') out += '\n';
      else if (v === 'Td' || v === 'TD') out += Math.abs(nums[nums.length - 1] || 0) > 0.5 ? '\n' : ' ';
      if (shows) last = [];
      nums = [];
    }
    out += '\n';
  }
  return out;
}

async function pdf(src) {
  const bytes = new Uint8Array(await src.read(0, Math.min(src.size, 16 << 20)));
  const bin = latin(bytes);
  const version = (bin.match(/^%PDF-(\d\.\d)/) || [])[1] || '';
  const streams = [];
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(bin)) && streams.length < 600) {
    const start = m.index + m[0].length;
    const end = bin.indexOf('endstream', start);
    if (end < 0) break;
    re.lastIndex = end + 9;
    const dict = bin.slice(Math.max(0, bin.lastIndexOf('obj', m.index)), m.index);
    if (/\/Subtype\s*\/Image|\/(DCTDecode|JPXDecode|CCITTFaxDecode|JBIG2Decode)/.test(dict)) continue;
    let data = bytes.subarray(start, end);
    while (data.length && (data[data.length - 1] === 10 || data[data.length - 1] === 13)) data = data.subarray(0, data.length - 1);
    let out = null;
    if (/\/FlateDecode/.test(dict)) out = await inflate(data, 'deflate', 8 << 20);
    else if (!/\/Filter/.test(dict)) out = data;
    if (out && out.length) streams.push(latin(out));
  }
  const all = bin + '\n' + streams.join('\n');
  let pages = (all.match(/\/Type\s*\/Page(?![s\w])/g) || []).length;
  if (!pages) pages = Math.max(0, ...[...all.matchAll(/\/Count\s+(\d+)/g)].map((x) => Number(x[1])));
  const info = (key) => {
    const r = all.match(new RegExp(`/${key}\\s*(\\((?:\\\\[\\s\\S]|[^\\\\)])*\\)|<[0-9A-Fa-f\\s]*>)`));
    return r ? pdfString(r[1]).replace(/\0/g, '').trim() : '';
  };
  const xmpTitle = entities(((all.match(/<dc:title>[\s\S]*?<rdf:li[^>]*>([^<]*)<\/rdf:li>/) || [])[1]) || '').trim();
  const title = info('Title') || xmpTitle, author = info('Author'), producer = info('Creator') || info('Producer');
  const cmap = cmapOf(streams.filter((s) => s.includes('begincmap')).join('\n'));
  let body = streams.filter((s) => /\bBT\b/.test(s) && !s.includes('begincmap')).map((s) => pdfText(s, cmap)).join('\n')
    .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n');
  const letters = (body.match(/[\p{L}\s.,;:!?«»"'()-]/gu) || []).length;
  let warn = '';
  if (!body.trim() || letters < body.length * 0.7) {
    warn = body.trim() ? 'Текст PDF в нестандартной кодировке шрифтов — извлечь его не удалось' : 'Текст в PDF не найден — возможно, это скан';
    body = '';
  }
  const lang = language(body);
  return {
    lead: `Документ PDF${title ? ` «${clip(title, 80)}»` : ''}${pages ? ` на ${cnt(pages, 'страницу', 'страницы', 'страниц')}` : ''}` +
      `${body ? `: ≈${cnt(words(body), 'слово', 'слова', 'слов')}${lang.phrase ? `, ${lang.phrase}` : ''}` : ''}.`,
    facts: [pages && ['Страниц', num(pages)], body && ['Слов', '≈' + num(words(body))], author && ['Автор', author], producer && ['Создан в', clip(producer, 60)], version && ['Версия PDF', version], lang.name && ['Язык', lang.name]],
    points: body ? keySentences(body) : [],
    tags: body ? { title: 'Ключевые слова', items: keywords(body) } : null,
    warn: warn || (src.size > 16 << 20 ? 'Разобраны первые 16 МБ файла' : ''),
    text: body,
  };
}

// ───────── программы, старые форматы Office, RTF, шрифты ─────────
async function pe(src) {
  const head = new DataView(await src.read(0, 1024));
  if (head.byteLength < 64 || head.getUint16(0, true) !== 0x5A4D) return null;
  const peOff = head.getUint32(0x3C, true);
  const hdr = new DataView(await src.read(peOff, 24 + 240 + 40 * 96));
  if (hdr.byteLength < 24 + 96 || hdr.getUint32(0, true) !== 0x00004550) return null;
  const machine = hdr.getUint16(4, true), nsec = hdr.getUint16(6, true), stamp = hdr.getUint32(8, true);
  const optSize = hdr.getUint16(20, true), chars = hdr.getUint16(22, true);
  const plus = hdr.getUint16(24, true) === 0x20B;
  const subsystem = hdr.getUint16(24 + 68, true);
  const nDirs = hdr.getUint32(24 + (plus ? 108 : 92), true);
  const dir = (i) => (i < nDirs ? [hdr.getUint32(24 + (plus ? 112 : 96) + i * 8, true), hdr.getUint32(24 + (plus ? 116 : 100) + i * 8, true)] : [0, 0]);
  const sections = [];
  for (let i = 0; i < nsec && 24 + optSize + i * 40 + 40 <= hdr.byteLength; i++) {
    const o = 24 + optSize + i * 40;
    sections.push({ vsize: hdr.getUint32(o + 8, true), va: hdr.getUint32(o + 12, true), rsize: hdr.getUint32(o + 16, true), ptr: hdr.getUint32(o + 20, true) });
  }
  const toOff = (rva) => { const s = sections.find((x) => rva >= x.va && rva < x.va + Math.max(x.vsize, x.rsize)); return s ? s.ptr + rva - s.va : -1; };
  const arch = { 0x14C: '32-бит (x86)', 0x8664: '64-бит (x64)', 0xAA64: 'ARM64', 0x1C4: 'ARM' }[machine] || 'неизвестная архитектура';
  const dll = !!(chars & 0x2000);
  const kind = dll ? 'библиотека DLL' : subsystem === 2 ? 'приложение с окнами' : subsystem === 3 ? 'консольная программа' : subsystem === 10 ? 'EFI-программа' : 'программа';
  const net = dir(14)[0] > 0, signed = dir(4)[1] > 0;

  const v = {};
  try {
    const [resRva, resSize] = dir(2);
    const resOff = resRva ? toOff(resRva) : -1;
    if (resOff > 0) {
      const res = new DataView(await src.read(resOff, Math.min(resSize, 8 << 20)));
      const entries = (off) => {
        const n = res.getUint16(off + 12, true) + res.getUint16(off + 14, true);
        return Array.from({ length: n }, (_, i) => ({ id: res.getUint32(off + 16 + i * 8, true), data: res.getUint32(off + 20 + i * 8, true) }));
      };
      const sub = (e) => (e && e.data & 0x80000000 ? entries(e.data & 0x7FFFFFFF)[0] : null);
      const leaf = sub(sub(entries(0).find((e) => e.id === 16)));
      if (leaf && !(leaf.data & 0x80000000)) {
        const off = toOff(res.getUint32(leaf.data, true));
        if (off > 0) Object.assign(v, versionInfo(new DataView(await src.read(off, Math.min(res.getUint32(leaf.data + 4, true), 64 << 10)))));
      }
    }
  } catch (e) { /* ресурсы повреждены */ }

  const name = v.FileDescription || v.ProductName || '';
  const version = v.ProductVersion || v.FileVersion || v.fixed || '';
  const date = stamp > 946684800 && stamp * 1000 < Date.now() + 864e5 ? new Date(stamp * 1000).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  const setup = /setup|install|установ|инсталл/i.test(`${src.name} ${name}`);
  return {
    kind: dll ? 'Библиотека DLL' : setup ? 'Установщик' : 'Приложение',
    lead: `${name ? `«${clip(name, 80)}»` : setup ? 'Установщик программы' : 'Программа Windows'}${v.CompanyName ? ` от ${v.CompanyName}` : ''}${version ? `, версия ${version}` : ''}. ` +
      `${kind[0].toUpperCase() + kind.slice(1)}, ${arch}${net ? ', .NET' : ''}. ${signed ? 'Есть цифровая подпись (приложение её не проверяет).' : 'Цифровой подписи нет — запускайте, только если доверяете источнику.'}`,
    facts: [v.ProductName && ['Продукт', v.ProductName], v.CompanyName && ['Издатель', v.CompanyName], version && ['Версия', version],
      ['Тип', kind], ['Архитектура', arch], net && ['Платформа', '.NET'], ['Подпись', signed ? 'есть' : 'нет'], date && ['Собрана', date],
      v.OriginalFilename && ['Исходное имя', v.OriginalFilename], v.LegalCopyright && ['Права', clip(v.LegalCopyright, 60)]],
  };
}

/** VS_VERSIONINFO: версия и строки «Продукт», «Издатель», «Описание». */
function versionInfo(dv) {
  const out = {};
  const align = (p) => (p + 3) & ~3;
  const block = (off) => {
    const len = dv.getUint16(off, true), vlen = dv.getUint16(off + 2, true), type = dv.getUint16(off + 4, true);
    let p = off + 6, key = '';
    for (;;) { const c = dv.getUint16(p, true); p += 2; if (!c) break; key += String.fromCharCode(c); }
    return { len, vlen, type, key, value: align(p), end: off + len };
  };
  const root = block(0);
  if (root.vlen >= 52 && dv.getUint32(root.value, true) === 0xFEEF04BD) {
    const ms = dv.getUint32(root.value + 8, true), ls = dv.getUint32(root.value + 12, true);
    out.fixed = `${ms >>> 16}.${ms & 0xFFFF}.${ls >>> 16}.${ls & 0xFFFF}`;
  }
  for (let c = align(root.value + root.vlen); c + 6 < Math.min(root.end, dv.byteLength);) {
    const child = block(c);
    if (!child.len) break;
    if (child.key === 'StringFileInfo') {
      for (let t = child.value; t + 6 < child.end;) {
        const table = block(t);
        if (!table.len) break;
        for (let s = table.value; s + 6 < table.end;) {
          const str = block(s);
          if (!str.len) break;
          let val = '';
          for (let i = 0; i < str.vlen; i++) { const ch = dv.getUint16(str.value + i * 2, true); if (!ch) break; val += String.fromCharCode(ch); }
          if (val.trim() && !out[str.key]) out[str.key] = val.trim();
          s = align(str.end);
        }
        t = align(table.end);
      }
    }
    c = align(child.end);
  }
  return out;
}

/** Текст из старых форматов Office (.doc, .xls, .ppt): строки UTF-16 подряд. */
async function legacy(src) {
  const u8 = new Uint8Array(await src.read(0, Math.min(src.size, 8 << 20)));
  if (!(u8[0] === 0xD0 && u8[1] === 0xCF && u8[2] === 0x11 && u8[3] === 0xE0)) return binary(src, u8);
  const ok = (c) => (c >= 0x20 && c < 0x7F) || (c >= 0xA0 && c <= 0xFF) || (c >= 0x400 && c <= 0x4FF) || (c >= 0x2010 && c <= 0x2026) || c === 0x2116 || c === 9 || c === 10 || c === 13;
  const runs = [];
  let cur = '';
  for (let i = 0; i + 1 < u8.length; i += 2) {
    const c = u8[i] | (u8[i + 1] << 8);
    if (ok(c)) cur += String.fromCharCode(c);
    else { if (cur.length >= 12 && /\p{L}{3}/u.test(cur)) runs.push(cur); cur = ''; }
  }
  if (cur.length >= 12) runs.push(cur);
  const body = runs.join('\n').replace(/\r/g, '\n');
  if (src.ext === 'msi') return { lead: `Установщик Windows (MSI), ${formatBytes(src.size)}.`, facts: [], points: keySentences(body, 2) };
  const b = prose({ t: body, nLines: body.split('\n').length, approx: '≈' }, src.ext === 'xls' ? 'Таблица' : src.ext.startsWith('pp') ? 'Презентация' : 'Документ');
  b.warn = 'Старый формат Office — текст извлечён приблизительно';
  b.text = body;
  return b;
}

async function rtf(src) {
  const raw = latin(new Uint8Array(await src.read(0, Math.min(src.size, 8 << 20))));
  const cp = Number((raw.match(/\\ansicpg(\d+)/) || [])[1]) || 1252;
  let dec;
  try { dec = new TextDecoder(`windows-${cp}`); } catch (e) { dec = new TextDecoder('windows-1252'); }
  const SKIP = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'footer', 'themedata', 'colorschememapping',
    'datastore', 'latentstyles', 'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'xmlnstbl', 'mmathPr', 'fldinst', 'filetbl', 'revtbl']);
  let out = '', bytes = [], depth = 0, skipAt = -1, uc = 1, pendingSkip = 0;
  const flush = () => { if (bytes.length) { out += dec.decode(new Uint8Array(bytes)); bytes = []; } };
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '{') { depth++; continue; }
    if (ch === '}') { if (depth === skipAt) skipAt = -1; depth--; continue; }
    if (ch === '\\') {
      const m = /^\\([a-zA-Z]+)(-?\d+)? ?|^\\'([0-9a-fA-F]{2})|^\\([\\{}~_-])|^\\\*/.exec(raw.slice(i, i + 40));
      if (!m) continue;
      i += m[0].length - 1;
      if (skipAt >= 0) continue;
      if (m[0] === '\\*') { skipAt = depth; continue; }
      if (m[3]) { if (pendingSkip > 0) { pendingSkip--; continue; } bytes.push(parseInt(m[3], 16)); continue; }
      if (m[4]) { flush(); out += m[4] === '~' ? ' ' : m[4] === '_' ? '-' : m[4] === '-' ? '' : m[4]; continue; }
      const word = m[1], arg = m[2];
      if (SKIP.has(word)) { skipAt = depth; continue; }
      flush();
      if (word === 'par' || word === 'line' || word === 'sect' || word === 'page') out += '\n';
      else if (word === 'tab' || word === 'cell') out += '\t';
      else if (word === 'uc') uc = Number(arg) || 0;
      else if (word === 'u') { let c = Number(arg); if (c < 0) c += 65536; out += String.fromCharCode(c); pendingSkip = uc; }
      continue;
    }
    if (skipAt >= 0 || ch === '\r' || ch === '\n') continue;
    if (pendingSkip > 0) { pendingSkip--; continue; }
    flush();
    out += ch;
  }
  flush();
  const b = prose({ t: out, nLines: out.split('\n').length, approx: '' }, 'Документ RTF');
  b.text = out;
  return b;
}

async function font(src) {
  const dv = new DataView(await src.read(0, Math.min(src.size, 2 << 20)));
  const names = {};
  try {
    const n = dv.getUint16(4);
    for (let i = 0; i < n; i++) {
      const r = 12 + i * 16;
      if (String.fromCharCode(dv.getUint8(r), dv.getUint8(r + 1), dv.getUint8(r + 2), dv.getUint8(r + 3)) !== 'name') continue;
      const off = dv.getUint32(r + 8), count = dv.getUint16(off + 2), strOff = off + dv.getUint16(off + 4);
      for (let k = 0; k < count; k++) {
        const e = off + 6 + k * 12;
        const platform = dv.getUint16(e), id = dv.getUint16(e + 6), len = dv.getUint16(e + 8), at = strOff + dv.getUint16(e + 10);
        if (platform !== 3 || names[id]) continue;
        let s = '';
        for (let j = 0; j + 1 < len; j += 2) s += String.fromCharCode(dv.getUint16(at + j));
        names[id] = s;
      }
    }
  } catch (e) { /* таблица имён повреждена */ }
  const family = names[16] || names[1] || '', style = names[17] || names[2] || '';
  return {
    lead: family ? `Шрифт «${family}»${style ? `, начертание ${style}` : ''}.` : `${typeLabel(src.name)}, ${formatBytes(src.size)}.`,
    facts: [family && ['Семейство', family], style && ['Начертание', style], names[5] && ['Версия', names[5].replace(/^Version\s*/i, '')], names[0] && ['Права', clip(names[0], 60)]],
  };
}

// ───────── прочие двоичные файлы: что внутри по сигнатуре ─────────
const MAGIC = [
  ['89504E47', 'изображение PNG'], ['FFD8FF', 'изображение JPEG'], ['47494638', 'изображение GIF'], ['25504446', 'документ PDF'],
  ['504B0304', 'ZIP-архив (так устроены и документы Office)'], ['52617221', 'архив RAR'], ['377ABCAF', 'архив 7-Zip'], ['1F8B', 'архив GZip'],
  ['4D5A', 'программа Windows'], ['7F454C46', 'программа Linux (ELF)'], ['53514C69746520666F726D6174', 'база данных SQLite'],
  ['D0CF11E0', 'документ Office 97–2003 или установщик MSI'], ['494433', 'аудио MP3'], ['4F676753', 'аудио или видео OGG'], ['664C6143', 'аудио FLAC'],
  ['1A45DFA3', 'видео MKV/WebM'], ['774F4632', 'веб-шрифт WOFF2'], ['774F4646', 'веб-шрифт WOFF'], ['4F54544F', 'шрифт OpenType'],
];

function sniff(u8) {
  const hex = Array.from(u8.subarray(0, 16), (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const hit = MAGIC.find(([sig]) => hex.startsWith(sig));
  if (hit) return hit[1];
  const tag = String.fromCharCode(...u8.subarray(8, 12));
  if (hex.startsWith('52494646')) return { WEBP: 'изображение WebP', WAVE: 'аудио WAV', 'AVI ': 'видео AVI' }[tag] || 'файл RIFF';
  if (String.fromCharCode(...u8.subarray(4, 8)) === 'ftyp') return /hei|mif1/.test(tag) ? 'фото HEIC' : 'видео MP4/MOV';
  return '';
}

async function binary(src, u8) {
  const head = u8 || new Uint8Array(await src.read(0, 4096));
  const what = sniff(head);
  const expected = typeLabel(src.name).toLowerCase();
  const odd = what && extOf(src.name) && !expected.split(' ').some((w) => w.length > 2 && what.toLowerCase().includes(w));
  return {
    lead: what
      ? `По содержимому это ${what}${odd ? `, хотя расширение говорит «${typeLabel(src.name)}»` : ''}. Размер — ${formatBytes(src.size)}.`
      : `Двоичный файл, ${formatBytes(src.size)} — его содержимое не текст, откройте подходящей программой.`,
    facts: [['Размер', formatBytes(src.size)], what && ['Распознан как', what]],
  };
}
